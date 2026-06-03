#!/usr/bin/env python3
"""
每日用户访问报告 - 分析今日 Nginx 日志 + 数据库变化
上传到服务器执行，生成当日用户访问记录表
"""
import os, sys, json
from collections import defaultdict
from datetime import datetime, timezone, timedelta
import re
import calendar

# 北京时间
BJ = timezone(timedelta(hours=8))

# 服务端项目路径 — 用于导入 db_config
SERVER_BACKEND = '/home/ubuntu/radio/backend'

def parse_log(lines):
    """解析日志，按IP分组合话"""
    # 日志格式: combined + "$cookie_br_device" (可选)
    pat = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"(?: "([^"]*)")?')
    ip_requests = defaultdict(list)

    # 获取今日0点时间戳（北京时间）
    now_bj = datetime.now(BJ)
    today_start = now_bj.replace(hour=0, minute=0, second=0, microsecond=0)
    today_start_ts = today_start.timestamp()

    for line in lines:
        m = pat.match(line)
        if not m:
            continue
        groups = m.groups()
        ip, time_str, request, status, _, ua = groups[:6]
        device_id = groups[6] if len(groups) > 6 and groups[6] else ''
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
            ip_requests[ip].append((ts, uri, ua, device_id))
        elif '.' not in uri.split('/')[-1] or uri == '/':
            ip_requests[ip].append((ts, uri, ua, device_id))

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
            ts, uri, ua, _ = entry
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

def get_columns(cur, table):
    """查询表的所有列名，返回 set"""
    cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name=%s", (table,))
    return {r[0] for r in cur.fetchall()}


def analyze_database(today_start):
    """查询数据库，分析今日数据变化 — 自动适配可用列"""
    db_report = []

    try:
        sys.path.insert(0, SERVER_BACKEND)
        from db_config import get_conn
        conn = get_conn()
        cur = conn.cursor()

        cols = get_columns(cur, 'stations')

        # 1. 电台总数 & 活跃状态
        cur.execute("SELECT COUNT(*) FROM stations")
        total_stations = cur.fetchone()[0]
        if 'is_active' in cols:
            cur.execute("SELECT is_active, COUNT(*) FROM stations GROUP BY is_active ORDER BY is_active")
            rows = cur.fetchall()
            active_stations = sum(r[0] for r in rows if r[1])
            inactive_stations = total_stations - active_stations
        else:
            active_stations = inactive_stations = 'N/A'

        # 2. 今日新增电台
        cur.execute("SELECT COUNT(*) FROM stations WHERE created_at >= %s", (today_start,))
        new_stations = cur.fetchone()[0]

        # 3. 今日连通性检测
        if 'lastchecktime' in cols and 'lastcheckok' in cols:
            cur.execute("SELECT lastcheckok, COUNT(*) FROM stations WHERE lastchecktime >= %s GROUP BY lastcheckok", (today_start,))
            conn_rows = cur.fetchall()
            conn_ok = sum(r[0] for r in conn_rows if r[0])
            conn_fail = sum(r[0] for r in conn_rows if not r[0])
        else:
            conn_ok = conn_fail = 'N/A'

        # 4. 今日音频分析
        if 'audio_analyzed_at' in cols:
            cur.execute("SELECT COUNT(*) FROM stations WHERE audio_analyzed_at >= %s", (today_start,))
            audio_today = cur.fetchone()[0]
        else:
            audio_today = 'N/A'

        # 5. 今日响度测量
        if 'loudness_measured_at' in cols:
            cur.execute("SELECT COUNT(*) FROM stations WHERE loudness_measured_at >= %s", (today_start,))
            loudness_today = cur.fetchone()[0]
        else:
            loudness_today = 'N/A'

        # 6. 用户登录数
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='users'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*) FROM users WHERE last_login >= %s", (today_start,))
            users_active = cur.fetchone()[0]
        else:
            users_active = 'N/A'

        # 7. 收听历史今日统计
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_history'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*), COALESCE(SUM(duration), 0) FROM user_history WHERE played_at >= %s", (today_start,))
            hist_cnt, hist_dur = cur.fetchone()
            hist_dur_h = round(hist_dur / 3600, 1) if hist_dur else 0
        else:
            hist_cnt = hist_dur_h = 'N/A'

        # 8. 今日收藏变化（含收藏电台列表）
        fav_stations = []
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_favorites'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*) FROM user_favorites WHERE added_at >= %s", (today_start,))
            fav_added = cur.fetchone()[0]
            if fav_added > 0:
                cur.execute("""
                    SELECT s.name, COALESCE(u.name, u.email, '匿名用户') AS user_name, f.added_at
                    FROM user_favorites f
                    JOIN stations s ON s.id = f.station_id
                    LEFT JOIN users u ON u.id = f.user_id
                    WHERE f.added_at >= %s
                    ORDER BY f.added_at DESC
                """, (today_start,))
                fav_stations = cur.fetchall()
        else:
            fav_added = 'N/A'

        # 9. 今日最热电台 Top5
        top_stations = []
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_history'")
        if cur.fetchone()[0]:
            cur.execute("""
                SELECT s.name, SUM(h.duration) as total_dur
                FROM user_history h
                JOIN stations s ON s.id = h.station_id
                WHERE h.played_at >= %s AND h.duration > 0
                GROUP BY s.id, s.name
                ORDER BY total_dur DESC
                LIMIT 5
            """, (today_start,))
            top_stations = cur.fetchall()

        cur.close()
        conn.close()

        # 组装数据库报告
        db_report.append(f"  🗄️ 数据库快照")
        db_report.append(f"  {'─'*56}")
        db_report.append(f"    电台总数:     {total_stations}")
        if isinstance(active_stations, int):
            db_report.append(f"      ├ 活跃:     {active_stations}")
        if isinstance(inactive_stations, int):
            db_report.append(f"      └ 不活跃:   {inactive_stations}")
        db_report.append("")
        db_report.append(f"  📈 今日数据变化")
        db_report.append(f"  {'─'*56}")
        db_report.append(f"    新增电台:          {new_stations}")
        db_report.append(f"    连通性检测:        通过 {conn_ok}  |  失败 {conn_fail}")
        if isinstance(audio_today, int):
            db_report.append(f"    新做音频分析:       {audio_today}")
        if isinstance(loudness_today, int):
            db_report.append(f"    新做响度测量:       {loudness_today}")
        if isinstance(users_active, int):
            db_report.append(f"    活跃用户:           {users_active}")
        if isinstance(hist_cnt, int):
            db_report.append(f"    收听记录:           {hist_cnt} 条, 合计 {hist_dur_h} 小时")
        if isinstance(fav_added, int):
            db_report.append(f"    新增收藏:           {fav_added}")
            if fav_stations:
                for name, user_name, added_at in fav_stations[:15]:
                    fav_time = added_at.strftime('%H:%M') if hasattr(added_at, 'strftime') else str(added_at)[:5]
                    name_short = name[:35] + '...' if len(name) > 35 else name
                    db_report.append(f"      ⭐ {fav_time}  {name_short}  (by {user_name})")
                if len(fav_stations) > 15:
                    db_report.append(f"      ... 还有 {len(fav_stations) - 15} 条收藏记录")

        if top_stations:
            db_report.append("")
            db_report.append(f"  🔥 今日最受欢迎电台")
            db_report.append(f"  {'─'*56}")
            for i, (name, dur) in enumerate(top_stations, 1):
                dur_min = round(dur / 60, 1)
                name_short = name[:40] + '...' if len(name) > 40 else name
                db_report.append(f"    #{i}  {name_short}  ({dur_min} 分钟)")

    except Exception as e:
        db_report.append(f"  ⚠️ 数据库分析失败: {e}")

    return db_report


def generate_report(sessions, today_start, db_report=None):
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

    if db_report:
        report.extend(db_report)
        report.append("")
        report.append(f"{'='*60}")
        report.append("")

    if not sessions:
        report.append("  📭 今日暂无访问记录")
        return "\n".join(report)

    total_ips = len(set(s[0] for s in sessions))
    total_visits = len(sessions)
    total_requests = sum(len(s[4]) for s in sessions) if sessions else 0

    report.append(f"  📊 今日访问概览")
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

        # 收集该会话中所有不同设备 ID
        seen_devices = set()
        for _, _, _, dev_id in entries:
            if dev_id:
                seen_devices.add(dev_id)
        # 去重显示操作路径
        seen_uris = set()
        for ts, uri, _, _ in entries:
            rel = ts - start_ts
            time_mark = f"{rel//60:02d}:{rel%60:02d}"
            short = format_uri(uri)
            if short not in seen_uris:
                seen_uris.add(short)
                report.append(f"      ⏱ +{time_mark}  {short}")

        report.append(f"    浏览器: {ua[:60]}")
        if seen_devices:
            dev_list = ', '.join(sorted(seen_devices))
            report.append(f"    🆔 设备: {dev_list}")
        report.append("")

    return "\n".join(report)

def main():
    log_path = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"

    with open(log_path) as f:
        lines = f.readlines()

    ip_requests, today_start = parse_log(lines)
    sessions = analyze_sessions(ip_requests)

    # 数据库分析
    db_report = analyze_database(today_start)

    report = generate_report(sessions, today_start, db_report)

    print(report)

if __name__ == '__main__':
    main()
