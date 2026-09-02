# -*- coding: utf-8 -*-
"""在服务器导入新版 admin_server.get_usage_stats，用真实库数据验证翻译输出"""
import sys, io
sys.path.insert(0, "/home/ubuntu")
sys.path.insert(0, "/tmp/br_admin_test")
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

import admin_server as A
print("A.__file__ =", A.__file__)
print("has get_usage_stats:", hasattr(A, "get_usage_stats"))
data = A.get_usage_stats("7d")

print("== 热门访问页面 top_pages 翻译 ==")
for r in data["top_pages"]:
    print(f"  {r['display_name']!r}  <-- {r['page_url']}  (views={r['views']})")

print("== 最近功能事件 recent_events 翻译 ==")
for r in data["recent_events"]:
    print(f"  {r['feature_name']!r} | target={r['target_name']!r} (raw={r['target_id']!r}) | {r['browser']}")

print("== 功能事件统计 feature_stats ==")
for r in data["feature_stats"]:
    print(" ", r["feature_name"], r["cnt"])

print("== 活跃用户 active_users ==")
for r in data["active_users"]:
    print(" ", dict(r))

print("== 无站名 uuid 抽查（翻译后应为 None 或名字） ==")
print("  首页 views:", sum(1 for r in data["top_pages"] if r["page_url"] == "/"))
