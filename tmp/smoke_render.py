# -*- coding: utf-8 -*-
"""服务器端渲染冒烟：新版 admin_server + usage.html + layout.html 完整渲染 /admin/usage"""
import sys, io, json
sys.path.insert(0, "/home/ubuntu")
sys.path.insert(0, "/tmp/br_admin_test")
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

import admin_server as A

data = A.get_usage_stats("7d")
daily_labels = [r["day"].strftime("%m-%d") if hasattr(r["day"], "strftime") else str(r["day"]) for r in data["daily_trend"]]
daily_sessions = [r["sessions"] for r in data["daily_trend"]]
daily_avg_dur = [r["avg_dur"] for r in data["daily_trend"]]
browser_labels = [r["browser"] or "Unknown" for r in data["browser_dist"]]
browser_values = [r["cnt"] for r in data["browser_dist"]]
feature_labels = [r["feature_name"] for r in data["feature_stats"]]
feature_values = [r["cnt"] for r in data["feature_stats"]]

html = A._env.get_template("usage.html").render(
    section="usage", period="7d",
    daily_labels=json.dumps(daily_labels), daily_sessions=json.dumps(daily_sessions),
    daily_avg_dur=json.dumps(daily_avg_dur),
    browser_labels=json.dumps(browser_labels), browser_values=json.dumps(browser_values),
    feature_labels=json.dumps(feature_labels), feature_values=json.dumps(feature_values),
    **data,
)
print("渲染成功, HTML 长度:", len(html))
for probe in ("播放页 · CCTV-13新闻伴音", "第一财经", "播放电台", "播放页 · 每日经济新闻AI电视"):
    print(f"  {'OK ' if probe in html else 'MISS'}: {probe}")
uuid_ = "2bf82625-6e78-445d-afff-e51e53c369a9"
pos = 0
while True:
    i = html.find(uuid_, pos)
    if i < 0: break
    print("  UUID 位置上下文:", html[max(0, i - 70):i + len(uuid_) + 40].replace("\n", " "))
    pos = i + 1

