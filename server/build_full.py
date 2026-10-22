#!/usr/bin/env python3
"""
寰宇听风 · 全量向量库（分层：头部 LLM 描述 + 尾部结构化描述）

为什么要分层
------------
实测数据：
  - LLM 写描述：1.37 台/秒 → 4.2 万台要 8.1 小时、约 ¥5~15
  - BGE-M3 向量化：86 条/秒 → 4.2 万台只要 7.8 分钟、免费

瓶颈在「写描述」，不在「向量化」。而头部电台（Top-2000）已经有一份质量不错的
LLM 描述，且是"半夜听不吵能睡着"这类场景/情绪查询的主力；尾部电台的查询需求
主要是"洪都拉斯的流行音乐""斯瓦希里语新闻"这种靠台名/地区/语种/标签就能命中的。

所以：
  - 头部：直接复用 proto_bge_m3_2k 里已有的 LLM 描述和向量，不重新生成
  - 尾部：用「台名 + 地区 + 语言 + 标签」拼结构化文本，零成本

这样做还有个自洽的好处：场景类查询本来就该命中头部的 LLM 描述，
尾部结构化描述里没有场景词，不会来抢；长尾查询才靠尾部补上。

desc_tier 标记（回归时可只查某一层）：
  1 = LLM 描述（头部）
  2 = 结构化 + 有标签
  3 = 结构化 + 无标签（只能靠台名/地区）

用法：
  python3 build_full.py --dry-run              # 只看规模与分布
  python3 build_full.py --limit 200 --skip-index  # 冒烟测试
  python3 build_full.py                        # 全量建库（约 15 分钟）
"""
import argparse
import logging
import os
import re
import sys
import time

sys.path.insert(0, "/home/ubuntu")
try:
    from dotenv import load_dotenv
    load_dotenv("/home/ubuntu/.env")
except Exception:
    pass

import psycopg2.extras
from psycopg2.extras import execute_values

from db_config import get_conn
import embedding_service

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("build_full")

TABLE = os.getenv("BR_FULL_TABLE", "proto_bge_m3_full")
HEAD_TABLE = os.getenv("BR_HEAD_TABLE", "proto_bge_m3_2k")

# 国家代码 → 中文国名（复用 semantic_search 的映射，保证与检索侧口径一致）
try:
    from semantic_search import _COUNTRY_HINTS as _HINTS, _LANG_HINTS as _LANG

    COUNTRY_ZH = {}
    for _k, _v in _HINTS.items():
        if not _k.isascii():
            COUNTRY_ZH.setdefault(_v, _k)

    # 语种中文名：中文查询说的是"英语"，不是"english"。
    # 描述里带上中文语种名，中文查询才能直接命中。
    LANG_ZH = {}
    for _k, _v in _LANG.items():
        if not _k.isascii():
            LANG_ZH.setdefault(_v, _k)
except Exception:  # 映射表拿不到也不能影响建库
    COUNTRY_ZH = {}
    LANG_ZH = {}

BASE_WHERE = "s.delay_ms > 0 AND s.lastcheckok = true"

SELECT_COLS = (
    "s.id, s.name, s.country, s.countrycode, s.language, s.state, "
    "s.tags, s.tags_enriched, s.clickcount"
)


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
                    desc_tier smallint DEFAULT 2,
                    created_at timestamp DEFAULT now()
                );
            """)
            # 已有表可能是早期版本，补列（幂等）
            cur.execute(f"""
                ALTER TABLE {TABLE} ADD COLUMN IF NOT EXISTS desc_tier smallint DEFAULT 2;
            """)
        conn.commit()
    finally:
        conn.close()
    logger.info(f"表 {TABLE} 就绪")


def create_index():
    conn = get_conn()
    try:
        conn.autocommit = True
        with conn.cursor() as cur:
            # HNSW 建索引吃内存，这台机器只有 3.7G，压到 256MB 避免把 swap 打爆
            cur.execute("SET maintenance_work_mem = '256MB';")
            cur.execute("SET max_parallel_maintenance_workers = 0;")
            t0 = time.time()
            cur.execute(f"""
                CREATE INDEX IF NOT EXISTS idx_{TABLE}_embedding
                ON {TABLE} USING hnsw (embedding vector_cosine_ops);
            """)
            logger.info(f"HNSW 索引就绪，耗时 {(time.time()-t0)/60:.1f} 分钟")
    finally:
        conn.close()


# ------------------------------------------------------------------ 描述
def templated_desc(st: dict) -> str:
    """尾部电台的结构化描述：中文片段（接中文查询）+ 英文片段（接跨语种）。"""
    name = (st.get("name") or "").strip()
    country = (st.get("country") or "").strip()
    cc = (st.get("countrycode") or "").strip().upper()
    zh = COUNTRY_ZH.get(cc, "")
    lang = (st.get("language") or "").strip()
    state = (st.get("state") or "").strip()
    tags = (st.get("tags_enriched") or st.get("tags") or "").strip()
    tags = re.sub(r"\s+", " ", tags)[:220].strip(" ,，")

    # 中文片段用中文国名/语种名，英文片段保留原文（BGE-M3 靠它做跨语种匹配）
    loc_zh = " ".join(x for x in (zh, state) if x) or (country or cc)
    loc_en = ", ".join(x for x in (state, country) if x) or cc
    lang_zh = LANG_ZH.get(lang.lower(), lang)
    lang_en = lang.title() if lang.isascii() else lang

    zh_part = f"{name}，{loc_zh}的{lang_zh}电台" if lang else f"{name}，{loc_zh}的电台"
    if tags:
        zh_part += f"，类型与标签：{tags}"

    en_part = f"{name} is a radio station from {loc_en}"
    if lang_en:
        en_part += f", broadcasting in {lang_en}"
    if tags:
        en_part += f". Genres and tags: {tags}"

    return f"{zh_part}。{en_part}。"


def desc_tier_of(st: dict) -> int:
    tags = (st.get("tags_enriched") or st.get("tags") or "").strip()
    return 2 if tags else 3


# ------------------------------------------------------------------ 建库
def copy_head():
    """把头部已有 LLM 描述和向量原样搬过来，避免重复生成（省 24 分钟）。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"""
                SELECT e.station_id AS id, e.name, e.country, e.countrycode,
                       e.language, e.tags, e.ai_description, e.embedding::text AS emb
                FROM {HEAD_TABLE} e
                JOIN stations s ON s.id = e.station_id
                WHERE {BASE_WHERE}
            """)
            rows = cur.fetchall()

        if not rows:
            logger.info("头部表为空，跳过复用")
            return set()

        with conn.cursor() as cur:
            execute_values(
                cur,
                f"""
                INSERT INTO {TABLE}
                    (station_id, name, country, countrycode, language, tags,
                     ai_description, embedding, desc_tier)
                VALUES %s
                ON CONFLICT (station_id) DO UPDATE SET
                    ai_description = EXCLUDED.ai_description,
                    embedding = EXCLUDED.embedding,
                    desc_tier = EXCLUDED.desc_tier
                """,
                [
                    (r["id"], r["name"], r["country"], r["countrycode"], r["language"],
                     r["tags"], r["ai_description"], r["emb"], 1)
                    for r in rows
                ],
                template="(%s,%s,%s,%s,%s,%s,%s,%s::vector,%s)",
                page_size=200,
            )
        conn.commit()
        logger.info(f"复用头部 LLM 描述 {len(rows)} 条")
        return {r["id"] for r in rows}
    finally:
        conn.close()


def select_tail(head_ids: set, include_audio_bad: bool = False, limit: int = 0) -> list[dict]:
    where = [BASE_WHERE]
    if not include_audio_bad:
        where.append("s.audio_ok IS NOT false")
    sql = f"""
        SELECT {SELECT_COLS}
        FROM stations s
        WHERE {' AND '.join(where)}
        ORDER BY s.clickcount DESC NULLS LAST, s.id
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql)
            rows = [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()

    # 断点续跑：已经在表里且是结构化描述（tier>=2）的跳过，中断后重跑不会重做
    conn2 = get_conn()
    try:
        with conn2.cursor() as cur:
            cur.execute(f"SELECT station_id FROM {TABLE} WHERE desc_tier >= 2")
            done_ids = {r[0] for r in cur.fetchall()}
    except Exception:
        done_ids = set()
    finally:
        conn2.close()

    tail = [r for r in rows if r["id"] not in head_ids and r["id"] not in done_ids]
    if limit:
        tail = tail[:limit]
    if done_ids:
        logger.info(f"续跑：{len(done_ids)} 台已入库，跳过")
    return tail


def build_tail(tail: list[dict], chunk: int = 512):
    if not tail:
        logger.info("没有需要处理的尾部电台")
        return

    t_all = time.time()
    done = 0
    for i in range(0, len(tail), chunk):
        part = tail[i:i + chunk]
        descs = [templated_desc(s) for s in part]
        try:
            vecs = embedding_service.embed_documents(descs)
        except Exception as e:
            logger.error(f"向量化失败，跳过本批（{i}~{i+len(part)}）: {e}")
            continue

        conn = get_conn()
        try:
            with conn.cursor() as cur:
                execute_values(
                    cur,
                    f"""
                    INSERT INTO {TABLE}
                        (station_id, name, country, countrycode, language, tags,
                         ai_description, embedding, desc_tier)
                    VALUES %s
                    ON CONFLICT (station_id) DO UPDATE SET
                        ai_description = EXCLUDED.ai_description,
                        embedding = EXCLUDED.embedding,
                        desc_tier = EXCLUDED.desc_tier
                    """,
                    [
                        (s["id"], s.get("name"), s.get("country"), s.get("countrycode"),
                         s.get("language"), s.get("tags"), d,
                         "[" + ",".join(f"{x:.6f}" for x in v) + "]",
                         desc_tier_of(s))
                        for s, d, v in zip(part, descs, vecs)
                    ],
                    template="(%s,%s,%s,%s,%s,%s,%s,%s::vector,%s)",
                    page_size=200,
                )
            conn.commit()
        finally:
            conn.close()

        done += len(part)
        rate = done / max(1e-6, time.time() - t_all)
        eta = (len(tail) - done) / rate if rate else 0
        logger.info(
            f"进度 {done}/{len(tail)}  {rate:.1f} 条/秒  剩余 {eta/60:.1f} 分钟"
        )

    logger.info(f"尾部建库完成，耗时 {(time.time()-t_all)/60:.1f} 分钟")


def stats():
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"SELECT desc_tier, count(*) n FROM {TABLE} GROUP BY 1 ORDER BY 1")
            tiers = {r["desc_tier"]: r["n"] for r in cur.fetchall()}
            cur.execute(f"SELECT count(*) n FROM {TABLE}")
            total = cur.fetchone()["n"]
            cur.execute(f"""
                SELECT count(DISTINCT lower(trim(language))) langs,
                       count(DISTINCT countrycode) ccs
                FROM {TABLE} WHERE coalesce(trim(language),'') <> ''
            """)
            cov = cur.fetchone()
            cur.execute(f"SELECT pg_size_pretty(pg_total_relation_size('{TABLE}')) sz")
            size = cur.fetchone()["sz"]
        print(f"\n总台数 {total}  |  分层 {tiers}  |  语种 {cov['langs']} 国家 {cov['ccs']}  |  表大小 {size}")
    finally:
        conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--table", default=TABLE)
    ap.add_argument("--limit", type=int, default=0, help="只处理前 N 个尾部电台（冒烟测试）")
    ap.add_argument("--chunk", type=int, default=512)
    ap.add_argument("--skip-index", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--include-audio-bad", action="store_true")
    args = ap.parse_args()
    TABLE = args.table

    conn = get_conn()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"SELECT count(*) n FROM {HEAD_TABLE} e JOIN stations s ON s.id=e.station_id WHERE {BASE_WHERE}")
        head_n = cur.fetchone()["n"]
        cur.execute(f"SELECT count(*) n FROM stations s WHERE {BASE_WHERE}")
        playable = cur.fetchone()["n"]
        cur.execute(f"SELECT count(*) n FROM stations s WHERE {BASE_WHERE} AND s.audio_ok IS NOT false")
        usable = cur.fetchone()["n"]
    conn.close()

    logger.info(f"可播 {playable} 台，其中 audio_ok 正常 {usable} 台，头部可复用 {head_n} 台")

    if args.dry_run:
        logger.info(f"预计处理尾部 {usable - head_n} 台，耗时约 {(usable-head_n)/86/60:.1f} 分钟（纯向量化）")
        sys.exit(0)

    init_table()
    t0 = time.time()
    head_ids = copy_head()
    tail = select_tail(head_ids, include_audio_bad=args.include_audio_bad, limit=args.limit)
    logger.info(f"待处理尾部 {len(tail)} 台")
    build_tail(tail, chunk=args.chunk)

    if not args.skip_index:
        create_index()

    stats()
    logger.info(f"全流程耗时 {(time.time()-t0)/60:.1f} 分钟")
