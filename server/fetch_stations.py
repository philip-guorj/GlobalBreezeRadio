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
import subprocess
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

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("fetch_stations")

# 与 dedup_strict.py 共享同一套归一化/相似度口径，保证「清理」与「入库防重」判定一致
try:
    from dedup_utils import normalize_name, normalize_url, similarity
    _DEDUP_UTILS_OK = True
except ImportError:
    _DEDUP_UTILS_OK = False
    logger.warning("dedup_utils 不可用，入库防重将回退到降级实现")
    # 回退实现：精度降低，但保证脚本独立可运行
    def normalize_name(name):
        return (name or '').strip().lower()

    def normalize_url(url):
        return (url or '').strip().lower()

    from difflib import SequenceMatcher as _SM

    def similarity(a, b):
        return _SM(None, a, b).ratio()

# 导入阶段近似名自动拦截阈值（dedup_strict 引擎侧 0.90 仅报告人工审阅，
# 入库侧取更高阈值保守自动拦截，避免误伤相似但不同的正常台）
FUZZY_SIM_BLOCK = 0.95

# radio-browser API 服务器列表（自动轮询）
API_SERVERS = [
    "https://de1.api.radio-browser.info",
    "https://de2.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
]

REQUEST_TIMEOUT = 30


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


def _station_name_key(name: str) -> str:
    """归一化电台名称, 用于导入防重比较"""
    return normalize_name(name)


def _station_url_keys(url):
    """返回 (归一URL键, host, 是否门户型无路径)；口径与 dedup_utils.normalize_url 一致"""
    nurl = normalize_url(url) if url else None
    if not nurl:
        return '', '', False
    path_part = nurl.split('?', 1)[0]
    host = path_part.split('/', 1)[0]
    portal = '/' not in path_part
    return nurl, host, portal


def _row_quality(s: dict):
    """质量分（入库侧保留语义，对齐 dedup_strict：clickcount 为主、完整度为辅）。
    入参兼容 map_station 产的 dict 与 build_protect_index 行合成的 dict，
    两侧字段口径完全对称，保证「新台与库内台」比较结果公平。"""
    try:
        click = int(s.get('clickcount') or 0)
    except (TypeError, ValueError):
        click = 0
    comp = 0
    for k in ("country", "language", "homepage"):
        if s.get(k) and str(s.get(k)).strip():
            comp += 5
    if s.get("favicon") and str(s.get("favicon")).strip():
        comp += 3
    if s.get("bitrate") and s.get("bitrate") > 64:
        comp += 2
    if s.get("tags") and str(s.get("tags")).strip():
        comp += 2
    if s.get("url_resolved") and str(s.get("url_resolved")).strip():
        comp += 2
    return click * 1000 + comp


# ============================================================
# 导入防重内存索引（判定口径与 dedup_strict.py 一致）
# ============================================================
# 全库活跃电台一次性载入内存（约 4.5w 行、数十 MB），批次 upsert 后增量吸收，
# 避免逐批全表查询；索引异常时由定期 dedup 兜底。
# ============================================================

_protect_rows = {}            # station_uuid -> {'nk','cc','ukey','host','portal','q'}
_name_index = {}              # (归一名, 国家码) -> [uuid, ...]
_name_fuzzy_index = {}        # 国家码 -> set(归一名, ...)，供模糊近名同国比对
_name_index_quality = {}      # uuid -> 质量分
_url_index = {}               # 归一URL键 -> [uuid, ...]
_host_index = {}              # host -> [uuid, ...]
_PROTECT_INDEX_READY = False


def _remove_key_entry(idx, key, uid):
    entries = idx.get(key)
    if entries is None:
        return
    try:
        entries.remove(uid)
    except ValueError:
        pass
    except KeyError:
        idx.pop(key, None)
        return
    if not entries:
        idx.pop(key, None)


def _protect_index_remove(uid):
    """从索引中移除该 uuid 的全部键位（吸收新记录前先清理旧键）"""
    entry = _protect_rows.pop(uid, None)
    if entry is None:
        return
    _name_index_quality.pop(uid, None)
    if entry.get('nk'):
        _remove_key_entry(_name_index, (entry['nk'], entry['cc']), uid)
    if entry.get('ukey'):
        _remove_key_entry(_url_index, entry['ukey'], uid)
    if entry.get('host'):
        _remove_key_entry(_host_index, entry['host'], uid)


def _protect_absorb(uid, name, cc_raw, url_raw, quality_row):
    """吸收一条记录进防重索引；quality_row 为含质量字段的 dict"""
    if not uid:
        return
    uid = str(uid)
    _protect_index_remove(uid)
    nk = _station_name_key(name or '')
    cc = (cc_raw or '').strip().upper()
    ukey, host, portal = _station_url_keys(url_raw)
    q = _row_quality(quality_row)
    _protect_rows[uid] = {'nk': nk, 'cc': cc, 'ukey': ukey, 'host': host,
                          'portal': portal, 'q': q}
    _name_index_quality[uid] = q
    if nk:
        _name_index.setdefault((nk, cc), []).append(uid)
        if cc:
            _name_fuzzy_index.setdefault(cc, set()).add(nk)
    if ukey:
        _url_index.setdefault(ukey, []).append(uid)
        if host:
            _host_index.setdefault(host, []).append(uid)


def _protect_absorb_db_row(r):
    """r: (station_uuid, name, countrycode, country, url_resolved,
           clickcount, homepage, favicon, bitrate, language, tags)"""
    _protect_absorb(r[0], r[1], r[2] or r[3], r[4],
                    {'name': r[1], 'url_resolved': r[4],
                     'clickcount': r[5] or 0, 'homepage': r[6], 'favicon': r[7],
                     'bitrate': r[8] or 0, 'language': r[9], 'tags': r[10],
                     'countrycode': r[2], 'country': r[3]})


def _protect_absorb_station(s):
    """吸收一条 map_station 产出的新台记录进防重索引"""
    _protect_absorb(
        s.get('station_uuid'), s.get('name'),
        s.get('countrycode') or s.get('country'),
        s.get('url_resolved') or s.get('url') or '', s)


def build_protect_index(conn):
    """一次性载入全库活跃电台，建立导入防重内存索引"""
    global _PROTECT_INDEX_READY
    _protect_rows.clear()
    _name_index.clear()
    _name_fuzzy_index.clear()
    _name_index_quality.clear()
    _url_index.clear()
    _host_index.clear()
    with conn.cursor() as cur:
        cur.execute("""
            SELECT station_uuid, name, countrycode, country, url_resolved,
                   clickcount, homepage, favicon, bitrate, language, tags
            FROM stations
            WHERE is_active = TRUE
        """)
        rows = cur.fetchall()
    for r in rows:
        _protect_absorb_db_row(r)
    _PROTECT_INDEX_READY = True
    logger.info(f"  防重索引建立完成: {len(_protect_rows)} 条活跃电台")


def filter_duplicate_names(conn, stations, exempt_uuids=None):
    """
    导入前名称防重（归一化口径，判定与 dedup_strict.py 规则 B/C 一致）:
    - 归一名 + 同国(country/countrycode) 命中 → 已有台质量更高则跳过新台
    - 同国 + 首字同桶 + 归一名模糊相似度 >= FUZZY_SIM_BLOCK → 近似重复, 跳过新台
    exempt_uuids: 本批次中已存在于库内的 uuid（更新而非新入），直接放行，
                  避免被其在防重索引中的旧记录误拦。
    返回过滤后的 stations 列表
    """
    if not stations:
        return stations

    skipped = 0
    filtered = []
    for s in stations:
        uid = str(s.get('station_uuid') or '')
        if exempt_uuids and uid in exempt_uuids:
            filtered.append(s)
            continue

        name = (s.get('name') or '').strip()
        if not name:
            filtered.append(s)
            continue

        nk = _station_name_key(name)
        cc = ((s.get('countrycode') or s.get('country') or '') or '').strip().upper()
        candidates = _name_index.get((nk, cc), []) if nk else []

        # 同国同归一名: 比较质量决定去留
        if candidates:
            existing_score = max(
                (_name_index_quality.get(t, 0) for t in candidates),
                default=0,
            )
            if existing_score >= _row_quality(s):
                skipped += 1
            else:
                filtered.append(s)
            continue

        # 同国 + 首字同桶 + 归一名模糊相似度 >= FUZZY_SIM_BLOCK: 近似重复拦截
        # （与 dedup_strict 的模糊候选一致，仅同国同首字桶，避免高相似但明显无关的误伤）
        if cc and nk:
            first = nk[:1]
            dup_found = False
            for onk in _name_fuzzy_index.get(cc, ()):
                if not onk or onk[0] != first:
                    continue
                if similarity(nk, onk) >= FUZZY_SIM_BLOCK:
                    dup_found = True
                    break
            if dup_found:
                skipped += 1
                continue

        filtered.append(s)

    if skipped > 0:
        logger.info(f"  导入前名称去重: 跳过 {skipped} 条重复/近似台")
    return filtered


def filter_duplicate_urls(conn, stations, exempt_uuids=None):
    """
    导入前 URL 防重（归一化口径，判定与 dedup_strict.py 一致）:
    - 归一 url_resolved 键命中 → 库内同键台质量更高则跳过新台，防止重复入库；
      否则保留（后续由 upsert + 定期 dedup 收敛）
    - 门户型补充：新台 URL 归一后无路径（portal 落地页变体，如 ?ref= 营销链接），
      且同国同 host 已有台 → 跳过；
      zeno.fm / torontocast 等同 host 不同路径的正当多频道站不受影响
    返回过滤后的 stations 列表
    """
    if not stations:
        return stations

    skipped = 0
    filtered = []
    for s in stations:
        uid = str(s.get('station_uuid') or '')
        if exempt_uuids and uid in exempt_uuids:
            filtered.append(s)
            continue

        u = (s.get('url_resolved') or '').strip()
        ukey, host, portal = _station_url_keys(u)
        cc = ((s.get('countrycode') or s.get('country') or '') or '').strip().upper()
        blocked = False

        if ukey:
            existing = _url_index.get(ukey, [])
            if existing:
                best = max(
                    (_name_index_quality.get(t, 0) for t in existing),
                    default=0,
                )
                # 库内同键台质量更高 → 跳过（防同流重复入库）
                if best >= _row_quality(s):
                    blocked = True

            # 门户型补充：无路径落地页变体 + 同国同 host 已有台（如 rautemusik ?ref= 变体）
            if not blocked and portal and cc:
                for t in _host_index.get(host, ()):
                    entry = _protect_rows.get(t)
                    if entry and entry['cc'] == cc:
                        blocked = True
                        break

        if blocked:
            skipped += 1
            continue
        filtered.append(s)

    if skipped > 0:
        logger.info(f"  流地址去重: 跳过 {skipped} 条重复/门户型变体")
    return filtered


def _collapse_batch_extras(stations, exempt_uuids):
    """批内防重：库内已存在的 uuid（exempt, 更新类）原样放行；其余若互相抢
    同一个归一 URL 键或「归一名+国家」键，只保留质量最高的一条，其余丢弃。
    防止同一批次内不同 uuid 的重复行直接双双写库（下一轮 dedup_strict cron 兜底）。"""
    kept = []
    seen = set()
    # 质量高者优先占键位
    for s in sorted(stations, key=_row_quality, reverse=True):
        uid = str(s.get('station_uuid') or '')
        if exempt_uuids and uid in exempt_uuids:
            kept.append(s)
            continue
        nk = _station_name_key((s.get('name') or '').strip())
        cc = ((s.get('countrycode') or s.get('country') or '') or '').strip().upper()
        ukey, _host, _portal = _station_url_keys(
            (s.get('url_resolved') or s.get('url') or '').strip())
        k_url = ('u', ukey) if ukey else None
        k_name = ('n', nk, cc) if nk else None
        if (k_url and k_url in seen) or (k_name and k_name in seen):
            continue
        if k_url:
            seen.add(k_url)
        if k_name:
            seen.add(k_name)
        kept.append(s)
    if len(kept) < len(stations):
        logger.info(f"  批内去重: 丢弃 {len(stations) - len(kept)} 条同批重复台")
    return kept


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

    # 防重索引：首个有实际入库需求的批次前一次性载入全库活跃电台，
    # 之后随每批入库增量吸收，避免逐批全表查询。
    exempt_uuids = set()
    if not dry_run and conn and stations:
        if not _PROTECT_INDEX_READY:
            build_protect_index(conn)

        # 入库前先查询本批中「已存在于库内」的 uuid（更新类）:
        # 这些 uuid 在两个防重过滤器中直接放行，避免其在索引中的旧行把本批更新误拦。
        # 注意：%s 会被 psycopg2 适配成 text[]，与 uuid 列比较会触发
        # "operator does not exist: uuid = text"，进而使整笔事务进入 aborted 状态，
        # 导致随后的 UPSERT 全部失败却被误计为「新增」（曾造成写入 0 条）。
        # 显式转成 uuid[] 即可避免该类型错误。
        _uuids = [s["station_uuid"] for s in stations if s.get("station_uuid")]
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT station_uuid FROM stations WHERE station_uuid = ANY(%s::uuid[])",
                    (_uuids,),
                )
                exempt_uuids = {str(r[0]) for r in cur.fetchall()}
        except Exception as e:
            # 查询失败会使事务作废，必须回滚到干净状态再继续。
            try:
                conn.rollback()
            except Exception:
                pass
            logger.warning(f"  存在性判定查询失败（本批全部按新台执行防重过滤）: {e}")

        # 导入前去重（仅拦「新入库」的行，库内已存在的 uuid 放行走更新）：
        # 同名不同 station_uuid（归一名+国家）与同流地址不同 station_uuid（url_resolved）。
        # WHYU 89.1 案例：radio-browser 同一物理台两条记录（名字不同，name 过滤拦不住），
        # 双双入库后前端推荐 grid 同 data-url 双卡片、播放时同时高亮两张。
        stations = filter_duplicate_names(conn, stations, exempt_uuids=exempt_uuids)
        if stations:
            stations = filter_duplicate_urls(conn, stations, exempt_uuids=exempt_uuids)

        # 批内防重：同批中不同 uuid 但指向同一 URL 键 / 同名同国的行只留质量最高者，
        # 否则会双双写库成重（下一轮 dedup_strict cron 才能回收）。
        stations = _collapse_batch_extras(stations, exempt_uuids)

    # 入库
    ins, upd = upsert_stations(conn, stations, dry_run)

    # 入库成功后把本批记录吸收进防重索引
    if not dry_run and conn:
        for s in stations:
            _protect_absorb_station(s)

    # 收集本次新增电台的有效 favicon（仅用于触发后续图标下载）
    new_favicons = []
    if not dry_run and conn and ins > 0:
        _seen = set()
        for s in stations:
            uid = s.get("station_uuid")
            if not uid or uid in exempt_uuids:
                continue
            fav = s.get("favicon")
            if not fav or fav in _seen:
                continue
            if _re.match(r'^https?://', fav, _re.IGNORECASE) and not _re.search(r'\.svg($|\?)', fav, _re.IGNORECASE):
                _seen.add(fav)
                new_favicons.append(fav)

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

    # 采集后自动清理重复电台（统一去重引擎 dedup_strict）
    if not args.dry_run and total_collected > 0:
        logger.info("=" * 60)
        logger.info("🧹 采集后自动清理重复电台（统一去重引擎 dedup_strict）")
        logger.info("=" * 60)
        try:
            import subprocess
            _dedup_script = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                          '..', 'scripts', 'dedup_strict.py')
            if not os.path.exists(_dedup_script):
                _dedup_script = '/home/ubuntu/radio/backend/dedup_strict.py'
            if os.path.exists(_dedup_script):
                _r = subprocess.run(
                    [sys.executable, _dedup_script, '--force', '--skip-risky', '--no-fuzzy'],
                    capture_output=True, text=True, timeout=300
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
            logger.warning("  去重执行超时（300s），已跳过")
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
