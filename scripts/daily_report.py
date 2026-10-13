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

# ============================================================
# GeoLite2 离线地理位置查询（带 ip-api.com 在线降级）
# ============================================================
GEOIP_DB_PATH = "/home/ubuntu/GeoLite2-City.mmdb"
_ip_location_cache = {}
_geoip_reader = None

try:
    import geoip2.database
    _HAS_GEOIP = True
except ImportError:
    _HAS_GEOIP = False

try:
    import httpx
    _HAS_HTTPX = True
except ImportError:
    _HAS_HTTPX = False


def _get_geoip_reader():
    """惰性加载 GeoLite2 reader"""
    global _geoip_reader
    if _geoip_reader is None and os.path.exists(GEOIP_DB_PATH) and _HAS_GEOIP:
        try:
            _geoip_reader = geoip2.database.Reader(GEOIP_DB_PATH)
        except Exception:
            _geoip_reader = False  # 标记为不可用
    return _geoip_reader if _geoip_reader and _geoip_reader is not False else None


def lookup_ip_location(ip):
    """
    查询 IP 地理位置，返回 (country_code, country_name, city)
    优先 GeoLite2 离线数据库，降级到 ip-api.com 在线 API
    """
    if ip in _ip_location_cache:
        return _ip_location_cache[ip]

    # 私有/本地 IP 跳过
    if not ip or ip.startswith(("127.", "10.", "172.16.", "192.168.", "::1", "0.")):
        _ip_location_cache[ip] = ("", "", "")
        return ("", "", "")

    result = ("", "", "")

    # 1. GeoLite2 离线查询
    reader = _get_geoip_reader()
    if reader:
        try:
            response = reader.city(ip)
            cc = response.country.iso_code or ""
            cn = response.country.names.get("zh-CN", response.country.name or "")
            city = response.city.names.get("zh-CN", response.city.name or "")
            result = (cc, cn, city)
        except Exception:
            pass

    # 2. 降级到 ip-api.com 在线查询
    if not result[0] and _HAS_HTTPX:
        try:
            with httpx.Client(timeout=5.0) as client:
                resp = client.get(f"http://ip-api.com/json/{ip}?fields=countryCode,country,city")
                if resp.status_code == 200:
                    data = resp.json()
                    result = (data.get("countryCode", ""), data.get("country", ""), data.get("city", ""))
        except Exception:
            pass

    _ip_location_cache[ip] = result
    return result


# 常用国家代码 → 国旗 Emoji
_COUNTRY_FLAG = {
    "CN": "🇨🇳", "HK": "🇭🇰", "MO": "🇲🇴", "TW": "🇹🇼",
    "JP": "🇯🇵", "KR": "🇰🇷", "KP": "🇰🇵",
    "US": "🇺🇸", "GB": "🇬🇧", "CA": "🇨🇦", "AU": "🇦🇺", "NZ": "🇳🇿",
    "FR": "🇫🇷", "DE": "🇩🇪", "IT": "🇮🇹", "ES": "🇪🇸", "PT": "🇵🇹",
    "NL": "🇳🇱", "BE": "🇧🇪", "CH": "🇨🇭", "AT": "🇦🇹",
    "RU": "🇷🇺", "UA": "🇺🇦", "PL": "🇵🇱", "CZ": "🇨🇿",
    "SE": "🇸🇪", "NO": "🇳🇴", "DK": "🇩🇰", "FI": "🇫🇮",
    "IN": "🇮🇳", "SG": "🇸🇬", "MY": "🇲🇾", "TH": "🇹🇭",
    "VN": "🇻🇳", "ID": "🇮🇩", "PH": "🇵🇭", "KR": "🇰🇷",
    "BR": "🇧🇷", "AR": "🇦🇷", "MX": "🇲🇽",
    "ZA": "🇿🇦", "EG": "🇪🇬", "NG": "🇳🇬", "KE": "🇰🇪",
    "IL": "🇮🇱", "SA": "🇸🇦", "AE": "🇦🇪", "TR": "🇹🇷",
    "GR": "🇬🇷", "IE": "🇮🇪",
}


def format_location(ip):
    """格式化地理位置为可读字符串"""
    cc, cn, city = lookup_ip_location(ip)
    if not cc:
        return ""
    flag = _COUNTRY_FLAG.get(cc, "")
    parts = [p for p in (flag, cn, city) if p]
    return "  " + " ".join(parts) if parts else ""

def parse_log(lines):
    """解析日志，按IP分组合话"""
    # 日志格式: combined + "$cookie_br_device" (可选)
    pat = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d+) (\d+) "[^"]*" "([^"]*)"(?: "([^"]*)")?')
    ip_requests = defaultdict(list)

    # 获取过去24小时的时间窗口
    now_bj = datetime.now(BJ)
    window_start = now_bj - timedelta(hours=24)
    window_start_ts = window_start.timestamp()
    now_ts = now_bj.timestamp()

    for line in lines:
        m = pat.match(line)
        if not m:
            continue
        groups = m.groups()
        ip, time_str, request, status, _, ua = groups[:6]
        device_id = groups[6] if len(groups) > 6 and groups[6] else ''
        try:
            # 解析日志时间（格式如 26/May/2026:18:29:17 +0800）
            # 注意：timezone 偏移必须扣除，否则 +0800 会被误作 UTC
            parts = time_str.split()
            dt_part = parts[0]  # 26/May/2026:18:29:17
            tz_part = parts[1] if len(parts) > 1 else "+0800"
            tz_offset = int(tz_part[:3]) * 3600  # +08 → 28800 秒
            dt_naive = datetime.strptime(dt_part, '%d/%b/%Y:%H:%M:%S')
            # timegm 将 naive dt 当作 UTC → 再减去时区偏移得到真实 UTC 时间戳
            ts = calendar.timegm(dt_naive.timetuple()) - tz_offset
        except:
            continue
        # 只统计过去24小时数据（留 60s 余量处理时钟偏差）
        if ts < window_start_ts or ts > now_ts + 60:
            continue
        if status not in ('200', '304', '206'):
            continue
        method, uri = request.split(' ')[:2]
        # 只统计API/页面/代理请求
        if any(uri.startswith(p) for p in ['/api/', '/health', '/proxy/']):
            ip_requests[ip].append((ts, uri, ua, device_id))
        elif '.' not in uri.split('/')[-1] or uri == '/':
            ip_requests[ip].append((ts, uri, ua, device_id))

    return ip_requests, window_start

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


def analyze_database(window_start):
    """查询数据库，分析过去24小时数据变化 — 自动适配可用列"""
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
            active_stations = sum(r[1] for r in rows if r[0])
            inactive_stations = total_stations - active_stations
        else:
            active_stations = inactive_stations = 'N/A'

        # 2. 过去24小时新增电台
        cur.execute("SELECT COUNT(*) FROM stations WHERE created_at >= %s", (window_start,))
        new_stations = cur.fetchone()[0]

        # 3. 过去24小时连通性检测
        if 'lastchecktime' in cols and 'lastcheckok' in cols:
            cur.execute("SELECT lastcheckok, COUNT(*) FROM stations WHERE lastchecktime >= %s GROUP BY lastcheckok", (window_start,))
            conn_rows = cur.fetchall()
            conn_ok = sum(r[0] for r in conn_rows if r[0])
            conn_fail = sum(r[0] for r in conn_rows if not r[0])
        else:
            conn_ok = conn_fail = 'N/A'

        # 4. 过去24小时音频分析
        if 'audio_analyzed_at' in cols:
            cur.execute("SELECT COUNT(*) FROM stations WHERE audio_analyzed_at >= %s", (window_start,))
            audio_today = cur.fetchone()[0]
        else:
            audio_today = 'N/A'

        # 5. 过去24小时响度测量
        if 'loudness_measured_at' in cols:
            cur.execute("SELECT COUNT(*) FROM stations WHERE loudness_measured_at >= %s", (window_start,))
            loudness_today = cur.fetchone()[0]
        else:
            loudness_today = 'N/A'

        # 6. 用户登录数
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='users'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*) FROM users WHERE last_login >= %s", (window_start,))
            users_active = cur.fetchone()[0]
        else:
            users_active = 'N/A'

        # 7. 过去24小时收听历史
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_history'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*), COALESCE(SUM(duration), 0) FROM user_history WHERE played_at >= %s", (window_start,))
            hist_cnt, hist_dur = cur.fetchone()
            hist_dur_h = round(hist_dur / 3600, 1) if hist_dur else 0
        else:
            hist_cnt = hist_dur_h = 'N/A'

        # 8. 过去24小时收藏变化（含收藏电台列表）
        fav_stations = []
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_favorites'")
        if cur.fetchone()[0]:
            cur.execute("SELECT COUNT(*) FROM user_favorites WHERE added_at >= %s", (window_start,))
            fav_added = cur.fetchone()[0]
            if fav_added > 0:
                cur.execute("""
                    SELECT s.name, COALESCE(u.name, u.email, '匿名用户') AS user_name, f.added_at
                    FROM user_favorites f
                    JOIN stations s ON s.id = f.station_id
                    LEFT JOIN users u ON u.id = f.user_id
                    WHERE f.added_at >= %s
                    ORDER BY f.added_at DESC
                """, (window_start,))
                fav_stations = cur.fetchall()
        else:
            fav_added = 'N/A'

        # 9. 过去24小时最热电台 Top20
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
                LIMIT 20
            """, (window_start,))
            top_stations = cur.fetchall()

        # 10. 按端分类统计（Web vs App）
        client_stats = []
        client_top_stations = {}
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_history'")
        if cur.fetchone()[0]:
            # 检查 users 表是否有 device_id 字段
            cur.execute("SELECT COUNT(*) FROM information_schema.columns WHERE table_name='users' AND column_name='device_id'")
            has_device_id = cur.fetchone()[0] > 0
            
            if has_device_id:
                # 按端分类统计
                cur.execute("""
                    SELECT 
                        CASE WHEN u.device_id LIKE 'web-%%' THEN 'Web' ELSE 'App' END as client_type,
                        COUNT(DISTINCT uh.user_id) as unique_users,
                        COUNT(*) as record_count,
                        COALESCE(SUM(uh.duration), 0) as total_duration
                    FROM user_history uh
                    JOIN users u ON u.id = uh.user_id
                    WHERE uh.played_at >= %s
                    GROUP BY client_type;
                """, (window_start,))
                client_stats = cur.fetchall()
                
                # 按端分类 Top 电台
                cur.execute("""
                    SELECT 
                        CASE WHEN u.device_id LIKE 'web-%%' THEN 'Web' ELSE 'App' END as client_type,
                        s.name, SUM(uh.duration) as total_dur
                    FROM user_history uh
                    JOIN users u ON u.id = uh.user_id
                    JOIN stations s ON s.id = uh.station_id
                    WHERE uh.played_at >= %s AND uh.duration > 0
                    GROUP BY client_type, s.id, s.name
                    ORDER BY client_type, total_dur DESC;
                """, (window_start,))
                top_rows = cur.fetchall()
                # 按 client_type 分组
                for client_type, name, dur in top_rows:
                    if client_type not in client_top_stations:
                        client_top_stations[client_type] = []
                    if len(client_top_stations[client_type]) < 5:
                        client_top_stations[client_type].append((name, dur))

        # 11. 用户行为详细分析（登录用户 + 收听详情）
        user_behaviors = []
        cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_name='user_history'")
        if cur.fetchone()[0]:
            # 检查是否有 user_id 字段
            cur.execute("SELECT COUNT(*) FROM information_schema.columns WHERE table_name='user_history' AND column_name='user_id'")
            has_user_id = cur.fetchone()[0] > 0
            
            if has_user_id:
                # 查询过去24小时有收听记录的用户及其行为
                cur.execute("""
                    SELECT 
                        u.id as user_id,
                        COALESCE(u.name, u.email, '匿名用户') as user_name,
                        uh.station_id,
                        s.name as station_name,
                        SUM(uh.duration) as total_duration,
                        COUNT(*) as listen_count,
                        MIN(uh.played_at) as first_listen,
                        MAX(uh.played_at) as last_listen
                    FROM user_history uh
                    LEFT JOIN users u ON u.id = uh.user_id
                    LEFT JOIN stations s ON s.id = uh.station_id
                    WHERE uh.played_at >= %s AND uh.duration > 0
                    GROUP BY u.id, u.name, u.email, uh.station_id, s.name
                    ORDER BY total_duration DESC
                """, (window_start,))
                user_behavior_rows = cur.fetchall()
                
                # 按用户分组
                user_groups = defaultdict(list)
                total_duration_by_user = {}
                for row in user_behavior_rows:
                    user_id, user_name, station_id, station_name, dur, count, first, last = row
                    user_groups[user_name].append({
                        'station': station_name or '未知电台',
                        'duration': dur,
                        'count': count,
                        'first': first,
                        'last': last,
                    })
                    total_duration_by_user[user_name] = total_duration_by_user.get(user_name, 0) + dur
                
                # 按总时长排序
                sorted_users = sorted(total_duration_by_user.items(), key=lambda x: -x[1])
                
                for user_name, total_dur in sorted_users[:20]:  # 最多展示 20 个用户
                    total_min = round(total_dur / 60, 1)
                    behaviors = user_groups[user_name]
                    
                    # 生成通俗描述
                    desc_parts = []
                    if len(behaviors) == 1:
                        b = behaviors[0]
                        desc_parts.append(f"收听了 {b['station']}，共 {b['count']} 次，累计 {round(b['duration']/60, 1)} 分钟")
                    else:
                        # 多电台用户
                        top_3 = sorted(behaviors, key=lambda x: -x['duration'])[:3]
                        stations_list = ', '.join([f"'{b['station'][:20]}'" for b in top_3])
                        desc_parts.append(f"收听了 {len(behaviors)} 个电台，包括 {stations_list} 等")
                        total_records = sum(b['count'] for b in behaviors)
                        desc_parts.append(f"共 {total_records} 条收听记录")
                    
                    first_time = behaviors[0]['first'].strftime('%H:%M') if hasattr(behaviors[0]['first'], 'strftime') else str(behaviors[0]['first'])[:5]
                    last_time = behaviors[-1]['last'].strftime('%H:%M') if hasattr(behaviors[-1]['last'], 'strftime') else str(behaviors[-1]['last'])[:5]
                    desc_parts.append(f"活跃时段 {first_time} ~ {last_time}")
                    
                    user_behaviors.append({
                        'name': user_name,
                        'total_minutes': total_min,
                        'description': '；'.join(desc_parts),
                    })
        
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
        db_report.append(f"  📈 过去24小时数据变化")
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
            db_report.append(f"  🔥 过去24小时最受欢迎电台")
            db_report.append(f"  {'─'*56}")
            for i, (name, dur) in enumerate(top_stations, 1):
                dur_min = round(dur / 60, 1)
                name_short = name[:40] + '...' if len(name) > 40 else name
                db_report.append(f"    #{i}  {name_short}  ({dur_min} 分钟)")

        # 新增：各端访问统计
        if client_stats:
            db_report.append("")
            db_report.append(f"  📊 各端访问统计")
            db_report.append(f"  {'─'*56}")
            for client_type, unique_users, record_count, total_duration in client_stats:
                dur_h = round(total_duration / 3600, 1)
                if client_type == 'Web':
                    icon = '🌐'
                else:
                    icon = '📱'
                db_report.append(f"    {icon} {client_type} 端")
                db_report.append(f"      独立用户: {unique_users}")
                db_report.append(f"      收听记录: {record_count} 条, 合计 {dur_h} 小时")
                db_report.append("")
            
            # 各端 Top 电台
            if client_top_stations:
                db_report.append(f"  🔥 最受欢迎电台（各端）")
                db_report.append(f"  {'─'*56}")
                for client_type in ['Web', 'App']:
                    if client_type in client_top_stations and client_top_stations[client_type]:
                        if client_type == 'Web':
                            icon = '🌐'
                        else:
                            icon = '📱'
                        db_report.append(f"    {icon} {client_type}:")
                        for i, (name, dur) in enumerate(client_top_stations[client_type], 1):
                            dur_min = round(dur / 60, 1)
                            name_short = name[:40] + '...' if len(name) > 40 else name
                            db_report.append(f"      #{i}  {name_short}  ({dur_min} 分钟)")
                        db_report.append("")

        # 新增：用户行为详细分析
        if user_behaviors:
            db_report.append("")
            db_report.append(f"  👤 用户收听行为详情")
            db_report.append(f"  {'─'*56}")
            for i, ub in enumerate(user_behaviors, 1):
                db_report.append(f"    #{i}  {ub['name']}  （累计 {ub['total_minutes']} 分钟）")
                db_report.append(f"       {ub['description']}")
                db_report.append("")

    except Exception as e:
        db_report.append(f"  ⚠️ 数据库分析失败: {e}")

    return db_report


def generate_report(sessions, window_start, db_report=None):
    """生成报告文本"""
    yesterday_str = (window_start + timedelta(hours=12)).strftime('%Y-%m-%d')
    report = []
    report.append(f"")
    report.append(f"{'='*60}")
    report.append(f"  寰宇听风 · 昨日用户访问分析")
    report.append(f"  日期: {yesterday_str}")
    report.append(f"  生成时间: {datetime.now(BJ).strftime('%H:%M:%S')}")
    report.append(f"{'='*60}")
    report.append("")

    if db_report:
        report.extend(db_report)
        report.append("")
        report.append(f"{'='*60}")
        report.append("")

    if not sessions:
        report.append(f"  📭 昨日 Web 端暂无浏览器访问记录（仅统计数据库登录/收听数据）")
        report.append(f"  💡 提示：App 端用户通过数据库 user_history 表统计，已包含在上方各端访问统计中")
        return "\n".join(report)

    total_ips = len(set(s[0] for s in sessions))
    total_visits = len(sessions)
    total_requests = sum(len(s[4]) for s in sessions) if sessions else 0

    report.append(f"  📊 昨日访问概览")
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

        loc_str = format_location(ip)
        report.append(f"  #{idx}  {device}  {ip}{loc_str}")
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
    log_base = sys.argv[1] if len(sys.argv) > 1 else "/var/log/nginx/access.log"
    
    # 读取当前日志和前一天轮转的日志，覆盖完整 24 小时
    log_files = [log_base]
    rotated = log_base + ".1"
    if rotated != log_base and os.path.exists(rotated):
        log_files.append(rotated)
    
    all_lines = []
    for lf in log_files:
        with open(lf) as f:
            all_lines.extend(f.readlines())
    
    lines = all_lines

    ip_requests, window_start = parse_log(lines)
    sessions = analyze_sessions(ip_requests)

    # 数据库分析
    db_report = analyze_database(window_start)

    report = generate_report(sessions, window_start, db_report)

    print(report)

if __name__ == '__main__':
    main()
