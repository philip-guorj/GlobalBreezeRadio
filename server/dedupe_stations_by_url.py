#!/usr/bin/env python3
"""
dedupe_stations_by_url.py — 按 url_resolved 去重存量重复电台

存量清理：同一 url_resolved（归一化后的实际流地址）下有多条活跃记录时，
保留「点击量最高 → 最完整 → id 最小」的一条，其余置 is_active=FALSE（不动物理行，
避免误删外键/历史关联，与 inactivate_duplicate_names 同策略）。

用法：
  python3 dedupe_stations_by_url.py            # 干跑：只打印将被置无效的条数与样例，不写库
  python3 dedupe_stations_by_url.py --apply    # 实际执行

说明：
  - 与 fetch_stations.py 的 filter_duplicate_urls 配合：本脚本清存量，那边挡增量。
  - 判定「最完整」用与 inactivate_duplicate_names 一致的 _completeness_score
    逻辑（url/homepage/fav/bitrate/language/tags 加分项），此处内联实现，避免跨文件依赖。
"""
import sys
import os
import argparse

# 复用本目录的 DB 连接与配置（生产/沙箱同一套）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from db_config import get_db_config  # noqa: E402
import psycopg2  # noqa: E402


def _completeness_score(row):
    """与 inactivate_duplicate_names._completeness_score 对齐的字段完整度评分。
    row: (id, clickcount, url, homepage, favicon, bitrate, language, tags)
    """
    _id, clickcount, url, homepage, favicon, bitrate, language, tags = row
    score = 0
    if url:
        score += 2
    if homepage and str(homepage).strip():
        score += 5
    if favicon and str(favicon).strip():
        score += 3
    if bitrate and bitrate > 64:
        score += 2
    if language and str(language).strip():
        score += 3
    if tags and str(tags).strip():
        score += 3
    if clickcount and clickcount > 0:
        score += 10
    return score


def main():
    parser = argparse.ArgumentParser(description="按 url_resolved 去重存量重复电台")
    parser.add_argument("--apply", action="store_true", help="实际写库（默认干跑）")
    parser.add_argument("--limit-sample", type=int, default=10, help="干跑时打印的样例条数")
    args = parser.parse_args()

    cfg = get_db_config()
    conn = psycopg2.connect(
        host=cfg["host"], port=cfg["port"], dbname=cfg["dbname"],
        user=cfg["user"], password=cfg["password"],
    )
    try:
        with conn.cursor() as cur:
            # 找出所有「同 url_resolved 多于 1 条活跃」的组
            cur.execute("""
                SELECT url_resolved, count(*) AS n
                FROM stations
                WHERE is_active AND url_resolved <> ''
                GROUP BY url_resolved
                HAVING count(*) > 1
            """)
            groups = cur.fetchall()
            total_dup_rows = sum(g[1] - 1 for g in groups)
            print(f"重复组数: {len(groups)}，多余记录（将置无效）: {total_dup_rows}")

            deactivated = 0
            sample_logged = 0
            for u, n in groups:
                cur.execute("""
                    SELECT id, clickcount, url, homepage, favicon, bitrate, language, tags
                    FROM stations
                    WHERE is_active AND url_resolved = %s
                """, (u,))
                rows = cur.fetchall()
                if not rows:
                    continue
                # 组内按 (clickcount DESC, 完整度 DESC, id ASC) 选最优
                rows.sort(key=lambda r: (
                    (r[1] or 0),
                    _completeness_score(r),
                    -r[0],
                ), reverse=True)
                keep = rows[0]
                for r in rows[1:]:
                    if args.apply:
                        cur.execute("UPDATE stations SET is_active = FALSE WHERE id = %s", (r[0],))
                        deactivated += 1
                    elif sample_logged < args.limit_sample:
                        print(
                            f"  [干跑] 组 {u[:60]}: 保留 id={keep[0]} (cc={keep[1] or 0}), "
                            f"置无效 id={r[0]} (cc={r[1] or 0})"
                        )
                        sample_logged += 1
            if args.apply:
                conn.commit()
                print(f"已置无效 {deactivated} 条重复记录（保留 {len(groups)} 条最优）")
            else:
                print(f"\n[干跑完成] 共 {len(groups)} 组 / {total_dup_rows} 条将被置无效；加 --apply 实际执行。")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
