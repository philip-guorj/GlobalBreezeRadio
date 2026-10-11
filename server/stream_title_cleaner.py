"""
stream_title_cleaner.py — ICY StreamTitle 清洗与结构化解析模块

解决"音频流提取 EPG 取到乱七八糟信息"问题的核心模块，独立成文件便于
api_server（实时 /stream-now）与 icy_collector（定时采集）复用。

处理三类脏数据：
1. iHeart Radio 系机器元数据：
     'Bruno Mars - text="Risk It All" song_spot="M" MediaBaseId="..." amgArtworkURL="http://..."'
     → 用 text="..." 字段提取真歌名，丢弃全部机器键值对
2. 站点广告后缀：
     'People by Ronnie Aldrich - Classic Vinyl on walmradio.com'
     → 去掉 " on xxx.tld" 尾部
3. 脏特征过滤：URL / 媒体扩展名 / 编码替换符 / 超长 / 协议残留 / 纯符号

输出统一结构：
    {"title": 展示用完整标题, "artist": ..., "song": ...,
     "confidence": "high"|"medium", "source_note": "iheart"|"normal"|...}
无法解析或判定为脏数据时返回 None（调用方应丢弃，不写入/不展示）。
"""
import re

# ------------------------------------------------------------
# iHeart Radio 等商业广播在 StreamTitle 中塞入的机器元数据特征
# ------------------------------------------------------------
_IHEART_MARKERS = re.compile(r'song_spot=|MediaBaseId=|itunesTrackId=|amgArtistId=|TAID=|spEventID=')
_IHEART_TEXT = re.compile(r'text="([^"]*)"')

# ------------------------------------------------------------
# 脏特征正则
# ------------------------------------------------------------
_URL_RE = re.compile(r'https?://|www\.', re.I)
# 媒体文件/分片扩展名（HLS .ts / .m3u8、音频裸文件等）
_EXT_RE = re.compile(r'\.(m3u8|m3u|ts|mp3|aac|flv|m4a|ogg|wav)(?:\?|$)', re.I)
# UTF-8 替换符：解码失败残留
_GARBLED_RE = re.compile(r'\ufffd')
# 协议/系统占位残留（整体非常短时）
_PROTOCOL_RE = re.compile(r'^(streamtitle|shoutcast|icecast|icy)\b', re.I)
# 站点广告后缀：" on walmradio.com" / " at radio-xyz.net"（仅标题尾部）
_AD_SUFFIX_RE = re.compile(
    r"\s+on\s+[\w.-]+\.(?:com|net|org|fm|tv|io|de|fr|it|es|nl|be|at|ch|co\.uk|radio)\s*$",
    re.I,
)
# 纯数字 / 纯符号 / 混合噪音
_JUNK_RE = re.compile(r'^[\d\s\W_]+$')
# 控制字符（解码兜底时可能带出 \x00 等）
_CTRL_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f]')

# 正常歌名/节目名长度上限（机器键值对动辄几百字符）
_MAX_TITLE_LEN = 120


# ------------------------------------------------------------
# 编码自适应解码
# 很多非 UTF-8 流（欧洲 Windows-1252/Latin-1）按 UTF-8 解码会得到
# 'FranÃ§ois' 或含 U+FFFD，这里做分级解码 + mojibake 反向修复。
# ------------------------------------------------------------
_MOJIBAKE_RE = re.compile(r'Ã©|Ã¨|Ã¼|Ã±|Ã¤|Ã¶|Ã»|Â\xa0|â€|â\x80', re.I)


def smart_decode(raw: bytes) -> str:
    """自适应解码 StreamTitle 原始字节串：
    1. 严格 UTF-8（成功且非 mojibake → 直接用）
    2. UTF-8 可解但疑似 mojibake → 按 Latin-1 重编码再按 UTF-8 反向修复
    3. UTF-8 失败 → Windows-1252 → Latin-1 逐级回退
    """
    if not raw:
        return ""
    # 1) 严格 UTF-8
    try:
        s = raw.decode("utf-8")
        if _GARBLED_RE.search(s):
            return s  # 有替换符说明本来就是坏字节，交给调用方 _is_dirty 处理
        if _MOJIBAKE_RE.search(s):
            # 反向修复：UTF-8 字节被误按 Latin-1 解码
            try:
                fixed = s.encode("latin-1").decode("utf-8")
                if not _GARBLED_RE.search(fixed):
                    return fixed
            except (UnicodeEncodeError, UnicodeDecodeError):
                pass
        return s
    except UnicodeDecodeError:
        pass
    # 2) Windows-1252（欧洲主流，如 François 的 0xE9）
    try:
        return raw.decode("windows-1252")
    except UnicodeDecodeError:
        pass
    # 3) Latin-1 永不失败，兜底
    return raw.decode("latin-1")


def _is_dirty(title: str) -> bool:
    """判定标题是否为脏数据（命中任一特征即 True）"""
    if not title or not title.strip():
        return True
    if len(title) > _MAX_TITLE_LEN:
        return True
    if _URL_RE.search(title):
        return True
    if _EXT_RE.search(title):
        return True
    if _GARBLED_RE.search(title):
        return True
    if _JUNK_RE.match(title):
        return True
    if _CTRL_RE.search(title):
        return True
    if _PROTOCOL_RE.match(title) and len(title) < 40:
        return True
    return False


def _strip_ad_suffix(title: str) -> str:
    """去掉站点广告后缀（仅命中标题尾部的 ' on 域名.tld'）"""
    return _AD_SUFFIX_RE.sub("", title).strip()


def parse_stream_title(raw_title: str):
    """
    解析 ICY StreamTitle，返回结构化 dict；脏数据返回 None。

    返回:
        {"title": str, "artist": str, "song": str,
         "confidence": "high"|"medium", "source_note": str}
    """
    raw = (raw_title or "").strip()
    if not raw:
        return None

    # ---------- 1) iHeart Radio 系机器元数据 ----------
    # 例: 'Bruno Mars - text="Risk It All" song_spot="M" MediaBaseId="3206087" ...'
    # 例: '- text="03 - HealthSweeper" song_spot="T" ...'
    if _IHEART_MARKERS.search(raw):
        m = re.match(r'^\s*([^-]+?)\s*-\s*', raw)
        artist = m.group(1).strip() if m else ""
        tm = _IHEART_TEXT.search(raw)
        song = tm.group(1).strip() if tm else ""
        song = _strip_ad_suffix(song)
        if _is_dirty(song):
            song = ""
        if not song and not artist:
            return None
        title = f"{artist} - {song}" if artist and song else (artist or song)
        return {
            "title": title,
            "artist": artist,
            "song": song,
            "confidence": "high" if (artist and song) else "medium",
            "source_note": "iheart",
        }

    # ---------- 2) 常规格式 ----------
    if _is_dirty(raw):
        return None

    clean = _strip_ad_suffix(raw)
    if not clean:
        return None

    parts = clean.split(" - ", 1)
    if len(parts) == 2:
        artist = parts[0].strip()
        song = parts[1].strip()
        return {
            "title": clean,
            "artist": artist,
            "song": song,
            "confidence": "high",
            "source_note": "normal",
        }
    return {
        "title": clean,
        "artist": "",
        "song": clean,
        "confidence": "medium",
        "source_note": "normal",
    }
