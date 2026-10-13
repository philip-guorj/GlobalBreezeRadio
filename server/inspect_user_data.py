#!/usr/bin/env python3
"""在服务器上运行，查询用户数据"""
import sys
sys.path.insert(0, '/var/www/breezeradio/server')
from db_config import get_conn
import json

conn = get_conn()
with conn.cursor() as cur:
    # 看一个用户的完整数据
    cur.execute("SELECT * FROM users WHERE id = 3")
    row = cur.fetchone()
    if row:
        col_names = [desc[0] for desc in cur.description]
        user_data = dict(zip(col_names, row))
        print("=== 用户 ID=3 数据 ===")
        print(json.dumps(user_data, default=str, ensure_ascii=False))
        
        # 常听电台 Top 10
        cur.execute("""
            SELECT s.id, s.name, s.country, s.language, COUNT(*) as listen_count,
                   MIN(played_at) as first_listen, MAX(played_at) as last_listen
            FROM user_history uh
            LEFT JOIN stations s ON s.id = uh.station_id
            WHERE uh.user_id = 3
            GROUP BY s.id, s.name, s.country, s.language
            ORDER BY listen_count DESC
            LIMIT 10
        """)
        rows = cur.fetchall()
        col_names = [desc[0] for desc in cur.description]
        top10 = [dict(zip(col_names, r)) for r in rows]
        print("\n=== 常听电台 Top 10 ===")
        print(json.dumps(top10, default=str, ensure_ascii=False, indent=2))
        
        # 收藏列表
        cur.execute("""
            SELECT s.id, s.name, s.country, s.language, uf.added_at
            FROM user_favorites uf
            LEFT JOIN stations s ON s.id = uf.station_id
            WHERE uf.user_id = 3
            ORDER BY uf.id DESC
            LIMIT 30
        """)
        rows = cur.fetchall()
        col_names = [desc[0] for desc in cur.description]
        favs = [dict(zip(col_names, r)) for r in rows]
        print("\n=== 收藏电台 (前30) ===")
        print(json.dumps(favs, default=str, ensure_ascii=False, indent=2))
        
        # 收听时间分布（小时）
        cur.execute("""
            SELECT EXTRACT(HOUR FROM played_at) as hour, COUNT(*) as count
            FROM user_history
            WHERE user_id = 3
            GROUP BY EXTRACT(HOUR FROM played_at)
            ORDER BY hour
        """)
        rows = cur.fetchall()
        col_names = [desc[0] for desc in cur.description]
        hour_dist = [dict(zip(col_names, r)) for r in rows]
        print("\n=== 收听时间分布（UTC 小时） ===")
        print(json.dumps(hour_dist, default=str, ensure_ascii=False, indent=2))

conn.close()
