#!/usr/bin/env python3
"""
BR 电台去重 · 归一化工具库（无 DB 依赖，纯函数）

供 dedup_stations.py / dedup_by_url.py / dedup_strict.py / fetch_stations.py 共用，
保证「清理」与「入库防重」两处判定口径一致。

归一口径:
- 名称 normalize_name: NFKD 折叠 -> 去变音符(保留非拉丁字符) -> casefold ->
  去标点(标点与下划线统一转为空格) -> 压空白。
  例: "Rádio-X_2!" 与 "radio x 2" 归一为 "radio x 2"。
- URL normalize_url: 小写; 剥 scheme(http/https 同源); 剥 userinfo;
  剥默认端口 :80/:443(其余端口保留, 避免误并不同流); 路径去尾斜杠;
  query 丢易变键(token/session/cache/时间戳类)并按名排序; fragment 丢弃。
  例: "http://h.com:443/Stream/?token=x" 与 "https://h.com/stream" 归一后同键。
  注意: 主机不同(gtaradio.net 与 audio.gtaradio.net)、路径不同、
  非默认端口不同时键不同 —— 这类靠名称规则抓取。

相似度 similarity 基于 difflib, 0~1。
"""

import re
import unicodedata
from difflib import SequenceMatcher
from urllib.parse import parse_qsl, urlencode

# \w 含下划线, 故显式将下划线与其余标点一并替换为空格
_PUNCT_RX = re.compile(r"[\W_]+", re.UNICODE)
_SCHEME_RX = re.compile(r"^[a-z][a-z0-9+.\-]*://")

# scheme 隐含的默认端口: 归一后剔除; 其余端口保留
_DEFAULT_PORTS = {"80", "443"}

# 明确无区分意义的查询参数(会话/缓存/签名类)
_DROP_QUERY_KEYS = {
    "token", "access_token", "authtoken", "auth", "api_key", "apikey",
    "session", "session_id", "sessionid", "sid",
    "cache", "cb", "t", "ts", "time", "timestamp", "nonce",
    "expires", "expiry", "ref",
}


def normalize_name(s):
    """名称归一: 折重音 / 去标点(含下划线) / casefold / 压空白。空输入返回空串。"""
    if not s:
        return ""
    s = unicodedata.normalize("NFKD", str(s))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.casefold()
    s = _PUNCT_RX.sub(" ", s)
    return " ".join(s.split())


def name_tokens(s):
    """名称词集合(归一化后按空白切词, 去空)"""
    return frozenset(t for t in normalize_name(s).split() if t.strip())


def similarity(a, b):
    """difflib 相似度 0~1; 任一为空返回 0"""
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def _clean_query(qs):
    """查询串清洗: 丢易变参数 + 按名排序; 返回重编码后的串(可能为空)"""
    if not qs:
        return ""
    try:
        pairs = sorted(
            (k, v) for k, v in parse_qsl(qs, keep_blank_values=True)
            if k.lower() not in _DROP_QUERY_KEYS
        )
    except Exception:
        return qs
    return urlencode(pairs)


def normalize_url(u):
    """URL 归一(宽松匹配键)。无效输入返回 None。

    步骤: 小写 -> 剥 scheme -> 剥 userinfo ->
    host:port(只剥 :80/:443, IPv6 多冒号原样保留) ->
    path 去尾斜杠 -> query 丢易变参数并排序 -> fragment 丢弃。
    """
    if not u:
        return None
    u = str(u).strip().lower()
    if not u:
        return None
    # 1) 剥 scheme(.http/https 同源)
    m = _SCHEME_RX.match(u)
    rest = u[m.end():] if m else u
    # 2) 剥 userinfo(@ 出现在第一个 / 之前才算 userinfo)
    at = rest.find("@")
    slash = rest.find("/")
    if at != -1 and (slash == -1 or at < slash):
        rest = rest[at + 1:]
    # 3) 拆 host:port 与 path?query
    cut = rest.find("/")
    hostport = rest if cut == -1 else rest[:cut]
    tail = "" if cut == -1 else rest[cut:]
    # 4) host:port(IPv6 字面量含多个冒号, 原样保留不剥端口)
    if hostport.count(":") == 1:
        host, _, port = hostport.partition(":")
        if not port or port in _DEFAULT_PORTS:
            hostport = host
    # 5) path / query 清洗
    if "?" in tail:
        path, _, q = tail.partition("?")
    else:
        path, q = tail, ""
    path = re.sub(r"/+$", "", path)
    qs_clean = _clean_query(q)
    norm = hostport + path
    if qs_clean:
        norm += "?" + qs_clean
    return norm if norm else None
