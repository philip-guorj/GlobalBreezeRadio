"""
ICY 元数据采集器 v2 — 支持 HTTP/HTTPS/HLS 多协议

用法：
    python3 icy_collector.py --limit 2000
"""
import argparse
import json
import logging
import socket
import re
import sys
import time
import ssl
from datetime import datetime, timezone
from urllib.parse import urlparse

import httpx

# 统一清洗模块（兼容以包方式运行 / 直接脚本运行两种方式）
try:
    from server.stream_title_cleaner import parse_stream_title, smart_decode
except ImportError:
    from stream_title_cleaner import parse_stream_title, smart_decode

logger = logging.getLogger("icy_collector")

TIMEOUT_MS = 8000


def _get_top_stations(limit: int) -> list:
    from db_config import get_conn
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT station_uuid, name, url_resolved, url
                FROM stations WHERE lastcheckok = true
                  AND (url_resolved IS NOT NULL AND url_resolved != '')
                ORDER BY clickcount DESC LIMIT %s
            """, (limit,))
            return [{"uuid": r[0], "name": r[1], "url": r[2] or r[3]} for r in cur.fetchall()]
    finally:
        conn.close()


def _try_icy_http(url: str) -> str:
    """直接 socket 连接尝试读取 ICY 元数据"""
    try:
        parsed = urlparse(url)
        host = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        path = parsed.path or "/"
        if parsed.query: path += "?" + parsed.query

        sock = socket.create_connection((host, port), timeout=TIMEOUT_MS)
        if parsed.scheme == "https":
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            sock = ctx.wrap_socket(sock, server_hostname=host)

        req = f"GET {path} HTTP/1.0\r\nIcy-MetaData:1\r\nUser-Agent: BreezeRadio/4.7.3\r\n\r\n"
        sock.sendall(req.encode())

        header_data = b""
        while True:
            chunk = sock.recv(4096)
            if not chunk: break
            header_data += chunk
            if b"\r\n\r\n" in header_data or len(header_data) > 16384: break

        headers = header_data.split(b"\r\n\r\n")[0].decode(errors="replace")
        metaint = None
        for line in headers.split("\r\n"):
            if line.lower().startswith("icy-metaint:"):
                metaint = int(line.split(":")[1].strip())
                break

        if metaint is None:
            sock.close()
            return ""

        offset = header_data.find(b"\r\n\r\n") + 4
        remaining = header_data[offset:]

        if len(remaining) >= metaint:
            meta_block = remaining[metaint:]
            meta_len = meta_block[0] * 16 if meta_block else 0
            if meta_len > 0 and len(meta_block) >= 1 + meta_len:
                sock.close()
                return _extract_title(meta_block[1:1+meta_len])
        # 不够，继续读
        try:
            sock.settimeout(TIMEOUT_MS)
            more = sock.recv(metaint - len(remaining) + 4096)
            remaining += more
            if len(remaining) >= metaint:
                meta_block = remaining[metaint:]
                meta_len = meta_block[0] * 16 if meta_block else 0
                if meta_len > 0 and len(meta_block) >= 1 + meta_len:
                    sock.close()
                    return _extract_title(meta_block[1:1+meta_len])
        except: pass
        sock.close()
    except: pass
    return ""


def _try_hls_metadata(url: str) -> str:
    """对 HLS m3u8 流，用 httpx 读 playlist，仅信任 #EXTINF 内嵌的标题。

    注意：m3u8 里的非注释行是分片 URL（index.m3u8 / xxx.ts），
    绝不能当节目名——那正是历史脏数据（'index.m3u8'/'chunklist.m3u8'）的来源。
    """
    try:
        resp = httpx.get(url, timeout=TIMEOUT_MS/1000,
            headers={"User-Agent": "BreezeRadio/4.7.3"},
            follow_redirects=True)
        if resp.status_code != 200: return ""
        text = resp.text
        # 只从 #EXTINF 的 title 字段取（形如 '#EXTINF:10.0,Artist - Song'）
        for m in re.finditer(r'#EXTINF:[^,]*,([^\r\n]+)', text):
            cand = m.group(1).strip()
            if not cand or cand.startswith("#"):
                continue
            clean = _clean_title(cand)
            if clean:
                return clean
    except: pass
    return ""


def _clean_title(raw: str) -> str:
    """统一清洗入口：过 parse_stream_title，脏数据/无法解析返回空串"""
    if not raw:
        return ""
    parsed = parse_stream_title(raw)
    return parsed["title"] if parsed else ""


def _try_icecast_status(url: str) -> str:
    """对 Icecast 流，用 status-json.xsl 获取当前曲目"""
    try:
        base = re.sub(r'(://[^/]+).*', r'\1', url)
        resp = httpx.get(f"{base}/status-json.xsl", timeout=TIMEOUT_MS/1000)
        if resp.status_code == 200:
            d = resp.json()
            source = (d.get("icestats", {}) or {}).get("source", [])
            if isinstance(source, list) and source:
                st = source[0]
                title = st.get("title", "") or st.get("artist", "") or ""
                if title:
                    return _clean_title(title)
    except: pass
    return ""


def _extract_title(data: bytes) -> str:
    try:
        t = smart_decode(data)
        # 按 ICY 规范 'StreamTitle=值;StreamUrl=值;' 提取，兼容值内单引号（如法语 L'été）
        m = re.search(r"StreamTitle=([^;\x00]*)", t)
        if m:
            val = m.group(1).strip().strip("'\"")
            return _clean_title(val)
    except: return ""
    return ""


def collect(dry_run: bool = False, limit: int = 500) -> list:
    stations = _get_top_stations(limit)
    logger.info(f"[icy] 采集 {len(stations)} 个电台...")

    results = []
    for i, st in enumerate(stations):
        url = st["url"]
        if not url: continue

        title = ""
        # 策略 1: socket ICY
        if url.startswith("http"):
            title = _try_icy_http(url)
        # 策略 2: HLS playlist 元数据
        if not title and ".m3u8" in url:
            title = _try_hls_metadata(url)
        # 策略 3: Icecast status JSON
        if not title and "icecast" in url.lower():
            title = _try_icecast_status(url)

        # 统一清洗兜底：任何策略的原始 title 都要过一遍脏数据过滤
        if title:
            title = _clean_title(title)

        if title:
            logger.info(f"  [{i+1}/{len(stations)}] ✅ {st['name']}: {title}")
            results.append({
                "station_uuid": st["uuid"],
                "station_name": st["name"],
                "title": title,
                "fetched_at": datetime.now(timezone.utc).isoformat(),
            })
        else:
            logger.debug(f"  [{i+1}/{len(stations)}] ❌ {st['name']}: 无")

        time.sleep(0.2)

    logger.info(f"[icy] 完成: {len(results)}/{len(stations)}")
    if not dry_run and results:
        _save(results)
    return results


def _save(results: list):
    from db_config import get_conn
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            for r in results:
                cur.execute("""
                    INSERT INTO icy_metadata (station_uuid, station_name, title, fetched_at)
                    VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING
                """, (r["station_uuid"], r["station_name"], r["title"], r["fetched_at"]))
        conn.commit()
        logger.info(f"[icy] ✅ 保存 {len(results)} 条")
    except Exception as e:
        logger.error(f"[icy] 保存失败: {e}")
        conn.rollback()
    finally:
        conn.close()


def ensure_table():
    from db_config import get_conn
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS icy_metadata (
                    id SERIAL PRIMARY KEY,
                    station_uuid TEXT NOT NULL,
                    station_name TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    fetched_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                )
            """)
            cur.execute("CREATE INDEX IF NOT EXISTS idx_icy_uuid ON icy_metadata(station_uuid)")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_icy_time ON icy_metadata(fetched_at DESC)")
        conn.commit()
    except: pass
    finally: conn.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    ensure_table()
    collect(dry_run=args.dry_run, limit=args.limit)
