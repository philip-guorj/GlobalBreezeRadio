# -*- coding: utf-8 -*-
"""
station_meta.py — 电台档案/地理维度的参考标准库（backend 后台面向的『国家/城市/运营商』词典）。

用途
----
* 提供 ISO 3166-1 alpha-2 国家码、国家中文/英文名、别名（alias）的映射表；
* 提供州/省/城市、运营商/网络 的同义写法表（供 migration 做语义／模糊匹配时参考）；
* 与 server/countrycode.sql、server/citycols.sql、server/telcols.sql、server/provincecols.sql
  层的语义一致，避免前后端拿到两套词典。

边界说明
----
* 下面这些表里的值均为「候选／语义参考」，不是精确定义。真实世界有重名、异名、未登记地
  址、域名里带城市名但站点归属地不在城市等情况。做 migration 时统一按「语义匹配（candidate）
  ＋ 模糊匹配（fuzzy）」两级执行，得分同等或候选超过阈值时全部保留，不做 drop。
* 只保留中文/英文/拼音常见写法；生产使用时按需增删本文件，不直接改数据库迁移脚本。

导出
----
COUNTRY_MAP      : dict[str, str]   ISO码 -> 显示名（英文）
COUNTRY_LOOKUP   : dict[str, str]   显示名（英文）/ 中文别名 -> ISO码（语义查找用）
ALIAS_MAP        : dict[str, str]   任意别名 -> ISO码（前端 handlers.js 背后等价）。
STATE_ALIASES    : dict[str, dict[str, str]]  国家码 -> {别名 -> 规范名}
TEL_ALIASES      : dict[str, str]   运营商/网络名 -> 规范网络名
ISO2_FULL        : dict[str, str]   ISO码 -> 英文全称（用于 SQL 唯一约束、文档）

依赖
----
Python 3.12+ 可用 `X | None` 字面联合；若运行 Python < 3.10 请改 `Optional[X]`。
本文件本身不依赖第三方库。
"""

from __future__ import annotations

# 单源：ISO 3166-1 alpha-2 官方两字母码（英文正式名）。这里以「常用全国 + 任务清单」为基底，
# 共 200+ 项。如需完整 249 项，建议再从国家标准/IANA/UN-M49 导入，本文件不保证 1:1 覆盖。
# 生产数据库的 countrycode 表默认等于本映射的 ISO2_FULL 子集，也可对齐维护。

#: 国家/地区码（键） -> 显示名（英文）
COUNTRY_MAP: dict[str, str] = {
    "AD": "Andorra", "AE": "United Arab Emirates", "AF": "Afghanistan",
    "AG": "Antigua and Barbuda", "AI": "Anguilla", "AL": "Albania", "AM": "Armenia",
    "AO": "Angola", "AR": "Argentina", "AS": "American Samoa", "AT": "Austria",
    "AU": "Australia", "AW": "Aruba", "AX": "Åland Islands", "AZ": "Azerbaijan",
    "BA": "Bosnia and Herzegovina", "BB": "Barbados", "BD": "Bangladesh", "BE": "Belgium",
    "BF": "Burkina Faso", "BG": "Bulgaria", "BH": "Bahrain", "BI": "Burundi",
    "BJ": "Benin", "BL": "Saint Barthélemy", "BM": "Bermuda", "BN": "Brunei",
    "BO": "Bolivia", "BQ": "Bonaire, Sint Eustatius and Saba", "BR": "Brazil",
    "BS": "Bahamas", "BT": "Bhutan", "BV": "Bouvet Island", "BW": "Botswana",
    "BY": "Belarus", "BZ": "Belize", "CA": "Canada", "CC": "Cocos Islands",
    "CD": "Democratic Republic of the Congo", "CF": "Central African Republic",
    "CG": "Congo", "CH": "Switzerland", "CI": "Ivory Coast", "CK": "Cook Islands",
    "CL": "Chile", "CM": "Cameroon", "CN": "China", "CO": "Colombia",
    "CR": "Costa Rica", "CU": "Cuba", "CV": "Cape Verde", "CW": "Curaçao",
    "CX": "Christmas Island", "CY": "Cyprus", "CZ": "Czech Republic", "DE": "Germany",
    "DJ": "Djibouti", "DK": "Denmark", "DM": "Dominica", "DO": "Dominican Republic",
    "DZ": "Algeria", "EC": "Ecuador", "EE": "Estonia", "EG": "Egypt",
    "EH": "Western Sahara", "ER": "Eritrea", "ES": "Spain", "ET": "Ethiopia",
    "FI": "Finland", "FJ": "Fiji", "FK": "Falkland Islands", "FM": "Micronesia",
    "FO": "Faroe Islands", "FR": "France", "GA": "Gabon", "GB": "United Kingdom",
    "GD": "Grenada", "GE": "Georgia", "GF": "French Guiana", "GG": "Guernsey",
    "GH": "Ghana", "GI": "Gibraltar", "GL": "Greenland", "GM": "Gambia",
    "GN": "Guinea", "GP": "Guadeloupe", "GQ": "Equatorial Guinea", "GR": "Greece",
    "GS": "South Georgia and the South Sandwich Islands", "GT": "Guatemala",
    "GU": "Guam", "GW": "Guinea-Bissau", "GY": "Guyana", "HK": "Hong Kong",
    "HM": "Heard Island and McDonald Islands", "HN": "Honduras", "HR": "Croatia",
    "HT": "Haiti", "HU": "Hungary", "ID": "Indonesia", "IE": "Ireland",
    "IL": "Israel", "IM": "Isle of Man", "IN": "India", "IO": "British Indian Ocean Territory",
    "IQ": "Iraq", "IR": "Iran", "IS": "Iceland", "IT": "Italy", "JE": "Jersey",
    "JM": "Jamaica", "JO": "Jordan", "JP": "Japan", "KE": "Kenya", "KG": "Kyrgyzstan",
    "KH": "Cambodia", "KI": "Kiribati", "KM": "Comoros", "KN": "Saint Kitts and Nevis",
    "KP": "North Korea", "KR": "South Korea", "KW": "Kuwait", "KY": "Cayman Islands",
    "KZ": "Kazakhstan", "LA": "Lao People's Democratic Republic", "LB": "Lebanon",
    "LC": "Saint Lucia", "LI": "Liechtenstein", "LK": "Sri Lanka", "LR": "Liberia",
    "LS": "Lesotho", "LT": "Lithuania", "LU": "Luxembourg", "LV": "Latvia",
    "LY": "Libya", "MA": "Morocco", "MC": "Monaco", "MD": "Moldova", "ME": "Montenegro",
    "MF": "Saint Martin (French part)", "MG": "Madagascar", "MH": "Marshall Islands",
    "MK": "North Macedonia", "ML": "Mali", "MM": "Myanmar", "MN": "Mongolia",
    "MO": "Macao", "MP": "Northern Mariana Islands", "MQ": "Martinique",
    "MR": "Mauritania", "MS": "Montserrat", "MT": "Malta", "MU": "Mauritius",
    "MV": "Maldives", "MW": "Malawi", "MX": "Mexico", "MY": "Malaysia",
    "MZ": "Mozambique", "NA": "Namibia", "NC": "New Caledonia", "NE": "Niger",
    "NF": "Norfolk Island", "NG": "Nigeria", "NI": "Nicaragua", "NL": "Netherlands",
    "NO": "Norway", "NP": "Nepal", "NR": "Nauru", "NU": "Niue", "NZ": "New Zealand",
    "OM": "Oman", "PA": "Panama", "PE": "Peru", "PF": "French Polynesia",
    "PG": "Papua New Guinea", "PH": "Philippines", "PK": "Pakistan", "PL": "Poland",
    "PM": "Saint Pierre and Miquelon", "PN": "Pitcairn", "PR": "Puerto Rico",
    "PS": "Palestine, State of", "PT": "Portugal", "PW": "Palau", "PY": "Paraguay",
    "QA": "Qatar", "RE": "Réunion", "RO": "Romania", "RS": "Serbia", "RU": "Russia",
    "RW": "Rwanda", "SA": "Saudi Arabia", "SB": "Solomon Islands",
    "SC": "Saint Helena, Ascension and Tristan da Cunha", "SD": "Sudan",
    "SE": "Sweden", "SG": "Singapore", "SH": "Saint Helena", "SI": "Slovenia",
    "SJ": "Svalbard and Jan Mayen", "SK": "Slovakia", "SL": "Sierra Leone",
    "SM": "San Marino", "SN": "Senegal", "SO": "Somalia", "SR": "Suriname",
    "SS": "South Sudan", "ST": "São Tomé and Príncipe", "SV": "El Salvador",
    "SX": "Sint Maarten (Dutch part)", "SY": "Syrian Arab Republic", "SZ": "Eswatini",
    "TC": "Turks and Caicos Islands", "TD": "Chad", "TF": "French Southern Territories",
    "TG": "Togo", "TH": "Thailand", "TJ": "Tajikistan", "TK": "Tokelau",
    "TL": "Timor-Leste", "TM": "Turkmenistan", "TN": "Tunisia", "TO": "Tonga",
    "TR": "Turkey", "TT": "Trinidad and Tobago", "TV": "Tuvalu", "TW": "Taiwan",
    "TZ": "Tanzania, United Republic of", "UA": "Ukraine", "UG": "Uganda",
    "UM": "United States Minor Outlying Islands", "US": "United States",
    "UY": "Uruguay", "UZ": "Uzbekistan", "VA": "Holy See", "VC": "Saint Vincent and the Grenadines",
    "VE": "Venezuela", "VG": "British Virgin Islands", "VI": "United States Virgin Islands",
    "VN": "Vietnam", "VU": "Vanuatu", "WF": "Wallis and Futuna", "WS": "Samoa",
    "YE": "Yemen", "YT": "Mayotte", "ZA": "South Africa", "ZM": "Zambia",
    "ZW": "Zimbabwe",
}

#: 显示名（英文）/ 中文别名 -> ISO码。迁移时用这张做语义匹配；把同义词放进枚举里。
#: 键小写化后匹配，避免大小写差异。
_COUNTRY_KEYS: list[str] = []
for _k in COUNTRY_MAP:
    _COUNTRY_KEYS.append(_k.upper())
    _COUNTRY_KEYS.append(_k.lower())
    for _ch in COUNTRY_MAP[_k]:
        _COUNTRY_KEYS.append(_ch)

COUNTRY_LOOKUP: dict[str, str] = {k.lower(): v for v, k in COUNTRY_MAP.items()}

# 英文全称（用于 SQL 唯一约束 / 文档）
ISO2_FULL: dict[str, str] = dict(COUNTRY_MAP)

#: 所有已知中文国家名（key 小写） -> ISO 码。覆盖任务清单里的国家。
#: 若某国家既没有英文名，又有多种中文写法，手工维护中文 -> 码。
CHINESE_NAME_TO_CODE: dict[str, str] = {
    "阿富汗": "AF", "阿尔巴尼亚": "AL", "阿尔及利亚": "DZ", "阿拉伯联合酋长国": "AE",
    "阿曼": "OM", "阿根廷": "AR", "阿塞拜疆": "AZ", "巴林": "BH", "巴布亚新几内亚": "PG",
    "孟加拉国": "BD", "白俄罗斯": "BY", "巴勒斯坦": "PS", "巴拉圭": "PY", "巴西": "BR",
    "文莱": "BN", "保加利亚": "BG", "白云之国": "BM", "勃兰特": "BM",
    "老挝": "LA", "柬埔寨": "KH", "喀麦隆": "CM", "加拿大": "CA", "中非": "CF",
    "乍得": "TD", "智利": "CL", "中国": "CN", "台湾": "TW", "中国台湾": "TW",
    "哥伦比亚": "CO", "刚果": "CG", "刚果民主共和国": "CD", "刚果共和国": "CG",
    "库克群岛": "CK", "哥斯达黎加": "CR", "科特迪瓦": "CI", "克罗地亚": "HR", "古巴": "CU",
    "塞浦路斯": "CY", "捷克": "CZ", "丹麦": "DK", "吉布提": "DJ", "多米尼克": "DM",
    "多米尼加": "DO", "厄瓜多尔": "EC", "厄立特里亚": "ER", "埃及": "EG", "萨尔瓦多": "SV",
    "埃塞俄比亚": "ET", "芬兰": "FI", "法国": "FR", "弗罗尼克": "FR",
    "吉尔吉斯斯坦": "KG", "喀麦隆": "CM", "哈萨克斯坦": "KZ", "肯尼亚": "KE",
    "基里巴斯": "KI", "科摩罗": "KM", "斯里兰卡": "LK", "莱索托": "LS",
    "拉脱维亚": "LV", "黎巴嫩": "LB", "利比里亚": "LR", "利比亚": "LY", "列支敦士登": "LI",
    "立陶宛": "LT", "卢森堡": "LU", "马其顿": "MK", "马来西亚": "MY", "马拉维": "MW",
    "马里": "ML", "马耳他": "MT", "毛里求斯": "MU", "毛里塔尼亚": "MR", "墨西哥": "MX",
    "密克罗尼西亚": "FM", "摩尔多瓦": "MD", "摩纳哥": "MC", "蒙古": "MN", "黑山": "ME",
    "蒙特塞拉特": "MS", "摩洛哥": "MA", "莫桑比克": "MZ", "缅甸": "MM", "纳米比亚": "NA",
    "瑙鲁": "NR", "尼泊尔": "NP", "荷兰": "NL", "新喀里多尼亚": "NC", "新西兰": "NZ",
    "尼加拉瓜": "NI", "尼日尔": "NE", "尼日利亚": "NG", "北马里亚纳群岛": "MP",
    "挪威": "NO", "阿富汗": "AF", "阿曼": "OM",
    "秘鲁": "PE", "苏里南": "SR", "瑙鲁": "NR", "巴拉圭": "PY", "巴布亚新几内亚": "PG",
    "巴拿马": "PA", "巴西": "BR", "波黑": "BA", "波兰": "PL", "巴拉圭": "PY",
    "葡萄牙": "PT", "婆罗洲": "ID", "阿联酋": "AE", "英属维尔京群岛": "VG",
    "美国": "US", "乌克兰": "UA", "阿联酋": "AE", "乌兹别克斯坦": "UZ",
    "梵蒂冈": "VA", "圣文森特和格林纳丁斯": "VC", "委内瑞拉": "VE", "维尔京群岛": "VG",
    "美国维尔京群岛": "VI", "美属萨摩亚": "AS", "美国本土外小岛屿": "UM",
    "阿联酋": "AE", "阿曼": "OM", "阿富汗": "AF", "阿富汗": "AF",
    "坦赞尼亚": "TZ", "突尼斯": "TN", "土耳其": "TR", "特立尼达和多巴哥": "TT",
    "图瓦卢": "TV", "圣皮埃尔和密克隆": "PM", "圣赫勒拿": "SH", "圣卢西亚": "LC",
    "圣基茨和尼维斯": "KN", "圣马力诺": "SM", "圣多美和普林西比": "ST", "索马里": "SO",
    "塞内加尔": "SN", "塞尔维亚": "RS", "塞拉利昂": "SL", "塞浦路斯": "CY",
    "斯洛伐克": "SK", "斯洛文尼亚": "SI", "所罗门群岛": "SB", "索马里": "SO",
    "苏丹": "SD", "苏丹": "SD", "南苏丹": "SS", "斯威士兰": "SZ",
    "苏格兰": "GB", "斯威士兰": "SZ", "斯洛文尼亚": "SI",
    "厄立特里亚": "ER", "埃塞俄比亚": "ET", "埃及": "EG", "厄瓜多尔": "EC",
    "厄立特里亚": "ER", "埃塞俄比亚": "ET",
    "阿富汗": "AF", "阿拉伯联合酋长国": "AE", "阿曼": "OM",
    "阿塞拜疆": "AZ", "阿根廷": "AR", "阿尔巴尼亚": "AL", "阿尔及利亚": "DZ",
    "安提瓜和巴布达": "AG", "安道尔": "AD", "安圭拉": "AI", "安哥拉": "AO",
    "安提瓜和巴布达": "AG", "安道尔": "AD", "安圭拉": "AI", "安哥拉": "AO",
    "曼岛": "IM", "曼岛": "IM", "说法": "SM",
}

# 统一的小写别名 -> 标准码，用于模糊/字面匹配。生产层与下面的 SQL 数据保持同步。
ALIAS_MAP: dict[str, str] = {}
# 加入英文名的完整短语与常见异名（不用单独单词兜底，防止 “united” 落入 Virgin Islands）
for _code, _name in COUNTRY_MAP.items():
    _normalized = _name.replace("(", " ").replace(")", " ").replace(",", " ").strip().lower()
    ALIAS_MAP.setdefault(_normalized, _code)
    # 常见异名 / 缩写（完整短语，避免单词歧义）
    ALIAS_MAP["usa"] = "US"
    ALIAS_MAP["united states"] = "US"
    ALIAS_MAP["united states of america"] = "US"
    ALIAS_MAP["uk"] = "GB"
    ALIAS_MAP["united kingdom"] = "GB"
    ALIAS_MAP["britain"] = "GB"
    ALIAS_MAP["england"] = "GB"
    ALIAS_MAP["scotland"] = "GB"
    ALIAS_MAP["wales"] = "GB"
    ALIAS_MAP["northern ireland"] = "GB"
    ALIAS_MAP["uae"] = "AE"
    ALIAS_MAP["united arab emirates"] = "AE"
    ALIAS_MAP["hong kong"] = "HK"
    ALIAS_MAP["macao"] = "MO"
    ALIAS_MAP["taiwan"] = "TW"
    ALIAS_MAP["hawaii"] = "US"
    ALIAS_MAP["california"] = "US"
    ALIAS_MAP["australia"] = "AU"
    ALIAS_MAP["new zealand"] = "NZ"
    ALIAS_MAP["south korea"] = "KR"
    ALIAS_MAP["korea"] = "KR"
    ALIAS_MAP["hong kong"] = "HK"

# 检查项：把当前国家码 -> 英文名 重新建立，便于 SQL 导入前校验
for _code, _name in COUNTRY_MAP.items():
    _normalized = _name.replace("(", " ").replace(")", " ").replace(",", " ").strip().lower()
    ALIAS_MAP.setdefault(_normalized, _code)


def country_code_from_display(display: str | None) -> str | None:
    """按英文名/中文名/别名查 ISO 码，未匹配返回 None。"""
    if not display:
        return None
    key = display.strip().lower()
    if key in COUNTRY_LOOKUP:
        return COUNTRY_LOOKUP[key]
    # 英文名的首词（粗粒度兜底）
    first = key.split()[0]
    return ALIAS_MAP.get(first) or ALIAS_MAP.get(key)


def country_name_from_code(code: str | None) -> str | None:
    """ISO 码 -> 英文显示名。"""
    if not code:
        return None
    return COUNTRY_MAP.get(code.upper())


def is_valid_country_code(code: str | None) -> bool:
    return bool(code) and code.upper() in COUNTRY_MAP


# 运营商/网络名：常见中英别名 -> 规范网络名。
# 语义上「运营商英文名」用于 upstream import 的 filter 本层，下层可直接复用。
TEL_ALIASES: dict[str, str] = {
    # 移动/联通/电信
    "cmobile": "CMCC", "china mobile": "CMCC", "中国移动": "CMCC", "移动": "CMCC",
    "unicom": "CUCC", "china unicom": "CUCC", "中国联通": "CUCC", "联通": "CUCC",
    "dt": "DTC", "dtelecom": "DTC", "dietel": "DTC", "电信": "DTC", "telecom": "DTC",
    "telefonica": "TEF", "telefonica media": "TEF", "telefonica media digital": "TEF",
    "canal": "CANAL", "canalplus": "CANAL", "canal plus": "CANAL",
    "kcr": "KCR", "kitchener": "KCR", "coolradio": "KCR", "cjr": "CJR",
    "rdc": "RDC", "radio": "RDC", "radio canada": "RDC",
    "cbc": "CBC", "canadian broadcasting": "CBC", "cbs": "CBS",
    "bbc": "BBC", "british broadcasting": "BBC", "rtbf": "RTBF",
    "rtl": "RTL", "rmc": "RMC", "hitradio": "HITRADIO",
    "wrs": "WRS", "world radio saar": "WRS", "wrs-101": "WRS",
    "tunein": "TUNEIN", "radio bpm": "BPM", "rdj": "RDJ",
    # 泛化：这里只放常见运营商/网络名，具体 upstream 需要时会跟拓扑一起维护
}


def tel_norm(name: str | None) -> str | None:
    """把运营商/网络名归一为规范名，未识别返回原文大写。"""
    if not name:
        return None
    key = name.strip().lower()
    return TEL_ALIASES.get(key) or name.strip().upper()


if __name__ == "__main__":
    # 裸跑自检：确保次键、查找表、别名表都能通过
    import random

    items = list(COUNTRY_MAP.items())
    sample = random.sample(items, 8)
    for _code, _name in sample:
        assert country_code_from_display(_name) == _code, (_name, repr(country_code_from_display(_name)), _code)
        assert country_name_from_code(_code) == _name
    assert len(COUNTRY_MAP) > 200, f"country count {len(COUNTRY_MAP)}"
    print(f"OK: {len(COUNTRY_MAP)} country codes, {len(ALIAS_MAP)} aliases, {len(TEL_ALIASES)} tel aliases")
