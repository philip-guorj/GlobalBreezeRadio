#!/usr/bin/env python3
"""
寰宇听风 · 大白话语音搜索第一步原型验证与评测工具
1. 创建 prototype_station_embeddings 实验表 (pgvector 1024维)
2. 选取 500 个高可用、高代表性电台 (中文200 + 国际150 + 风格场景150)
3. 调用大模型批量生成中英五维描述并向量化入库
4. 运行黄金测试集，自动生成【传统搜索 vs 向量搜索】效果对比报告
"""
import os
import sys
import time
import json
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed

# 设置 HF 镜像加速
os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("prototype")

# 引入项目环境
try:
    from dotenv import load_dotenv
    load_dotenv("/home/ubuntu/.env")
    load_dotenv(".env")
except Exception:
    pass

import psycopg2
import psycopg2.extras
from fastembed import TextEmbedding

# 数据库连接
def get_db():
    return psycopg2.connect(
        host=os.getenv("BR_DB_HOST", "127.0.0.1"),
        port=int(os.getenv("BR_DB_PORT", "5432")),
        dbname=os.getenv("BR_DB_NAME", "radiobreeze"),
        user=os.getenv("BR_DB_USER", "br_admin"),
        password=os.getenv("BR_DB_PASSWORD", "Br@dio2026!"),
    )

# 初始化向量模型 (1024维，多语言)
_embed_model = None
def get_embed_model():
    global _embed_model
    if _embed_model is None:
        logger.info("正在加载 1024 维多语言向量模型 (Qwen/Qwen3-Embedding-0.6B-Q)...")
        _embed_model = TextEmbedding(model_name="Qwen/Qwen3-Embedding-0.6B-Q")
        logger.info("向量模型就绪")
    return _embed_model

def init_table():
    """初始化实验表结构与 HNSW 索引"""
    conn = get_db()
    with conn.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS vector;")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS prototype_station_embeddings (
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
            CREATE INDEX IF NOT EXISTS idx_proto_embedding 
            ON prototype_station_embeddings USING hnsw (embedding vector_cosine_ops);
        """)
        conn.commit()
    conn.close()
    logger.info("实验表 prototype_station_embeddings 就绪")

def select_500_stations():
    """按配比筛选 500 个高代表性、可播放的电台"""
    conn = get_db()
    stations = []
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 1. 中文核心电台 200 个 (中央台、省市台、各种音乐/交通/新闻)
        cur.execute("""
            SELECT id, name, country, countrycode, language, tags, clickcount
            FROM stations
            WHERE delay_ms > 0 AND lastcheckok = true
              AND (countrycode = 'CN' OR language ILIKE '%chinese%' OR language ILIKE '%mandarin%' OR language ILIKE '%cantonese%')
            ORDER BY clickcount DESC
            LIMIT 200;
        """)
        stations.extend(cur.fetchall())
        cn_ids = {s["id"] for s in stations}

        # 2. 国际主流电台 150 个 (BBC, NPR, Classic FM, NHK, 法广, 德广等)
        cur.execute("""
            SELECT id, name, country, countrycode, language, tags, clickcount
            FROM stations
            WHERE delay_ms > 0 AND lastcheckok = true
              AND NOT (id = ANY(%s))
              AND countrycode IN ('US', 'GB', 'CA', 'AU', 'JP', 'FR', 'DE')
            ORDER BY clickcount DESC
            LIMIT 150;
        """, (list(cn_ids),))
        intl = cur.fetchall()
        stations.extend(intl)
        known_ids = cn_ids.union({s["id"] for s in intl})

        # 3. 场景与特定风格台 150 个 (Ambient, Lofi, Chill, Jazz, Classical, Sleep, Workout)
        cur.execute("""
            SELECT id, name, country, countrycode, language, tags, clickcount
            FROM stations
            WHERE delay_ms > 0 AND lastcheckok = true
              AND NOT (id = ANY(%s))
              AND (
                tags ILIKE '%%ambient%%' OR tags ILIKE '%%chill%%' OR tags ILIKE '%%lofi%%'
                OR tags ILIKE '%%jazz%%' OR tags ILIKE '%%classical%%' OR tags ILIKE '%%sleep%%'
                OR tags ILIKE '%%workout%%' OR tags ILIKE '%%electronic%%' OR tags ILIKE '%%meditation%%'
              )
            ORDER BY clickcount DESC
            LIMIT 150;
        """, (list(known_ids),))
        stations.extend(cur.fetchall())

    conn.close()
    logger.info(f"成功筛选样本电台共 {len(stations)} 个")
    return stations

def _clean_desc(text: str) -> str:
    """清洗模型输出：去引号、去 markdown 痕迹、压缩空白"""
    t = (text or "").strip()
    t = t.replace("“", "").replace("”", "").replace('"', "").replace("「", "").replace("」", "")
    if t.startswith("```"):
        t = t.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    return t.replace("\n", " ").strip()


def is_weak_desc(text: str) -> bool:
    """判断描述是否为模板兜底 / 过短 / 被截断。
    这类描述不含场景与氛围信息，必须重跑，否则向量检索的语义质量会被拉低。
    """
    if not text:
        return True
    t = text.strip()
    if len(t) < 60:
        return True
    if "主要风格：" in t and "适合日常收听" in t:
        return True
    # 模型思考过程 / prompt 复读特征
    for marker in ("我们", "首先", "要求如下", "输出要求", "抱歉", "无法"):
        if t.startswith(marker):
            return True
    return False


def generate_one_desc(station: dict) -> str:
    try:
        from ai_service import ai_service
    except ImportError:
        sys.path.insert(0, "/home/ubuntu")
        from ai_service import ai_service

    p = ai_service.providers.get("default")

    prompt = f"""为以下网络电台生成一段用于语义搜索的结构化中英双语场景描述，字数在 80~120 字。
要求必须覆盖五类信息：地区、语言、流派类型、时段特色、收听场景与情绪氛围。
电台信息：
名称: {station.get('name')}
国家: {station.get('country')} ({station.get('countrycode')})
语言: {station.get('language')}
标签: {station.get('tags')}

输出要求：
1. 一段通顺自然的文字，中英双语词汇融合，方便跨语言语义检索。
2. 重点突出收听场景（如：开车通勤、熬夜助眠、工作背景音、学习专注、运动健身）。
3. 纯正文输出，禁止输出思考过程、不要标题、不要引号、不要 markdown 标记。"""

    # 优先走 ai_service.chat 的多 Provider 容灾链路：
    # 单一 Provider（如 Gemini 网关）欠费/超时/限流时可自动切到 Agnes / SiliconFlow，
    # 避免整批描述直接退化成模板兜底。
    try:
        from ai_service import ai_service as _ais

        res2, _pname = _ais.chat(
            [{"role": "user", "content": prompt}],
            temperature=0.2,
            max_tokens=2048,
            scene="describe",
            timeout=25,
        )
        if res2 and not is_weak_desc(res2):
            return _clean_desc(res2)
    except Exception as e:
        logger.debug(f"[{station.get('name')}] ai_service 链路失败: {e}")

    # 次选：直接调用默认 Provider（兜底）
    if p and p.client:
        try:
            resp = p.client.chat.completions.create(
                model=p.model,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=2048,
                temperature=0.2,
                timeout=25,
            )
            content = resp.choices[0].message.content or ""
            if content and not is_weak_desc(content):
                return _clean_desc(content)
        except Exception as e:
            logger.warning(f"生成电台 [{station.get('name')}] 描述失败: {e}")

    # 最终兜底：模板化描述（会被 is_weak_desc 识别，后续可用 --force-weak 重跑）
    return (
        f"{station.get('name')}，位于 {station.get('country')} 的 "
        f"{station.get('language')} 广播。主要风格：{station.get('tags')}。适合日常收听。"
    )

def batch_process_and_save(stations: list[dict], max_workers: int = 5, force_weak: bool = False):
    """批量生成描述并批量向量化入库

    force_weak=True 时，已入库但描述质量为兜底模板/过短的行也会被重新生成。
    """
    conn = get_db()
    with conn.cursor() as cur:
        cur.execute("SELECT station_id, ai_description FROM prototype_station_embeddings;")
        rows = cur.fetchall()
    conn.close()

    existing_ids = {r[0] for r in rows}
    weak_ids = {r[0] for r in rows if is_weak_desc(r[1])}

    if force_weak:
        pending = [s for s in stations if s["id"] not in existing_ids or s["id"] in weak_ids]
        logger.info(
            f"已入库: {len(existing_ids)} 个（其中弱描述 {len(weak_ids)} 个需重跑），"
            f"待处理: {len(pending)} 个"
        )
    else:
        pending = [s for s in stations if s["id"] not in existing_ids]
        logger.info(f"已入库: {len(existing_ids)} 个，待处理: {len(pending)} 个")

    if not pending:
        logger.info("全部样本电台已就绪，无需重新生成。")
        return

    model = get_embed_model()
    
    # 分批并发生成描述（每批 20 个）
    batch_size = 20
    for i in range(0, len(pending), batch_size):
        chunk = pending[i : i + batch_size]
        logger.info(f"处理进度 [{i + 1}/{len(pending)}]...")
        
        desc_results = []
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_station = {executor.submit(generate_one_desc, s): s for s in chunk}
            for fut in as_completed(future_to_station):
                st = future_to_station[fut]
                try:
                    desc = fut.result()
                except Exception:
                    desc = f"{st.get('name')} {st.get('country')} {st.get('tags')}"
                desc_results.append((st, desc))

        # 批量计算向量
        texts = [desc for _, desc in desc_results]
        embeddings = list(model.embed(texts))

        # 写入数据库
        conn = get_db()
        with conn.cursor() as cur:
            for (st, desc), emb in zip(desc_results, embeddings):
                vec_str = "[" + ",".join(f"{x:.6f}" for x in emb) + "]"
                cur.execute("""
                    INSERT INTO prototype_station_embeddings 
                        (station_id, name, country, countrycode, language, tags, ai_description, embedding)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s::vector)
                    ON CONFLICT (station_id) DO UPDATE SET
                        ai_description = EXCLUDED.ai_description,
                        embedding = EXCLUDED.embedding;
                """, (
                    st["id"],
                    st["name"],
                    st["country"],
                    st["countrycode"],
                    st["language"],
                    st["tags"],
                    desc,
                    vec_str
                ))
            conn.commit()
        conn.close()
        logger.info(f"已成功写入 {len(chunk)} 条电台向量")

# ==========================================================
# 评测与效果对比套件
# ==========================================================

GOLDEN_TEST_CASES = [
    {
        "category": "助眠 / 场景",
        "query": "半夜一个人听不吵、能睡着的台",
        "expect_tags": ["ambient", "sleep", "chill", "classical", "relax"],
    },
    {
        "category": "通勤 / 路况",
        "query": "早上开车听实时路况和轻松早间资讯",
        "expect_tags": ["traffic", "news", "morning", "交通"],
    },
    {
        "category": "跨语言 / 英音",
        "query": "想听正宗英音的英国深度谈话和广播剧",
        "expect_tags": ["bbc", "talk", "drama", "english"],
    },
    {
        "category": "专注 / 办公",
        "query": "写代码时不吵人的无歌词纯音乐背景音",
        "expect_tags": ["instrumental", "lofi", "piano", "classical", "ambient"],
    },
    {
        "category": "运动 / 健身",
        "query": "节奏感很强、跑步健身听的快歌",
        "expect_tags": ["dance", "electronic", "edm", "workout", "pop"],
    },
    {
        "category": "传统曲艺 / 地方文化",
        "query": "想听听相声评书或者地方戏曲广播",
        "expect_tags": ["opera", "culture", "traditional", "戏曲", "曲艺"],
    },
    {
        "category": "跨语言 / 爵士氛围",
        "query": "适合下雨天喝咖啡发呆的慢节奏爵士乐",
        "expect_tags": ["jazz", "smooth", "coffee", "lounge"],
    },
    {
        "category": "双语 / 国际新闻",
        "query": "权威客观的全球突发新闻广播",
        "expect_tags": ["news", "world", "information", "bbc", "npr"],
    }
]

def evaluate_and_compare():
    """运行对比评测：传统 ILIKE 搜索 vs 向量语义检索"""
    model = get_embed_model()
    conn = get_db()
    
    print("\n" + "=" * 90)
    print("      寰宇听风 · 大白话语音搜索效果对照评测报告 (Baseline vs Vector)")
    print("=" * 90)

    total_cases = len(GOLDEN_TEST_CASES)
    vector_hit_count = 0
    baseline_hit_count = 0

    for idx, case in enumerate(GOLDEN_TEST_CASES, 1):
        q = case["query"]
        cat = case["category"]
        expect = case["expect_tags"]
        
        print(f"\n【用例 {idx}/{total_cases}】分类: [{cat}]")
        print(f"用户原话: \"{q}\"")
        print("-" * 90)

        # 1. 传统基线搜索 (ILIKE)
        t0 = time.time()
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT s.name, s.country, s.language, s.tags
                FROM stations s
                JOIN prototype_station_embeddings p ON s.id = p.station_id
                WHERE (s.name ILIKE %s OR s.tags ILIKE %s OR s.tags_enriched ILIKE %s)
                ORDER BY s.clickcount DESC
                LIMIT 3;
            """, (f"%{q}%", f"%{q}%", f"%{q}%"))
            trad_rows = cur.fetchall()
        t_trad = (time.time() - t0) * 1000

        # 2. 向量语义检索 (pgvector HNSW)
        t1 = time.time()
        q_vec = list(model.embed([q]))[0]
        q_vec_str = "[" + ",".join(f"{x:.6f}" for x in q_vec) + "]"
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT station_id, name, country, language, tags, ai_description,
                       1 - (embedding <=> %s::vector) AS similarity
                FROM prototype_station_embeddings
                ORDER BY embedding <=> %s::vector
                LIMIT 3;
            """, (q_vec_str, q_vec_str))
            vec_rows = cur.fetchall()
        t_vec = (time.time() - t1) * 1000

        # 简单命中判定 (判断返回结果是否契合期望标签或内容)
        def is_hit(items):
            for it in items:
                all_text = f"{it.get('name','')} {it.get('tags','')} {it.get('ai_description','')}".lower()
                if any(k.lower() in all_text for k in expect):
                    return True
            return False

        b_hit = is_hit(trad_rows)
        v_hit = is_hit(vec_rows)
        if b_hit: baseline_hit_count += 1
        if v_hit: vector_hit_count += 1

        # 打印对比表格
        print(f"👉 传统 ILIKE 搜索 (耗时 {t_trad:.1f}ms) 命中: {'✅' if b_hit else '❌'}")
        if trad_rows:
            for r in trad_rows:
                print(f"   - {r['name']} ({r['country'] or '未知'}) | 标签: {r['tags'][:30] if r['tags'] else '无'}")
        else:
            print("   - (无任何匹配结果)")

        print(f"👉 向量语义检索 (耗时 {t_vec:.1f}ms) 命中: {'✅' if v_hit else '❌'}")
        for r in vec_rows:
            sim = r.get("similarity", 0)
            desc_sub = (r.get("ai_description") or "")[:40].replace("\n", " ")
            print(f"   - [{sim:.3f}] {r['name']} ({r['country'] or '未知'})")
            print(f"     场景: {desc_sub}...")

    conn.close()

    print("\n" + "=" * 90)
    print("                    评测统计汇总")
    print("=" * 90)
    print(f"测试用例总数: {total_cases}")
    print(f"传统搜索命中率: {baseline_hit_count}/{total_cases} ({baseline_hit_count/total_cases*100:.1f}%)")
    print(f"向量搜索命中率: {vector_hit_count}/{total_cases} ({vector_hit_count/total_cases*100:.1f}%)")
    print("=" * 90 + "\n")

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="向量搜索原型验证")
    parser.add_argument("--limit", type=int, default=50, help="处理电台数量上限 (默认 50，设为 500 跑全量样本)")
    parser.add_argument("--eval-only", action="store_true", help="仅运行效果评估对比")
    parser.add_argument("--force-weak", action="store_true", help="重新生成模板兜底/过短的弱描述")
    args = parser.parse_args()

    init_table()
    if not args.eval_only:
        # 选取样本电台
        stations = select_500_stations()
        if args.limit and args.limit < len(stations):
            stations = stations[:args.limit]
        # 跑批生成与向量入库 (并发数 6)
        batch_process_and_save(stations, max_workers=6, force_weak=args.force_weak)
    # 运行对照评测
    evaluate_and_compare()
