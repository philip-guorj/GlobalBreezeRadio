#!/usr/bin/env python3
"""
BR 电台去重脚本（按播放地址）
功能：查找播放地址（url / url_resolved）重复的电台并去重
      - 同名去重 → 使用 dedup_stations.py（已存在）
      - 异名同地址去重 → 使用本脚本

用法:
  python3 scripts/dedup_by_url.py                # 交互确认
  python3 scripts/dedup_by_url.py --force        # 自动执行
  python3 scripts/dedup_by_url.py --dry-run      # 仅预览
  python3 scripts/dedup_by_url.py --min-dupes 3  # 最少重复次数
"""

import argparse
import logging
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server'))
try:
    from db_config import get_conn
except ImportError:
    sys.path.insert(0, '/home/ubuntu/radio/backend')
    from db_config import get_conn

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("dedup-url")

STATION_COLS = [
    'id', 'station_uuid', 'name', 'url', 'url_resolved', 'homepage', 'favicon',
    'country', 'countrycode', 'state', 'language', 'languagecodes',
    'tags', 'codec', 'bitrate', 'hls', 'clickcount', 'lastcheckok',
    'delay_ms', 'created_at', 'updated_at'
]
STATION_COLS_STR = ', '.join(STATION_COLS)


def find_url_duplicates(conn, min_dupes=2):
    """按 url 或 url_resolved 查找重复电台"""
    with conn.cursor() as cur:
        # 查找 url 重复
        cur.execute(f"""
            SELECT url, count(*) as cnt,
                   string_agg(id::text, ',' ORDER BY id) as ids,
                   string_agg(name, ' | ' ORDER BY id) as names
            FROM stations
            WHERE url IS NOT NULL AND url != ''
            GROUP BY url
            HAVING count(*) >= %s
            ORDER BY cnt DESC
        """, (min_dupes,))
        url_dups = cur.fetchall()

        # 查找 url_resolved 重复（排除已匹配 url 的）
        cur.execute(f"""
            SELECT url_resolved, count(*) as cnt,
                   string_agg(id::text, ',' ORDER BY id) as ids,
                   string_agg(name, ' | ' ORDER BY id) as names
            FROM stations
            WHERE url_resolved IS NOT NULL AND url_resolved != ''
              AND (url IS NULL OR url = '' OR url != url_resolved)
            GROUP BY url_resolved
            HAVING count(*) >= %s
            ORDER BY cnt DESC
        """, (min_dupes,))
        resolved_dups = cur.fetchall()

    return url_dups, resolved_dups


def get_station_details(conn, station_id):
    """获取电台详细信息"""
    with conn.cursor() as cur:
        cur.execute(f"SELECT {STATION_COLS_STR} FROM stations WHERE id = %s", (station_id,))
        return cur.fetchone()


def score_station(station):
    """给电台打分，分数越高越值得保留"""
    if station is None:
        return -1
    score = 0
    # clickcount > 0 加分
    if station[15] and station[15] > 0:  # clickcount
        score += 10
    # 有 country 加分
    if station[7] and station[7].strip():  # country
        score += 5
    # 有 language 加分
    if station[9] and station[9].strip():  # language
        score += 5
    # 有 homepage 加分
    if station[5] and station[5].strip():  # homepage
        score += 5
    # 有 favicon 加分
    if station[6] and station[6].strip():  # favicon
        score += 3
    # lastcheckok 加分
    if station[16]:  # lastcheckok
        score += 3
    # 码率高加分
    if station[14] and station[14] > 64:  # bitrate
        score += 2
    # 有 tags 加分
    if station[12] and station[12].strip():  # tags
        score += 2
    # 有 url_resolved 加分
    if station[4] and station[4].strip():  # url_resolved
        score += 2
    # delay_ms 可用加分
    if station[17] and station[17] > 0:  # delay_ms
        score += 1
    return score


def pick_best_station(conn, ids):
    """从一组电台中选出最好的一个（保留点击量最高的记录）"""
    stations = []
    for sid in ids:
        station = get_station_details(conn, sid)
        score = score_station(station)
        stations.append((station, score))

    # 按 clickcount DESC → 综合得分 DESC → id ASC（更早入库优先）
    stations.sort(key=lambda x: (-(x[0][16] or 0), -x[1], x[0][0]))
    best = stations[0][0]
    return best


def get_favorites_for_stations(conn, station_ids):
    """查询 user_favorites 中引用了这些电台的记录"""
    if not station_ids:
        return {}
    with conn.cursor() as cur:
        cur.execute("""
            SELECT station_id, count(*) as cnt
            FROM user_favorites
            WHERE station_id = ANY(%s)
            GROUP BY station_id
        """, (station_ids,))
        return {r[0]: r[1] for r in cur.fetchall()}


def update_station_data(conn, keep_id, merge_ids):
    """合并数据到保留的电台中"""
    with conn.cursor() as cur:
        # 1. 合并 clickcount
        cur.execute("""
            UPDATE stations SET clickcount = (
                SELECT COALESCE(SUM(clickcount), 0) FROM stations 
                WHERE id = ANY(%s)
            ) WHERE id = %s
        """, (merge_ids + [keep_id], keep_id))

        # 2. 补全空字段
        cur.execute("""
            UPDATE stations SET
                country = COALESCE(NULLIF(stations.country, ''), sub.country),
                countrycode = COALESCE(NULLIF(stations.countrycode, ''), sub.countrycode),
                language = COALESCE(NULLIF(stations.language, ''), sub.language),
                languagecodes = COALESCE(NULLIF(stations.languagecodes, ''), sub.languagecodes),
                homepage = COALESCE(NULLIF(stations.homepage, ''), sub.homepage),
                favicon = COALESCE(NULLIF(stations.favicon, ''), sub.favicon),
                tags = COALESCE(NULLIF(stations.tags, ''), sub.tags),
                url_resolved = COALESCE(NULLIF(stations.url_resolved, ''), sub.url_resolved)
            FROM (
                SELECT
                    COALESCE(NULLIF(country, ''), '') as country,
                    COALESCE(NULLIF(countrycode, ''), '') as countrycode,
                    COALESCE(NULLIF(language, ''), '') as language,
                    COALESCE(NULLIF(languagecodes, ''), '') as languagecodes,
                    COALESCE(NULLIF(homepage, ''), '') as homepage,
                    COALESCE(NULLIF(favicon, ''), '') as favicon,
                    COALESCE(NULLIF(tags, ''), '') as tags,
                    COALESCE(NULLIF(url_resolved, ''), '') as url_resolved
                FROM stations WHERE id = ANY(%s)
                ORDER BY 
                    CASE 
                        WHEN clickcount > 0 THEN 3
                        WHEN country != '' AND language != '' THEN 2
                        ELSE 1
                    END DESC,
                    clickcount DESC,
                    id ASC
                LIMIT 1
            ) sub
            WHERE stations.id = %s
        """, (merge_ids, keep_id))

        # 3. 更新 user_favorites
        for del_id in merge_ids:
            cur.execute("""
                UPDATE user_favorites 
                SET station_id = %s 
                WHERE station_id = %s 
                  AND NOT EXISTS (
                    SELECT 1 FROM user_favorites uf2 
                    WHERE uf2.user_id = user_favorites.user_id 
                      AND uf2.station_id = %s
                  )
            """, (keep_id, del_id, keep_id))

            cur.execute("""
                DELETE FROM user_favorites 
                WHERE station_id = %s 
                  AND EXISTS (
                    SELECT 1 FROM user_favorites uf2 
                    WHERE uf2.user_id = user_favorites.user_id 
                      AND uf2.station_id = %s
                  )
            """, (del_id, keep_id))

        # 4. 删除重复电台
        cur.execute("DELETE FROM stations WHERE id = ANY(%s)", (merge_ids,))


def build_groups(url_dups, resolved_dups):
    """
    构建去重分组，避免同一组电台同时出现在 url 和 url_resolved 两个分组中。
    先处理 url 分组（更精确），再处理 url_resolved 分组（排除已处理的 id）。
    """
    processed_ids = set()
    groups = []

    # 处理 url 分组
    for row in url_dups:
        ids = [int(x) for x in row[2].split(',') if x.strip()]
        match_url = row[0]
        names = row[3]
        if len(ids) < 2:
            continue
        groups.append({
            'match_key': f"url: {match_url[:80]}",
            'ids': ids,
            'names': names
        })
        processed_ids.update(ids)

    # 处理 url_resolved 分组（排除已处理的 id）
    for row in resolved_dups:
        ids = [int(x) for x in row[2].split(',') if x.strip()]
        match_url = row[0]
        names = row[3]
        new_ids = [i for i in ids if i not in processed_ids]
        if len(new_ids) >= 2:
            groups.append({
                'match_key': f"resolved: {match_url[:80]}",
                'ids': new_ids,
                'names': names
            })
            processed_ids.update(new_ids)

    return groups


def dedup_batch(conn, groups, force=False, dry_run=False):
    """处理一批重复电台"""
    total_removed = 0
    total_kept = 0

    for group in groups:
        ids = sorted(set(group['ids']))
        if len(ids) <= 1:
            continue

        favs = get_favorites_for_stations(conn, ids)
        best = pick_best_station(conn, ids)
        keep_id = best[0]
        merge_ids = [i for i in ids if i != keep_id]

        if not merge_ids:
            continue

        if dry_run:
            kept_by = []
            if best[15] and best[15] > 0:
                kept_by.append(f"clickcount={best[15]}")
            if best[7] and best[7].strip():
                kept_by.append(f"country={best[7]}")
            if best[9] and best[9].strip():
                kept_by.append(f"language={best[9]}")

            fav_info = ""
            if keep_id in favs:
                fav_info += f" [收藏:{favs[keep_id]}]"
            for did in merge_ids:
                if did in favs:
                    fav_info += f" [id={did}收藏:{favs[did]}]"

            keep_info = ", ".join(kept_by) if kept_by else "id最小"
            logger.info(f"  [DRY-RUN] {group['match_key']}")
            logger.info(f"    保留 id={keep_id} ({best[2][:50]}) ({keep_info}){fav_info}")
            logger.info(f"    删除 ids={merge_ids}")
            total_removed += len(merge_ids)
            total_kept += 1
            continue

        if not force:
            names = group['names'][:120]
            logger.info(f"  [{group['match_key']}]")
            logger.info(f"    保留: id={keep_id} ({best[2][:50] if best[2] else 'N/A'})")
            logger.info(f"    删除: {len(merge_ids)} 条")
            ans = input("    确认执行? [Y/n]: ").strip().lower()
            if ans not in ('', 'y', 'yes'):
                logger.info("    跳过")
                continue

        try:
            update_station_data(conn, keep_id, merge_ids)
            total_removed += len(merge_ids)
            total_kept += 1
            logger.info(f"  已清理 [{group['match_key']}]: 保留 id={keep_id} ({best[2][:50]}), 删除 {len(merge_ids)} 条")
        except Exception as e:
            logger.error(f"  处理 [{group['match_key']}] 失败: {e}")
            conn.rollback()
            continue

    return total_kept, total_removed


def main():
    parser = argparse.ArgumentParser(description='BR 电台去重工具（按播放地址）')
    parser.add_argument('--force', action='store_true', help='自动执行')
    parser.add_argument('--dry-run', action='store_true', help='仅预览')
    parser.add_argument('--min-dupes', type=int, default=2, help='最少重复次数（默认2）')
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 电台去重（按播放地址）")
    logger.info(f"  模式: {'DRY-RUN' if args.dry_run else '正式执行'}")
    logger.info(f"  最少重复: {args.min_dupes}")
    if args.force:
        logger.info("  确认: 自动执行")
    logger.info("=" * 60)

    conn = get_conn()
    try:
        # 1. 查找 url 重复
        logger.info("正在查找播放地址重复的电台...")
        url_dups, resolved_dups = find_url_duplicates(conn, args.min_dupes)

        logger.info(f"  url 重复: {len(url_dups)} 组")
        logger.info(f"  url_resolved 重复: {len(resolved_dups)} 组")

        # 2. 构建分组
        groups = build_groups(url_dups, resolved_dups)

        if not groups:
            logger.info("未找到播放地址重复的电台！")
            return

        logger.info(f"\n共 {len(groups)} 组重复地址")

        # 统计
        total_dup = sum(len(g['ids']) - 1 for g in groups)
        logger.info(f"可清理 {total_dup} 条重复记录")

        # 显示 TOP 20
        logger.info(f"\n重复最多的 TOP {min(20, len(groups))}:")
        for g in groups[:20]:
            ids_str = ','.join(str(i) for i in sorted(g['ids'])[:5])
            extra = f"..." if len(g['ids']) > 5 else ""
            names_short = (g['names'] or '')[:60]
            logger.info(f"  [{g['match_key']}] 重复 {len(g['ids'])} 次 (ids: {ids_str}{extra}) | {names_short}")

        # 确认
        if not args.force and not args.dry_run:
            ans = input(f"\n将清理 {total_dup} 条记录，确认执行? [y/N]: ").strip().lower()
            if ans not in ('y', 'yes'):
                logger.info("已取消")
                return

        # 3. 执行去重
        logger.info("\n开始去重...")
        kept, removed = dedup_batch(conn, groups, args.force, args.dry_run)

        logger.info(f"\n去重完成: {kept} 组合并, {removed} 条已删除")

        conn.commit()
        logger.info("所有更改已提交")

    finally:
        conn.close()


if __name__ == '__main__':
    main()
