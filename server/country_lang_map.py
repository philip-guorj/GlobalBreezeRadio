#!/usr/bin/env python3
"""
国家 → 电台语言映射 + IP 查询
用于根据用户 IP 地址判断位置，推荐对应语言的电台列表。
"""

import json
import logging
import os
import time
from typing import Optional

import httpx

logger = logging.getLogger("country_lang_map")

# ============================================================
# 国家 → 主要电台语言（1:1 映射）
# ============================================================
# key   = ISO 3166-1 alpha-2 国家代码
# value = (language_code, language_name) 对应电台 languagecodes / language 字段
COUNTRY_LANG_MAP: dict[str, tuple[str, str]] = {
    # ---- 东亚 ----
    "CN": ("zh", "chinese"),
    "HK": ("zh", "chinese"),
    "MO": ("zh", "chinese"),
    "TW": ("zh", "chinese"),
    "JP": ("ja", "japanese"),
    "KR": ("ko", "korean"),
    "KP": ("ko", "korean"),
    "MN": ("mn", "mongolian"),
    # ---- 东南亚 ----
    "VN": ("vi", "vietnamese"),
    "TH": ("th", "thai"),
    "LA": ("lo", "laotian"),
    "KH": ("km", "khmer"),
    "MM": ("my", "burmese"),
    "ID": ("id", "indonesian"),
    "MY": ("ms", "malay"),
    "SG": ("zh", "chinese"),
    "PH": ("tl", "filipino"),
    "BN": ("ms", "malay"),
    "TL": ("pt", "portuguese"),
    # ---- 南亚 ----
    "IN": ("hi", "hindi"),
    "PK": ("ur", "urdu"),
    "BD": ("bn", "bengali"),
    "NP": ("ne", "nepali"),
    "LK": ("si", "sinhala"),
    "BT": ("dz", "dzongkha"),
    "MV": ("dv", "divehi"),
    # ---- 中亚 ----
    "KZ": ("kk", "kazakh"),
    "UZ": ("uz", "uzbek"),
    "KG": ("ky", "kyrgyz"),
    "TJ": ("tg", "tajik"),
    "TM": ("tk", "turkmen"),
    # ---- 中东 ----
    "SA": ("ar", "arabic"),
    "AE": ("ar", "arabic"),
    "QA": ("ar", "arabic"),
    "KW": ("ar", "arabic"),
    "OM": ("ar", "arabic"),
    "BH": ("ar", "arabic"),
    "IQ": ("ar", "arabic"),
    "SY": ("ar", "arabic"),
    "JO": ("ar", "arabic"),
    "LB": ("ar", "arabic"),
    "YE": ("ar", "arabic"),
    "PS": ("ar", "arabic"),
    "IR": ("fa", "persian"),
    "AF": ("ps", "pashto"),
    "TR": ("tr", "turkish"),
    "IL": ("he", "hebrew"),
    # ---- 欧洲（非英语国家） ----
    "FR": ("fr", "french"),
    "DE": ("de", "german"),
    "IT": ("it", "italian"),
    "ES": ("es", "spanish"),
    "PT": ("pt", "portuguese"),
    "NL": ("nl", "dutch"),
    "BE": ("nl", "dutch"),
    "CH": ("de", "german"),
    "AT": ("de", "german"),
    "PL": ("pl", "polish"),
    "CZ": ("cs", "czech"),
    "SK": ("sk", "slovak"),
    "HU": ("hu", "hungarian"),
    "RO": ("ro", "romanian"),
    "BG": ("bg", "bulgarian"),
    "RS": ("sr", "serbian"),
    "HR": ("hr", "croatian"),
    "SI": ("sl", "slovenian"),
    "BA": ("bs", "bosnian"),
    "MK": ("mk", "macedonian"),
    "AL": ("sq", "albanian"),
    "GR": ("el", "greek"),
    "EE": ("et", "estonian"),
    "LV": ("lv", "latvian"),
    "LT": ("lt", "lithuanian"),
    "UA": ("uk", "ukrainian"),
    "BY": ("be", "belarusian"),
    "RU": ("ru", "russian"),
    "DK": ("da", "danish"),
    "NO": ("no", "norwegian"),
    "SE": ("sv", "swedish"),
    "FI": ("fi", "finnish"),
    "IS": ("is", "icelandic"),
    "IE": ("en", "english"),
    "MT": ("mt", "maltese"),
    "LU": ("lb", "luxembourgish"),
    "MC": ("fr", "french"),
    "LI": ("de", "german"),
    "AD": ("ca", "catalan"),
    # ---- 英语国家 ----
    "US": ("en", "english"),
    "GB": ("en", "english"),
    "CA": ("en", "english"),
    "AU": ("en", "english"),
    "NZ": ("en", "english"),
    "ZA": ("en", "english"),
    "JM": ("en", "english"),
    "TT": ("en", "english"),
    "BS": ("en", "english"),
    # ---- 拉丁美洲 ----
    "MX": ("es", "spanish"),
    "AR": ("es", "spanish"),
    "CO": ("es", "spanish"),
    "CL": ("es", "spanish"),
    "PE": ("es", "spanish"),
    "VE": ("es", "spanish"),
    "EC": ("es", "spanish"),
    "BO": ("es", "spanish"),
    "UY": ("es", "spanish"),
    "PY": ("es", "spanish"),
    "CR": ("es", "spanish"),
    "PA": ("es", "spanish"),
    "GT": ("es", "spanish"),
    "CU": ("es", "spanish"),
    "DO": ("es", "spanish"),
    "HN": ("es", "spanish"),
    "SV": ("es", "spanish"),
    "NI": ("es", "spanish"),
    "BR": ("pt", "portuguese"),
    # ---- 非洲 ----
    "NG": ("en", "english"),
    "GH": ("en", "english"),
    "KE": ("en", "english"),
    "EG": ("ar", "arabic"),
    "DZ": ("ar", "arabic"),
    "MA": ("ar", "arabic"),
    "TN": ("ar", "arabic"),
    "LY": ("ar", "arabic"),
    "SD": ("ar", "arabic"),
    "SO": ("so", "somali"),
    "ET": ("am", "amharic"),
    "TZ": ("sw", "swahili"),
    "UG": ("sw", "swahili"),
    "RW": ("rw", "kinyarwanda"),
    "ZM": ("en", "english"),
    "ZW": ("en", "english"),
    "AO": ("pt", "portuguese"),
    "MZ": ("pt", "portuguese"),
    "MG": ("mg", "malagasy"),
    "SN": ("fr", "french"),
    "CI": ("fr", "french"),
    "CM": ("fr", "french"),
    "BF": ("fr", "french"),
    "ML": ("fr", "french"),
    "NE": ("fr", "french"),
    "TG": ("fr", "french"),
    "BJ": ("fr", "french"),
    "GN": ("fr", "french"),
}

# ============================================================
# 多语言国家：需要 Accept-Language 辅助决策
# ============================================================
# 在这些国家，浏览器 Accept-Language 头决定用哪种语言
# 如果 Accept-Language 不匹配，则使用默认值
MULTI_LANG_COUNTRIES: dict[str, dict[str, tuple[str, str]]] = {
    "BE": {  # 比利时
        "nl": ("nl", "dutch"),
        "fr": ("fr", "french"),
        "de": ("de", "german"),
    },
    "CH": {  # 瑞士
        "de": ("de", "german"),
        "fr": ("fr", "french"),
        "it": ("it", "italian"),
        "rm": ("rm", "romansh"),
    },
    "CA": {  # 加拿大（默认英语）
        "fr": ("fr", "french"),
    },
    "SG": {  # 新加坡（默认中文）
        "en": ("en", "english"),
        "ms": ("ms", "malay"),
        "ta": ("ta", "tamil"),
    },
    "IN": {  # 印度（默认印地语）
        "en": ("en", "english"),
        "bn": ("bn", "bengali"),
        "te": ("te", "telugu"),
        "mr": ("mr", "marathi"),
        "ta": ("ta", "tamil"),
        "ur": ("ur", "urdu"),
        "gu": ("gu", "gujarati"),
        "kn": ("kn", "kannada"),
        "ml": ("ml", "malayalam"),
    },
    "ZA": {  # 南非（默认英语）
        "af": ("af", "afrikaans"),
        "zu": ("zu", "zulu"),
        "xh": ("xh", "xhosa"),
    },
    "NG": {  # 尼日利亚（默认英语）
        "ha": ("ha", "hausa"),
        "yo": ("yo", "yoruba"),
        "ig": ("ig", "igbo"),
    },
    "KE": {  # 肯尼亚（默认英语）
        "sw": ("sw", "swahili"),
    },
    "TZ": {  # 坦桑尼亚（默认斯瓦希里）
        "en": ("en", "english"),
    },
    "LU": {  # 卢森堡
        "lb": ("lb", "luxembourgish"),
        "fr": ("fr", "french"),
        "de": ("de", "german"),
    },
}

# ============================================================
# IP → 国家查询（使用 ip-api.com 免费服务）
# ============================================================

# 内存缓存：{ip: (country_code, timestamp)}
_ip_cache: dict[str, tuple[Optional[str], float]] = {}
IP_CACHE_TTL = 3600  # 国家级缓存有效期（秒）
# 州级缓存：{ip: (state_code, state_name, timestamp)}
_region_cache: dict[str, tuple[Optional[str], Optional[str], float]] = {}
REGION_CACHE_TTL = 3600
IP_API_URL = "http://ip-api.com/json/{ip}?fields=countryCode"
IP_API_REGION_URL = "http://ip-api.com/json/{ip}?fields=countryCode,region,regionName"
_http_client: Optional[httpx.Client] = None


def _get_client() -> httpx.Client:
    global _http_client
    if _http_client is None:
        _http_client = httpx.Client(timeout=5.0)
    return _http_client


def lookup_country(ip: str) -> Optional[str]:
    """根据 IP 地址查询国家代码。返回 ISO 3166-1 alpha-2 或 None。"""
    # 私有/本地 IP 跳过
    if not ip or ip.startswith(("127.", "10.", "172.16.", "192.168.", "::1", "0.")):
        return None

    now = time.time()

    # 缓存命中
    if ip in _ip_cache:
        code, ts = _ip_cache[ip]
        if now - ts < IP_CACHE_TTL:
            return code

    try:
        resp = _get_client().get(IP_API_URL.format(ip=ip))
        if resp.status_code == 200:
            data = resp.json()
            code = data.get("countryCode") or None
            _ip_cache[ip] = (code, now)
            return code
        else:
            logger.warning("IP lookup failed for %s: HTTP %d", ip, resp.status_code)
    except Exception as e:
        logger.warning("IP lookup error for %s: %s", ip, e)

    return None


def lookup_region(ip: str) -> tuple[Optional[str], Optional[str]]:
    """根据 IP 查询州/省信息。返回 (state_code, state_name) 或 (None, None)。
    state_code 格式如 'CA', 'NY', 'GD'（中国广东省）；state_name 如 'California'。
    """
    if not ip or ip.startswith(("127.", "10.", "172.16.", "192.168.", "::1", "0.")):
        return None, None

    now = time.time()

    if ip in _region_cache:
        code, name, ts = _region_cache[ip]
        if now - ts < REGION_CACHE_TTL:
            return code, name

    try:
        resp = _get_client().get(IP_API_REGION_URL.format(ip=ip))
        if resp.status_code == 200:
            data = resp.json()
            state_code = data.get("region") or None   # e.g. 'CA', 'NY', 'GD'
            state_name = data.get("regionName") or None  # e.g. 'California', 'New York', 'Guangdong'
            _region_cache[ip] = (state_code, state_name, now)
            return state_code, state_name
        else:
            logger.warning("Region lookup failed for %s: HTTP %d", ip, resp.status_code)
    except Exception as e:
        logger.warning("Region lookup error for %s: %s", ip, e)

    return None, None


# ============================================================
# Accept-Language 解析
# ============================================================

def parse_accept_language(header: str) -> list[str]:
    """解析 Accept-Language 头，返回按优先级排好的语言代码列表。"""
    if not header:
        return []
    lang_codes = []
    for part in header.split(","):
        part = part.strip()
        lang = part.split(";")[0].strip().split("-")[0].lower()
        if lang:
            lang_codes.append(lang)
    return lang_codes


# ============================================================
# 主推荐函数
# ============================================================

def recommend_language(
    ip: str,
    accept_language: str = "",
    country_override: str = "",
    state_override: tuple = ("", ""),
) -> dict:
    """
    根据 IP 和 Accept-Language 头推荐电台语言。

    参数:
        country_override: 已确定国家代码时传入（如 GPS 坐标反查结果），跳过 IP 查询
        state_override:   与 country_override 配套的 (州/省代码, 州/省名)

    返回:
        {
            "language": "chinese",       # 电台 language 字段值
            "language_code": "zh",       # 电台 languagecodes 字段值
            "country": "CN",             # 国家代码
            "country_name": "China",     # 国家名（英文）
            "state": "GD",               # 州/省代码（如 CA, NY, GD），无则空字符串
            "state_name": "Guangdong",   # 州/省名（英文），无则空字符串
            "source": "geo",             # 判定来源: geo / accept_lang / default
        }
    """
    # ISO 3166 国家代码 → 英文名
    _country_names = {
        "CN": "China", "JP": "Japan", "KR": "South Korea", "US": "United States",
        "GB": "United Kingdom", "FR": "France", "DE": "Germany", "IT": "Italy",
        "ES": "Spain", "PT": "Portugal", "RU": "Russia", "BR": "Brazil",
        "IN": "India", "VN": "Vietnam", "TH": "Thailand", "ID": "Indonesia",
        "MY": "Malaysia", "PH": "Philippines", "SG": "Singapore",
        "NL": "Netherlands", "BE": "Belgium", "CH": "Switzerland",
        "SE": "Sweden", "NO": "Norway", "DK": "Denmark", "FI": "Finland",
        "PL": "Poland", "CZ": "Czech Republic", "AT": "Austria",
        "HU": "Hungary", "RO": "Romania", "UA": "Ukraine",
        "TR": "Turkey", "GR": "Greece", "IE": "Ireland",
        "EG": "Egypt", "ZA": "South Africa", "NG": "Nigeria",
        "KE": "Kenya", "AR": "Argentina", "MX": "Mexico",
        "CO": "Colombia", "CL": "Chile", "PE": "Peru",
        "HK": "Hong Kong", "TW": "Taiwan", "MO": "Macau",
        "AU": "Australia", "NZ": "New Zealand", "CA": "Canada",
        "SA": "Saudi Arabia", "AE": "UAE", "IL": "Israel",
        "PK": "Pakistan", "BD": "Bangladesh", "MM": "Myanmar",
    }

    if country_override:
        # 调用方已确定地区（例如 GPS 坐标反查），跳过 IP 查询
        country = country_override.upper()
        state_code, state_name = state_override
    else:
        country = lookup_country(ip)
        # 查询州/省（仅在 IP 定位到国家时生效）
        state_code, state_name = (None, None) if not country else lookup_region(ip)
    accept_langs = parse_accept_language(accept_language)

    # 辅助：构建含州级信息的响应
    def _build(country_code, country_name_val, source):
        return {
            "language": None,
            "language_code": None,
            "country": country_code or "",
            "country_name": country_name_val or "",
            "state": state_code or "",
            "state_name": state_name or "",
            "source": source,
        }

    # ---- 情况 1：IP 定位到国家 ----
    if country:
        # 1a: 多语言国家 → 优先匹配 Accept-Language
        if country in MULTI_LANG_COUNTRIES:
            lang_options = MULTI_LANG_COUNTRIES[country]
            for al in accept_langs:
                al_short = al.split("-")[0].lower()
                if al_short in lang_options:
                    code, name = lang_options[al_short]
                    return {
                        "language": name,
                        "language_code": code,
                        "country": country,
                        "country_name": _country_names.get(country, country),
                        "state": state_code or "",
                        "state_name": state_name or "",
                        "source": "geo+accept_lang",
                    }
            # 无匹配 → 用映射的默认值
            if country in COUNTRY_LANG_MAP:
                code, name = COUNTRY_LANG_MAP[country]
                return {
                    "language": name,
                    "language_code": code,
                    "country": country,
                    "country_name": _country_names.get(country, country),
                    "state": state_code or "",
                    "state_name": state_name or "",
                    "source": "geo",
                }

        # 1b: 单语言国家 → 直接映射
        if country in COUNTRY_LANG_MAP:
            code, name = COUNTRY_LANG_MAP[country]
            return {
                "language": name,
                "language_code": code,
                "country": country,
                "country_name": _country_names.get(country, country),
                "state": state_code or "",
                "state_name": state_name or "",
                "source": "geo",
            }

    # ---- 情况 2：无法判定国家 → 用 Accept-Language 头 ----
    if accept_langs:
        # 反向查找：从 Accept-Language 找最匹配的语言
        al_to_lang = {
            "zh": ("zh", "chinese"),
            "ja": ("ja", "japanese"),
            "ko": ("ko", "korean"),
            "fr": ("fr", "french"),
            "de": ("de", "german"),
            "it": ("it", "italian"),
            "es": ("es", "spanish"),
            "pt": ("pt", "portuguese"),
            "ru": ("ru", "russian"),
            "vi": ("vi", "vietnamese"),
            "th": ("th", "thai"),
            "id": ("id", "indonesian"),
            "ms": ("ms", "malay"),
            "tl": ("tl", "filipino"),
            "ar": ("ar", "arabic"),
            "hi": ("hi", "hindi"),
            "nl": ("nl", "dutch"),
            "pl": ("pl", "polish"),
            "tr": ("tr", "turkish"),
            "el": ("el", "greek"),
            "he": ("he", "hebrew"),
        }
        for al in accept_langs:
            base = al.split("-")[0].lower()
            if base in al_to_lang:
                code, name = al_to_lang[base]
                return {
                    "language": name,
                    "language_code": code,
                    "country": "",
                    "country_name": "",
                    "state": "",
                    "state_name": "",
                    "source": "accept_lang",
                }

    # ---- 情况 3：全部失败 → 默认英语 ----
    return {
        "language": "english",
        "language_code": "en",
        "country": "",
        "country_name": "",
        "state": "",
        "state_name": "",
        "source": "default",
    }


# ============================================================
# 快速测试
# ============================================================

if __name__ == "__main__":
    import sys

    test_ip = sys.argv[1] if len(sys.argv) > 1 else "8.8.8.8"
    test_accept = sys.argv[2] if len(sys.argv) > 2 else ""

    result = recommend_language(test_ip, test_accept)
    print(json.dumps(result, ensure_ascii=False, indent=2))
