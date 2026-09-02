# -*- coding: utf-8 -*-
"""探针：1) uuid 2bf82625... 在 usage 表的记录与对应电台名；2) 全库测试数据痕迹"""
import sys, io
sys.path.insert(0, "/home/ubuntu")
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
from db_config import get_conn

UUID = "2bf82625-6e78-445d-afff-e51e53c369a9"

conn = get_conn()
conn.autocommit = True
try:
    cur = conn.cursor()
    def q(sql, args=None):
        cur.execute(sql, args)
        return cur.fetchall()

    print("=== 1) 该 uuid 在 user_feature_events 的记录 ===")
    rows = q("""SELECT feature, COUNT(*) cnt, MIN(created_at), MAX(created_at),
                COUNT(DISTINCT device_id) devs, string_agg(DISTINCT meta, ' | ') metas
                FROM user_feature_events
                WHERE target_id=%s OR meta ILIKE '%%'||%s||'%%'
                GROUP BY feature ORDER BY cnt DESC""", (UUID, UUID))
    for r in rows: print(r)
    if not rows: print("(无)")

    print("\n=== 2) 该 uuid 在 user_page_views 的记录 ===")
    rows = q("""SELECT page_url, page_title, COUNT(*) cnt, MIN(created_at), MAX(created_at),
                COUNT(DISTINCT device_id) devs
                FROM user_page_views
                WHERE page_url LIKE '%%'||%s||'%%'
                GROUP BY page_url, page_title ORDER BY cnt DESC""", (UUID,))
    for r in rows: print(r)
    if not rows: print("(无)")

    print("\n=== 3) stations 表是否含该 uuid（找名字） ===")
    tabs = q("""SELECT table_name FROM information_schema.tables
                WHERE table_schema='public' AND table_name LIKE '%%station%%'""")
    print("station 相关表:", [t[0] for t in tabs])
    for (t,) in tabs:
        cols = [c[0] for c in q("SELECT column_name FROM information_schema.columns WHERE table_name=%s", (t,))]
        if "station_uuid" in cols and "name" in cols:
            rows = q("SELECT station_uuid, name, country FROM %s WHERE station_uuid=%%s" % t, (UUID,))
            print(f"[{t}] 按 station_uuid:", rows)
        elif "uuid" in cols and "name" in cols:
            rows = q("SELECT uuid, name, country FROM %s WHERE uuid=%%s" % t, (UUID,))
            print(f"[{t}] 按 uuid:", rows)

    print("\n=== 4) 测试数据痕迹扫描（近 30 天） ===")
    conds = {
        "user_feature_events": "(device_id ILIKE '%diag%' OR device_id ILIKE '%test%' OR device_id ILIKE '%curl%' OR feature::text ILIKE '%diag%' OR target_id ILIKE '%diag%' OR meta ILIKE '%diag%')",
        "user_page_views": "(device_id ILIKE '%diag%' OR device_id ILIKE '%test%' OR device_id ILIKE '%curl%' OR page_url ILIKE '%diag%' OR page_title ILIKE '%diag%')",
        "user_usage_sessions": "(device_id ILIKE '%diag%' OR device_id ILIKE '%test%' OR device_id ILIKE '%curl%')",
    }
    sess_col = "last_active_at"  # sessions 表用 last_active_at
    for tbl, cond in conds.items():
        tcol = "last_active_at" if tbl == "user_usage_sessions" else "created_at"
        try:
            rows = q(f"SELECT device_id, COUNT(*) cnt FROM {tbl} WHERE {tcol} > NOW() - INTERVAL '30 days' AND {cond} GROUP BY device_id ORDER BY cnt DESC")
            print(f"[{tbl}] 疑似测试:", rows if rows else "(无)")
        except Exception as e:
            print(f"[{tbl}] 查询失败: {e}")

    print("\n=== 4b) 全部 device_id 分布（近 30 天，usage 三表） ===")
    for tbl, tcol in (("user_feature_events", "created_at"), ("user_page_views", "created_at"), ("user_usage_sessions", "last_active_at")):
        try:
            rows = q(f"SELECT COALESCE(device_id,'NULL') d, COUNT(*) cnt FROM {tbl} WHERE {tcol} > NOW() - INTERVAL '30 days' GROUP BY d ORDER BY cnt DESC LIMIT 15")
            print(f"[{tbl}]", rows if rows else "(无)")
        except Exception as e:
            print(f"[{tbl}] 查询失败: {e}")

    print("\n=== 4c) feature 分布（近 30 天） ===")
    rows = q("SELECT feature, COUNT(*) cnt FROM user_feature_events WHERE created_at > NOW() - INTERVAL '30 days' GROUP BY feature ORDER BY cnt DESC")
    print(rows if rows else "(无)")

    print("\n=== 5) 该 uuid 近期各设备触发详情（事件+页面） ===")
    rows = q("""SELECT 'event' src, feature, target_id, meta, browser, device_id, created_at
                FROM user_feature_events WHERE target_id=%s
                UNION ALL
                SELECT 'page', page_url, page_title, '', browser, device_id, created_at
                FROM user_page_views WHERE page_url LIKE '%%'||%s||'%%'
                ORDER BY created_at DESC LIMIT 30""", (UUID, UUID))
    for r in rows: print(r)
finally:
    conn.close()
