"""
BR AI 标签补全 — P0: 用 AI 批量补全电台标签
逻辑：
1. 查询 tags 为空或无意义的电台
2. 用 AI 按 name + country + language 生成 2-4 个英文标签
3. 写入 tags_enriched 列（不覆盖原始 tags）
"""
import sys
import os
import json
import logging
import psycopg2
import psycopg2.extras

# 平级导入（兼容本地 server/ 目录与服务器 /home/ubuntu/radio/backend/ 平级布局）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from db_config import get_conn
from ai_service import ai_service

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("enrich_tags")
ai_service._init_providers()  # 确保 Provider 已初始化


def needs_enrichment(tags: str) -> bool:
    """判断电台标签是否需要补全"""
    if not tags or not tags.strip():
        return True
    t = tags.strip()
    # 标签少于 3 个字符或明显无意义
    if len(t) < 3:
        return True
    # 只有标点或数字
    if all(c in " ,.;:!?-1234567890" for c in t):
        return True
    return False


def generate_tags_by_ai(name: str, country: str, language: str) -> str:
    """调用 AI 为单个电台生成标签"""
    prompt = f"""根据以下电台信息生成 2-4 个英文标签（英文逗号分隔, 小写, 每个标签 1-2 个单词）:
名称: {name}
国家: {country or "未知"}
语言: {language or "未知"}

只返回标签字符串，不要其他文字。例如: "news, talk, current affairs" 或 "classical, orchestral" 或 "pop, dance, hits"

如果信息不足以判断，返回 "music"。
"""
    content, provider = ai_service.chat([
        {"role": "system", "content": "你是一个标签生成器。只返回英文标签，逗号分隔，小写。"},
        {"role": "user", "content": prompt},
    ], temperature=0.2, max_tokens=200)
    if not content:
        return "music"
    content = content.strip()
    # 清理可能的引号包裹
    if content.startswith('"') and content.endswith('"'):
        content = content[1:-1]
    # 确保只有字母、中文、空格、逗号
    clean = "".join(c for c in content if c.isalnum() or c in " ,-")
    return clean.strip() or "music"


def add_tags_enriched_column():
    """添加 tags_enriched 列（如果不存在）"""
    conn = get_conn()
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_name='stations' AND column_name='tags_enriched'
        """)
        if not cur.fetchone():
            cur.execute("ALTER TABLE stations ADD COLUMN tags_enriched TEXT DEFAULT ''")
            conn.commit()
            logger.info("✅ 已添加 tags_enriched 列")
        else:
            logger.info("tags_enriched 列已存在")
        cur.close()
    finally:
        conn.close()


def get_stations_to_enrich(limit: int = 50) -> list[dict]:
    """获取需要补全标签的电台列表"""
    conn = get_conn()
    try:
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        # 新收录优先：未测连通性的（delay_ms IS NULL）也补全，按 id DESC（新收录优先）
        cur.execute("""
            SELECT id, name, country, language, tags, tags_enriched
            FROM stations
            WHERE (tags IS NULL OR tags = '' OR length(trim(tags)) < 3 OR tags_enriched IS NULL OR tags_enriched = '')
              AND (delay_ms > 0 OR delay_ms IS NULL)
              AND name IS NOT NULL AND name != ''
            ORDER BY id DESC
            LIMIT %s
        """, (limit,))
        rows = [dict(r) for r in cur.fetchall()]
        cur.close()
        return rows
    finally:
        conn.close()


def enrich_stations(stations_list: list[dict]) -> tuple[int, int]:
    """批量补全标签，返回 (成功数, 失败数)"""
    ok = 0
    fail = 0
    conn = get_conn()
    try:
        cur = conn.cursor()
        for s in stations_list:
            sid = s["id"]
            name = s["name"]
            country = s.get("country", "")
            language = s.get("language", "")
            try:
                new_tags = generate_tags_by_ai(name, country, language)
                cur.execute(
                    "UPDATE stations SET tags_enriched = %s WHERE id = %s",
                    (new_tags, sid)
                )
                conn.commit()
                ok += 1
                old_tags = s.get("tags", "") or ""
                flag = "（原始 tags 为空）" if not old_tags.strip() else f"（原始: {old_tags}）"
                logger.info(f"  ✅ [{sid}] {name} → {new_tags} {flag}")
            except Exception as e:
                conn.rollback()
                logger.warning(f"  ❌ [{sid}] {name} 生成失败: {e}")
                fail += 1
        cur.close()
    finally:
        conn.close()
    return ok, fail


def main():
    import argparse
    parser = argparse.ArgumentParser(description="BR AI 标签补全")
    parser.add_argument("--limit", type=int, default=0,
                        help="最多处理 N 个电台（默认 0 = 全部处理，供 cron/采集后自动调用限量）")
    args = parser.parse_args()

    print("=" * 50)
    print("BR AI 标签补全 v1.1")
    print("=" * 50)

    if not ai_service.available():
        logger.error("AI 服务不可用，请检查 API 配置")
        return

    # 1. 添加列
    add_tags_enriched_column()

    # 2. 分批处理
    BATCH_SIZE = 50
    max_total = args.limit if args.limit > 0 else 0
    total_ok = 0
    total_fail = 0
    processed = 0
    batch = 0

    while True:
        remaining = (max_total - processed) if max_total else BATCH_SIZE
        if max_total and remaining <= 0:
            break
        batch += 1
        stations = get_stations_to_enrich(min(BATCH_SIZE, remaining))
        if not stations:
            logger.info("没有更多需要补全标签的电台")
            break

        logger.info(f"\n--- 第 {batch} 批 ({len(stations)} 个) ---")
        ok, fail = enrich_stations(stations)
        total_ok += ok
        total_fail += fail
        processed += len(stations)
        logger.info(f"第 {batch} 批: {ok} 成功, {fail} 失败")
        if max_total and processed >= max_total:
            logger.info(f"已达到单轮上限 {max_total} 个，停止")
            break

    print(f"\n{'=' * 50}")
    print(f"完成！总计: {total_ok} 成功, {total_fail} 失败")
    print(f"{'=' * 50}")


if __name__ == "__main__":
    main()
