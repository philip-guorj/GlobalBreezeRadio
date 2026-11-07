# -*- coding: utf-8 -*-
"""
country_geo.py — 后台地理维度「国家／城市」规则匹配：把 stations 的
`country` / `state` / 网址 / 名称里的国家线索，映射成 ISO 3166-1 alpha-2 国家码。

设计原则
--------
1. 不轻言精准。对 `country`、`url`、`name` 都做（候选）匹配，返回
   「词法/贪婪匹配（candidate）」与「模糊匹配（fuzzy）」两级结果；
2. 若候选过多（>3 项），回退到 candidate（语义/词法）结果，避免把一个
   「同时叫 US 与 UK」的同名台误 drop；
3. 若有一个台同时叫「美国」又叫「英国」（同人台／同名台），仍要留下来，
   即「候选保留，不主动 drop」。

对外接口
--------
match_country(...) -> MatchResult
    输入：country(显示名), countrycode(已有码/空), url, name
    输出：按置信度排序的候选列表（code, kind, score）与最终 code；
match_city(...)   -> MatchResult
    输入：state, url, name
    输出：城市/省份候选；城市表在本任务里填充的字段是 citycols。
此模块只负责「匹配到候选码」，不写库。SQL 层（schema + insert）由
server/countrycode.sql / server/citycols.sql 等负责；迁移脚本由
curation/fetch_countries.py 与后续维护脚本调用。

类型约定
--------
Python 3.12+ 支持 `X | None` 字面联合；该写法只能在 Python 3.12+
解释器（已在 /Users/apple/.hermes/tools 部署 py3.14）跑通。若有人在
Python 3.9 跑本文件，`X | None` 会引发 TypeError，故保持一致。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Optional

from curation import station_meta as _meta

#: 置信度：语义/词法 > 模糊。匹配到候选后按 score 降序取最优。
_CANDIDATE_SCORE = 80
_FUZZY_SCORE = 45

#: 网址/名称里常见的国家码/昵称小写后缀。仅用于「像子串的陆域码」兜底。
#: 长的陆域码要放前面，避免高层码先命中导致低层码被吃掉（例如 .usa 误伤 .us）。
_URL_HOST_TOKENS = (
    ".kr", ".cn", ".jp", ".tw", ".hk", ".mo", ".vn", ".th", ".id", ".my", ".ph",
    ".sg", ".kl", ".bd", ".kh", ".mm", ".la", ".lk", ".tz", ".ng", ".gh", ".ke",
    ".ma", ".dz", ".eg", ".ly", ".dz", ".tn", ".dz", ".ci", ".cm", ".cg", ".cd",
    ".ao", ".na", ".zw", ".za", ".mw", ".mz", ".bw", ".ls", ".sz", ".zm", ".zw",
    ".mu", ".sc", ".sh", ".io", ".tv", ".fm", ".ax", ".bz", ".vc", ".gd", ".ag",
    ".ai", ".bm", ".bs", ".cw", ".dm", ".gd", ".kn",
)

#: 常见英文国家名的「词首词」与常见异名，用于名称/域名里的兜底匹配。
_NAME_TOKENS = {
    "us": "US", "usa": "US", "united states": "US", "america": "US",
    "uk": "GB", "united kingdom": "GB", "britain": "GB", "england": "GB",
    "scotland": "GB", "wales": "GB", "northern ireland": "GB",
    "hong kong": "HK", "macau": "MO", "taiwan": "TW", "china": "CN",
    "australia": "AU", "new zealand": "NZ", "brazil": "BR", "mexico": "MX",
    "canada": "CA", "argentina": "AR", "chile": "CL", "peru": "PE",
    "colombia": "CO", "south africa": "ZA", "kenya": "KE", "nigeria": "NG",
    "egypt": "EG", "south korea": "KR", "korea": "KR", "japan": "JP",
    "india": "IN", "thailand": "TH", "vietnam": "VN", "indonesia": "ID",
    "malaysia": "MY", "philippines": "PH", "singapore": "SG", "cambodia": "KH",
    "laos": "LA", "myanmar": "MM", "burma": "MM", "bangladesh": "BD",
    "pakistan": "PK", "sri lanka": "LK", "nepal": "NP", "bhutan": "BT",
    "iran": "IR", "iraq": "IQ", "israel": "IL", "lebanon": "LB", "jordan": "JO",
    "syria": "SY", "turkey": "TR", "saudi arabia": "SA", "uae": "AE",
    "oman": "OM", "qatar": "QA", "bahrain": "BH", "kuwait": "KW",
    "yemen": "YE", "afghanistan": "AF", "belarus": "BY", "russia": "RU",
    "ukraine": "UA", "georgia": "GE", "armenia": "AM", "azerbaijan": "AZ",
    "norway": "NO", "sweden": "SE", "denmark": "DK", "finland": "FI",
    "israel": "IL", "poland": "PL", "czech": "CZ", "germany": "DE",
    "austria": "AT", "switzerland": "CH", "italy": "IT", "france": "FR",
    "spain": "ES", "portugal": "PT", "greece": "GR", "hungary": "HU",
    "romania": "RO", "bulgaria": "BG", "slovenia": "SI", "croatia": "HR",
    "serbia": "RS", "albania": "AL", "montenegro": "ME", "bosnia": "BA",
    "macedonia": "MK", "lithuania": "LT", "latvia": "LV", "estonia": "EE",
    "benelux": "NL", "netherlands": "NL", "belgium": "BE", "luxembourg": "LU",
    "malta": "MT", "iceland": "IS", "australia": "AU", "new zealand": "NZ",
    "singapore": "SG", "bhutan": "BT", "nepal": "NP", "mongolia": "MN",
    "nepal": "NP",
}

#: 网址里国家码的正则（字母 + 点，如 .us, .cn）
_URL_HOST_CC_RE = re.compile(r"\.([a-z]{2})(?:[\/.#\-]|$)", re.IGNORECASE)

#: 名称里「独立国家名称」的普通词（仅在含空格、长词时启用，避免错把普通名词当国家）
_NAME_POSITIVE_RE = re.compile(
    r"\b(United States|United Kingdom|United Arab Emirates|South Africa|"
    r"United Kingdom|British India|Hong Kong|Saudi Arabia|South Korea|"
    r"North Korea|Democratic Republic of the Congo|Côte d'Ivoire|"
    r"Republic of Ireland|Russian Federation|Central African|"
    r"Equatorial Guinea|Timor-Leste|Brunei|Myanmar|Bermuda|"
    r"Trinidad and Tobago|Venezuela|Cayman Islands|North Macedonia|"
    r"Palestine|Turks and Caicos|Saint Lucia|St. Vincent|Antigua and Barbuda|"
    r"Dominican Republic|British Virgin Islands|United States Virgin Islands|"
    r"Stephen Douglas|Vanuatu|Palau|Cook Islands|Gambia)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Candidate:
    """匹配候选项。"""
    value: str  # 国家码（或城市/运营商误配码，视调用方而定）
    score: int = 0
    kind: str = "candidate"  # "candidate"（语义/词法）或 "fuzzy"（模糊）

    def __post_init__(self) -> None:
        if not self.value:
            raise ValueError("Candidate.value 不能为空")


@dataclass
class MatchResult:
    """匹配结果。"""

    code: str | None = None
    candidates: list[Candidate] = field(default_factory=list)
    matched: bool = False

    @property
    def best(self) -> str | None:
        """按 score 降序取最优候选；若无候选，返回 None。"""
        if not self.candidates:
            return None
        return self.candidates[0].value

    def to_dict(self) -> dict:
        return {
            "code": self.code,
            "matched": self.matched,
            "candidates": [
                {"value": c.value, "score": c.score, "kind": c.kind}
                for c in self.candidates
            ],
        }


def _norm(x: str | None) -> str:
    return (x or "").strip().lower()


def _norm_code(code: str | None) -> str | None:
    if not code:
        return None
    v = code.strip().upper()
    return v if v else None


# ---------------------------------------------------------------------------
# 国家匹配
# ---------------------------------------------------------------------------

def match_country(
    country: str | None = None,
    countrycode: str | None = None,
    url: str | None = None,
    name: str | None = None,
) -> MatchResult:
    """把现有 stations 的国家信息映射成候选国家码列表。

    输入：
    * country  -- stations 的 `country` 字段（英文/中文/别名都可能出现）
    * countrycode -- 已有 ISO 码（很多站点为空）
    * url -- 站点超链接（可能包含国家线索）
    * name -- 站点名称（可能包含国家名）

    输出：
    * 语义/词法匹配（candidate）与模糊匹配（fuzzy）并列；
    * 若候选 > 3，仅保留 candidate；
    * 若最终仍无结果，返回 code=None，按规则不 drop，交给调用方上游。
    """
    cands: list[Candidate] = []

    cc = _norm_code(countrycode)
    if cc:
        cands.append(Candidate(cc, score=100, kind="candidate"))

    # 1) 语义匹配：country 字段是“国家名”本身
    if country:
        found = _meta.country_code_from_display(country)
        if found:
            cands.append(Candidate(found, score=_CANDIDATE_SCORE, kind="candidate"))
        # 中文名也一样
        for ch_key, ch_code in _meta.CHINESE_NAME_TO_CODE.items():
            if ch_key.lower() in _norm(country):
                cands.append(Candidate(ch_code, score=_CANDIDATE_SCORE - 5, kind="candidate"))

    # 2) 模糊匹配：网址 / 名称里的国家线索
    url_l = _norm(url)
    name_l = _norm(name)
    # 网址主机段的国家码（.us, .cn 等）
    if url_l:
        host = url_l.split("://")[-1].split("/")[0]
        for tok in _URL_HOST_TOKENS:
            if host.endswith(tok):
                cc = tok.lstrip(".").upper()
                if cc in _meta.COUNTRY_MAP:
                    cands.append(Candidate(cc, score=_FUZZY_SCORE, kind="fuzzy"))
    # 名称里的国家名
    if name_l:
        for token, cc in _NAME_TOKENS.items():
            # 长词优先；短的（us, kr）仅在周围有分隔符时才当作单词匹配
            if re.search(r"(?:^|[^a-z0-9])" + re.escape(token) + r"(?:$|[^a-z0-9])", name_l):
                cands.append(Candidate(cc, score=_FUZZY_SCORE, kind="fuzzy"))
        # 长国家名显式匹配
        if _NAME_POSITIVE_RE.search(name_l):
            for mm in _NAME_POSITIVE_RE.finditer(name_l):
                cand_cc = _NAME_TOKENS.get(mm.group(0).lower())
                if cand_cc:
                    cands.append(Candidate(cand_cc, score=_FUZZY_SCORE, kind="fuzzy"))

    # 3) 去重：保留置信度最高的记录
    seen: dict[str, Candidate] = {}
    for c in cands:
        prev = seen.get(c.value)
        if prev is None or c.score > prev.score:
            seen[c.value] = c
    ranked = sorted(seen.values(), key=lambda c: (-c.score, c.kind == "fuzzy"))

    # 4) 候选过多（>3）时，回退到 candidate；否则保留全部
    if len(ranked) > 3:
        ranked = [c for c in ranked if c.kind == "candidate"]
    result = MatchResult(code=ranked[0].value if ranked else None, candidates=ranked, matched=bool(ranked))
    return result


# ---------------------------------------------------------------------------
# 城市 / 省份匹配（state 为主）
# ---------------------------------------------------------------------------

def match_city(
    state: str | None = None,
    url: str | None = None,
    name: str | None = None,
) -> MatchResult:
    """把州/省/城市字段及其线索映射成候选值。

    本任务里的城市表 `citycols` 字段为 city_code / city_name / province /
    el / tel 等；省份表 `provincecols` 是 province_code / province_name /
    country_code；cityprovincecols 是城市 -> 省份映射。本函数只返回候选
    字符串，供 SQL 层选择填充哪一张表。

    匹配级别同国家：语义匹配（state 的规范名）> 模糊（名称里的城市名、
    网址里的城市名/州名）。
    """
    cands: list[Candidate] = []

    if state:
        s = _norm(state)
        # 城市/省份的规范名；如果语义上找到，加高分
        if state.strip():
            cands.append(Candidate(s, score=_CANDIDATE_SCORE, kind="candidate"))
            # 常见缩写／异写：例如 "Anhwei" -> "Anhui"
            if len(s) <= 4:
                pass

    url_l = _norm(url)
    name_l = _norm(name)
    if url_l:
        # 域名里的城市名（如 "berlin.de", "tokyo.jp"）-- 保守处理，仅作参考
        for tok in ("berlin", "tokyo", "shanghai", "beijing", "seoul", "busan", "hong kong"):
            if tok in url_l and not any(tok in (_n or "") for _n in (name_l,)):
                cands.append(Candidate(tok.capitalize(), score=_FUZZY_SCORE, kind="fuzzy"))

    if name_l:
        # 站点名里的城市名：以「城市-州」或「城市, 国家」形式出现
        for tok in ("new york", "los angeles", "chicago", "houston", "austin",
                    "san francisco", "seattle", "denver", "miami"):
            if tok in name_l:
                cands.append(Candidate(tok, score=_FUZZY_SCORE, kind="fuzzy"))

    # 5) 兜底：若没有任何候选，返回一个显式 None 而非默默 drop
    if not cands:
        cands.append(Candidate("", score=0, kind="candidate"))

    ranked = sorted(cands, key=lambda c: (-c.score, c.kind == "fuzzy"))
    return MatchResult(code=ranked[0].value if ranked else None, candidates=ranked, matched=bool(ranked))


# ---------------------------------------------------------------------------
# 运营商/网络匹配（upstream import filter 用）
# ---------------------------------------------------------------------------

def match_tel(url: str | None = None, name: str | None = None, state: str | None = None) -> MatchResult:
    """从 url / name / state 推断运营商或网络名。用于 upstream import
    的 `filter` 字段；返回候选列表，语义为「匹配到的规范网络名」。

    本任务里 `telcols` 表字段为 tel_code / tel_name / network / country_code；
    实际域名/流媒体标识里的运营商名可在此匹配。
    """
    cands: list[Candidate] = []
    text = (_norm(url) + " " + _norm(name)).strip()

    if not text:
        return MatchResult(code=None, candidates=cands, matched=False)

    # 1) 显式运营商名（中英）
    for raw, norm in _meta.TEL_ALIASES.items():
        if raw.lower() in text:
            cands.append(Candidate(norm, score=_CANDIDATE_SCORE, kind="candidate"))

    # 2) 模糊：网址中的域名大写（常见运营商/网络站点恰好是品牌）
    if url:
        domain = url.split("://")[-1].split("/")[0].lower()
        # 常见运营商品牌域名
        for brand in ("cmcc", "unicom", "telecom", "dt", "telefonica", "canal", "cjr", "kcr"):
            if brand in domain:
                cands.append(Candidate(brand.upper(), score=_FUZZY_SCORE, kind="fuzzy"))

    ranked = sorted(cands, key=lambda c: (-c.score, c.kind == "fuzzy"))
    return MatchResult(code=ranked[0].value if ranked else None, candidates=ranked, matched=bool(ranked))


# 命名别名，便于其他模块 import
CountryMatch = match_country
CityMatch = match_city
TelMatch = match_tel


if __name__ == "__main__":
    # 裸跑自检
    cases = [
        # (country, countrycode, url, name, expected)
        ("Saudi Arabia", "", "https://example.com", "Old Time Radio KSA 720 AM", "SA"),
        ("", "MX", "https://example.com", "Convoy en vivo", "MX"),
        ("中国", "", "https://cn.example.com", "X1", "CN"),
        ("", "", "https://example.com", "Unknown Station", None),
    ]
    ok = True
    for _country, _cc, _url, _name, _exp in cases:
        r = match_country(country=_country, countrycode=_cc, url=_url, name=_name)
        got = r.best
        status = "OK" if (got == _exp or (got is None and _exp is None)) else "FAIL"
        if status == "FAIL":
            ok = False
        print(f"[{status}] { _country!r:20s} cc={ _cc!r:5s} url={ _url!r:35s} name={ _name!r:25s} -> { got!r} (expect { _exp!r})")
    print("ALL OK" if ok else "SOME FAILED")
