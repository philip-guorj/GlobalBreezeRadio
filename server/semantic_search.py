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
SEMANTIC_TABLE = os.getenv("BR_SEMANTIC_TABLE", "proto_bge_m3")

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
        1) ai_service 已注册的（如 agnes/glm）—— 走 ai_service.chat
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
4. is_radio_search：用户在找电台/节目 → true；
   明显是闲聊、问知识、要办事（如"今天天气怎么样""红烧肉怎么做""帮我写代码"）→ false。
5. 即使 is_radio_search 为 false，也照常填 semantic_core。

示例：
输入："早上开车听实时路况" → {{"is_radio_search": true, "semantic_core": "早高峰 路况 通勤 新闻 开车", "country": [], "language": [], "name": []}}
输入："想听BBC" → {{"is_radio_search": true, "semantic_core": "新闻 谈话 国际", "country": [], "language": [], "name": ["BBC"]}}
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
}


def _normalize_filters(intent: Intent) -> tuple[list[str], list[str], list[str]]:
    cc, langs, names = [], [], list(intent.names)

    for c in intent.countries:
        key = c.strip().lower()
        code = _COUNTRY_HINTS.get(key) or (c.strip().upper() if len(c.strip()) == 2 else None)
        if code and code not in cc:
            cc.append(code)

    for l in intent.languages:
        key = l.strip().lower()
        base = _LANG_HINTS.get(key, key)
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
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    f"""
                    SELECT e.station_id AS id, e.name, e.country, e.countrycode, e.language,
                           e.tags, e.ai_description, 1.0 AS similarity
                    FROM {SEMANTIC_TABLE} e
                    JOIN stations s ON s.id = e.station_id
                    WHERE s.delay_ms > 0
                      AND e.name ILIKE ANY(%s)
                    LIMIT 20
                    """,
                    ([f"%{n}%" for n in names],),
                )
                kw_rows = [dict(r) for r in cur.fetchall()]
            seen = {r["id"] for r in rows}
            for r in kw_rows:
                if r["id"] not in seen:
                    rows.insert(0, r)  # 台名命中排最前
                    seen.add(r["id"])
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
{{"id": 候选编号(整数), "reason": "推荐理由，12字以内，说清为什么适合他"}}"""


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
            max_tokens=800,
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
    timings["recall_ms"] = round((time.time() - t0) * 1000)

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
