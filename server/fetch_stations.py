#!/usr/bin/env python3
"""
BR 电台数据采集脚本
从 radio-browser.info API 拉取电台数据，UPSERT 入库到 PostgreSQL

用法:
  python3 fetch_stations.py                          # 采集所有国家（全量）
  python3 fetch_stations.py --country CN             # 采集单个国家
  python3 fetch_stations.py --country CN,JP,KR       # 采集多个国家
  python3 fetch_stations.py --top 1000               # 获取最热门电台
  python3 fetch_stations.py --incremental 24          # 增量：最近24h变化的电台
  python3 fetch_stations.py --tag news                # 按标签/流派采集
  python3 fetch_stations.py --quality                 # 质量过滤（与上述模式组合）
  python3 fetch_stations.py --dry-run                 # 仅打印不写库
"""

import argparse
import logging
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, timedelta

import re
import requests

# ============================================================
# 配置
# ============================================================

from db_config import get_db_config, get_conn

# radio-browser API 服务器列表（自动轮询）
API_SERVERS = [
    "https://de1.api.radio-browser.info",
    "https://de2.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
]

REQUEST_TIMEOUT = 30

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("fetch_stations")


# ============================================================
# API 采集
# ============================================================

def get_api_server():
    """轮询可用的 API 服务器"""
    for server in API_SERVERS:
        try:
            r = requests.get(f"{server}/json/stats", timeout=10)
            if r.status_code == 200:
                return server
        except Exception:
            continue
    raise RuntimeError("所有 API 服务器不可用")


def fetch_stations_by_country(server, country_code):
    """按国家代码拉取电台列表"""
    url = f"{server}/json/stations/bycountrycodeexact/{country_code}"
    params = {"hidebroken": "true", "order": "clickcount", "reverse": "true"}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def fetch_top_stations(server, limit=1000):
    """拉取全球热度最高的电台"""
    url = f"{server}/json/stations/topclick/{limit}"
    params = {"hidebroken": "true"}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def fetch_all_country_codes(server):
    """获取所有有电台的国家代码列表"""
    url = f"{server}/json/countrycodes"
    resp = requests.get(url, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return [c["name"] for c in resp.json() if c.get("stationcount", 0) > 0]


def fetch_incremental(server, hours=24, limit=1000):
    """增量采集：最近 N 小时变化的电台"""
    url = f"{server}/json/stations/lastchange"
    params = {"limit": limit, "hidebroken": "true"}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    raw = resp.json()

    # 按 changetimestamp 筛选最近 hours 内的电台
    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
    filtered = []
    for r in raw:
        changed = r.get("changetimestamp_iso8601") or r.get("lastchecktime_iso8601")
        if changed:
            try:
                ts = datetime.fromisoformat(changed.replace("Z", "+00:00"))
                if ts >= cutoff:
                    filtered.append(r)
            except (ValueError, AttributeError):
                filtered.append(r)  # 解析失败则保留
        else:
            filtered.append(r)
    logger.info(f"  增量({hours}h): API 返回 {len(raw)} 条, 筛选后 {len(filtered)} 条")
    return filtered


def fetch_by_tag(server, tag, limit=500):
    """按标签/流派采集电台"""
    url = f"{server}/json/stations/bytag/{tag}"
    params = {"hidebroken": "true", "order": "clickcount", "reverse": "true", "limit": limit}
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    return resp.json()


def fetch_recently_added(server, hours=168, limit=500):
    """近 N 小时新增电台（通过 search 端点的 changetimestamp 排序）"""
    url = f"{server}/json/stations/search"
    params = {
        "order": "changetimestamp", "reverse": "true",
        "limit": limit, "hidebroken": "true",
    }
    resp = requests.get(url, params=params, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    raw = resp.json()

    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
    filtered = []
    for r in raw:
        changed = r.get("changetimestamp_iso8601")
        if changed:
            try:
                ts = datetime.fromisoformat(changed.replace("Z", "+00:00"))
                if ts >= cutoff:
                    filtered.append(r)
            except (ValueError, AttributeError):
                filtered.append(r)
        else:
            filtered.append(r)
    return filtered


# ============================================================
# 质量过滤
# ============================================================

def quality_filter(stations):
    """过滤低质电台"""
    valid = []
    skipped_reasons = {"broken": 0, "no_name": 0, "no_url": 0, "low_bitrate": 0}
    for s in stations:
        if not s.get("lastcheckok"):
            skipped_reasons["broken"] += 1
            continue
        if not (s.get("name") or "").strip():
            skipped_reasons["no_name"] += 1
            continue
        if not (s.get("url") or "").strip() and not (s.get("url_resolved") or "").strip():
            skipped_reasons["no_url"] += 1
            continue
        br = s.get("bitrate", 0) or 0
        if br > 0 and br < 48:
            skipped_reasons["low_bitrate"] += 1
            continue
        valid.append(s)

    skipped_total = sum(skipped_reasons.values())
    if skipped_total > 0:
        reasons = " | ".join(f"{k}: {v}" for k, v in skipped_reasons.items() if v > 0)
        logger.info(f"  质量过滤: {len(valid)} 通过, {skipped_total} 跳过 ({reasons})")
    return valid


# ============================================================
# 数据库操作
# ============================================================

UPSERT_SQL = """
INSERT INTO stations (
    station_uuid, name, url, url_resolved, homepage, favicon,
    country, countrycode, state, language, languagecodes,
    tags, codec, bitrate, hls, votes,
    clickcount, clicktrend,
    lastcheckok, lastchecktime, lastlocalchecktime,
    geo_lat, geo_long,
    updated_at
) VALUES (
    %(station_uuid)s, %(name)s, %(url)s, %(url_resolved)s, %(homepage)s, %(favicon)s,
    %(country)s, %(countrycode)s, %(state)s, %(language)s, %(languagecodes)s,
    %(tags)s, %(codec)s, %(bitrate)s, %(hls)s, %(votes)s,
    %(clickcount)s, %(clicktrend)s,
    %(lastcheckok)s, %(lastchecktime)s, %(lastlocalchecktime)s,
    %(geo_lat)s, %(geo_long)s,
    NOW()
)
ON CONFLICT (station_uuid) DO UPDATE SET
    name = EXCLUDED.name,
    url = EXCLUDED.url,
    url_resolved = COALESCE(NULLIF(stations.url_resolved, ''), EXCLUDED.url_resolved),
    homepage = EXCLUDED.homepage,
    favicon = EXCLUDED.favicon,
    country = EXCLUDED.country,
    countrycode = EXCLUDED.countrycode,
    state = EXCLUDED.state,
    language = EXCLUDED.language,
    languagecodes = EXCLUDED.languagecodes,
    tags = EXCLUDED.tags,
    codec = EXCLUDED.codec,
    bitrate = EXCLUDED.bitrate,
    hls = EXCLUDED.hls,
    votes = EXCLUDED.votes,
    clickcount = stations.clickcount, -- 保留自家累计 clickcount，外部值仅用于新插入
    clicktrend = EXCLUDED.clicktrend,
    lastcheckok = EXCLUDED.lastcheckok,
    lastchecktime = EXCLUDED.lastchecktime,
    lastlocalchecktime = EXCLUDED.lastlocalchecktime,
    geo_lat = EXCLUDED.geo_lat,
    geo_long = EXCLUDED.geo_long,
    updated_at = NOW()
RETURNING (xmax = 0) AS is_insert
"""


def parse_api_datetime(value):
    """解析 API 返回的时间字符串为 datetime"""
    if not value:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%SZ"):
        try:
            return datetime.strptime(value, fmt)
        except (ValueError, TypeError):
            continue
    return None


# ---- favicon 入库清洗：丢弃明确非图片的 URL（与 clean_favicons_server.py 保持一致）----
_FAV_SUFFIX_RX = re.compile(
    r'(?:\.m3u8?|\.pls|\.asx|\.xspf|\.ram|\.wpl|\.cue|\.html?|\.php|\.asp|\.jsp|\.cgi)(\?|#|$)', re.IGNORECASE)
_FAV_HOST_RX = re.compile(
    r'(?:^|://|\.)(?:facebook\.com|fb\.com|fb\.me|instagram\.com|twitter\.com|x\.com|t\.co|'
    r'youtube\.com|youtu\.be|tiktok\.com|linkedin\.com|pinterest\.com|vk\.com|reddit\.com|'
    r'wikipedia\.org|linktr\.ee|bio\.link)(?:/|$|[?#])', re.IGNORECASE)
_FAV_PATH_RX = re.compile(r'playlist|\?fbid=', re.IGNORECASE)
_FAV_PSEUDO_RX = re.compile(r'^(?:javascript:|about:|data:(?!image/))', re.IGNORECASE)


def is_dirty_favicon(url):
    """明确不是图片的 favicon：播放列表/网页后缀、社交或百科主页域名、playlist/?fbid= 路径、伪协议。"""
    if not url:
        return False
    return bool(_FAV_SUFFIX_RX.search(url) or _FAV_HOST_RX.search(url)
               or _FAV_PATH_RX.search(url) or _FAV_PSEUDO_RX.search(url))


# ============================================================
# 国家名归一化（与 2026-10-23 生产库归一保持一致）
# ============================================================
# radio-browser 同一国家存在多种写法（"The United States Of America" vs "United States"），
# 生产库已按 countrycode 多数派归一；本表防止同步时再引入异写。
# TW 不在表内：由 map_station 的产品决策特例统一为 "Taiwan, Province of China"。
CANONICAL_COUNTRY = {
    "AE": "United Arab Emirates",
    "BA": "Bosnia and Herzegovina",
    "BS": "Bahamas",
    "CD": "Democratic Republic of the Congo",
    "CI": "Ivory Coast",
    "DO": "Dominican Republic",
    "FK": "Falkland Islands",
    "GB": "United Kingdom",
    "IM": "Isle of Man",
    "IR": "Iran",
    "KP": "North Korea",
    "KR": "South Korea",
    "KY": "Cayman Islands",
    "MD": "Moldova",
    "MK": "North Macedonia",
    "NE": "Niger",
    "NL": "Netherlands",
    "PH": "Philippines",
    "PS": "Palestine",
    "RU": "Russia",
    "SY": "Syria",
    "TR": "Turkey",
    "TT": "Trinidad and Tobago",
    "TZ": "Tanzania",
    "US": "United States",
    "VC": "Saint Vincent and the Grenadines",
    "VE": "Venezuela",
}


def normalize_country(country, countrycode):
    """按 countrycode 将国家名归一为标准写法。

    - code 在表内且 country 非空 → 返回标准名（含 country 与标准名不等值的情况）
    - country 为空 → 不擅自补全，原样返回
    - code 未知 → 原样返回
    """
    cc = (countrycode or "").strip().upper()
    canonical = CANONICAL_COUNTRY.get(cc)
    if not canonical:
        return (country or "").strip()
    if not (country or "").strip():
        return country or ""
    return canonical


def clean_favicon(url):
    """入库前清洗：明确非图片的 favicon 置空，避免脏数据随抓取回写。"""
    return "" if is_dirty_favicon(url) else url


def map_station(api_data):
    """将 API 返回的 JSON 映射为数据库行"""
    raw_lat = api_data.get("geo_lat")
    raw_lng = api_data.get("geo_long")
    _cc = api_data.get("countrycode", "")
    # 台湾统一使用规范名称（产品决策）；其余国家按 countrycode 归一写法
    _country = "Taiwan, Province of China" if _cc == "TW" else api_data.get("country", "")
    return {
        "station_uuid": api_data.get("stationuuid", ""),
        "name": (api_data.get("name", "") or "").strip(),
        "url": api_data.get("url", ""),
        "url_resolved": api_data.get("url_resolved") or api_data.get("url") or "",
        "homepage": api_data.get("homepage", ""),
        "favicon": clean_favicon(api_data.get("favicon", "")),
        "countrycode": _cc,
        "country": normalize_country(_country, _cc),
        "state": api_data.get("state", ""),
        "language": api_data.get("language", ""),
        "languagecodes": api_data.get("languagecodes", ""),
        "tags": api_data.get("tags", ""),
        "codec": api_data.get("codec", ""),
        "bitrate": api_data.get("bitrate", 0) or 0,
        "hls": api_data.get("hls", 0) or 0,
        "votes": api_data.get("votes", 0) or 0,
        "clickcount": api_data.get("clickcount", 0) or 0,
        "clicktrend": api_data.get("clicktrend", 0) or 0,
        "lastcheckok": bool(api_data.get("lastcheckok", 0)),
        "lastchecktime": parse_api_datetime(api_data.get("lastchecktime_iso8601")),
        "lastlocalchecktime": parse_api_datetime(api_data.get("lastlocalchecktime_iso8601")),
        "geo_lat": float(raw_lat) if raw_lat is not None else None,
        "geo_long": float(raw_lng) if raw_lng is not None else None,
    }


def upsert_batch(cur, stations):
    """批量 UPSERT，返回 (inserted, updated) 计数。

    注意：PostgreSQL 的 INSERT ... ON CONFLICT DO UPDATE 无论插入还是更新，
    psycopg2 的 cur.rowcount 都返回 1，无法据此区分。
    改用 RETURNING (xmax = 0) AS is_insert：xmax=0 表示这是新插入的行，
    xmax!=0 表示命中冲突走了 UPDATE 分支。
    """
    batch_size = 200
    inserted = 0
    updated = 0
    failed = 0
    total = len(stations)

    sp_counter = 0
    for i in range(0, total, batch_size):
        batch = stations[i:i + batch_size]
        for s in batch:
            # 双保险：任何绕过 map_station 的构造路径也归一国家名（2026-10-23 归一）
            s["country"] = normalize_country(s.get("country"), s.get("countrycode"))
            sp_counter += 1
            sp_name = f"upsert_sp_{sp_counter}"
            try:
                cur.execute(f"SAVEPOINT {sp_name}")
                cur.execute(UPSERT_SQL, s)
                row = cur.fetchone()
                if row is not None:
                    # cur 是普通游标时 fetchone() 返回元组，按索引取；
                    # 若将来换成 RealDictCursor 则按 key 取，二者都兼容。
                    is_insert = row[0] if isinstance(row, (tuple, list)) else row.get("is_insert")
                    if is_insert:
                        inserted += 1
                    else:
                        updated += 1
                cur.execute(f"RELEASE SAVEPOINT {sp_name}")
            except Exception as e:
                # 单行失败（如字段非法）只回退到保存点，避免整批事务中止；
                # 按真实情况计为「失败」而非「新增」，否则会掩盖写入失败。
                try:
                    cur.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                except Exception:
                    pass
                failed += 1
                logger.warning(f"  UPSERT 单行失败({s.get('name', '?')}): {e}")
    return inserted, updated, failed


def upsert_stations(conn, stations, dry_run=False):
    """批量 UPSERT 电台数据"""
    if dry_run:
        for s in stations[:5]:
            logger.info(f"  [DRY-RUN] {s['countrycode']} | {s['name'][:60]}")
        logger.info(f"  ... 共 {len(stations)} 条记录(未写入)")
        return len(stations), 0

    if not stations:
        return 0, 0

    inserted_total = 0
    updated_total = 0

    with conn.cursor() as cur:
        ins, upd, failed = upsert_batch(cur, stations)
        inserted_total += ins
        updated_total += upd

    conn.commit()
    logger.info(f"  UPSERT: {len(stations)} 条 (新增 {inserted_total}, 更新 {updated_total}, 失败 {failed})")
    return inserted_total, updated_total


def filter_duplicate_names(conn, stations):
    """
    导入前去重：检查 name+country 是否已存在更高质电台
    避免因 radio-browser 返回不同 station_uuid 导致的重复导入
    
    对有匹配的已存在广播，保留质量分数更高的那个：
    - 已存在广播质量更高 → 跳过新导入
    - 新导入数据质量更高 → 仍导入（后续定期的 dedup 会清理旧重复项）
    
    返回过滤后的 stations 列表
    """
    if not stations:
        return stations
    
    skipped = 0
    filtered = []
    with conn.cursor() as cur:
        for s in stations:
            name = s.get('name', '').strip()
            country = s.get('country', '').strip()
            countrycode = s.get('countrycode', '').strip()
            
            if not name:
                filtered.append(s)
                continue
            
            # 用 name + country 或 name + countrycode 查找已有电台
            if country:
                cur.execute("""
                    SELECT clickcount, country, language, homepage, lastcheckok, bitrate
                    FROM stations 
                    WHERE name = %s AND (country = %s OR countrycode = %s)
                    AND clickcount > 0
                    LIMIT 1
                """, (name, country, countrycode or ''))
            else:
                cur.execute("""
                    SELECT clickcount, country, language, homepage, lastcheckok, bitrate
                    FROM stations 
                    WHERE name = %s AND clickcount > 0
                    LIMIT 1
                """, (name,))
            
            existing = cur.fetchone()
            if not existing:
                filtered.append(s)
                continue
            
            # 已存在电台的质量评分
            existing_score = 0
            if existing[0] and existing[0] > 0:  # clickcount
                existing_score += 10
            if existing[1] and existing[1].strip():  # country
                existing_score += 5
            if existing[2] and existing[2].strip():  # language
                existing_score += 5
            if existing[3] and existing[3].strip():  # homepage
                existing_score += 5
            if existing[4]:  # lastcheckok
                existing_score += 3
            if existing[5] and existing[5] > 64:  # bitrate
                existing_score += 2
            
            # 新电台的质量评分
            new_score = 0
            if s.get('clickcount', 0) > 0:
                new_score += 10
            if s.get('country', '').strip():
                new_score += 5
            if s.get('language', '').strip():
                new_score += 5
            if s.get('homepage', '').strip():
                new_score += 5
            if s.get('lastcheckok', False):
                new_score += 3
            if s.get('bitrate', 0) > 64:
                new_score += 2
            
            # 已有电台质量更高，跳过
            if existing_score >= new_score:
                skipped += 1
            else:
                # 新数据质量更高，保留
                filtered.append(s)
    
    if skipped > 0:
        logger.info(f"  导入前去重: 跳过 {skipped} 条重复 (已有更高质电台)")
    return filtered


def filter_duplicate_urls(conn, stations):
    """
    导入前去重（补充）：检查 url_resolved（归一化后的实际流地址）是否已存在活跃电台。
    radio-browser 常把同一物理台存成 station_uuid 不同的多条记录（例 WHYU 89.1 两条，
    名字不同 → name+country 去重拦不住），同流地址双双入库后前端推荐 grid 会出现
    两张 data-url 相同的卡片，播放时同时高亮两张。

    规则：同流地址下已存在更新的电台 → 跳过本条（防止旧数据覆盖新数据）；
          已存在记录不是更新的 → 保留本条，由 upsert 的 ON CONFLICT UPDATE 分支覆盖。
    返回过滤后的 stations 列表
    """
    if not stations:
        return stations

    urls = [u for u in (s.get("url_resolved", "") for s in stations) if u]
    if not urls:
        return stations

    # 已存在的 url_resolved → updated_at
    existing_updated = {}
    with conn.cursor() as cur:
        for i in range(0, len(urls), 200):
            chunk = urls[i:i + 200]
            cur.execute(
                "SELECT url_resolved, updated_at FROM stations WHERE url_resolved = ANY(%s)",
                (chunk,),
            )
            for r in cur.fetchall():
                existing_updated[r[0]] = r[1]

    filtered = []
    skipped = 0
    for s in stations:
        u = s.get("url_resolved", "")
        if u and u in existing_updated:
            existing_upd = existing_updated[u]
            new_upd = s.get("updated_at")
            # 库里已有更新记录 → 本条更旧，跳过（避免倒退更新数据）
            if new_upd and existing_upd and existing_upd > new_upd:
                skipped += 1
                continue
        filtered.append(s)

    if skipped > 0:
        logger.info(f"  流地址去重: 跳过 {skipped} 条同流地址旧记录")
    return filtered


def _completeness_score(r):
    """按 dedup_stations.score_station 的加分项评估字段完整度"""
    score = 0
    if r[4]:  # url
        score += 2
    if r[5] and r[5].strip():  # homepage
        score += 5
    if r[6] and r[6].strip():  # favicon
        score += 3
    if r[7] and r[7] > 64:  # bitrate
        score += 2
    if r[8] and r[8].strip():  # language
        score += 5
    if r[9] and r[9].strip():  # tags
        score += 2
    return score


def inactivate_duplicate_names(conn, names):
    """
    导入后名称去重：按 name+countrycode 分组，
    每组保留质量最优（clickcount DESC → 完整度 DESC → id ASC），
    其余设置为 is_active=false（保留记录但从前端隐藏）。
    返回被置无效的数量。
    """
    if not names:
        return 0
    clean = sorted({n.strip().lower() for n in names if n and n.strip()})
    if not clean:
        return 0
    deactivated = 0
    with conn.cursor() as cur:
        for i in range(0, len(clean), 500):
            chunk = clean[i:i + 500]
            cur.execute("""
                SELECT id, LOWER(name) AS ln, COALESCE(NULLIF(countrycode, ''), '') AS cc,
                       clickcount, url, homepage, favicon, bitrate, language, tags
                FROM stations
                WHERE is_active = TRUE AND LOWER(name) = ANY(%s)
            """, (chunk,))
            rows = cur.fetchall()
            groups = {}
            for r in rows:
                groups.setdefault((r[1], r[2]), []).append(r)
            for group in groups.values():
                if len(group) < 2:
                    continue
                best = max(group, key=lambda x: (x[3] or 0, _completeness_score(x), -x[0]))
                for r in group:
                    if r[0] != best[0]:
                        cur.execute("UPDATE stations SET is_active = FALSE WHERE id = %s", (r[0],))
                        deactivated += 1
        if deactivated:
            conn.commit()
    return deactivated


# ============================================================
# 主流程
# ============================================================

def collect_and_upsert(server, conn, raw_stations, dry_run, label=""):
    """通用采集→映射→质量过滤→入库流程
    返回 (count, inserted, updated, new_favicons)
    new_favicons: 新入库电台的有效 favicon URL 列表（用于触发图标下载）
    """
    import re as _re
    
    # 映射
    stations = [map_station(r) for r in raw_stations if r.get("stationuuid")]
    logger.info(f"  {label}映射: {len(raw_stations)} → {len(stations)} 条")

    # 质量过滤
    if args.quality:
        stations = quality_filter(stations)

    # 导入前去重：同名不同 station_uuid（按 name+country）
    if not dry_run and conn:
        stations = filter_duplicate_names(conn, stations)

    # 导入前去重（补充）：同流地址不同 station_uuid（按 url_resolved）
    # WHYU 89.1 案例：radio-browser 同一物理台两条记录（名字不同，name+country 过滤拦不住），
    # 双双入库后前端推荐 grid 同 data-url 双卡片、播放时同时高亮两张。
    if not dry_run and conn and stations:
        stations = filter_duplicate_urls(conn, stations)

    # 入库前记录本批次中「已存在」的 uuid，用于之后精确区分本次新增
    existing_uuids = set()
    if not dry_run and conn and stations:
        _uuids = [s["station_uuid"] for s in stations if s.get("station_uuid")]
        try:
            with conn.cursor() as cur:
                # 注意：%s 会被 psycopg2 适配成 text[]，与 uuid 列比较会触发
                # "operator does not exist: uuid = text"，进而使整笔事务进入 aborted 状态，
                # 导致随后的 UPSERT 全部失败却被误计为「新增」（曾造成写入 0 条）。
                # 显式转成 uuid[] 即可避免该类型错误。
                cur.execute(
                    "SELECT station_uuid FROM stations WHERE station_uuid = ANY(%s::uuid[])",
                    (_uuids,),
                )
                existing_uuids = {r[0] for r in cur.fetchall()}
        except Exception as e:
            # 该查询一旦失败会使事务作废，必须回滚，否则后续 UPSERT 仍在 aborted 事务上执行、全部落空。
            try:
                conn.rollback()
            except Exception:
                pass
            logger.warning(f"  新增判定查询失败（本次不触发图标下载）: {e}")

    # 入库
    ins, upd = upsert_stations(conn, stations, dry_run)

    # 收集本次新增电台的有效 favicon（仅用于触发后续图标下载）
    new_favicons = []
    if not dry_run and conn and ins > 0 and existing_uuids is not None:
        _seen = set()
        for s in stations:
            uid = s.get("station_uuid")
            if not uid or uid in existing_uuids:
                continue
            fav = s.get("favicon")
            if not fav or fav in _seen:
                continue
            if _re.match(r'^https?://', fav, _re.IGNORECASE) and not _re.search(r'\.svg($|\?)', fav, _re.IGNORECASE):
                _seen.add(fav)
                new_favicons.append(fav)

    # 导入后名称去重：同名同国仅保留质量最优，其余置为无效
    if not dry_run and conn and stations:
        touched_names = [s.get("name", "") for s in stations]
        try:
            deactivated = inactivate_duplicate_names(conn, touched_names)
            if deactivated:
                logger.info(f"  导入后名称去重: {deactivated} 条同名电台已置为无效")
        except Exception as e:
            logger.warning(f"  导入后名称去重失败: {e}")

    return len(stations), ins, upd, new_favicons


def main():
    parser = argparse.ArgumentParser(description="BR 电台数据采集")
    parser.add_argument("--country", help="国家代码，逗号分隔。不传则采集所有国家")
    parser.add_argument("--top", type=int, default=0, help="获取全球热门电台 Top N")
    parser.add_argument("--incremental", type=int, default=0,
                        help="增量采集：最近 N 小时内变化的电台")
    parser.add_argument("--tag", help="按标签/流派采集，如 news,jazz,classical")
    parser.add_argument("--quality", action="store_true", help="质量过滤（跳过离线/低码率/无名）")
    parser.add_argument("--dry-run", action="store_true", help="仅打印不写库")
    parser.add_argument("--delay", type=float, default=1.0, help="请求间隔(秒)")
    global args
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 电台采集启动")
    logger.info(f"  模式: {'DRY-RUN(不入库)' if args.dry_run else '正式采集'}")
    if args.quality:
        logger.info("  质量过滤: 开启")

    # 检查互斥模式
    mode_count = sum([args.top > 0, bool(args.country), args.incremental > 0, bool(args.tag)])
    if mode_count > 1:
        logger.error("❌ --top, --country, --incremental, --tag 互斥，请只选一种")
        sys.exit(1)

    # 获取 API 服务器
    server = get_api_server()
    logger.info(f"  API:  {server}")

    # 连接数据库（dry-run 模式跳过）
    conn = None
    if not args.dry_run:
        conn = get_conn()
        cfg = get_db_config()
        logger.info(f"  DB:   {cfg['host']}:{cfg['port']}/{cfg['dbname']}")

    total_collected = 0
    total_inserted = 0
    total_updated = 0
    all_new_favicons = []  # 收集所有新入库电台的 favicon，用于触发图标下载

    try:
        if args.top > 0:
            # Top N 模式
            raw = fetch_top_stations(server, args.top)
            counted, ins, upd, new_favs = collect_and_upsert(server, conn, raw, args.dry_run,
                                                              f"Top{args.top}")
            total_collected += counted
            total_inserted += ins
            total_updated += upd
            all_new_favicons.extend(new_favs)

        elif args.incremental > 0:
            # 增量模式
            raw = fetch_incremental(server, args.incremental)
            counted, ins, upd, new_favs = collect_and_upsert(server, conn, raw, args.dry_run,
                                                              f"增量({args.incremental}h)")
            total_collected += counted
            total_inserted += ins
            total_updated += upd
            all_new_favicons.extend(new_favs)

        elif args.tag:
            # 按标签模式
            tags = [t.strip().lower() for t in args.tag.split(",")]
            for tag in tags:
                logger.info(f"采集标签: {tag}")
                raw = fetch_by_tag(server, tag)
                counted, ins, upd, new_favs = collect_and_upsert(server, conn, raw, args.dry_run,
                                                                  f"tag:{tag}")
                total_collected += counted
                total_inserted += ins
                total_updated += upd
                all_new_favicons.extend(new_favs)
                if len(tags) > 1:
                    time.sleep(args.delay)

        elif args.country:
            # 指定国家模式
            countries = [c.strip().upper() for c in args.country.split(",")]
            for cc in countries:
                logger.info(f"采集国家: {cc}")
                raw = fetch_stations_by_country(server, cc)
                counted, ins, upd, new_favs = collect_and_upsert(server, conn, raw, args.dry_run,
                                                                  f"country:{cc}")
                total_collected += counted
                total_inserted += ins
                total_updated += upd
                all_new_favicons.extend(new_favs)
                if len(countries) > 1:
                    time.sleep(args.delay)

        else:
            # 全量模式：遍历所有国家
            all_codes = fetch_all_country_codes(server)
            logger.info(f"全量采集: {len(all_codes)} 个国家/地区")

            for i, cc in enumerate(all_codes, 1):
                try:
                    raw = fetch_stations_by_country(server, cc)
                    counted, ins, upd, new_favs = collect_and_upsert(server, conn, raw, args.dry_run,
                                                                      f"[{i}/{len(all_codes)}] {cc}")
                    total_collected += counted
                    total_inserted += ins
                    total_updated += upd
                    all_new_favicons.extend(new_favs)
                    time.sleep(args.delay)
                except Exception as e:
                    logger.warning(f"  [{i}/{len(all_codes)}] {cc}: 失败 - {e}")
                    continue

    finally:
        if conn:
            conn.close()
            logger.info("数据库连接已关闭")

    logger.info(f"采集完成: 共 {total_collected} 条 (新增 {total_inserted}, 更新 {total_updated})")

    # 采集后自动下载新电台图标（并发 8 线程，不阻塞主流程）
    if not args.dry_run and all_new_favicons:
        logger.info(f"🎨 触发新电台图标下载: {len(all_new_favicons)} 个 favicon")
        try:
            _icon_count = 0
            with ThreadPoolExecutor(max_workers=8) as pool:
                futures = {pool.submit(_download_icon, fav): fav for fav in all_new_favicons}
                for fut in as_completed(futures, timeout=120):
                    try:
                        if fut.result():
                            _icon_count += 1
                    except Exception:
                        pass
            logger.info(f"  图标下载完成: {_icon_count}/{len(all_new_favicons)}")
        except Exception as e:
            logger.warning(f"  图标下载触发失败: {e}")

    # 采集后自动清理播放地址重复的电台
    if not args.dry_run and total_collected > 0:
        logger.info("=" * 60)
        logger.info("🧹 采集后自动清理重复电台（按播放地址）")
        logger.info("=" * 60)
        try:
            import subprocess
            _dedup_script = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                          '..', 'scripts', 'dedup_by_url.py')
            if not os.path.exists(_dedup_script):
                _dedup_script = '/home/ubuntu/radio/backend/dedup_by_url.py'
            if os.path.exists(_dedup_script):
                _r = subprocess.run(
                    [sys.executable, _dedup_script, '--force'],
                    capture_output=True, text=True, timeout=180
                )
                for line in (_r.stdout or '').strip().split('\n'):
                    if line.strip():
                        logger.info(f"  {line.strip()}")
                if _r.returncode != 0:
                    logger.warning(f"  去重脚本返回非零: {_r.returncode}, stderr: {(_r.stderr or '').strip()[:200]}")
                else:
                    logger.info("  重复电台清理完成")
            else:
                logger.warning(f"  去重脚本不存在: {_dedup_script}")
        except subprocess.TimeoutExpired:
            logger.warning("  去重执行超时（180s），已跳过")
        except Exception as e:
            logger.warning(f"  去重执行失败: {e}")

    # 采集后自动处理：FTS 索引 + AI 标签补全（新收录优先）
    if not args.dry_run and total_collected > 0:
        logger.info("=" * 60)
        logger.info("🤖 采集后自动处理: FTS 索引 + AI 标签补全")
        logger.info("=" * 60)
        _server_dir = os.path.dirname(os.path.abspath(__file__))

        # add_fts_index：幂等，确保搜索索引始终存在
        try:
            _fts_script = os.path.join(_server_dir, "add_fts_index.py")
            if os.path.exists(_fts_script):
                _r = subprocess.run(
                    [sys.executable, _fts_script],
                    capture_output=True, text=True, timeout=60,
                )
                if _r.returncode == 0:
                    logger.info("  FTS 搜索索引已就绪")
                else:
                    logger.warning(f"  add_fts_index 失败: {(_r.stderr or '').strip()[:200]}")
            else:
                logger.warning(f"  add_fts_index 脚本不存在: {_fts_script}")
        except subprocess.TimeoutExpired:
            logger.warning("  add_fts_index 超时（60s）")
        except Exception as e:
            logger.warning(f"  add_fts_index 执行失败: {e}")

        # enrich_tags：AI 标签补全（排序已改为新收录优先）
        try:
            _et_script = os.path.join(_server_dir, "enrich_tags.py")
            if os.path.exists(_et_script):
                _r = subprocess.run(
                    [sys.executable, _et_script, "--limit", "30"],
                    capture_output=True, text=True, timeout=300,
                )
                for line in (_r.stdout or "").strip().split("\n"):
                    if line.strip():
                        logger.info(f"  {line.strip()}")
                if _r.returncode != 0:
                    logger.warning(f"  enrich_tags 返回非零: {_r.returncode}, stderr: {(_r.stderr or '').strip()[:200]}")
            else:
                logger.warning(f"  enrich_tags 脚本不存在: {_et_script}")
        except subprocess.TimeoutExpired:
            logger.warning("  enrich_tags 超时（300s）")
        except Exception as e:
            logger.warning(f"  enrich_tags 执行失败: {e}")

    return 0


def _download_icon(favicon_url: str) -> bool:
    """下载单个电台图标，返回是否成功"""
    try:
        sys.path.insert(0, '/home/ubuntu')
        from icon_fetcher import fetch_icon, write_png
        result = fetch_icon(favicon_url, timeout=8.0, proxy_timeout=10.0)
        if result.get("state") == "ok" and result.get("data"):
            write_png(favicon_url, result["data"])
            return True
        return False
    except Exception as e:
        logger.debug(f"  [icon] 下载失败 {favicon_url[:60]}: {e}")
        return False


if __name__ == "__main__":
    sys.exit(main())
