#!/usr/bin/env python3
"""
寰宇听风 · 向量库夜间增量

为什么需要它
------------
线上每天新增约 150 台可播电台（近 30 天实测 4546 台）。一次性建的库如果不增量，
一个月就落后 4500 台——用户搜这些台的名字会搜不到。

成本可以忽略：
  - 增量走结构化描述，不调 LLM（¥0）
  - 纯向量化 96 条/秒 → 150 台约 2 秒

做什么
------
1. 新台：可播但还没进向量表的，生成结构化描述并入库
2. 变更：已在表里的结构化行（desc_tier>=2），若台名/地区/语种/标签变了就重算描述
   （LLM 描述行 desc_tier=1 不碰，那是 build_2k.py 的产物）
3. 清理（可选 --prune）：删掉已经不可播的台，保持索引干净

用法
----
  python3 embed_incremental.py --dry-run     # 只看要处理多少
  python3 embed_incremental.py               # 实际执行
  python3 embed_incremental.py --prune       # 顺带清理不可播的台
"""
import argparse
import logging
import os
import sys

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

# 复用建库脚本的描述生成，保证全量库和增量库口径完全一致
from build_full import TABLE, BASE_WHERE, SELECT_COLS, templated_desc, desc_tier_of

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("embed_incr")


def load_existing() -> dict:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(f"SELECT station_id, ai_description, desc_tier FROM {TABLE}")
            return {r[0]: (r[1] or "", r[2]) for r in cur.fetchall()}
    finally:
        conn.close()


def fetch_playable() -> list[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"""
                SELECT {SELECT_COLS} FROM stations s
                WHERE {BASE_WHERE} AND s.audio_ok IS NOT false
                ORDER BY s.id
            """)
            return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


def upsert(rows: list[dict], chunk: int = 512):
    if not rows:
        return 0
    total = 0
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]
        descs = [templated_desc(s) for s in part]
        try:
            vecs = embedding_service.embed_documents(descs)
        except Exception as e:
            logger.error(f"向量化失败，跳过 {len(part)} 台: {e}")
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
                        name = EXCLUDED.name,
                        country = EXCLUDED.country,
                        countrycode = EXCLUDED.countrycode,
                        language = EXCLUDED.language,
                        tags = EXCLUDED.tags,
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
        total += len(part)
    return total


def prune():
    """删掉已经不可播的台，避免索引里堆死台。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(f"""
                DELETE FROM {TABLE} e
                WHERE NOT EXISTS (
                    SELECT 1 FROM stations s
                    WHERE s.id = e.station_id AND {BASE_WHERE}
                )
            """)
            n = cur.rowcount
        conn.commit()
        return n
    finally:
        conn.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--prune", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    existing = load_existing()
    playable = fetch_playable()
    logger.info(f"表内 {len(existing)} 台，线上可播 {len(playable)} 台")

    new_rows, changed_rows = [], []
    for st in playable:
        if st["id"] not in existing:
            new_rows.append(st)
        else:
            desc, tier = existing[st["id"]]
            # 只维护结构化描述；LLM 描述（tier=1）归 build_2k.py 管，别覆盖
            if tier and tier >= 2 and templated_desc(st) != desc:
                changed_rows.append(st)

    if args.limit:
        new_rows = new_rows[:args.limit]
        changed_rows = changed_rows[:args.limit]

    logger.info(f"新增 {len(new_rows)} 台，元数据变更 {len(changed_rows)} 台")

    if args.dry_run:
        for st in new_rows[:5]:
            logger.info(f"  新增样例: {st.get('name')} ({st.get('countrycode')})")
        for st in changed_rows[:5]:
            logger.info(f"  变更样例: {st.get('name')} ({st.get('countrycode')})")
        sys.exit(0)

    n1 = upsert(new_rows)
    n2 = upsert(changed_rows)
    logger.info(f"写入完成：新增 {n1} 台，更新 {n2} 台")

    if args.prune:
        n3 = prune()
        logger.info(f"清理不可播 {n3} 台")
