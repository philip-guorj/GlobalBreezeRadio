#!/usr/bin/env python3
"""
向量模型横向对比：本地 ONNX Qwen3-Embedding vs 托管 BGE-M3（硅基流动）

为什么要专门做这件事：
    换 embedding 模型 = 全库向量作废重算，代价极高。
    所以在正式铺 5 万条之前，必须用同一批描述、同一批查询，
    把候选模型放在一起盲测，用数据决定，而不是凭"听说 BGE-M3 好"。

做法：
    1. 读出 prototype_station_embeddings 里已有的描述文本（与向量无关，纯文本资产）
    2. 用 BGE-M3 重新编码 → 写入 proto_bge_m3 表（1024 维，与本地模型同维，便于直接对比）
    3. 对同一组黄金查询，分别用两个模型检索，输出并排结果 + 命中统计

用法：
    BR_EMBED_PROVIDER=siliconflow python3 compare_embedding_models.py            # 建库并对比
    BR_EMBED_PROVIDER=siliconflow python3 compare_embedding_models.py --eval-only # 只跑对比
"""
import os
import sys
import time
import logging
from concurrent.futures import ThreadPoolExecutor

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("compare")

try:
    from dotenv import load_dotenv

    for _p in ("/home/ubuntu/.env", ".env"):
        try:
            load_dotenv(_p, override=False)
        except Exception:
            pass
except Exception:
    pass

import psycopg2
import psycopg2.extras

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from embedding_service import embed_documents, embed_query, get_meta, available

BGE_TABLE = "proto_bge_m3"
LOCAL_TABLE = "prototype_station_embeddings"

GOLDEN = [
    ("助眠 / 场景", "半夜一个人听不吵、能睡着的台", ["sleep", "ambient", "助眠", "安静", "relax", "chill"]),
    ("通勤 / 路况", "早上开车听实时路况和轻松早间资讯", ["traffic", "路况", "交通", "news", "通勤"]),
    ("跨语言 / 英音", "想听正宗英音的英国深度谈话和广播剧", ["brit", "talk", "drama", "uk", "united kingdom", "english"]),
    ("专注 / 办公", "写代码时不吵人的无歌词纯音乐背景音", ["instrumental", "focus", "ambient", "classical", "纯音乐", "no lyrics"]),
    ("运动 / 健身", "节奏感很强、跑步健身听的快歌", ["fitness", "dance", "electronic", "workout", "energy", "跑步"]),
    ("传统曲艺", "想听听相声评书或者地方戏曲广播", ["相声", "评书", "戏曲", "cross talk", "story", "曲艺"]),
    ("跨语言 / 爵士", "适合下雨天喝咖啡发呆的慢节奏爵士乐", ["jazz", "smooth", "lounge", "爵士"]),
    ("双语 / 新闻", "权威客观的全球突发新闻广播", ["news", "world", "global", "新闻", "资讯"]),
]


def get_db():
    return psycopg2.connect(
        host=os.getenv("BR_DB_HOST", "127.0.0.1"),
        port=int(os.getenv("BR_DB_PORT", "5432")),
        dbname=os.getenv("BR_DB_NAME", "radiobreeze"),
        user=os.getenv("BR_DB_USER", "br_admin"),
        password=os.getenv("BR_DB_PASSWORD", "Br@dio2026!"),
    )


def vec_literal(vec) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in vec) + "]"


def build_bge_table(batch_size: int = 32):
    """用托管 BGE-M3 重新编码全部描述，写入独立表"""
    conn = get_db()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(f"""
            SELECT station_id, name, country, countrycode, language, tags, ai_description
            FROM {LOCAL_TABLE} ORDER BY station_id
        """)
        rows = cur.fetchall()
    conn.close()
    logger.info(f"待重新编码描述 {len(rows)} 条")

    conn = get_db()
    with conn.cursor() as cur:
        cur.execute(f"""
            CREATE TABLE IF NOT EXISTS {BGE_TABLE} (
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
            CREATE INDEX IF NOT EXISTS idx_bge_m3_embedding
            ON {BGE_TABLE} USING hnsw (embedding vector_cosine_ops);
        """)
        cur.execute(f"SELECT count(*) FROM {BGE_TABLE};")
        already = cur.fetchone()[0]
        conn.commit()
    conn.close()
    logger.info(f"{BGE_TABLE} 已有 {already} 条")

    done = 0
    for i in range(0, len(rows), batch_size):
        chunk = rows[i : i + batch_size]
        descs = [r["ai_description"] or r["name"] or "" for r in chunk]
        t0 = time.time()
        vecs = embed_documents(descs)
        dt = (time.time() - t0) * 1000

        conn = get_db()
        with conn.cursor() as cur:
            for r, v in zip(chunk, vecs):
                cur.execute(f"""
                    INSERT INTO {BGE_TABLE}
                        (station_id, name, country, countrycode, language, tags, ai_description, embedding)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s::vector)
                    ON CONFLICT (station_id) DO UPDATE SET
                        ai_description = EXCLUDED.ai_description,
                        embedding = EXCLUDED.embedding
                """, (r["station_id"], r["name"], r["country"], r["countrycode"],
                      r["language"], r["tags"], r["ai_description"], vec_literal(v)))
            conn.commit()
        conn.close()
        done += len(chunk)
        logger.info(f"进度 {done}/{len(rows)}（本批 {dt:.0f}ms，{dt/len(chunk):.0f}ms/条）")


def search(table: str, vec, limit: int = 3):
    conn = get_db()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(f"""
                SELECT name, country, tags, ai_description,
                       1 - (embedding <=> %s::vector) AS sim
                FROM {table}
                ORDER BY embedding <=> %s::vector
                LIMIT %s
            """, (vec_literal(vec), vec_literal(vec), limit))
            return cur.fetchall()
    finally:
        conn.close()


def hit(rows, expect) -> bool:
    for r in rows:
        blob = f"{r.get('name','')} {r.get('country','')} {r.get('tags','')} {r.get('ai_description','')}".lower()
        if any(k.lower() in blob for k in expect):
            return True
    return False


def evaluate():
    model, dim = get_meta()
    print("\n" + "=" * 96)
    print(f"  向量模型对比：本地 Qwen3-Embedding(1024)  vs  托管 {model}({dim})")
    print("=" * 96)

    LOCAL_MODEL = "Qwen/Qwen3-Embedding-0.6B-Q"
    stats = {"local": 0, "bge": 0}
    lat = {"local": [], "bge": []}

    for idx, (cat, query, expect) in enumerate(GOLDEN, 1):
        print(f"\n【{idx}/{len(GOLDEN)}】{cat}｜\"{query}\"")

        # 本地模型：本地后端算查询向量，与已存的本地向量同空间
        t0 = time.time()
        qv_local = embed_query(query, provider="local", model=LOCAL_MODEL, dim=1024)
        lat["local"].append((time.time() - t0) * 1000)
        local_rows = search(LOCAL_TABLE, qv_local)

        # 托管 BGE-M3
        t0 = time.time()
        qv_bge = embed_query(query, provider="siliconflow", model="BAAI/bge-m3", dim=1024)
        lat["bge"].append((time.time() - t0) * 1000)
        bge_rows = search(BGE_TABLE, qv_bge)

        lh, bh = hit(local_rows, expect), hit(bge_rows, expect)
        stats["local"] += lh
        stats["bge"] += bh

        print(f"  {'本地 Qwen3':<10} {'✅' if lh else '❌'}")
        for r in local_rows:
            print(f"     [{r['sim']:.3f}] {r['name']} ({r['country'] or '?'})")
        print(f"  {'BGE-M3':<10} {'✅' if bh else '❌'}")
        for r in bge_rows:
            print(f"     [{r['sim']:.3f}] {r['name']} ({r['country'] or '?'})")

    n = len(GOLDEN)
    print("\n" + "=" * 96)
    print(f"{'模型':<26}{'命中率':<16}{'平均查询耗时'}")
    print("-" * 96)
    print(f"{'本地 Qwen3-Embedding-0.6B':<24}"
          f"{stats['local']}/{n} ({stats['local'] / n * 100:.0f}%)"
          f"{sum(lat['local']) / n:>16.0f} ms")
    print(f"{model:<24}"
          f"{stats['bge']}/{n} ({stats['bge'] / n * 100:.0f}%)"
          f"{sum(lat['bge']) / n:>16.0f} ms")
    print("=" * 96 + "\n")


if __name__ == "__main__":
    if not available("siliconflow"):
        print("❌ 硅基流动 embedding 不可用，请检查 BR_SILICONFLOW_API_KEY")
        sys.exit(1)
    if "--eval-only" not in sys.argv:
        build_bge_table()
    evaluate()
