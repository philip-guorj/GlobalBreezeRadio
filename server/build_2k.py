#!/usr/bin/env python3
"""
寰宇听风 · 2000 台小批量建库 + 跨行业/跨语种召回验证

与 prototype_vector_search.py 的区别：
  1. 选台按「收听靠前」而不是固定配比 —— 取 clickcount 排行前 N，
     再补足中文配额（纯 Top-N 中文占比会从 23% 掉到 2.5%，相声/评书类场景会失守）
  2. 向量走 embedding_service（硅基流动 BGE-M3，免费），不加载本地 ONNX 模型
     —— 本地模型常驻要 1.9GB，这台 3.7G 的机器扛不住
  3. 写入独立表 proto_bge_m3_2k，与现有 507 台库隔离，可对照 / 可回滚
  4. 描述生成走 ai_service 容灾链（agnes→glm→siliconflow）

用法：
  python3 build_2k.py --dry-run          # 只看选台结果
  python3 build_2k.py                    # 建库（默认 2000 台 + 中文补足）
  python3 build_2k.py --total 500        # 小规模试跑
  python3 build_2k.py --eval-only        # 只跑召回评测
"""
import argparse
import json
import logging
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.path.insert(0, "/home/ubuntu")
try:
    from dotenv import load_dotenv
    load_dotenv("/home/ubuntu/.env")
except Exception:
    pass

import psycopg2
import psycopg2.extras

from db_config import get_conn
import embedding_service

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("build2k")

TABLE = os.getenv("BR_BUILD_TABLE", "proto_bge_m3_2k")

# 中文补足的判定：与原型脚本保持一致
# ⚠️ 不能直接内联进 f-string 的 SQL 里 —— 里面的 '%chinese%' 会被 psycopg2 当成占位符，
#    导致 "tuple index out of range"。这里用参数化写法，避开 % 转义问题。
CN_WHERE = (
    "(countrycode = 'CN' OR language ILIKE %s OR language ILIKE %s OR language ILIKE %s)"
)
CN_PARAMS = ["%chinese%", "%mandarin%", "%cantonese%"]

DESC_PROMPT = """为以下网络电台生成一段用于语义搜索的结构化中英双语场景描述，字数在 80~120 字。
要求必须覆盖五类信息：地区、语言、流派类型、时段特色、收听场景与情绪氛围。
电台信息：
名称: {name}
国家: {country} ({countrycode})
语言: {language}
标签: {tags}

输出要求：
1. 一段通顺自然的文字，中英双语词汇融合，方便跨语言语义检索。
2. 重点突出收听场景（如：开车通勤、熬夜助眠、工作背景音、学习专注、运动健身）。
3. 纯正文输出，禁止输出思考过程、不要标题、不要引号、不要 markdown 标记。"""


# ------------------------------------------------------------------ 建表
def init_table():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("CREATE EXTENSION IF NOT EXISTS vector;")
            cur.execute(f"""
                CREATE TABLE IF NOT EXISTS {TABLE} (
                    station_id integer PRIMARY KEY REFERENCES stations(id) ON DELETE CASCADE,
                    name varchar(500),
                    country varchar(200),
                    countrycode varchar(10),
                    language varchar(200),
                    tags text,
                    ai_description text,
                    embedding vector(1024),
                    created_at timestamp DEFAULT now()
                );
            """)
            cur.execute(f"""
                CREATE INDEX IF NOT EXISTS idx_{TABLE}_embedding
                ON {TABLE} USING hnsw (embedding vector_cosine_ops);
            """)
        conn.commit()
    finally:
        conn.close()
    logger.info(f"表 {TABLE} 就绪")


# ------------------------------------------------------------------ 选台
def select_stations(total: int = 2000, cn_quota: int = 200) -> list[dict]:
    """收听靠前 Top-N + 补足中文配额。

    为什么不是纯 Top-N：
        线上 clickcount 分布很平（最高 3843，Top-2000 门槛只有 26），
        纯按排行取中文台只占 2.5%，而「相声评书」「地方戏曲」是最典型的中文场景，
        一旦中文台太少，这类查询会直接搜不到。
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"""
                SELECT id, name, country, countrycode, language, tags, clickcount
                FROM stations
                WHERE delay_ms > 0 AND lastcheckok = true
                ORDER BY clickcount DESC NULLS LAST, id
                LIMIT %s
            """, (total,))
            picked = [dict(r) for r in cur.fetchall()]
            picked_ids = {s["id"] for s in picked}

            cn_in_picked = sum(
                1 for s in picked
                if (s.get("countrycode") == "CN")
                or "chinese" in (s.get("language") or "").lower()
                or "mandarin" in (s.get("language") or "").lower()
                or "cantonese" in (s.get("language") or "").lower()
            )
            need = max(0, cn_quota - cn_in_picked)
            logger.info(f"Top-{total} 中中文台 {cn_in_picked} 个，需补 {need} 个")

            if need:
                # 占位符按 SQL 出现顺序：CN 的 3 个 LIKE → id = ANY(%s) → LIMIT %s
                cur.execute(f"""
                    SELECT id, name, country, countrycode, language, tags, clickcount
                    FROM stations
                    WHERE delay_ms > 0 AND lastcheckok = true
                      AND {CN_WHERE}
                      AND NOT (id = ANY(%s))
                    ORDER BY clickcount DESC NULLS LAST, id
                    LIMIT %s
                """, (*CN_PARAMS, list(picked_ids), need))
                extra = [dict(r) for r in cur.fetchall()]
                picked.extend(extra)
                logger.info(f"补入中文台 {len(extra)} 个")
    finally:
        conn.close()

    logger.info(f"最终选台 {len(picked)} 个")
    return picked


# ------------------------------------------------------------------ 描述生成
def is_weak(desc: str) -> bool:
    if not desc:
        return True
    d = desc.strip()
    if len(d) < 40:
        return True
    if "适合日常收听" in d and "主要风格" in d:
        return True
    return False


def gen_desc(st: dict, provider: str = "") -> str:
    """单个电台生成描述。失败返回模板兜底（会被 is_weak 识别，可 --force-weak 重跑）。

    provider 固定时（建库推荐 SiliconFlow 14B）：
        实测单条 1.96s，而 agnes 3.25s、GLM 4~27s。
        不固定的话会先试 agnes，并发一上来就 429 限流，每台白白浪费 0.5s 重试。
    """
    try:
        from ai_service import ai_service
        prompt = DESC_PROMPT.format(
            name=st.get("name"), country=st.get("country"),
            countrycode=st.get("countrycode"), language=st.get("language"),
            tags=st.get("tags"),
        )
        content, pname = ai_service.chat(
            [{"role": "user", "content": prompt}],
            temperature=0.3, max_tokens=500, provider=provider,
            scene="describe", timeout=25,
        )
        if content:
            c = content.strip().strip('"').strip("“”")
            if not is_weak(c):
                return c
    except Exception as e:
        logger.debug(f"[{st.get('name')}] 生成失败: {e}")

    return f"{st.get('name')}，位于 {st.get('country')} 的 {st.get('language')} 广播。主要风格：{st.get('tags')}。适合日常收听。"


# ------------------------------------------------------------------ 建库主流程
def build(stations: list[dict], workers: int = 6, force_weak: bool = False, batch: int = 20, provider: str = ""):
    conn = get_conn()
    with conn.cursor() as cur:
        cur.execute(f"SELECT station_id, ai_description FROM {TABLE};")
        rows = cur.fetchall()
    conn.close()

    existing = {r[0] for r in rows}
    weak = {r[0] for r in rows if is_weak(r[1])}
    if force_weak:
        pending = [s for s in stations if s["id"] not in existing or s["id"] in weak]
    else:
        pending = [s for s in stations if s["id"] not in existing]

    logger.info(f"已入库 {len(existing)} 个（弱描述 {len(weak)}），待处理 {len(pending)} 个")
    if not pending:
        logger.info("全部就绪，无需处理")
        return

    t_all = time.time()
    done = 0
    for i in range(0, len(pending), batch):
        chunk = pending[i:i + batch]

        descs = []
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(gen_desc, s, provider): s for s in chunk}
            for fut in as_completed(futs):
                st = futs[fut]
                try:
                    descs.append((st, fut.result()))
                except Exception as e:
                    logger.warning(f"[{st.get('name')}] 异常: {e}")
                    descs.append((st, gen_desc(st, provider)))

        # 向量化（BGE-M3 单次最多 32 条，embedding_service 内部已分批）
        texts = [d for _, d in descs]
        try:
            vecs = embedding_service.embed_documents(texts)
        except Exception as e:
            logger.error(f"向量化失败，跳过本批: {e}")
            continue

        conn = get_conn()
        try:
            with conn.cursor() as cur:
                for (st, desc), vec in zip(descs, vecs):
                    lit = "[" + ",".join(f"{x:.6f}" for x in vec) + "]"
                    cur.execute(f"""
                        INSERT INTO {TABLE}
                            (station_id, name, country, countrycode, language, tags, ai_description, embedding)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s::vector)
                        ON CONFLICT (station_id) DO UPDATE SET
                            ai_description = EXCLUDED.ai_description,
                            embedding = EXCLUDED.embedding
                    """, (st["id"], st["name"], st.get("country"), st.get("countrycode"),
                          st.get("language"), st.get("tags"), desc, lit))
            conn.commit()
        finally:
            conn.close()

        done += len(chunk)
        rate = done / max(1, time.time() - t_all)
        eta = (len(pending) - done) / rate if rate else 0
        logger.info(f"进度 {done}/{len(pending)}  平均 {rate:.2f} 台/秒  预计剩余 {eta/60:.1f} 分钟")

    logger.info(f"建库完成，总耗时 {(time.time()-t_all)/60:.1f} 分钟")


# ------------------------------------------------------------------ 评测
CASES = [
    # (分类, 查询, 期望命中关键词, 期望国家/语言约束)
    ("助眠/场景", "半夜一个人听不吵、能睡着的台", ["sleep", "ambient", "chill", "relax", "piano", "睡眠", "助眠"], None),
    ("通勤/路况", "早上开车听实时路况和轻松早间资讯", ["traffic", "交通", "路况", "news", "morning"], None),
    ("跨语种/英音", "想听正宗英音的英国深度谈话和广播剧", ["bbc", "talk", "drama", "lbc", "radio 4"], "GB"),
    ("专注/办公", "写代码时不吵人的无歌词纯音乐背景音", ["instrumental", "lofi", "focus", "ambient", "纯音乐", "piano"], None),
    ("运动/健身", "节奏感很强、跑步健身听的快歌", ["dance", "edm", "electronic", "workout", "pop", "hits"], None),
    ("传统曲艺", "想听听相声评书或者地方戏曲广播", ["相声", "评书", "戏曲", "曲艺", "故事"], None),
    ("跨语种/爵士", "适合下雨天喝咖啡发呆的慢节奏爵士乐", ["jazz", "smooth", "lounge", "chill"], None),
    ("国际新闻", "权威客观的全球突发新闻广播", ["news", "world", "国际", "新闻", "bbc", "npr"], None),
    # 跨语种专项：用中文问非中文台
    ("跨语种/日语", "想听日本本土的音乐和谈话节目", ["japan", "j-pop", "日本語", "japanese", "tokyo"], "JP"),
    ("跨语种/西语", "想练西班牙语听力，要地道西语广播", ["spanish", "español", "espanol", "latino", "mexico"], None),
    ("跨语种/法语", "法国本地的文化和音乐电台", ["french", "français", "francais", "france", "classique"], "FR"),
    ("跨语种/德语", "德国的古典音乐和严肃新闻", ["german", "deutsch", "klassik", "deutschland", "news"], "DE"),
    ("跨语种/印度", "印度的宝莱坞歌曲和当地新闻", ["hindi", "bollywood", "india", "indian"], "IN"),
    # 跨行业专项：不是音乐台的垂类
    ("行业/宗教", "想听诵经和宗教布道", ["religious", "gospel", "catholic", "christian", "bible", "宗教"], None),
    ("行业/儿童", "给小朋友听的童话故事电台", ["kids", "children", "family", "child"], None),
    ("行业/体育", "想听足球解说和体育新闻", ["sport", "football", "soccer", "体育", "espn"], None),
    ("行业/财经", "股票行情和商业财经分析", ["business", "finance", "stock", "market", "财经", "经济"], None),
    # 台名精确检索
    ("台名", "想听BBC", ["bbc"], None),
    ("台名", "NHK", ["nhk"], None),
    # 兜底：不该检索
    ("非找台", "红烧肉怎么做才好吃", None, None),
    # ---- 2026-10 修 bug 后补的边界用例（每条都对应一个真实缺陷）----
    # 国家词把正确答案滤掉：意大利本土没有歌剧台，正确答案在国外
    ("跨语种/歌剧", "想听意大利歌剧", ["opera", "歌剧", "classical"], None),
    # 意图层把垂类当闲聊误杀："股票行情"本身就是电台内容
    ("行业/财经2", "看看今天股市怎么样", ["business", "finance", "stock", "market", "财经", "经济"], None),
    # 未被首批收录的国家：映射缺失曾导致硬条件过滤成 0 条
    ("跨语种/巴西", "巴西的桑巴音乐", ["samba", "pagode", "brasil", "brazil", "mpb"], "BR"),
    # 台名命中必须走 stations 全表 + 不依赖向量分数（NHK 实测 0.396 < 阈值）
    ("台名/组合", "CNN", ["cnn"], None),
]


def evaluate(topk: int = 10) -> dict:
    """跑召回评测。用 semantic_search 的真实流水线（意图→召回→精排）。"""
    import semantic_search

    semantic_search.SEMANTIC_TABLE = TABLE  # 指向新表

    results = []
    ok_cnt = 0
    for cat, q, expects, cc in CASES:
        t0 = time.time()
        try:
            r = semantic_search.search(q, limit=topk, use_rerank=True)
        except Exception as e:
            logger.error(f"[{q}] 检索异常: {e}")
            results.append({"cat": cat, "q": q, "hit": None, "err": str(e)})
            continue
        dt = (time.time() - t0) * 1000

        data = r.get("data") or []
        source = r.get("source")

        if expects is None:
            # 非找台：期望被意图层拦截
            hit = (source == "not_radio_search")
        else:
            if cc:
                data_cc = [d for d in data if (d.get("countrycode") or "").upper() == cc]
                scope = data_cc or data
            else:
                scope = data
            hit = any(
                any(k.lower() in f"{d.get('name','')} {d.get('tags','')} {d.get('ai_description','')}".lower()
                    for k in expects)
                for d in scope[:3]
            )

        if hit:
            ok_cnt += 1
        results.append({
            "cat": cat, "q": q, "hit": hit, "ms": round(dt),
            "source": source,
            "top3": [(d.get("name"), d.get("countrycode"), round(float(d.get("similarity") or 0), 3)) for d in data[:3]],
        })

    scored = [r for r in results if r.get("hit") is not None]
    logger.info(f"命中率 {ok_cnt}/{len(scored)}")
    return {"ok": ok_cnt, "total": len(scored), "results": results}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--total", type=int, default=2000, help="Top-N 收听排行")
    ap.add_argument("--cn-quota", type=int, default=200, help="中文台最低配额")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--provider", default="default",
                    help="固定 provider（如 siliconflow）。default=走容灾链，建库不推荐")
    ap.add_argument("--force-weak", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--eval-only", action="store_true")
    ap.add_argument("--report", default="/home/ubuntu/_2k_report.json")
    args = ap.parse_args()

    if args.dry_run:
        sel = select_stations(args.total, args.cn_quota)
        from collections import Counter
        ccs = Counter((s.get("countrycode") or "?") for s in sel)
        langs = Counter(((s.get("language") or "?").split(",")[0].strip().title()) for s in sel)
        print(f"\n共 {len(sel)} 台")
        print("国家:", dict(ccs.most_common(15)))
        print("语言:", dict(langs.most_common(15)))
        sys.exit(0)

    init_table()
    if not args.eval_only:
        sel = select_stations(args.total, args.cn_quota)
        build(sel, workers=args.workers, force_weak=args.force_weak, provider=args.provider)

    rep = evaluate()
    def _default(o):
        # 台名命中走 stations 全表，clickcount 等字段是 Decimal，直接 dump 会抛 TypeError
        from decimal import Decimal
        if isinstance(o, Decimal):
            return float(o)
        return str(o)

    with open(args.report, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=2, default=_default)
    print(f"\n报告已写入 {args.report}")
