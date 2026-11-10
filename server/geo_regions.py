# -*- coding: utf-8 -*-
"""地区名规范化、省份归并与坐标反查。

背景
----
stations.state 来自 radio-browser 众包数据，同一省份存在多种写法：

* 现代汉语拼音      Anhui / Zhejiang
* 旧式 Wade-Giles   Anhwei / Chekiang
* 大小写不一致      jilin / Jilin
* 城市或河流名      Dalian / Chungking / Amur River
* 中文              成都 / 黑龙江

不归并的后果：定位返回省名后按 ``state ILIKE '%Anhui%'`` 查询，只能命中
37 个电台，而 Anhwei 的另外 15 个被漏掉；地区选择器也会同时出现
"Anhui" 与 "Anhwei" 两个重复项。

适用范围
--------
只归并中国（含港澳台）。其他国家 state 取值极度分散（美国有 422 种，
含 "Los Angeles CA" 这类"城市+州码"），逐国建表收益低，原样返回。

对外接口
--------
    normalize_state(cc, state)               归并到规范名
    expand_state_variants(cc, state)         返回全部等价写法
    build_state_condition(col, cc, s, params) 生成参数化的 SQL 过滤片段
    is_province_like(cc, state)              是否为真实省级行政区
    merge_state_rows(cc, rows)               (state, count) 列表归并
    reverse_geocode(lat, lon)                坐标反查（Nominatim，带缓存）
"""

import threading
import time
from typing import Dict, List, Optional, Sequence, Tuple

try:
    import requests
except Exception:  # pragma: no cover - 服务器未装 requests 时降级
    requests = None  # type: ignore


# ------------------------------------------------------------------ 静态数据

#: 中国省级行政区：规范名 -> 其他已知写法。
#: 规范名取 radio-browser 中出现次数最多的写法，保证归并后仍能命中主流数据。
#: Dalian / Chungking / 成都 等城市写法归入所属省份，可提升"附近电台"覆盖率。
CN_STATES: Dict[str, List[str]] = {
    "Beijing": ["Peking", "北京"],
    "Tianjin": ["Tientsin", "天津"],
    "Hebei": ["Hopei", "河北"],
    "Shanxi": ["Shansi", "山西"],
    "Inner Mongolia": ["Nei Mongol", "内蒙古"],
    "Liaoning": ["Fengtian", "Mukden", "Dalian", "辽宁", "大连"],
    "Jilin": ["Kirin", "吉林"],
    "Heilongjiang": ["Amur River", "Harbin", "黑龙江", "哈尔滨"],
    "Shanghai": ["上海", "Shanghai Direct Administered Municipality"],
    "Jiangsu": ["Kiangsu", "江苏"],
    "Zhejiang": ["Chekiang", "浙江"],
    "Anhui": ["Anhwei", "安徽", "合肥"],
    "Fujian": ["Fukien", "福建"],
    "Jiangxi": ["Kiangsi", "江西"],
    "Shandong": ["Shantung", "山东", "Jinan", "济南", "Qingdao", "青岛", "Anqiu", "安丘", "安丘市"],
    "Henan": ["Honan", "河南"],
    "Hubei": ["Hupei", "Hupeh", "湖北"],
    "Hunan": ["湖南", "huna", "hun"],
    "Guangdong": ["Kwangtung", "Canton", "广东", "Guangzhou", "广州", "Shenzhen", "深圳"],
    "Guangxi": ["Kwangsi", "广西"],
    "Hainan": ["海南"],
    "Chongqing": ["Chungking", "重庆"],
    "Sichuan": ["Szechuan", "Szechwan", "Chengtu", "成都", "四川"],
    "Guizhou": ["Kweichow", "贵州"],
    "Yunnan": ["云南"],
    "Tibet": ["Xizang", "西藏"],
    "Shaanxi": ["Shensi", "陕西"],
    "Gansu": ["Kansu", "甘肃"],
    "Qinghai": ["Tsinghai", "青海"],
    "Ningxia": ["Ningsia", "宁夏"],
    "Xinjiang": ["Sinkiang", "新疆"],
    "Hong Kong": ["Hongkong", "香港"],
    "Macau": ["Macao", "澳門", "澳门"],
    "Taiwan": ["台湾"],
}

#: 非行政区取值：国家性、机构或综合分类，不应出现在地区选择器中。
_NON_PROVINCE = {
    "", "others", "other", "national", "nationwide", "cctv", "cetv", "music",
    "various", "china", "worldwide", "international", "unknown", "n/a", "none",
    # 1476：复合脏值（来自上游目录，无地理意义），不能出现在省州列表里
    "taiwan hongkong", "taiwan, hongkong", "hongkong taiwan",
}

#: 视为"使用本表归并"的国家/地区代码（空码也尝试，兼容只传省名的调用）。
_CN_SCOPE = {"", "CN", "HK", "MO", "TW"}

#: ISO 3166-2 一级行政区代码 -> 规范名。
#: Nominatim 的 ISO3166-2-lvl4 字段对国内最可靠：实测北京 address 没有 state，
#: 但返回 "CN-BJ"，是直辖市唯一的省一级线索。
CN_ISO_CODES: Dict[str, str] = {
    "CN-BJ": "Beijing", "CN-TJ": "Tianjin", "CN-HE": "Hebei", "CN-SX": "Shanxi",
    "CN-NM": "Inner Mongolia", "CN-LN": "Liaoning", "CN-JL": "Jilin",
    "CN-HL": "Heilongjiang", "CN-SH": "Shanghai", "CN-JS": "Jiangsu",
    "CN-ZJ": "Zhejiang", "CN-AH": "Anhui", "CN-FJ": "Fujian", "CN-JX": "Jiangxi",
    "CN-SD": "Shandong", "CN-HA": "Henan", "CN-HB": "Hubei", "CN-HN": "Hunan",
    "CN-GD": "Guangdong", "CN-GX": "Guangxi", "CN-HI": "Hainan",
    "CN-CQ": "Chongqing", "CN-SC": "Sichuan", "CN-GZ": "Guizhou",
    "CN-YN": "Yunnan", "CN-XZ": "Tibet", "CN-SN": "Shaanxi", "CN-GS": "Gansu",
    "CN-QH": "Qinghai", "CN-NX": "Ningxia", "CN-XJ": "Xinjiang",
    "CN-HK": "Hong Kong", "CN-MO": "Macau", "CN-TW": "Taiwan",
}

#: ISO 代码前缀兜底：下级市码（如 TW-TPE 台北）归入所属行政区。
_ISO_PREFIX_FALLBACK = {"TW": "Taiwan", "HK": "Hong Kong", "MO": "Macau"}

# 反查索引：写法（小写） -> 规范名
_ALIAS_TO_CANON: Dict[str, str] = {}
# 正向索引：规范名 -> 全部等价写法（保留原始大小写与中文写法）
_CANON_TO_ALIASES: Dict[str, List[str]] = {}
for _canon, _aliases in CN_STATES.items():
    _ALIAS_TO_CANON[_canon.lower()] = _canon
    _CANON_TO_ALIASES.setdefault(_canon, []).append(_canon)
    for _alias in _aliases:
        _alias = _alias.strip()
        _ALIAS_TO_CANON[_alias.lower()] = _canon
        _CANON_TO_ALIASES.setdefault(_canon, []).append(_alias)


# ------------------------------------------------------------------ 归并逻辑

def is_province_like(country_code: Optional[str], state: Optional[str]) -> bool:
    """判断 state 是否为真实省级行政区（过滤 Others / CCTV / Music 等）。"""
    cc = (country_code or "").upper()
    text = (state or "").strip()
    if cc in _CN_SCOPE:
        low = text.lower()
        if low in _NON_PROVINCE:
            return False
        # 1476：白名单制——只有规范省名或别名表命中才放行。
        # 之前是黑名单（只要不是 Others/CCTV 就放行），于是 Guangzhou / 安丘市 / hun
        # 这类城市名、缩写、脏值全漏进了省州选择器。
        return low in _ALIAS_TO_CANON
    return bool(text)


def _lookup_canon(raw: str) -> Optional[str]:
    """在别名表中查找规范名，未命中返回 None。"""
    text = (raw or "").strip()
    if not text:
        return None
    canon = _ALIAS_TO_CANON.get(text.lower())
    if canon:
        return canon
    # 中文容错："安徽省" / "中国安徽" 这类带修饰的写法
    for alias, target in _ALIAS_TO_CANON.items():
        if len(alias) >= 2 and not alias.isascii() and alias in text:
            return target
    return None


def normalize_state(country_code: Optional[str], state: Optional[str]) -> str:
    """把省份写法归并到规范名；无法识别（或非中国）时原样返回。"""
    raw = (state or "").strip()
    if not raw:
        return ""
    if (country_code or "").upper() not in _CN_SCOPE:
        return raw
    return _lookup_canon(raw) or raw


def state_from_address(country_code: Optional[str], address: dict) -> str:
    """从 Nominatim 的 address 对象解析规范省份名，解析不出返回空串。

    采信顺序：ISO3166-2-lvl4 代码 → state/province → 直辖市与特区名 → 城市名。
    候选字段必须能通过别名表校验才采用，否则会把 "Kowloon"（香港region）、
    "Shushan District"（合肥city）这类下级地名误当成省份。
    """
    if not isinstance(address, dict):
        return ""

    cc = (country_code or "").upper()
    if cc not in _CN_SCOPE:
        return (address.get("state") or address.get("province") or "").strip()

    iso = (address.get("ISO3166-2-lvl4") or "").strip().upper()
    if iso:
        if iso in CN_ISO_CODES:
            return CN_ISO_CODES[iso]
        fallback = _ISO_PREFIX_FALLBACK.get(iso.split("-")[0])
        if fallback:
            return fallback

    for key in ("state", "province", "state_district", "municipality", "city", "region"):
        canon = _lookup_canon(address.get(key) or "")
        if canon:
            return canon
    return ""


def expand_state_variants(country_code: Optional[str], state: Optional[str]) -> List[str]:
    """返回该省份在数据库中的全部等价写法（含规范名与原始写法）。"""
    raw = (state or "").strip()
    if not raw:
        return []
    canon = normalize_state(country_code, raw)
    variants: List[str] = []
    seen = set()

    def _add(value: str) -> None:
        value = (value or "").strip()
        key = value.lower()
        if value and key not in seen:
            seen.add(key)
            variants.append(value)

    _add(raw)
    _add(canon)
    if (country_code or "").upper() in _CN_SCOPE:
        # 中文写法同样要展开：库中存在 state='成都' / '黑龙江' 这类取值
        for alias in _CANON_TO_ALIASES.get(canon, []):
            _add(alias)
    return variants


def build_state_condition(
    column: str,
    country_code: Optional[str],
    state: Optional[str],
    params: List[object],
) -> Optional[str]:
    """生成参数化的省份过滤 SQL 片段，并把参数追加进 params。

    例：``state ILIKE '%Anhui%' OR state ILIKE '%Anhwei%'``
    ``column`` 必须是代码内常量，不接收外部输入。
    """
    variants = expand_state_variants(country_code, state)
    if not variants:
        return None
    clauses = []
    for value in variants:
        clauses.append("%s ILIKE %%s" % column)
        params.append("%" + value + "%")
    return "(" + " OR ".join(clauses) + ")"


def merge_state_rows(
    country_code: Optional[str],
    rows: Sequence[Tuple[str, int]],
    drop_non_province: bool = True,
) -> List[Tuple[str, int]]:
    """把 ``(state, count)`` 列表按规范名归并，返回按热度降序的结果。"""
    merged: Dict[str, int] = {}
    for row in rows:
        try:
            raw, count = row[0], int(row[1])
        except (IndexError, TypeError, ValueError):
            continue
        if drop_non_province and not is_province_like(country_code, raw):
            continue
        name = normalize_state(country_code, raw)
        if not name:
            continue
        merged[name] = merged.get(name, 0) + count
    return sorted(merged.items(), key=lambda item: (-item[1], item[0]))


# ------------------------------------------------------------------ 坐标反查

_NOMINATIM_URL = "https://nominatim.openstreetmap.org/reverse"
_REVERSE_TTL = 86400      # 命中结果缓存 24 小时
_REVERSE_FAIL_TTL = 300   # 失败结果只缓存 5 分钟，避免临时故障被长期固化
_reverse_cache: Dict[Tuple[float, float], Tuple[float, Optional[dict], int]] = {}
_reverse_lock = threading.Lock()


def reverse_geocode(lat, lon, timeout: float = 4.0) -> Optional[dict]:
    """经纬度 -> ``{country, country_name, state, state_name, source}``。

    使用 OpenStreetMap Nominatim，坐标按 0.01° 网格缓存。任何异常都返回
    ``None``，由调用方回退到 IP 定位，不向上抛错。
    """
    if requests is None:
        return None
    try:
        lat = float(lat)  # type: ignore[arg-type]
        lon = float(lon)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None

    key = (round(lat, 2), round(lon, 2))
    now = time.time()
    with _reverse_lock:
        cached = _reverse_cache.get(key)
        if cached and now - cached[0] < cached[2]:
            return cached[1]

    result: Optional[dict] = None
    try:
        resp = requests.get(
            _NOMINATIM_URL,
            params={"lat": lat, "lon": lon, "format": "jsonv2", "accept-language": "en"},
            headers={"User-Agent": "BreezeRadio/1.0 (+https://breezeradio.com.cn)"},
            timeout=timeout,
        )
        if resp.status_code == 200:
            address = (resp.json() or {}).get("address") or {}
            cc = (address.get("country_code") or "").upper()
            state = state_from_address(cc, address)
            result = {
                "country": cc,
                "country_name": address.get("country") or cc,
                "state": state,
                "state_name": state,
                "source": "gps",
            }
    except Exception:
        result = None

    with _reverse_lock:
        _reverse_cache[key] = (now, result, _REVERSE_TTL if result else _REVERSE_FAIL_TTL)
    return result
