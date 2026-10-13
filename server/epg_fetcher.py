"""
epg_fetcher.py — EPG 节目表获取模块

从多个来源获取电台节目时间表，存入 station_schedules 表。

来源：
  - Layer AC: AzuraCast 原生 API（/api/station/{id}/schedule）
  - Layer QT: 蜻蜓FM API（webapi.qtfm.cn）
  - Layer RB: Radio-Browser API（de1.api.radio-browser.info）
  - Layer SR: Sveriges Radio 官方 API（api.sr.se，单日节目表）
  - Layer BBC: BBC 节目表（已有，在 epg_adapters.py）
"""
import asyncio
import json
import logging
import re
import subprocess
from datetime import datetime, timezone, timedelta
from typing import Optional
from urllib.parse import urlparse

import aiohttp

logger = logging.getLogger("epg_fetcher")


# ============================================================
# DB 工具
# ============================================================

def _upsert_schedule(station_uuid: str, programs: list, timezone_str: str,
                     source: str, source_url: str = "", conn=None):
    """写入/更新 station_schedules。

    可传入复用连接 conn（避免反复新建连接导致 SSL 断开），
    不传时自动创建新连接。
    """
    from db_config import get_conn
    import psycopg2

    own_conn = False
    if conn is None:
        conn = get_conn()
        own_conn = True

    try:
        with conn.cursor() as cur:
            cur.execute("""
                INSERT INTO station_schedules
                    (station_uuid, programs, timezone, source, source_url, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, NOW(), NOW())
                ON CONFLICT (station_uuid) DO UPDATE SET
                    programs = EXCLUDED.programs,
                    timezone = COALESCE(NULLIF(EXCLUDED.timezone, ''), station_schedules.timezone),
                    source = EXCLUDED.source,
                    source_url = EXCLUDED.source_url,
                    updated_at = NOW()
            """, (station_uuid, json.dumps(programs, ensure_ascii=False),
                  timezone_str, source, source_url))
        conn.commit()
        return True
    except Exception as e:
        logger.error(f"[epg] upsert 失败 {station_uuid}: {e}")
        if own_conn:
            conn.rollback()
        return False
    finally:
        if own_conn:
            conn.close()


# ============================================================
# 工具：subprocess curl 请求 JSON
# ============================================================

def _normalize_ts(ts: str) -> str:
    """将时间戳统一为 ISO 8601 格式"""
    if not ts:
        return ""
    # 纯数字 → Unix 时间戳 → ISO
    if ts.isdigit() and len(ts) >= 10:
        try:
            return datetime.fromtimestamp(int(ts), tz=timezone.utc).isoformat()
        except: pass
    # 已含 T → ISO 格式，规范化
    if "T" in ts:
        return ts
    # HH:MM 格式 → ISO 今日
    if ":" in ts and len(ts) <= 5:
        parts = ts.split(":")
        h, m = int(parts[0]), int(parts[1])
        now = datetime.now(timezone.utc)
        base = now.replace(hour=h, minute=m, second=0, microsecond=0)
        return base.isoformat()
    return ts


def _curl_json_sync(url: str, timeout: int = 8) -> Optional[dict | list]:
    """同步 curl 获取 JSON 响应（服务器上 subprocess.run 稳定可用）"""
    try:
        r = subprocess.run(
            ["curl", "-s", "--max-time", str(timeout), url, "-k"],
            capture_output=True, timeout=timeout + 2
        )
        if r.returncode == 0 and r.stdout:
            return json.loads(r.stdout.decode())
    except: pass
    return None


async def _curl_json(url: str, timeout: int = 8) -> Optional[dict | list]:
    """异步包装 _curl_json_sync（用 run_in_executor 避免 asyncio subprocess 问题）"""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, _curl_json_sync, url, timeout)


# ============================================================
# Layer AC: AzuraCast 节目表
# ============================================================

async def _probe_web_url(host_port: str, cached_web_url: str) -> str:
    """
    探测 AzuraCast 实例的正确 web URL
    缓存中的 web_url 可能包含错误的流端口，需要尝试多个 URL
    """
    candidates = [cached_web_url]

    # 提取 hostname（去掉端口）
    from urllib.parse import urlparse
    parsed = urlparse(cached_web_url)
    hostname = parsed.hostname
    if hostname:
        # 如果缓存 URL 用了流端口，添加默认端口备选
        port = parsed.port
        if port and port not in (80, 443):
            candidates.insert(0, f"https://{hostname}/api/nowplaying")
            candidates.append(f"http://{hostname}/api/nowplaying")
        else:
            candidates.append(f"{parsed.scheme}://{hostname}/api/nowplaying")

    for url in candidates:
        data = await _curl_json(url, 6)
        if data and isinstance(data, list):
            base = url[:url.rfind("/api/nowplaying")]
            return base

    return cached_web_url  # 全部失败返回原值


async def fetch_azuracast_schedules(host_port: str, web_url: str) -> list[dict]:
    """
    从 AzuraCast 实例获取所有电台的节目表

    返回: [{station_name, station_uuid, programs: [{start, end, title}], timezone}]
    """
    # 0) 探测正确的 web URL
    web_url = await _probe_web_url(host_port, web_url)

    # 1) 获取 nowplaying 列表（包含各电台的 ID 和短码）
    np_url = f"{web_url}/api/nowplaying"
    np_data = await _curl_json(np_url, 10)
    if not np_data or not isinstance(np_data, list):
        logger.warning(f"[ac] {host_port} /api/nowplaying 无数据 (tried {web_url})")
        return []

    results = []
    for entry in np_data:
        station_info = entry.get("station", {})
        az_id = station_info.get("id")
        shortcode = station_info.get("shortcode", "")
        station_name = station_info.get("name", "")

        if not az_id:
            continue

        # 2) 获取该电台的节目表
        sched_url = f"{web_url}/api/station/{az_id}/schedule"
        sched_data = await _curl_json(sched_url, 8)

        if not sched_data or not isinstance(sched_data, list):
            continue

        # 解析节目
        programs = []
        detected_tz = ""
        for item in sched_data:
            start_ts = _normalize_ts(str(item.get("start_timestamp") or ""))
            end_ts = _normalize_ts(str(item.get("end_timestamp") or ""))
            title = str(item.get("title") or "").strip()
            if not title:
                continue

            # 提取时区偏移
            if start_ts and not detected_tz:
                tz_match = re.search(r'([+-]\d{2}:\d{2})$', start_ts)
                if tz_match:
                    detected_tz = tz_match.group(1)  # 仅保存偏移部分如 "+00:00"
                else:
                    detected_tz = "UTC"

            programs.append({
                "start": start_ts,
                "end": end_ts,
                "title": title,
                "description": (item.get("description") or "").strip(),
                "type": item.get("type") or "",
            })

        if programs:
            # 排序
            programs.sort(key=lambda p: p["start"])

            # 时区推断
            timezone_str = detected_tz if detected_tz else "UTC"

            results.append({
                "station_name": station_name,
                "shortcode": shortcode,
                "programs": programs,
                "timezone": timezone_str,
                "az_id": az_id,
            })

    logger.info(f"[ac] {host_port}: {len(results)} 个电台有节目表")
    return results


# ============================================================
# Layer QT: 蜻蜓FM 节目表
# ============================================================

# 蜻蜓FM API 基础
_QT_API_PC = "https://webapi.qtfm.cn/api/pc/radio"
_QT_API_CHANNELS = "https://rapi.qtfm.cn/channels"
_QT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.qtfm.cn/",
    "Origin": "https://www.qtfm.cn",
}

# 已知蜻蜓FM频道 ID（从之前的探索中获取）
_QT_KNOWN_IDS: dict[str, int] = {}


def _search_qtfm_sync(name: str) -> Optional[int]:
    """同步版搜索蜻蜓FM频道 ID"""
    try:
        r = subprocess.run(
            ["curl", "-s", "--max-time", "8",
             f"{_QT_API_CHANNELS}?keyword={name}",
             "-H", f"Referer: {_QT_HEADERS['Referer']}",
             "-H", f"User-Agent: {_QT_HEADERS['User-Agent']}"],
            capture_output=True, timeout=10
        )
        if r.returncode == 0 and r.stdout:
            data = json.loads(r.stdout.decode())
            channels = data.get("data", {}).get("list", []) if isinstance(data, dict) else []
            if not channels and isinstance(data, list):
                channels = data
            if channels:
                cid = channels[0].get("id")
                if cid:
                    return int(cid)
    except: pass
    return None


async def search_qtfm_channel(name: str) -> Optional[int]:
    """通过频道名称搜索蜻蜓FM频道 ID"""
    if name in _QT_KNOWN_IDS:
        return _QT_KNOWN_IDS[name]

    loop = asyncio.get_event_loop()
    cid = await loop.run_in_executor(None, _search_qtfm_sync, name)
    if cid:
        _QT_KNOWN_IDS[name] = cid
    return cid


def _fetch_qtfm_sync(channel_id: int) -> Optional[dict]:
    """同步版获取蜻蜓FM频道节目表"""
    url = f"{_QT_API_PC}/{channel_id}"
    try:
        r = subprocess.run(
            ["curl", "-s", "--max-time", "8", url,
             "-H", f"Referer: {_QT_HEADERS['Referer']}",
             "-H", f"User-Agent: {_QT_HEADERS['User-Agent']}"],
            capture_output=True, timeout=10
        )
        if r.returncode == 0 and r.stdout:
            data = json.loads(r.stdout.decode())
            album = data.get("album", {}) or data.get("data", {}).get("album", {})
            pList = data.get("pList", {}) or data.get("data", {}).get("pList", {})

            nowplaying = album.get("nowplaying", {})
            title = album.get("title", "")

            weekly = {}
            for day_str, programs in pList.items():
                day_progs = []
                for p in programs:
                    day_progs.append({
                        "start": p.get("start_time", ""),
                        "end": p.get("end_time", ""),
                        "title": p.get("title", ""),
                        "broadcaster": p.get("broadcasters", [{}])[0].get("username", "")
                        if p.get("broadcasters") else "",
                    })
                weekly[day_str] = day_progs

            return {
                "nowplaying": {
                    "name": nowplaying.get("name", ""),
                    "start_time": nowplaying.get("start_time", ""),
                    "end_time": nowplaying.get("end_time", ""),
                } if nowplaying else None,
                "weekly_schedule": weekly,
                "title": title,
            }
    except: pass
    return None


async def fetch_qtfm_schedule(channel_id: int) -> Optional[dict]:
    """获取蜻蜓FM频道节目表（通过同步线程）"""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, _fetch_qtfm_sync, channel_id)


def _qtfm_weekly_to_programs(weekly: dict) -> list[dict]:
    """
    将蜻蜓FM 7天节目表转换为统一 programs 格式

    输出: [{start: "HH:MM", end: "HH:MM", title, day_of_week}]
    """
    programs = []
    day_map = {"1": "周日", "2": "周一", "3": "周二", "4": "周三",
               "5": "周四", "6": "周五", "7": "周六"}
    for day_str, day_progs in weekly.items():
        for p in day_progs:
            programs.append({
                "day_of_week": int(day_str),
                "day_label": day_map.get(day_str, f"Day{day_str}"),
                "start": p["start"],
                "end": p["end"],
                "title": p["title"],
                "broadcaster": p.get("broadcaster", ""),
            })
    return programs


# ============================================================
# 统一入口：更新某电台的 EPG
# ============================================================

async def update_station_epg(station_uuid: str, station_name: str,
                             url_resolved: str, homepage: str,
                             force_azuracast_host: str = "") -> bool:
    """
    尝试各种来源获取电台 EPG 并写入数据库
    返回是否成功
    """
    programs = []
    timezone_str = ""
    source = ""
    source_url = ""

    # --- 尝试 AzuraCast ---
    if force_azuracast_host:
        # 已知 AzuraCast host，直接查 nowplaying 找到本电台的 schedule
        pass  # 由批量更新统一处理

    # 从 url 中提取 host:port 查缓存
    host_port = _url_to_host_port(url_resolved)
    if host_port:
        # 检查 AzuraCast 缓存
        cache = _load_azuracast_cache()
        ac_info = cache.get(host_port, {})
        if ac_info.get("web_url"):
            web_url = ac_info["web_url"]
            schedules = await fetch_azuracast_schedules(host_port, web_url)
            for sched in schedules:
                if station_name.lower() in sched["station_name"].lower() \
                        or sched["station_name"].lower() in station_name.lower():
                    programs = sched["programs"]
                    timezone_str = sched["timezone"]
                    source = "azuracast_api"
                    source_url = f"{web_url}/api/station/{sched['az_id']}/schedule"
                    break

    # --- 尝试蜻蜓FM ---
    if not programs:
        # 检查是否有已知的蜻蜓ID
        qingting_id = _find_qtfm_id(station_name, homepage)
        if qingting_id:
            qt_data = await fetch_qtfm_schedule(qingting_id)
            if qt_data and qt_data.get("weekly_schedule"):
                programs = _qtfm_weekly_to_programs(qt_data["weekly_schedule"])
                timezone_str = "Asia/Shanghai"
                source = "qingting_api"
                source_url = f"{_QT_API_PC}/{qingting_id}"

    # --- 写入数据库 ---
    if programs:
        return _upsert_schedule(station_uuid, programs, timezone_str, source, source_url)
    return False


# ============================================================
# 辅助函数
# ============================================================

def _url_to_host_port(url: str) -> str:
    """解析 URL 为 host:port"""
    try:
        p = urlparse(url.split(";")[0].strip())
        port = p.port or (443 if p.scheme == "https" else 80)
        return f"{p.hostname}:{port}"
    except:
        return ""


def _load_azuracast_cache() -> dict:
    """加载 AzuraCast 缓存文件"""
    try:
        with open("/home/ubuntu/azuracast_hosts_cache.json") as f:
            return json.load(f)
    except:
        return {}


_QT_STATION_MAP: dict[str, int] = {}
def _find_qtfm_id(station_name: str, homepage: str) -> Optional[int]:
    """查找已知的蜻蜓FM频道 ID"""
    # 从 homepage 检查
    if homepage and "qtfm.cn" in homepage:
        m = re.search(r'/radio/(\d+)', homepage)
        if m:
            return int(m.group(1))

    # 从已知映射检查
    name_lower = station_name.lower().strip()
    if name_lower in _QT_STATION_MAP:
        return _QT_STATION_MAP[name_lower]

    return None


# ============================================================
# Layer RB: Radio-Browser API
# ============================================================
# Radio-Browser 是一个免费的全球电台数据库，提供电台搜索和节目表信息。
# API 文档: https://api.radio-browser.info/
# 服务器列表: de1, de2, at1, nl1, us1 等

_RB_SERVERS = [
    "https://de1.api.radio-browser.info",
    "https://de2.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
]

_RB_USER_AGENT = "BreezeRadio-EPG/1.0"


async def _rb_get(session: aiohttp.ClientSession, path: str,
                  server_idx: int = 0) -> Optional[dict | list]:
    """调用 Radio-Browser API，自动重试多台服务器"""
    for offset in range(len(_RB_SERVERS)):
        idx = (server_idx + offset) % len(_RB_SERVERS)
        url = f"{_RB_SERVERS[idx]}{path}"
        try:
            async with session.get(url, headers={"User-Agent": _RB_USER_AGENT},
                                   timeout=aiohttp.ClientTimeout(total=15)) as resp:
                if resp.status == 200:
                    return await resp.json()
                logger.debug(f"  RB {_RB_SERVERS[idx]}: HTTP {resp.status}")
        except Exception as e:
            logger.debug(f"  RB {_RB_SERVERS[idx]}: {e}")
    return None


async def search_radiobrowser_station(session: aiohttp.ClientSession,
                                       name: str) -> Optional[dict]:
    """按名称搜索 Radio-Browser 电台，返回最佳匹配"""
    import urllib.parse
    encoded = urllib.parse.quote(name)
    results = await _rb_get(session, f"/json/stations/byname/{encoded}?limit=5&hidebroken=true")
    if not results or not isinstance(results, list) or len(results) == 0:
        return None

    # 精确匹配优先
    name_lower = name.lower().strip()
    for r in results:
        if r.get("name", "").lower().strip() == name_lower:
            return r

    # 子串匹配
    for r in results:
        rb_name = r.get("name", "").lower().strip()
        if name_lower in rb_name or rb_name in name_lower:
            return r

    # 返回第一个结果
    return results[0]


async def fetch_radiobrowser_schedule(station_name: str,
                                       homepage: str = "",
                                       country: str = "") -> Optional[list]:
    """
    从 Radio-Browser 获取电台节目表。

    返回格式: [{"title": "节目名", "start": "HH:MM", "end": "HH:MM",
                "day_of_week": "Monday", "description": "..."}, ...]
    或 None（无节目表）
    """
    import asyncio

    async with aiohttp.ClientSession() as session:
        # 1. 搜索电台
        station_info = await search_radiobrowser_station(session, station_name)
        if not station_info:
            logger.debug(f"  RB: 未找到电台 '{station_name}'")
            return None

        station_uuid = station_info.get("stationuuid")
        if not station_uuid:
            return None

        logger.debug(f"  RB: 匹配到 {station_info.get('name')} (uuid={station_uuid})")

        # 2. 获取节目表
        schedules = await _rb_get(session,
            f"/json/stations/byuuid/{station_uuid}")
        if not schedules or not isinstance(schedules, list) or len(schedules) == 0:
            return None

        # Radio-Browser 的 schedule 字段在 station 详情中
        # 有些电台有 "schedule" 数组
        station_detail = schedules[0] if isinstance(schedules, list) else schedules

        # 检查是否有节目表数据
        # Radio-Browser 的节目表格式不统一，部分电台有 "schedule" 字段
        raw_schedule = station_detail.get("schedule", [])
        if not raw_schedule:
            return None

        # 3. 解析节目表
        programs = []
        for item in raw_schedule:
            if isinstance(item, dict):
                programs.append({
                    "title": item.get("title", item.get("name", "")),
                    "start": item.get("start_time", item.get("start", "")),
                    "end": item.get("end_time", item.get("end", "")),
                    "day_of_week": item.get("day", item.get("day_of_week", "")),
                    "description": item.get("description", ""),
                })

        return programs if programs else None


# ============================================================
# Layer SR: Sveriges Radio 节目表
# ============================================================
# SR 官方 API: https://api.sr.se/api/v2
# 注意：SR 官方声明该 API "不再积极维护但仍可用"。
# 特点：免费、无需 key、无鉴权；节目表为单日查询（按频道+日期）。
# 参考文档: https://api.sr.se/api/documentation

_SR_API_BASE = "https://api.sr.se/api/v2"
_SR_TZ = "Europe/Stockholm"
_SR_CHANNEL_MAP_CACHE: dict[str, int] = {}  # {名称小写: channel_id} 进程内缓存


def _sr_fetch_json(url: str, timeout: int = 12) -> Optional[dict]:
    """SR API 请求（subprocess curl，服务器上稳定）"""
    return _curl_json_sync(url, timeout)


async def fetch_sr_channels() -> dict[str, int]:
    """获取 SR 全部频道 → {名称小写: channel_id}（带进程内缓存）"""
    if _SR_CHANNEL_MAP_CACHE:
        return _SR_CHANNEL_MAP_CACHE

    data = _sr_fetch_json(f"{_SR_API_BASE}/channels?format=json&size=500")
    if not data or not isinstance(data, dict):
        return {}
    mapping = {}
    for ch in data.get("channels", []) or []:
        name = (ch.get("name") or "").strip()
        if name and ch.get("id"):
            mapping[name.lower()] = int(ch["id"])
    if mapping:
        _SR_CHANNEL_MAP_CACHE.update(mapping)
    return mapping


def _sr_ts_to_iso(ts: str) -> str:
    """SR 时间戳 → ISO 8601 UTC

    实测 SR 返回 .NET 格式 "/Date(1788300000000)/"（内部为 Unix 毫秒），
    其它格式（ISO 8601 / HH:MM）交给 _normalize_ts。
    """
    if not ts:
        return ""
    m = re.match(r'/Date\((\d+)([+-]\d{4})?\)/', ts)
    if m:
        ms = int(m.group(1))
        try:
            return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat()
        except (ValueError, OSError):
            return ""
    return _normalize_ts(ts)


def _sr_schedule_sync(channel_id: int, date_str: str) -> Optional[list]:
    """同步获取 SR 频道某日节目表 → 统一 programs 格式

    注意：实测返回字段是顶层 "schedule" 数组（非文档写的 "scheduledepisodes"），
    元素含 title/description/starttimeutc/endtimeutc（.NET 时间戳格式）。
    """
    url = (f"{_SR_API_BASE}/scheduledepisodes"
           f"?channelid={channel_id}&date={date_str}&format=json&size=500")
    data = _sr_fetch_json(url)
    if not data or not isinstance(data, dict):
        return None

    # 失败响应形如 {"type":"error",...}，无节目数据
    items = data.get("schedule") or data.get("scheduledepisodes")
    if not isinstance(items, list):
        return None

    programs = []
    for ep in items:
        title = (ep.get("title") or "").strip()
        if not title:
            continue
        start_iso = _sr_ts_to_iso(str(ep.get("starttimeutc") or ""))
        programs.append({
            "start": start_iso,
            "end": _sr_ts_to_iso(str(ep.get("endtimeutc") or "")),
            "title": title,
            "description": (ep.get("description") or "").strip(),
        })
    if not programs:
        return None
    # 去掉 start 为空（无法排序）的项
    programs = [p for p in programs if p["start"]]
    if not programs:
        return None
    programs.sort(key=lambda p: p["start"])
    return programs


async def fetch_sr_channel_schedule(channel_id: int, date_str: str) -> Optional[list]:
    """异步获取 SR 频道某日节目表"""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, _sr_schedule_sync, channel_id, date_str)


def sr_match_channel(station_name: str, channel_map: dict[str, int]) -> Optional[int]:
    """按名称匹配 SR 频道 ID（精确 → 去前缀 → 包含）"""
    if not channel_map:
        return None
    name_lower = (station_name or "").lower().strip()
    if not name_lower:
        return None

    # 1) 精确匹配
    if name_lower in channel_map:
        return channel_map[name_lower]

    # 2) 去掉 "Sveriges Radio / Radio / SR" 前缀再精确匹配
    norm = re.sub(r'^(sveriges\s+radio\s*|radio\s+|sr\s+)', '', name_lower).strip()
    if norm and norm in channel_map:
        return channel_map[norm]

    # 3) 包含匹配（台名含频道名，或频道名含台名且台名足够长）
    for key, cid in channel_map.items():
        if key in norm:
            return cid
        if len(norm) >= 4 and norm in key:
            return cid
    return None


def sr_next_dates(count: int = 2) -> list[str]:
    """返回 SR 本地时区（Europe/Stockholm）今天起连续 N 天的日期"""
    from zoneinfo import ZoneInfo
    try:
        now = datetime.now(ZoneInfo(_SR_TZ))
    except Exception:
        now = datetime.now(timezone.utc) + timedelta(hours=1)
    return [(now + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(count)]


async def fetch_sr_station_epg(station_name: str, dates: Optional[list[str]] = None) -> Optional[dict]:
    """按名称获取 SR 电台节目表（匹配频道后拉取日期列表的节目）

    返回: {"programs": [...], "timezone": "Europe/Stockholm", "channel_id": int,
           "source_url": str} 或 None
    """
    channel_map = await fetch_sr_channels()
    cid = sr_match_channel(station_name, channel_map)
    if not cid:
        return None

    if dates is None:
        dates = sr_next_dates(2)

    all_progs = []
    for ds in dates:
        progs = await fetch_sr_channel_schedule(cid, ds)
        if progs:
            all_progs.extend(progs)

    if not all_progs:
        return None

    # 按 (start, title) 去重（相邻日期可能重叠）
    seen = set()
    uniq = []
    for p in all_progs:
        key = (p.get("start"), p.get("title"))
        if key in seen:
            continue
        seen.add(key)
        uniq.append(p)
    uniq.sort(key=lambda p: p["start"])

    return {
        "programs": uniq,
        "timezone": _SR_TZ,
        "channel_id": cid,
        "source_url": f"{_SR_API_BASE}/scheduledepisodes?channelid={cid}&date={dates[0]}",
    }


# ============================================================
# 按需 EPG：单台结构化源获取（AzuraCast → SR）
# 供 api_server /schedule 接口无缓存时调用，避免直接回落"官网+AI"
# ============================================================

async def fetch_station_epg_on_demand(station: dict, ac_memory_cache: Optional[dict] = None) -> Optional[dict]:
    """按需获取某电台 EPG（命中即返回结构化数据，未命中返回 None）

    顺序：1) AzuraCast（host 命中缓存 → 拉实例节目表匹配本台）
          2) SR（瑞典台名称匹配频道）

    返回: {"programs", "timezone", "source", "source_url"} 或 None
    """
    name = station.get("name") or ""
    url_resolved = station.get("url_resolved") or ""
    country = (station.get("country") or "").upper()
    # 兼容数据库完整国家名（"Sweden"）与 ISO 码（"SE"）
    country_swedish = (
        country in ("SE", "SWEDEN", "SVERIGE")
        or "SWEDEN" in country or "SVERIGE" in country
    )

    # --- 1) AzuraCast ---
    host_port = _url_to_host_port(url_resolved)
    if host_port:
        web_url = ""
        cache = _load_azuracast_cache()
        web_url = (cache.get(host_port, {}) or {}).get("web_url", "") or ""
        # 内存缓存（api_server _try_azura_cast 检测结果）优先级更高
        if ac_memory_cache:
            web_url = (ac_memory_cache.get(host_port, {}) or {}).get("web_url", "") or web_url
        if web_url:
            schedules = await fetch_azuracast_schedules(host_port, web_url)
            for sched in schedules:
                az_name = sched.get("station_name") or ""
                if not az_name:
                    continue
                if (name.lower() in az_name.lower()) or (az_name.lower() in name.lower()):
                    return {
                        "programs": sched.get("programs") or [],
                        "timezone": sched.get("timezone") or "UTC",
                        "source": "azuracast_api",
                        "source_url": f"{web_url}/api/station/{sched.get('az_id')}/schedule",
                    }

    # --- 2) Sveriges Radio ---
    if country_swedish or _looks_swedish(name):
        try:
            sr_data = await fetch_sr_station_epg(name)
            if sr_data and sr_data.get("programs"):
                return {
                    "programs": sr_data["programs"],
                    "timezone": sr_data["timezone"],
                    "source": "sr_api",
                    "source_url": sr_data["source_url"],
                }
        except Exception as e:
            logger.warning(f"[ondemand] SR 获取失败 {name}: {e}")

    return None


def _looks_swedish(name: str) -> bool:
    """启发式判断是否为瑞典电台（频道名以 P 开头数字结尾，如 P1/P4 等）"""
    return bool(re.search(r'\bP[1-9]\d?\b', name or ""))
