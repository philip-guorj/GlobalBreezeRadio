#!/usr/bin/env python3
"""
BR 电台去重脚本
功能：
1. 查找所有同名重复电台，保留数据最完整的，删除重复项
2. 合并 clickcount（保留所有 clickcount 之和）
3. 更新 user_favorites 中重复电台指向保留的电台
4. 专门修复 The Breez 电台的 country/language/homepage

用法:
  python3 dedup_stations.py              # 全库去重（交互确认）
  python3 dedup_stations.py --force       # 全库去重（自动执行）
  python3 dedup_stations.py --dry-run     # 仅预览不执行
  python3 dedup_stations.py --name "The Breez"  # 只处理指定电台
"""

import argparse
import logging
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server'))
try:
    from db_config import get_conn
except ImportError:
    # 服务器上的路径
    sys.path.insert(0, '/home/ubuntu/radio/backend')
    from db_config import get_conn

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("dedup")


def find_duplicates(conn, name_filter=None):
    """查找所有同名同国家（countrycode）重复电台"""
    with conn.cursor() as cur:
        if name_filter:
            cur.execute("""
                SELECT LOWER(name) as name, COALESCE(countrycode, '') as countrycode,
                       count(*) as cnt,
                       string_agg(id::text, ',' ORDER BY id) as ids,
                       min(clickcount) as min_click,
                       max(clickcount) as max_click
                FROM stations
                WHERE name = %s AND is_active = TRUE
                GROUP BY LOWER(name), COALESCE(countrycode, '')
                HAVING count(*) > 1
                ORDER BY cnt DESC
            """, (name_filter,))
        else:
            cur.execute("""
                SELECT LOWER(name) as name, COALESCE(countrycode, '') as countrycode,
                       count(*) as cnt,
                       string_agg(id::text, ',' ORDER BY id) as ids,
                       min(clickcount) as min_click,
                       max(clickcount) as max_click
                FROM stations
                WHERE is_active = TRUE
                GROUP BY LOWER(name), COALESCE(countrycode, '')
                HAVING count(*) > 1
                ORDER BY cnt DESC
            """)
        return cur.fetchall()


def get_station_details(conn, station_id):
    """获取电台详细信息（返回 dict，按列名访问）"""
    with conn.cursor() as cur:
        cur.execute("""
            SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
                   country, countrycode, state, language, languagecodes,
                   tags, codec, bitrate, hls, clickcount, lastcheckok,
                   delay_ms, created_at, updated_at
            FROM stations WHERE id = %s
        """, (station_id,))
        row = cur.fetchone()
        if not row:
            return None
        cols = ["id", "station_uuid", "name", "url", "url_resolved", "homepage",
                "favicon", "country", "countrycode", "state", "language",
                "languagecodes", "tags", "codec", "bitrate", "hls", "clickcount",
                "lastcheckok", "delay_ms", "created_at", "updated_at"]
        return dict(zip(cols, row))


def score_station(station):
    """给电台打分，分数越高越值得保留"""
    if station is None:
        return -1
    score = 0
    if station.get("clickcount") and station["clickcount"] > 0:
        score += 10
    if station.get("country") and station["country"].strip():
        score += 5
    if station.get("language") and station["language"].strip():
        score += 5
    if station.get("homepage") and station["homepage"].strip():
        score += 5
    if station.get("favicon") and station["favicon"].strip():
        score += 3
    if station.get("lastcheckok"):
        score += 3
    if station.get("bitrate") and station["bitrate"] > 64:
        score += 2
    if station.get("tags") and station["tags"].strip():
        score += 2
    if station.get("url_resolved") and station["url_resolved"].strip():
        score += 2
    if station.get("delay_ms") and station["delay_ms"] > 0:
        score += 1
    return score


def pick_best_station(conn, ids):
    """从一组同名电台中选出最好的一个（保留点击量最高的记录）"""
    stations = []
    for sid in ids:
        station = get_station_details(conn, sid)
        score = score_station(station)
        stations.append((station, score))
    
    # 按 clickcount DESC → 综合得分 DESC → id ASC（更早入库优先）
    stations.sort(key=lambda x: (-(x[0]["clickcount"] or 0), -x[1], x[0]["id"]))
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
        rows = cur.fetchall()
        return {r[0]: r[1] for r in rows}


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
        
        # 3. 更新 user_favorites：将引用被删电台的记录指向保留电台
        # 注意：user_favorites 有 ON DELETE CASCADE，所以必须先更新再删除
        for del_id in merge_ids:
            # 将收藏从删除电台迁移到保留电台（避免重复收藏）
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
            
            # 删除已存在重复的收藏记录（用户已收藏了保留电台）
            cur.execute("""
                DELETE FROM user_favorites 
                WHERE station_id = %s 
                  AND EXISTS (
                    SELECT 1 FROM user_favorites uf2 
                    WHERE uf2.user_id = user_favorites.user_id 
                      AND uf2.station_id = %s
                  )
            """, (del_id, keep_id))
        
        # 4. 将重复电台设置为无效（保留记录但从前端隐藏，便于追溯）
        cur.execute("UPDATE stations SET is_active = FALSE WHERE id = ANY(%s)", (merge_ids,))


def fix_breez_station(conn):
    """专门修复 The Breez 电台的国家/语言/homepage"""
    with conn.cursor() as cur:
        # 使用 ILIKE 匹配，兼容 HTML 实体编码
        cur.execute("""
            SELECT id, name FROM stations 
            WHERE name ILIKE '%Breez%Easy%Listening%'
            ORDER BY id
        """)
        breez_stations = cur.fetchall()
        
        if not breez_stations:
            logger.info("The Breez 电台不存在，跳过修复")
            return
        
        keep_id = breez_stations[0][0]
        
        # 补全国家/语言/homepage
        cur.execute("""
            UPDATE stations SET
                country = COALESCE(NULLIF(country, ''), 'United States'),
                countrycode = COALESCE(NULLIF(countrycode, ''), 'US'),
                language = COALESCE(NULLIF(language, ''), 'english'),
                homepage = COALESCE(NULLIF(homepage, ''), 'https://www.thebreez.com')
            WHERE id = %s
        """, (keep_id,))
        
        updated = cur.rowcount
        if updated > 0:
            logger.info(f"The Breez (id={keep_id}) 数据已补全: country=United States, language=english, homepage=https://www.thebreez.com")
        else:
            logger.info(f"The Breez (id={keep_id}) 无需更新")


def dedup_batch(conn, duplicates, force=False, dry_run=False):
    """处理一批重复电台"""
    total_removed = 0
    total_kept = 0
    
    for row in duplicates:
        name = row[0]
        countrycode = row[1]
        cnt = row[2]
        ids_str = row[3]
        ids = [int(x) for x in ids_str.split(',') if x.strip()]
        
        if len(ids) <= 1:
            continue
        
        # 检查引用
        favs = get_favorites_for_stations(conn, ids)
        
        # 选出最好的
        best = pick_best_station(conn, ids)
        keep_id = best["id"]
        merge_ids = [i for i in ids if i != keep_id]
        
        if not merge_ids:
            continue
        
        if dry_run:
            kept_by = []
            if best["clickcount"] and best["clickcount"] > 0:
                kept_by.append(f"clickcount={best['clickcount']}")
            if best["country"] and best["country"].strip():
                kept_by.append(f"country={best['country']}")
            if best["language"] and best["language"].strip():
                kept_by.append(f"language={best['language']}")
            
            fav_info = ""
            if keep_id in favs:
                fav_info += f" [收藏数:{favs[keep_id]}]"
            for did in merge_ids:
                if did in favs:
                    fav_info += f" [id={did}收藏数:{favs[did]}]"
            
            keep_info = ", ".join(kept_by) if kept_by else "id最小"
            logger.info(f"  [DRY-RUN] 保留 id={keep_id} ({keep_info}){fav_info}, 置无效 ids={merge_ids}")
            total_removed += len(merge_ids)
            total_kept += 1
            continue
        
        if not force:
            logger.info(f"  [{name}] 保留 id={keep_id}, 置无效 ids={merge_ids}")
            print(f"    保留: id={keep_id} ({best['name'][:50] if best['name'] else 'N/A'})")
            ans = input("    确认执行? [Y/n]: ").strip().lower()
            if ans not in ('', 'y', 'yes'):
                logger.info("    跳过")
                continue
        
        try:
            update_station_data(conn, keep_id, merge_ids)
            total_removed += len(merge_ids)
            total_kept += 1
            logger.info(f"  已清理 {name}: 保留 id={keep_id}, 置无效 {len(merge_ids)} 条")
        except Exception as e:
            logger.error(f"  处理 {name} 失败: {e}")
            conn.rollback()
            continue
    
    return total_kept, total_removed


def main():
    parser = argparse.ArgumentParser(description='BR 电台去重工具')
    parser.add_argument('--force', action='store_true', help='自动执行，不交互确认')
    parser.add_argument('--dry-run', action='store_true', help='仅预览，不执行')
    parser.add_argument('--name', help='只处理指定名称的电台')
    parser.add_argument('--min-dupes', type=int, default=2, help='最少重复次数（默认2）')
    args = parser.parse_args()
    
    logger.info("=" * 60)
    logger.info(f"BR 电台去重工具")
    logger.info(f"  模式: {'DRY-RUN(不执行)' if args.dry_run else '正式执行'}")
    if args.name:
        logger.info(f"  过滤: 仅处理名称 '{args.name}'")
    if args.force:
        logger.info(f"  确认: 自动执行（无需交互）")
    logger.info("=" * 60)
    
    conn = get_conn()
    
    try:
        # 1. 查找重复
        logger.info("正在查找重复电台...")
        duplicates = find_duplicates(conn, args.name)
        
        if not duplicates:
            logger.info("未找到重复电台！")
            return
        
        logger.info(f"找到 {len(duplicates)} 组重复电台名")
        
        # 过滤最小重复次数
        if args.min_dupes > 2:
            duplicates = [d for d in duplicates if d[2] >= args.min_dupes]
            logger.info(f"过滤后 ({args.min_dupes}+ 次重复): {len(duplicates)} 组")
        
        # 显示统计
        total_dup_stations = sum(d[2] - 1 for d in duplicates)
        logger.info(f"总共可清理 {total_dup_stations} 条重复记录")
        
        # 显示 TOP 10
        logger.info("\n重复最多的 TOP 10:")
        for d in duplicates[:10]:
            logger.info(f"  {d[0][:60]}: 重复 {d[2]} 次 (ids: {d[3][:60]})")
        
        if not args.force and not args.dry_run:
            ans = input(f"\n将清理 {total_dup_stations} 条记录，确认执行? [y/N]: ").strip().lower()
            if ans not in ('y', 'yes'):
                logger.info("已取消")
                return
        
        # 2. 执行去重
        logger.info("\n开始去重...")
        kept, removed = dedup_batch(conn, duplicates, args.force, args.dry_run)
        
        logger.info(f"\n去重完成: {kept} 组合并, {removed} 条已删除")
        
        # 3. 专门修复 The Breez
        if not args.name:
            logger.info("\n专门修复 The Breez 电台...")
            fix_breez_station(conn)
        
        conn.commit()
        logger.info("所有更改已提交")
        
    finally:
        conn.close()


if __name__ == '__main__':
    main()
