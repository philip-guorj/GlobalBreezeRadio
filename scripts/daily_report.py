#!/usr/bin/env python3
"""
每日用户访问报告 - 分析今日 Nginx 日志
上传到服务器执行，生成当日用户访问记录表
"""
import os, sys, json
from collections import defaultdict
from datetime import datetime, timezone, timedelta
import re
import calendar

# 北京时间
BJ = timezone(timedelta(hours=8))

def parse_log(lines):
    """解析日志，按IP分组合话"""
    pat = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"')
    ip_requests = defaultdict(list)

    # 获取今日0点时间戳（北京时间）
    now_bj = datetime.now(BJ)
    today_start = now_bj.replace(hour=0, minute=0, second=0, microsecond=0)
    today_start_ts = today_start.timestamp()

    for line in lines:
        m = pat.match(line)
        if not m:
            continue
        ip, time_str, request, status, _, ua = m.groups()
        try:
            # 解析日志时间（格式如 26/May/2026:18:29:17 +0800）
            ts = calendar.timegm(datetime.strptime(time_str.split()[0], '%d/%b/%Y:%H:%M:%S').timetuple())
        except:
            continue
        # 只统计今日数据
        if ts < today_start_ts:
            continue
        if status not in ('200', '304', '206'):
            continue
        method, uri = request.split(' ')[:2]
        # 只统计API/页面/代理请求
        if any(uri.startswith(p) for p in ['/api/', '/health', '/proxy/']):
            ip_requests[ip].append((ts, uri, ua))
        elif '.' not in uri.split('/')[-1] or uri == '/':
            ip_requests[ip].append((ts, uri, ua))

    return ip_requests, today_start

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

def generate_report(sessions, today_start):
    """生成报告文本"""
    today_str = today_start.strftime('%Y-%m-%d')
    report = []
    report.append(f"")
    report.append(f"{'='*60}")
    report.append(f"  寰宇听风 · 用户访问日报")
    report.append(f"  日期: {today_str}")
    report.append(f"  生成时间: {datetime.now(BJ).strftime('%H:%M:%S')}")
    report.append(f"{'='*60}")
    report.append("")

    if not sessions:
        report.append("  📭 今日暂无访问记录")
        return "\n".join(report)

    total_ips = len(set(s[0] for s in sessions))
    total_visits = len(sessions)
    total_requests = sum(len(s[4]) for s in sessions) if sessions else 0

    report.append(f"  📊 今日概览")
    report.append(f"  {'─'*56}")
    report.append(f"    独立访客IP: {total_ips}")
    report.append(f"    总会话数:   {total_visits}")
    report.append(f"    总请求数:   {total_requests}")
    report.append("")

    for idx, (ip, start_ts, end_ts, duration, entries, ua) in enumerate(sessions, 1):
        dur_min = duration / 60
        start_str = datetime.fromtimestamp(start_ts, BJ).strftime('%H:%M:%S')
        end_str = datetime.fromtimestamp(end_ts, BJ).strftime('%H:%M:%S')

        # 设备识别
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

        report.append(f"  #{idx}  {device}  {ip}")
        report.append(f"  {'─'*56}")
        report.append(f"    时间: {start_str} ~ {end_str}  ({dur_min:.1f} 分钟)")
        report.append(f"    请求: {len(entries)} 次")

        # 去重显示操作路径
        seen_uris = set()
        for ts, uri, _ in entries:
            rel = ts - start_ts
            time_mark = f"{rel//60:02d}:{rel%60:02d}"
            short = format_uri(uri)
            if short not in seen_uris:
                seen_uris.add(short)
                report.append(f"      ⏱ +{time_mark}  {short}")

        report.append(f"    浏览器: {ua[:60]}")
        report.append("")

    return "\n".join(report)

def main():
    log_path = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"

    with open(log_path) as f:
        lines = f.readlines()

    ip_requests, today_start = parse_log(lines)
    sessions = analyze_sessions(ip_requests)
    report = generate_report(sessions, today_start)

    print(report)

if __name__ == '__main__':
    main()
