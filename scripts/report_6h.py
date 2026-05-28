#!/usr/bin/env python3
"""
每6小时用户访问报告 - 分析最近N小时的 Nginx 日志
在服务器端执行，分析指定时间窗口的访客记录
用法: python3 report_6h.py <log_path> [hours=6]
"""
import os, sys, json
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone, timedelta
import re

BJ = timezone(timedelta(hours=8))

def parse_log(lines, since_ts):
    """解析日志，按IP分组合话，只统计 since_ts 之后的请求"""
    pat = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"')
    ip_requests = defaultdict(list)

    for line in lines:
        m = pat.match(line)
        if not m:
            continue
        ip, time_str, request, status, _, ua = m.groups()
        try:
            # time_str = "27/May/2026:00:00:19 +0800"
            dt = datetime.strptime(time_str, '%d/%b/%Y:%H:%M:%S %z')
            ts = dt.timestamp()
        except:
            continue
        # 只统计指定时间窗口内的数据
        if ts < since_ts:
            continue
        if status not in ('200', '304', '206'):
            continue
        method, uri = request.split(' ')[:2]
        if any(uri.startswith(p) for p in ['/api/', '/health', '/proxy/']):
            ip_requests[ip].append((ts, uri, ua))
        elif '.' not in uri.split('/')[-1] or uri == '/':
            ip_requests[ip].append((ts, uri, ua))

    return ip_requests

def analyze_sessions(ip_requests):
    """会话分析，30分钟超时"""
    session_timeout = 30 * 60
    sessions = []

    for ip, entries in ip_requests.items():
        entries.sort(key=lambda x: x[0])
        session_start = entries[0][0]
        last_ts = entries[0][0]
        session_entries = [entries[0]]

        for entry in entries[1:]:
            ts, uri, ua = entry
            if ts - last_ts > session_timeout:
                dur = last_ts - session_start
                if dur > 0:
                    sessions.append((ip, session_start, last_ts, dur, session_entries, session_entries[0][2]))
                session_start = ts
                session_entries = [entry]
            else:
                session_entries.append(entry)
            last_ts = ts

        dur = last_ts - session_start
        if dur > 0:
            sessions.append((ip, session_start, last_ts, dur, session_entries, session_entries[0][2]))

    sessions.sort(key=lambda x: -x[3])
    return sessions

def fetch_geo_batch(ips):
    """
    批量查询 IP 地理位置（ip-api.com 免费接口，无 API Key 要求）
    返回 {ip: "城市, 省份, 国家"} 字典，失败时返回空 dict
    """
    geo = {}
    if not ips:
        return geo
    try:
        data = json.dumps(list(ips)).encode("utf-8")
        req = urllib.request.Request(
            "http://ip-api.com/batch",
            data=data,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            results = json.loads(resp.read().decode("utf-8"))
        for r in results:
            if r.get("status") == "success":
                parts = [r.get("city", ""), r.get("regionName", ""), r.get("country", "")]
                geo[r["query"]] = ", ".join(p for p in parts if p)
    except Exception:
        # 静默失败，不影响报告生成
        pass
    return geo

def format_uri(uri):
    """简化URI显示"""
    if uri.startswith('/api/v1/stations?'):
        params = uri.split('?')[1].split('&')
        key_params = []
        for p in params:
            k = p.split('=')[0]
            v = p.split('=')[1] if '=' in p else ''
            if k in ('limit', 'offset', 'language', 'keyword', 'sort'):
                key_params.append(f'{k}={v}')
        return f'/api/v1/stations ({"&".join(key_params)})' if key_params else '/api/v1/stations'
    if uri.startswith('/api/v1/ai/'):
        return f'/api/v1/ai/{uri.split("/")[-1].split("?")[0]}'
    if uri.startswith('/proxy/audio'):
        return '/proxy/audio (音频流)'
    if uri.startswith('/proxy/'):
        return uri
    if uri.startswith('/api/'):
        parts = uri.split('?')[0]
        return parts if len(parts) < 50 else parts[:50]
    return uri if uri else '/'

def generate_report(sessions, since_ts, until_ts, ip_geo=None):
    """生成报告文本"""
    now_bj = datetime.now(BJ)
    since_str = datetime.fromtimestamp(since_ts, BJ).strftime('%Y-%m-%d %H:%M')
    until_str = datetime.fromtimestamp(until_ts, BJ).strftime('%Y-%m-%d %H:%M')
    today_str = now_bj.strftime('%Y-%m-%d')
    report = []
    report.append(f"")
    report.append(f"{'='*60}")
    report.append(f"  寰宇听风 · 6小时访问报告")
    report.append(f"  时间窗口: {since_str} ~ {until_str}")
    report.append(f"  生成时间: {now_bj.strftime('%H:%M:%S')}")
    report.append(f"{'='*60}")
    report.append("")

    if not sessions:
        report.append("  📭 该时段暂无访问记录")
        return "\n".join(report)

    total_ips = len(set(s[0] for s in sessions))
    total_visits = len(sessions)
    total_requests = sum(len(s[4]) for s in sessions) if sessions else 0

    report.append(f"  📊 时段概览")
    report.append(f"  {'─'*56}")
    report.append(f"    独立访客IP: {total_ips}")
    report.append(f"    总会话数:   {total_visits}")
    report.append(f"    总请求数:   {total_requests}")
    report.append("")

    for idx, (ip, start_ts, end_ts, duration, entries, ua) in enumerate(sessions, 1):
        dur_min = duration / 60
        start_str = datetime.fromtimestamp(start_ts, BJ).strftime('%H:%M:%S')
        end_str = datetime.fromtimestamp(end_ts, BJ).strftime('%H:%M:%S')

        device = "🤖 扫描器" if any(k in ua for k in ['curl', 'python-requests', 'Go-http']) else ""
        if not device:
            if 'Android' in ua:
                device = "📱 Android"
            elif 'iPhone' in ua or 'iPad' in ua:
                device = "📱 iOS"
            elif 'Windows' in ua:
                device = "💻 Windows"
            elif 'Mac' in ua:
                device = "🍎 Mac"
            else:
                device = "🌐 浏览器"

        location = (ip_geo or {}).get(ip, "")
        report.append(f"  #{idx}  {device}  {ip}")
        report.append(f"  {'─'*56}")
        if location:
            report.append(f"    📍 {location}")
        report.append(f"    时间: {start_str} ~ {end_str}  ({dur_min:.1f} 分钟)")
        report.append(f"    请求: {len(entries)} 次")

        seen_uris = set()
        for ts, uri, _ in entries:
            rel = int(ts - start_ts)
            time_mark = f"{rel//60:02d}:{rel%60:02d}"
            short = format_uri(uri)
            if short not in seen_uris:
                seen_uris.add(short)
                report.append(f"      ⏱ +{time_mark}  {short}")

        report.append(f"    UA: {ua[:60]}")
        report.append("")

    return "\n".join(report)

def main():
    log_path = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"
    hours = int(sys.argv[2]) if len(sys.argv) > 2 else 6

    now_bj = datetime.now(BJ)
    until_ts = now_bj.timestamp()
    since_ts = (now_bj - timedelta(hours=hours)).timestamp()

    with open(log_path) as f:
        lines = f.readlines()

    ip_requests = parse_log(lines, since_ts)
    sessions = analyze_sessions(ip_requests)

    # 查询所有独立 IP 的地理位置
    unique_ips = set(s[0] for s in sessions)
    ip_geo = fetch_geo_batch(unique_ips)

    report = generate_report(sessions, since_ts, until_ts, ip_geo)

    print(report)

if __name__ == '__main__':
    main()
