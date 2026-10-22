"""
BR 语义检索内核 —— 大白话/语音搜索的"召回 + 精排"层

设计铁律（贯穿全局）：
    大模型只做"入口解析"和"出口精排"，中间的检索永远交给 PostgreSQL。
    这样既不会让模型编出不存在的电台，又省 token。

四步流水线：
    1. 意图解析  LLM → {is_radio_search, semantic_core, hard_filters}
                  · 保持原语言，不翻译（跨语言交给向量空间自己对齐）
                  · 硬条件拿不准就留空（宁可搜宽，别让一个错的国家把结果框死）
    2. 向量召回  BGE-M3 查询向量 → pgvector HNSW 取 Top-N（默认 200）
                  · 有硬条件时先过滤再排序（pgvector 0.8 用 iterative_scan 防漏召回）
                  · 额外合并台名 ILIKE 精确命中，避免"搜台名却搜不到"
    3. 大模型精排  Top 25 候选（台名 + 一句话描述 + 标签）→ 挑 Top 10 + 推荐理由
    4. 兜底        意图层判定不是找电台 → 不检索；向量分过低 → 回热门

为什么兜底放在第 1 步（实测结论）：
    拿 10 个无关查询（"今天天气怎么样""红烧肉怎么做"）实测，Top1 相似度
    0.368~0.528，而相关查询是 0.511~0.695 —— 区间重叠，单靠分数切不开。
    更本质的是"怎么治疗失眠的医学方法"这句话在语义上确实贴近助眠电台。
    所以"是不是在找电台"只能由意图层判断，分数只做粗兜底。
"""
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field

import psycopg2
import psycopg2.extras

from db_config import get_conn
import embedding_service

logger = logging.getLogger("semantic_search")

# 向量表：第一步原型用 proto_bge_m3（507 台），全量建库后切到站表的向量列
# 正式库：全量可播电台 41237 台（分层描述，BGE-M3 1024 维）。
#   desc_tier=1 头部 2101 台，LLM 写的场景/情绪描述
#   desc_tier=2 尾部 29063 台，结构化描述（台名+地区+语种+标签）
#   desc_tier=3 尾部 10073 台，无标签，只能靠台名/地区
# 分层原因：LLM 写描述 1.37 台/秒（4.2 万台要 8 小时），而向量化 96 条/秒（7 分钟）。
# 场景类查询本来就命中 tier1，尾部结构化描述里没有场景词，不会来抢。
#
# 回滚：BR_SEMANTIC_TABLE=proto_bge_m3_2k（2116 台）或 proto_bge_m3（507 台）
SEMANTIC_TABLE = os.getenv("BR_SEMANTIC_TABLE", "proto_bge_m3_full")

# 带了国家/语言过滤时，全局候选允许比「全局最优」低多少分仍算合格。
# 0.02 是实测值：低于全局最优 0.02 以内的是同一梯队（如歌剧台 0.529/0.508），
# 再低就是"凑数的噪声台"，补进去只会让精排更难选。
DILUTION_MARGIN = 0.02

# 补救时最多补几个。补太多会把原本贴合的本地结果挤出精排视野。
MAX_DILUTION_EXTRA = 5

RECALL_TOP_K = int(os.getenv("BR_RECALL_TOP_K", "200"))
RERANK_CANDIDATES = int(os.getenv("BR_RERANK_CANDIDATES", "15"))
MAX_RESULTS = 10

# 粗兜底阈值：只用来挡"彻底无关"（量子力学 0.368 / 红烧肉 0.410 级别）
# 真正的兜底由意图层 is_radio_search 负责，不要指望这个数能分开语义近邻。
MIN_SIMILARITY = float(os.getenv("BR_MIN_SIMILARITY", "0.45"))

# 精排候选精简喂给模型的字段（不要整段 ai_description，控制 token）
DESC_CLIP = int(os.getenv("BR_RERANK_DESC_CLIP", "60"))

# 搜索链路的首选 LLM。默认走硅基流动的 Qwen2.5-14B-Instruct（已在服务器用 BGE-M3，
# 同一 Key 复用，不新增供应商）。2026-10 实测中位耗时：
#   意图 1.25s / 精排 3.4s → 搜索端到端约 5~7s
# 对比之前 DeepSeek 方案（意图 0.6s / 精排 1s → 端到端 2.2s），慢 4s 但可接受。
# 可通过 BR_SEARCH_LLM_PROVIDER 覆盖；留空 = 跳过首选、直接走通用 provider 链。
SEARCH_LLM_PROVIDER = os.getenv("BR_SEARCH_LLM_PROVIDER", "siliconflow_qwen2_5_14b")
# 硅基流动专属环境变量（与 BGE-M3 复用同一 Key）
SEARCH_LLM_BASE_URL = os.getenv("BR_SEARCH_LLM_BASE_URL", "https://api.siliconflow.cn/v1")
SEARCH_LLM_MODEL = os.getenv("BR_SEARCH_LLM_MODEL", "Qwen/Qwen2.5-14B-Instruct")


def _sf_client():
    """获取硅基流动 OpenAI 客户端（懒加载 + 模块级单例）。

    放在模块级单例的原因：httpx 连接池 + TLS 握手复用，比每次新建快 200~500ms。
    """
    global _sf_client_instance
    if _sf_client_instance is None:
        from openai import OpenAI
        key = os.getenv("BR_SEARCH_LLM_API_KEY") or os.getenv("BR_SILICONFLOW_API_KEY")
        if not key:
            return None
        _sf_client_instance = OpenAI(api_key=key, base_url=SEARCH_LLM_BASE_URL, max_retries=0)
    return _sf_client_instance


_sf_client_instance = None


class _LRU:
    """极简线程安全 LRU：意图解析结果缓存。

    语音搜索经常出现"同一句话重说一遍""换个设备再搜一次"，
    而意图解析是最贵的一步（一次 LLM 调用 0.6~1.8s），缓存收益很高。
    """

    def __init__(self, size: int = 512):
        self.size = size
        self._d: "OrderedDict[str, object]" = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            if key not in self._d:
                return None
            self._d.move_to_end(key)
            return self._d[key]

    def put(self, key, value):
        with self._lock:
            self._d[key] = value
            self._d.move_to_end(key)
            while len(self._d) > self.size:
                self._d.popitem(last=False)


_intent_cache = _LRU(512)


def _llm_json(messages: list[dict], max_tokens: int, validator, scene: str) -> str | None:
    """搜索链路的 LLM 调用：先试首选 provider，失败再走完整容灾链。

    为什么要单独包一层：
        ai_service.chat() 默认按全局顺序逐个 provider 试，
        而搜索是强实时场景，不能因为排在首位的是慢 provider 就多等 6 秒。

    首选 provider 分两种：
        1) ai_service 已注册的（如 agnes/siliconflow）—— 走 ai_service.chat
        2) 硅基流动专属（siliconflow_*）—— 直连 OpenAI 兼容端点（复用 BGE-M3 的 Key）
    """
    from ai_service import ai_service

    if SEARCH_LLM_PROVIDER in ("siliconflow_qwen2_5_14b", "siliconflow_qwen2_5_7b"):
        cli = _sf_client()
        if cli is not None:
            try:
                resp = cli.chat.completions.create(
                    model=SEARCH_LLM_MODEL,
                    messages=messages,
                    max_tokens=max_tokens,
                    temperature=0.1,
                    timeout=30,
                )
                content = (resp.choices[0].message.content or "").strip()
                if content and (validator is None or validator(content, "siliconflow")):
                    return content
                logger.warning(f"首选 provider [{SEARCH_LLM_PROVIDER}] 输出无效，回退通用链")
            except Exception as e:
                logger.warning(f"首选 provider [{SEARCH_LLM_PROVIDER}] 异常: {e}")
        else:
            logger.warning(f"首选 provider [{SEARCH_LLM_PROVIDER}] 未配置 Key，跳过")
    elif SEARCH_LLM_PROVIDER and ai_service.available() and SEARCH_LLM_PROVIDER in ai_service.provider_names():
        content, _ = ai_service.chat(
            messages, temperature=0.1, max_tokens=max_tokens,
            provider=SEARCH_LLM_PROVIDER, validator=validator, scene=scene,
        )
        if content:
            return content
        logger.warning(f"首选 provider [{SEARCH_LLM_PROVIDER}] 失败，回退通用链")

    if not ai_service.available():
        return None
    content, _ = ai_service.chat(
        messages, temperature=0.1, max_tokens=max_tokens, validator=validator, scene=scene
    )
    return content


@dataclass
class Intent:
    is_radio_search: bool = True
    semantic_core: str = ""
    countries: list[str] = field(default_factory=list)
    languages: list[str] = field(default_factory=list)
    names: list[str] = field(default_factory=list)
    raw: dict = field(default_factory=dict)


INTENT_PROMPT = """你是电台搜索的意图解析器。用户在一个「全球网络电台 App」里说话或打字，你要判断他想找什么台。

用户原话：
"{query}"

严格按以下 JSON 输出，不要任何多余文字：
{{
  "is_radio_search": true 或 false,
  "semantic_core": "把用户想听的内容浓缩成 3~8 个语义关键词，用空格分隔",
  "country": ["国家代码或国家名"],
  "language": ["语言"],
  "name": ["用户明确提到的电台名/品牌"]
}}

规则（必须遵守）：
1. semantic_core 必须**保持用户原语言，不要翻译成英文**。用户说中文就用中文关键词。
   跨语言的语义匹配由后续向量检索自己负责，你一旦翻译反而会丢信息。
2. semantic_core 要写「场景 + 氛围 + 内容」，例如用户说"半夜听不吵能睡着的"
   → "助眠 安静 轻柔 深夜 不吵"
3. country / language / name 只有在用户**明确说出**时才填，拿不准一律留空数组。
   宁可搜宽，也不要因为一个猜错的条件把结果框死。
4. is_radio_search：判断标准是「这句话要的东西，在电台里有没有对应的节目内容」。
   - 有对应的电台内容 → true，**不要求用户说出"电台/听"这类字眼**。
     财经、股市、体育、宗教、儿童、评书、路况等垂类本身就是电台内容：
     "股票行情" "比特币行情" "看看今天股市怎么样" 都是想听财经节目 → true
   - 只有在电台里根本不存在这类内容时才 → false，例如
     "红烧肉怎么做"（要菜谱步骤）"今天天气怎么样"（要实时天气数据）
     "帮我写代码"（要工具）"你是谁"（闲聊）。
5. 即使 is_radio_search 为 false，也照常填 semantic_core。

示例：
输入："早上开车听实时路况" → {{"is_radio_search": true, "semantic_core": "早高峰 路况 通勤 新闻 开车", "country": [], "language": [], "name": []}}
输入："想听BBC" → {{"is_radio_search": true, "semantic_core": "新闻 谈话 国际", "country": [], "language": [], "name": ["BBC"]}}
输入："股票行情和商业财经分析" → {{"is_radio_search": true, "semantic_core": "财经 股市 股票 行情 商业", "country": [], "language": [], "name": []}}
输入："红烧肉怎么做才好吃" → {{"is_radio_search": false, "semantic_core": "做菜 食谱", "country": [], "language": [], "name": []}}
"""


def parse_intent(query: str) -> Intent:
    """第 1 步：让大模型把大白话解析成检索意图。AI 不可用时退化为纯向量检索。"""
    from ai_service import ai_service, _robust_json_loads

    fallback = Intent(semantic_core=query)
    if not ai_service.available():
        return fallback

    cached = _intent_cache.get(query)
    if cached is not None:
        return cached

    def _validate(content: str, pname: str) -> bool:
        data = _robust_json_loads(content)
        return isinstance(data, dict) and "is_radio_search" in data

    try:
        content = _llm_json(
            [
                {"role": "system", "content": "你是精确的意图解析器，只输出 JSON，紧凑格式，不要换行缩进。"},
                {"role": "user", "content": INTENT_PROMPT.format(query=query)},
            ],
            max_tokens=400,
            validator=_validate,
            scene="intent",
        )
    except Exception as e:
        logger.warning(f"意图解析异常，退化为纯向量检索: {e}")
        return fallback

    data = _robust_json_loads(content) if content else None
    if not isinstance(data, dict):
        return fallback

    def _as_list(v):
        if isinstance(v, str):
            return [v] if v.strip() else []
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        return []

    result = Intent(
        is_radio_search=bool(data.get("is_radio_search", True)),
        semantic_core=(data.get("semantic_core") or query).strip(),
        countries=_as_list(data.get("country")),
        languages=_as_list(data.get("language")),
        names=_as_list(data.get("name")),
        raw=data,
    )
    _intent_cache.put(query, result)
    return result


def _vec_literal(vec) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in vec) + "]"


# 国家名 → 国家代码（LLM 可能给 "中国" / "China" / "CN"，统一成代码再过滤）
_COUNTRY_HINTS = {
    "中国": "CN", "china": "CN", "cn": "CN",
    "美国": "US", "united states": "US", "usa": "US", "us": "US",
    "英国": "GB", "uk": "GB", "united kingdom": "GB", "gb": "GB", "england": "GB",
    "日本": "JP", "japan": "JP", "jp": "JP",
    "法国": "FR", "france": "FR", "fr": "FR",
    "德国": "DE", "germany": "DE", "de": "DE",
    "香港": "HK", "hong kong": "HK",
    "台湾": "TW", "taiwan": "TW", "tw": "TW",
    "加拿大": "CA", "canada": "CA",
    "澳大利亚": "AU", "australia": "AU",
    "韩国": "KR", "korea": "KR",
    "西班牙": "ES", "spain": "ES",
    "意大利": "IT", "italy": "IT",
    "俄罗斯": "RU", "russia": "RU",
    "瑞士": "CH", "switzerland": "CH",
    "印度": "IN", "india": "IN",
    "巴西": "BR", "brazil": "BR",
    "墨西哥": "MX", "mexico": "MX",
    "阿根廷": "AR", "argentina": "AR",
    "土耳其": "TR", "turkey": "TR",
    "荷兰": "NL", "netherlands": "NL", "holland": "NL",
    "波兰": "PL", "poland": "PL",
    "希腊": "GR", "greece": "GR",
    "葡萄牙": "PT", "portugal": "PT",
    "瑞典": "SE", "sweden": "SE",
    "挪威": "NO", "norway": "NO",
    "丹麦": "DK", "denmark": "DK",
    "芬兰": "FI", "finland": "FI",
    "奥地利": "AT", "austria": "AT",
    "比利时": "BE", "belgium": "BE",
    "爱尔兰": "IE", "ireland": "IE",
    "新西兰": "NZ", "new zealand": "NZ",
    "南非": "ZA", "south africa": "ZA",
    "埃及": "EG", "egypt": "EG",
    "以色列": "IL", "israel": "IL",
    "沙特": "SA", "saudi arabia": "SA",
    "阿联酋": "AE", "uae": "AE",
    "泰国": "TH", "thailand": "TH",
    "越南": "VN", "vietnam": "VN",
    "印尼": "ID", "indonesia": "ID",
    "马来西亚": "MY", "malaysia": "MY",
    "菲律宾": "PH", "philippines": "PH",
    "新加坡": "SG", "singapore": "SG",
    "巴基斯坦": "PK", "pakistan": "PK",
    "孟加拉": "BD", "bangladesh": "BD",
    "斯里兰卡": "LK", "sri lanka": "LK",
    "乌克兰": "UA", "ukraine": "UA",
    "捷克": "CZ", "czech": "CZ",
    "匈牙利": "HU", "hungary": "HU",
    "罗马尼亚": "RO", "romania": "RO",
    "保加利亚": "BG", "bulgaria": "BG",
    "克罗地亚": "HR", "croatia": "HR",
    "塞尔维亚": "RS", "serbia": "RS",
    "哥伦比亚": "CO", "colombia": "CO",
    "智利": "CL", "chile": "CL",
    "秘鲁": "PE", "peru": "PE",
    "委内瑞拉": "VE", "venezuela": "VE",
    "古巴": "CU", "cuba": "CU",
    "摩洛哥": "MA", "morocco": "MA",
    "尼日利亚": "NG", "nigeria": "NG",
    "肯尼亚": "KE", "kenya": "KE",
}

_LANG_HINTS = {
    "中文": "chinese", "普通话": "chinese", "汉语": "chinese", "mandarin": "chinese",
    "粤语": "cantonese", "cantonese": "cantonese",
    "英语": "english", "英文": "english", "english": "english",
    "日语": "japanese", "日文": "japanese", "japanese": "japanese",
    "法语": "french", "french": "french",
    "德语": "german", "german": "german",
    "西班牙语": "spanish", "spanish": "spanish",
    "俄语": "russian", "russian": "russian",
    "韩语": "korean", "korean": "korean",
    "意大利语": "italian", "italian": "italian",
    "葡萄牙语": "portuguese", "portuguese": "portuguese",
    "阿拉伯语": "arabic", "arabic": "arabic",
    "印地语": "hindi", "hindi": "hindi",
    "荷兰语": "dutch", "dutch": "dutch",
    "波兰语": "polish", "polish": "polish",
    "希腊语": "greek", "greek": "greek",
    "土耳其语": "turkish", "turkish": "turkish",
    "泰语": "thai", "thai": "thai",
    "越南语": "vietnamese", "vietnamese": "vietnamese",
    "印尼语": "indonesian", "indonesian": "indonesian",
    "瑞典语": "swedish", "swedish": "swedish",
    "芬兰语": "finnish", "finnish": "finnish",
    "丹麦语": "danish", "danish": "danish",
    "挪威语": "norwegian", "norwegian": "norwegian",
    "捷克语": "czech", "czech": "czech",
    "乌克兰语": "ukrainian", "ukrainian": "ukrainian",
    "希伯来语": "hebrew", "hebrew": "hebrew",
    "波斯语": "persian", "persian": "persian", "farsi": "persian",
    "孟加拉语": "bengali", "bengali": "bengali",
    "泰米尔语": "tamil", "tamil": "tamil",
    "乌尔都语": "urdu", "urdu": "urdu",
}

# 语义核心 → 推荐语言（用户明确说要"英语台"才过滤，否则不限）
_LANG_ALIASES = {
    "chinese": ["chinese", "mandarin", "cantonese"],
    "cantonese": ["cantonese"],
    "english": ["english"],
    "japanese": ["japanese"],
    "french": ["french"],
    "german": ["german"],
    "spanish": ["spanish"],
    "russian": ["russian"],
    "korean": ["korean"],
    "italian": ["italian"],
    "portuguese": ["portuguese"],
    "arabic": ["arabic"],
    "hindi": ["hindi"],
    "dutch": ["dutch"],
    "polish": ["polish"],
    "greek": ["greek"],
    "turkish": ["turkish"],
    "thai": ["thai"],
    "vietnamese": ["vietnamese"],
    "indonesian": ["indonesian"],
    "swedish": ["swedish"],
    "finnish": ["finnish"],
    "danish": ["danish"],
    "norwegian": ["norwegian"],
    "czech": ["czech"],
    "ukrainian": ["ukrainian"],
    "persian": ["persian", "farsi"],
    "hebrew": ["hebrew"],
    "bengali": ["bengali"],
    "tamil": ["tamil"],
    "urdu": ["urdu"],
}


def _strip_place_words(core: str, intent: Intent) -> str:
    """从核心词里剥掉国家和语言词，只留内容词。

    用途见 search() 的"过滤稀释补救"：
        "意大利 歌剧" → "歌剧"，才能召回真正有歌剧内容的外国台。
    """
    words = core.split()
    drop = set()
    for c in intent.countries:
        drop.add(c.strip())
    for l in intent.languages:
        drop.add(l.strip())
    kept = [w for w in words if w not in drop]
    return " ".join(kept).strip()


def _normalize_filters(intent: Intent) -> tuple[list[str], list[str], list[str]]:
    cc, langs, names = [], [], list(intent.names)

    # 识别不出来的国家/语言，绝不能当硬条件用。
    # 曾经的 bug：意图层给出"印度"，映射表里没有 → countrycode = '印度' → 必然 0 条，
    # 用户看到的是"给你几个热门台"。宁可放宽成纯语义检索，也不要返回空。
    for c in intent.countries:
        key = c.strip().lower()
        code = _COUNTRY_HINTS.get(key) or (c.strip().upper() if len(c.strip()) == 2 else None)
        if code and code not in cc:
            cc.append(code)
        elif c:
            logger.info(f"国家「{c}」无映射，降级为不过滤")

    for l in intent.languages:
        key = l.strip().lower()
        base = _LANG_HINTS.get(key, key)
        if base not in _LANG_HINTS and base not in _LANG_ALIASES:
            # 未知语种：原样当关键词用极可能匹配不到，直接跳过
            logger.info(f"语种「{l}」无映射，降级为不过滤")
            continue
        for alias in _LANG_ALIASES.get(base, [base]):
            if alias not in langs:
                langs.append(alias)

    return cc, langs, names


def recall(query_vec, intent: Intent, top_k: int = RECALL_TOP_K) -> list[dict]:
    """第 2 步：pgvector 语义召回 + 硬条件过滤 + 台名精确命中合并

    有硬条件时不能简单地 ORDER BY ... WHERE ... LIMIT，
    因为 HNSW 是近似索引，先过滤会让候选项被索引提前截断。
    pgvector 0.8 的 iterative_scan 可以缓解：先按距离遍历，边遍历边过滤。
    """
    countries, languages, names = _normalize_filters(intent)
    lit = _vec_literal(query_vec)

    where, filters = ["TRUE"], []
    if countries:
        where.append("s.countrycode = ANY(%s)")
        filters.append(countries)
    if languages:
        where.append("s.language ILIKE ANY(%s)")
        filters.append([f"%{l}%" for l in languages])

    sql = f"""
        SELECT e.station_id AS id, e.name, e.country, e.countrycode, e.language,
               e.tags, e.ai_description,
               1 - (e.embedding <=> %s::vector) AS similarity
        FROM {SEMANTIC_TABLE} e
        JOIN stations s ON s.id = e.station_id
        WHERE {' AND '.join(where)}
          AND s.delay_ms > 0
        ORDER BY e.embedding <=> %s::vector
        LIMIT %s
    """
    # 占位符顺序必须与 SQL 里出现顺序严格一致：
    # 距离表达式 → WHERE 过滤条件 → ORDER BY 距离 → LIMIT
    params = [lit, *filters, lit, top_k]
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # 让 HNSW 在带过滤条件时继续扫描，避免召回被提前截断
            try:
                cur.execute("SET LOCAL hnsw.iterative_scan = relaxed_order")
            except Exception:
                conn.rollback()
            cur.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()]

        # 台名精确命中：用户直接报台名时，语义向量未必赢过"风格相近"的台
        if names:
            # 从 stations 全表查，而不是 {SEMANTIC_TABLE}：
            # 向量库初期只覆盖 2000 台，而线上有 4 万多台可播。
            # 用户报的台名（哪怕是小众电台）只要在库里就该能被找到，
            # 没必要因为"没建向量"而搜不到。ai_description 用 LEFT JOIN 补，缺失也无妨。
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    f"""
                    SELECT s.id, s.name, s.country, s.countrycode, s.language,
                           s.tags, e.ai_description, 1.0 AS similarity
                    FROM stations s
                    LEFT JOIN {SEMANTIC_TABLE} e ON e.station_id = s.id
                    WHERE s.delay_ms > 0
                      AND s.name ILIKE ANY(%s)
                    ORDER BY s.clickcount DESC NULLS LAST
                    LIMIT 20
                    """,
                    ([f"%{n}%" for n in names],),
                )
                kw_rows = [dict(r) for r in cur.fetchall()]
            # 台名命中的行一律打标并提前，不管它是否已经被向量召回。
            # 曾经的 bug：只处理"向量没召回到的"，而主台（NHKワールド・ラジオ日本，cc=121）
            # 常被向量召回排在第 16 位，于是被跳过、拿不到 name_match，
            # 最终排在 16 个同名小台后面。命中台名就该按台名优先。
            hit_ids = {r["id"] for r in kw_rows}
            by_id = {r["id"]: r for r in rows}
            hits = []
            for kw in kw_rows:
                item = by_id.get(kw["id"])
                if item is not None:
                    item["name_match"] = True
                    item["similarity"] = 1.0
                    hits.append(item)
                else:
                    kw["name_match"] = True
                    hits.append(kw)
            # 用整体前插而不是逐条 insert(0)：逐条插会把 SQL 的 clickcount 排序倒过来。
            rest = [r for r in rows if r["id"] not in hit_ids]
            rows = hits + rest
    finally:
        conn.close()

    return rows


RERANK_PROMPT = """用户想找这样的电台：
"{query}"
（意图关键词：{core}）

以下是候选电台（编号 / 台名 / 地区 / 标签 / 简介节选）：
{candidates}

请从候选中挑出最符合用户意图的电台，按相关度从高到低排序，最多 {top_n} 个。
判定标准：
- 优先看「收听场景、情绪氛围、内容类型」是否真的贴合，不要只看标签字面
- 跨语言的候选同样可以入选（用户没限定语言）
- 明显不相关的不要硬凑；如果全都不相关，返回空数组

只返回 JSON 数组，不要其他文字。每个元素：
{{"id": 候选编号(整数), "reason": "一句话推荐理由，中文14~28字，向用户解释这个电台为什么契合他的预期——结合它实际的内容类型/语言/地区/氛围对应的他的需求点（场景/情绪），像朋友讲解，不要"内容丰富"这类套话"}}"""


def rerank(query: str, core: str, candidates: list[dict], top_n: int = MAX_RESULTS) -> list[dict]:
    """第 3 步：大模型精排。只喂精简字段，25 条候选约 1.5k token，成本极低。"""
    from ai_service import ai_service, _robust_json_loads

    if not candidates:
        return []

    # 语义召回不够尖锐时（也就是本来就没几个像样的），跳过精排省钱省时间
    trimmed = candidates[:RERANK_CANDIDATES]
    lines = []
    for i, c in enumerate(trimmed):
        desc = (c.get("ai_description") or "").replace("\n", " ")[:DESC_CLIP]
        lines.append(
            f"{i}. {c.get('name')} / {c.get('country') or '?'} / "
            f"{c.get('tags') or '无标签'} / {desc}"
        )

    if not ai_service.available():
        # AI 不可用：按向量相似度直接截断，保证功能可用
        return [
            {**c, "ai_reason": ""} for c in trimmed[:top_n]
        ]

    def _validate(content: str, pname: str) -> bool:
        data = _robust_json_loads(content)
        return isinstance(data, list)

    try:
        content = _llm_json(
            [
                {"role": "system", "content": "你是电台推荐排序器，只返回 JSON 数组，紧凑格式。"},
                {
                    "role": "user",
                    "content": RERANK_PROMPT.format(
                        query=query, core=core, candidates="\n".join(lines), top_n=top_n
                    ),
                },
            ],
            max_tokens=1200,
            validator=_validate,
            scene="search",
        )
    except Exception as e:
        logger.warning(f"精排异常，回退到向量序: {e}")
        return [{**c, "ai_reason": ""} for c in trimmed[:top_n]]

    picks = _robust_json_loads(content) if content else None
    if not isinstance(picks, list) or not picks:
        return [{**c, "ai_reason": ""} for c in trimmed[:top_n]]

    out, seen = [], set()
    for p in picks:
        try:
            idx = int(p.get("id"))
        except (TypeError, ValueError):
            continue
        if idx < 0 or idx >= len(trimmed) or idx in seen:
            continue
        seen.add(idx)
        item = dict(trimmed[idx])
        item["ai_reason"] = (p.get("reason") or "").strip()
        out.append(item)
        if len(out) >= top_n:
            break
    return out


def _popular_fallback(limit: int = MAX_RESULTS) -> list[dict]:
    """真兜底：按点击量给热门台，绝不返回一屏不相关结果。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT e.station_id AS id, e.name, e.country, e.countrycode, e.language,
                       e.tags, e.ai_description, NULL::float AS similarity
                FROM {SEMANTIC_TABLE} e
                JOIN stations s ON s.id = e.station_id
                WHERE s.delay_ms > 0
                ORDER BY s.clickcount DESC
                LIMIT %s
                """,
                (limit,),
            )
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


def search(query: str, limit: int = MAX_RESULTS, use_rerank: bool = True) -> dict:
    """完整流水线。返回结构与前端约定：{query, intent, count, data, source}"""
    from concurrent.futures import ThreadPoolExecutor

    t_start = time.time()
    timings = {}

    q = (query or "").strip()
    if not q:
        return {"query": q, "intent": None, "count": 0, "data": [], "source": "empty", "timings": {}}

    # 1 + 2 并行：意图解析（LLM，慢）与查询向量化（HTTP，快）互不依赖。
    # 向量用「用户原话」而不是 semantic_core —— 实测两者召回质量接近
    # （原话命中@3 与核心词相当，Top1 略低 0.05），但换成原话后这一步就能和意图解析并发，
    # 串行等待从 ~2.2s 降到 ~1.7s。精排会重新排序，这点差异不影响最终结果。
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=2) as pool:
        intent_fut = pool.submit(parse_intent, q)
        vec_fut = pool.submit(embedding_service.embed_query, q)
        try:
            qvec = vec_fut.result()
        except Exception as e:
            logger.error(f"查询向量化失败: {e}")
            qvec = None
        try:
            intent = intent_fut.result()
        except Exception as e:
            logger.warning(f"意图解析失败，退化为纯向量检索: {e}")
            intent = Intent(semantic_core=q)
    timings["intent_and_embed_ms"] = round((time.time() - t0) * 1000)

    # 兜底①：意图层判定用户不是在找电台 → 不检索，直接告诉他
    if not intent.is_radio_search:
        timings["total_ms"] = round((time.time() - t_start) * 1000)
        return {
            "query": q,
            "intent": intent.raw,
            "count": 0,
            "data": [],
            "source": "not_radio_search",
            "message": "这句听起来不像是想听电台，换个说法试试？比如「适合睡前听的轻音乐」。",
            "timings": timings,
        }

    if qvec is None:
        timings["total_ms"] = round((time.time() - t_start) * 1000)
        return {"query": q, "intent": intent.raw, "count": 0, "data": [],
                "source": "embedding_unavailable", "timings": timings}

    # 2. 向量召回
    t0 = time.time()

    candidates = recall(qvec, intent)

    # 国家/语言过滤"稀释"补救
    #
    # 场景：用户说"意大利歌剧"，意图层给出 country=['IT']。
    # 但意大利本土根本没有歌剧专属台（歌剧台是 1.FM Otto's Opera House、France Musique Opera），
    # 硬过滤会把正确答案直接排除，只剩一堆"意大利流行台"凑数。
    #
    # 为什么不用分数判断：
    #   意大利流行台 0.622 > 歌剧台 0.529，分数上永远是流行台赢，
    #   按"谁分高"永远发现不了问题。
    # 所以改用内容判断：本地结果里如果没有一个台的名字/标签/简介
    # 真正对得上核心内容词，就说明过滤把对的东西滤掉了 → 从全局补回来。
    #
    # 全局召回用「剥掉国家词的核心词」（"意大利 歌剧" → "歌剧"），
    # 不剥的话又会被"意大利"拽回流行台（实测全局最优只剩 0.437，连阈值都过不了）。
    cc_used, lang_used, _ = _normalize_filters(intent)
    core = (intent.semantic_core or "").strip()
    if (cc_used or lang_used) and core:
        try:
            core_bare = _strip_place_words(core, intent) or core
            tokens = [w for w in core_bare.split() if len(w) >= 2]
            if tokens:
                def _matches(c):
                    hay = f"{c.get('name') or ''} {c.get('tags') or ''} {c.get('ai_description') or ''}".lower()
                    return any(t.lower() in hay for t in tokens)

                local_has_content = any(_matches(c) for c in candidates if not c.get("name_match"))
                if not local_has_content:
                    core_vec = embedding_service.embed_query(core_bare)
                    global_cand = recall(core_vec, Intent(semantic_core=core_bare))
                    filtered_ids = {c["id"] for c in candidates}
                    extra = [
                        c for c in global_cand
                        if c["id"] not in filtered_ids
                        and _matches(c)
                        and (c.get("similarity") or 0.0) >= MIN_SIMILARITY * 0.9
                    ][:MAX_DILUTION_EXTRA]
                    if extra:
                        logger.info(
                            f"过滤条件滤掉了正确内容（本地无「{core_bare}」相关台），"
                            f"从全局补入 {len(extra)} 个"
                        )
                        candidates = extra + candidates
        except Exception as e:
            logger.warning(f"全局补召回失败（不影响主流程）: {e}")

    timings["recall_ms"] = round((time.time() - t0) * 1000)

    # 台名命中优先：用户直接报台名（"NHK"/"BBC"）时，语义向量只比"内容"，
    # 台名本身不参与打分，分数常低于 MIN_SIMILARITY（NHK 实测 0.396 < 0.45），
    # 若先走阈值判定会被误判成"无关"而返回热门台。所以台名命中在这里就短路返回。
    name_hits = [c for c in candidates if c.get("name_match")]
    if name_hits:
        data = name_hits[:limit] + [c for c in candidates if not c.get("name_match")][: max(0, limit - len(name_hits))]
        timings["total_ms"] = round((time.time() - t_start) * 1000)
        return {
            "query": q,
            "intent": intent.raw,
            "semantic_core": intent.semantic_core,
            "count": len(data),
            "data": data[:limit],
            "source": "name_match",
            "top_similarity": round(candidates[0].get("similarity") or 0.0, 3),
            "timings": timings,
        }

    # 兜底②：向量分过低（彻底无关，如"量子力学"0.37）
    top_sim = candidates[0]["similarity"] if candidates else 0.0
    if not candidates or top_sim < MIN_SIMILARITY:
        timings["total_ms"] = round((time.time() - t_start) * 1000)
        return {
            "query": q,
            "intent": intent.raw,
            "count": 0,
            "data": _popular_fallback(limit),
            "source": "fallback_popular",
            "top_similarity": round(top_sim, 3),
            "message": "没找到特别贴合的电台，先给你几个热门台。",
            "timings": timings,
        }

    # 3. 精排
    if use_rerank:
        t0 = time.time()
        data = rerank(q, intent.semantic_core, candidates, top_n=limit)
        timings["rerank_ms"] = round((time.time() - t0) * 1000)
    else:
        data = candidates[:limit]

    # 精排可能全判不相关 → 降低门槛用向量序兜底，避免白屏
    if not data:
        data = candidates[:limit]
        source = "vector_only"
    else:
        source = "semantic"

    # 混合补齐：精排模型很保守（200 条候选通常只肯留 4~9 条），
    # 直接返回会让「AI 搜索」看起来只有寥寥几个台。
    # 处理：精排选中的排最前（带 ai_reason），不足 limit 的部分用向量分数顺序补足。
    # 补齐项必须过 MIN_SIMILARITY，所以不会出现彻底无关的台；只是没有理由文案。
    if use_rerank and len(data) < limit:
        picked = {d.get("id") for d in data}
        pool = sorted(
            (c for c in candidates if c.get("id") not in picked),
            key=lambda c: c.get("similarity") or 0.0,
            reverse=True,
        )
        for c in pool:
            if len(data) >= limit:
                break
            if (c.get("similarity") or 0.0) < MIN_SIMILARITY:
                continue
            item = dict(c)
            item["ai_reason"] = ""
            item["filled_by_vector"] = True
            data.append(item)
        timings["filled"] = len(data) - len(picked)

    timings["total_ms"] = round((time.time() - t_start) * 1000)
    return {
        "query": q,
        "intent": intent.raw,
        "semantic_core": intent.semantic_core,
        "count": len(data),
        "data": data,
        "source": source,
        "top_similarity": round(top_sim, 3),
        "timings": timings,
    }


if __name__ == "__main__":
    import sys

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    qs = sys.argv[1:] or [
        "半夜一个人听不吵、能睡着的台",
        "早上开车听实时路况",
        "想听正宗英音的英国深度谈话和广播剧",
        "红烧肉怎么做才好吃",
    ]
    for q in qs:
        r = search(q, use_rerank=True)
        print("\n" + "=" * 78)
        print(f"查询：{q}")
        print(f"意图：{json.dumps(r.get('intent'), ensure_ascii=False)}")
        print(f"来源：{r['source']}  耗时：{r.get('timings')}  top1={r.get('top_similarity')}")
        for i, s in enumerate(r["data"], 1):
            reason = f"  ← {s['ai_reason']}" if s.get("ai_reason") else ""
            print(f"  {i}. {s['name']} ({s.get('country') or '?'}){reason}")
