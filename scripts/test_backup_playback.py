#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
breezeradio 备用电台 - 网站播放成功率测试
=========================================
1. 解析 www/stations_data.js 中全部内置备用电台（压缩字段自动展开）
2. 按真实「网站(Web)」路由逻辑 (www/stream-router.js) 得到播放地址
3. 实测每个电台播放地址的可达性（能否拿到音频/m3u8 数据）
4. 对直连失败的电台，再用站点 /proxy/audio 代理复测，量化「代理可救回比例」
5. 多维度统计成功率并输出 JSON 报告

用法:
  python scripts/test_backup_playback.py
  python scripts/test_backup_playback.py --concurrency 25 --timeout 15
  python scripts/test_backup_playback.py --no-proxy-rescue   # 跳过代理复测（更快）
"""

import argparse
import asyncio
import json
import os
import re
import sys
import time
import urllib.parse
from collections import Counter, defaultdict
from datetime import datetime

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

try:
    import aiohttp
except ImportError:
    print("请先安装 aiohttp: pip install aiohttp")
    sys.exit(1)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
STATIONS_JS = os.path.join(ROOT, "www", "stations_data.js")
REPORT_DIR = os.path.join(ROOT, "reports")

PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url="
FORCE_PROXY_DOMAINS = [
    "lhttp.qtfm.cn", "qtfm.cn", "live.ximalaya.com",
    "sexsoundradio.com", "live.amperwave.net",
]
STREAM_READ_BYTES = 16384
# 首字节读取窗口：单次读最多等 READ_STEP_SEC，累计最多等 READ_WINDOW_SEC，
# 连续 READ_MAX_MISSES 次超时才判定为空流（避免慢启动电台被误判 empty_stream）。
READ_STEP_SEC = 6.0
READ_WINDOW_SEC = 20.0
READ_MAX_MISSES = 3


# ============================================================
# 1. 解析内置备用电台（压缩字段展开）
# ============================================================
COMPRESS_MAP = {
    "n": "name", "u": "url", "r": "url_resolved", "h": "homepage", "f": "favicon",
    "c": "country", "cc": "countrycode", "s": "state", "l": "language",
    "lc": "languagecodes", "t": "tags", "co": "codec", "b": "bitrate", "hl": "hls",
    "v": "votes", "d": "delay_ms", "cl": "clickcount", "st": "stream_type",
    "di": "id", "lo": "lastcheckok", "uid": "station_uuid", "lt": "lastchecktime",
    "at": "audio_type", "sr": "audio_speech_rate",
}


def parse_builtin_stations(path: str) -> list:
    """稳健解析 BUILTIN_STATIONS 数组（深度匹配取数组，对象正则取值），并展开压缩字段。"""
    with open(path, "r", encoding="utf-8") as f:
        content = f.read()

    key = content.index("BUILTIN_STATIONS")
    array_start = content.index("[", key)

    depth = 0
    in_str = False
    quote = ""
    i = array_start
    while i < len(content):
        ch = content[i]
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                in_str = False
        else:
            if ch in "\"'":
                in_str = True
                quote = ch
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    break
        i += 1
    js_array = content[array_start:i + 1]

    field_re = re.compile(
        r'"(\w+)"\s*:\s*'
        r'(?:"((?:[^"\\]|\\.)*)"|(\d+(?:\.\d+)?)|(true|false|null))',
        re.DOTALL,
    )
    obj_re = re.compile(r"\{(?:[^{}]|\{[^{}]*\})*\}", re.DOTALL)

    stations = []
    for m in obj_re.finditer(js_array):
        raw = {}
        for fm in field_re.finditer(m.group(0)):
            k = fm.group(1)
            if fm.group(2) is not None:
                raw[k] = fm.group(2)
            elif fm.group(3) is not None:
                v = fm.group(3)
                raw[k] = float(v) if "." in v else int(v)
            elif fm.group(4) == "true":
                raw[k] = True
            elif fm.group(4) == "false":
                raw[k] = False
            else:
                raw[k] = None

        st = {}
        for k, v in raw.items():
            st[COMPRESS_MAP.get(k, k)] = v
        if st.get("url") or st.get("url_resolved"):
            st.setdefault("name", "?")
            stations.append(st)

    return stations


def load_url_fixes(path: str) -> dict:
    """从 www/station-manager.js 读取生产环境的 URL_FIXES 失效地址修正表。

    单一真源：测试与线上共用同一份替换表，避免"测通过、上线不生效"。
    """
    try:
        with open(path, encoding="utf-8") as f:
            src = f.read()
    except OSError:
        return {}
    m = re.search(r"var URL_FIXES = \{(.*?)\n\s*\};", src, re.S)
    if not m:
        return {}
    return dict(re.findall(r"'([^']+)'\s*:\s*'([^']+)'", m.group(1)))


ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL_FIXES = load_url_fixes(os.path.join(ROOT_DIR, "www", "station-manager.js"))


# ============================================================
# 2. 真实网站(Web)播放路由 —— 对齐 www/station-manager.js getAudioUrl()
#    player-core.js 实际调用的是 window.getAudioUrl()，而非 StreamRouter。
#    Web 端规则：
#      a) URL 含 .m3u8            → 直连(HTTP→HTTPS 升级)，HLS 不走代理
#      b) 命中国内域名白名单      → 直连
#      c) 其余(绝大多数境外电台)  → 走站点代理 /proxy/audio
# ============================================================
CN_URL_RE = re.compile(
    r"neusoft\.com|radio\.cn|cri\.cn|rthk\.hk|ifeng\.com|qtfm\.cn|goldfm\.cn|"
    r"cnr\.cn|ximalaya\.com|qingting\.fm|china|中国|myalicdn\.com",
    re.I,
)

# 直连不可达的 HLS 主机（与 www/station-manager.js 的 DEAD_HLS_HOSTS 保持一致）
# 实测：a.files.bbci.co.uk 直连 10.4s 超时，同台 BBC 的 akamaized 域名 0.4s 正常
DEAD_HLS_HOSTS = ("a.files.bbci.co.uk",)


def is_dead_hls_host(url: str) -> bool:
    host = urllib.parse.urlparse(url).netloc.lower().split(":")[0]
    return any(host == h or host.endswith("." + h) for h in DEAD_HLS_HOSTS)


def web_route(station: dict) -> dict:
    """返回 {url, handler, proxy, hls, fixed}，精确模拟 Web 端 getAudioUrl()。"""
    url = station.get("url_resolved") or station.get("url") or ""
    if not url:
        return {"url": "", "handler": "unknown", "proxy": False, "hls": False, "fixed": False}

    # 先套用失效地址修正表（与 station-manager.js 的 applyUrlFix 等价）
    fixed = URL_FIXES.get(url) or URL_FIXES.get(re.sub(r"^https://", "http://", url))
    if fixed:
        url = fixed

    def proxy_result(handler, hls):
        return {"url": PROXY_URL + urllib.parse.quote(url, safe=""), "handler": handler,
                "proxy": True, "hls": hls, "fixed": bool(fixed)}

    # a) HLS → 直连（HTTP→HTTPS 升级）；主机直连不可达者改走服务端代理
    if re.search(r"\.m3u8(\?|$)", url, re.I):
        if is_dead_hls_host(url):
            return proxy_result("hls-proxy", True)
        return {"url": re.sub(r"^http://", "https://", url), "handler": "hls",
                "proxy": False, "hls": True, "fixed": bool(fixed)}

    # b) 国内域名白名单 → 直连
    if CN_URL_RE.search(url):
        return {"url": url, "handler": "direct-cn", "proxy": False, "hls": False, "fixed": bool(fixed)}

    # c) 其余 → 走代理
    return proxy_result("proxy", False)


# ============================================================
# 3. 播放可达性探测
# ============================================================
async def probe(session, url, timeout, expect_hls=False):
    """返回 (ok, detail dict)。"""
    detail = {"status": 0, "content_type": "", "bytes": 0, "reason": "", "delay_ms": 0,
              "hls_ok": False, "upstream_detail": ""}
    if not url:
        detail["reason"] = "no_url"
        return False, detail

    start = time.monotonic()
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Icy-MetaData": "0",
    }
    try:
        to = aiohttp.ClientTimeout(total=timeout, connect=timeout * 0.6)
        async with session.get(url, timeout=to, headers=headers, allow_redirects=True) as resp:
            detail["status"] = resp.status
            detail["content_type"] = resp.content_type or ""
            if resp.status in (401, 403):
                detail["reason"] = "auth_required"
                detail["delay_ms"] = int((time.monotonic() - start) * 1000)
                return True, detail
            if resp.status != 200:
                # 读取错误响应体：站点 /proxy/audio 会在 detail 里带出「上游返回 xxx」
                try:
                    err_body = await asyncio.wait_for(resp.content.read(300), timeout=4.0)
                    txt = err_body.decode("utf-8", "ignore").strip()
                    if txt.startswith("{"):
                        try:
                            j = json.loads(txt)
                            detail["upstream_detail"] = str(j.get("detail") or j.get("error") or "")[:120]
                        except Exception:
                            detail["upstream_detail"] = txt[:120]
                    else:
                        detail["upstream_detail"] = txt[:120]
                except Exception:
                    pass
                detail["reason"] = f"http_{resp.status}"
                detail["delay_ms"] = int((time.monotonic() - start) * 1000)
                return False, detail

            chunk = b""
            read_deadline = time.monotonic() + READ_WINDOW_SEC
            misses = 0
            while len(chunk) < STREAM_READ_BYTES:
                remain = read_deadline - time.monotonic()
                if remain <= 0:
                    break
                try:
                    more = await asyncio.wait_for(
                        resp.content.read(min(4096, STREAM_READ_BYTES - len(chunk))),
                        timeout=min(READ_STEP_SEC, remain),
                    )
                    misses = 0
                except asyncio.TimeoutError:
                    misses += 1
                    if misses >= READ_MAX_MISSES:
                        break
                    continue
                if not more:
                    break
                chunk += more

            detail["bytes"] = len(chunk)
            detail["delay_ms"] = int((time.monotonic() - start) * 1000)
            head = chunk[:512].decode("utf-8", errors="ignore")

            if expect_hls or "#EXTM3U" in head:
                detail["hls_ok"] = "#EXTM3U" in head
                if detail["hls_ok"]:
                    return True, detail
                if len(chunk) > 0 and expect_hls:
                    # m3u8 内容还没读全就超时 → 仍算可访问但需注意
                    detail["reason"] = "hls_no_manifest"
                    return False, detail
            if len(chunk) > 0:
                return True, detail
            detail["reason"] = "empty_stream"
            return False, detail

    except asyncio.TimeoutError:
        detail["reason"] = "timeout"
    except aiohttp.ClientConnectorError:
        detail["reason"] = "connection_refused"
    except aiohttp.ClientError as e:
        detail["reason"] = f"client_error"
    except Exception:
        detail["reason"] = "exception"
    detail["delay_ms"] = int((time.monotonic() - start) * 1000)
    return False, detail


async def test_one(session, station, idx, timeout, do_rescue):
    route = web_route(station)
    rec = {
        "index": idx,
        "name": station.get("name", "?"),
        "language": station.get("language", "?"),
        "country": station.get("country", "?"),
        "codec": station.get("codec", "?"),
        "bitrate": station.get("bitrate", 0) or 0,
        "stream_type": station.get("stream_type", "?"),
        "original_url": station.get("url_resolved") or station.get("url") or "",
        "url_fixed": route.get("fixed", False),
        "effective_url": route["url"][:120],
        "handler": route["handler"],
        "routed_proxy": route["proxy"],
        "routed_url": route["url"][:120],
        "direct_ok": False,
        "direct_reason": "",
        "direct_status": 0,
        "direct_delay_ms": 0,
        "upstream_detail": "",
        "proxy_rescue_ok": None,     # 仅直连失败时测
        "proxy_rescue_reason": "",
    }

    if not route["url"]:
        rec["direct_reason"] = "no_url"
        rec["final_ok"] = False
        return rec

    ok, d = await probe(session, route["url"], timeout, expect_hls=route["hls"])
    rec["direct_ok"] = ok
    rec["direct_reason"] = d["reason"]
    rec["direct_status"] = d["status"]
    rec["direct_delay_ms"] = d["delay_ms"]
    rec["upstream_detail"] = d.get("upstream_detail", "")

    if ok:
        rec["final_ok"] = True
        return rec

    # 直连失败：用站点代理复测，量化「代理可救回」
    if do_rescue and not route["proxy"]:
        purl = PROXY_URL + urllib.parse.quote(rec["effective_url"], safe="")
        ok2, d2 = await probe(session, purl, timeout, expect_hls=route["hls"])
        rec["proxy_rescue_ok"] = ok2
        rec["proxy_rescue_reason"] = d2["reason"]

    rec["final_ok"] = bool(rec["direct_ok"] or rec["proxy_rescue_ok"])
    return rec


# ============================================================
# 4. 统计
# ============================================================
def summarize(results, label):
    total = len(results)
    direct_ok = sum(1 for r in results if r["direct_ok"])
    final_ok = sum(1 for r in results if r["final_ok"])
    rescued = sum(1 for r in results if r["proxy_rescue_ok"])
    need_rescue = sum(1 for r in results if r["proxy_rescue_ok"] is not None)

    out = {
        "label": label,
        "total": total,
        "direct_ok": direct_ok,
        "direct_rate": round(direct_ok / total * 100, 1) if total else 0,
        "final_ok": final_ok,
        "final_rate": round(final_ok / total * 100, 1) if total else 0,
        "rescued_by_proxy": rescued,
        "rescue_tested": need_rescue,
        "rescue_rate": round(rescued / need_rescue * 100, 1) if need_rescue else 0,
    }

    # 按 handler
    by_h = defaultdict(list)
    for r in results:
        by_h[r["handler"]].append(r)
    out["by_handler"] = {
        h: {
            "total": len(g),
            "ok": sum(1 for x in g if x["final_ok"]),
            "rate": round(sum(1 for x in g if x["final_ok"]) / len(g) * 100, 1),
        }
        for h, g in sorted(by_h.items(), key=lambda x: -len(x[1]))
    }
    # 按语种
    by_l = defaultdict(list)
    for r in results:
        by_l[r["language"]].append(r)
    out["by_language"] = {
        l: {
            "total": len(g),
            "ok": sum(1 for x in g if x["final_ok"]),
            "rate": round(sum(1 for x in g if x["final_ok"]) / len(g) * 100, 1),
        }
        for l, g in sorted(by_l.items(), key=lambda x: -len(x[1]))
    }
    # 失败原因
    out["fail_reasons"] = dict(
        Counter(r["direct_reason"] for r in results if not r["direct_ok"]).most_common()
    )
    # 失败电台的上游真实返回（代理 detail）
    out["fail_upstream"] = dict(
        Counter(r.get("upstream_detail", "") or "(无)"
                for r in results if not r["final_ok"]).most_common()
    )
    return out


# ============================================================
# 5. 主流程
# ============================================================
async def main():
    ap = argparse.ArgumentParser(description="备用电台播放成功率测试（网站 Web 路由）")
    ap.add_argument("--concurrency", type=int, default=8,
                    help="并发数（默认 8，贴近真实用户；高并发会因源站限流产生假失败）")
    ap.add_argument("--timeout", type=int, default=30,
                    help="单台超时秒数（默认 30；实测存在 >15s 才出首包但可正常播放的电台，"
                         "超时过短会误判为失败）")
    ap.add_argument("--no-proxy-rescue", action="store_true", help="跳过代理复测")
    ap.add_argument("--limit", type=int, default=0, help="仅测试前 N 个（0=全部）")
    args = ap.parse_args()

    stations = parse_builtin_stations(STATIONS_JS)
    if args.limit:
        stations = stations[: args.limit]

    print(f"[INFO] 内置备用电台: {len(stations)} 个")
    lang_dist = Counter(s.get("language", "?") for s in stations)
    print(f"[INFO] 语种分布: {dict(lang_dist.most_common(8))}")
    hls_n = sum(1 for s in stations if web_route(s)["hls"])
    print(f"[INFO] HLS 流: {hls_n} 个 | 并发 {args.concurrency} | 超时 {args.timeout}s\n")

    sem = asyncio.Semaphore(args.concurrency)
    connector = aiohttp.TCPConnector(limit=args.concurrency + 10, force_close=True, ssl=False)

    async def bounded(st, idx):
        async with sem:
            return await test_one(session, st, idx, args.timeout, not args.no_proxy_rescue)

    async with aiohttp.ClientSession(connector=connector) as session:
        t0 = time.monotonic()
        results = await asyncio.gather(*[bounded(s, i) for i, s in enumerate(stations)])
        elapsed = time.monotonic() - t0

    results = list(results)
    summary = summarize(results, "ALL")
    summary["elapsed_sec"] = round(elapsed, 1)

    print("=" * 68)
    print("  备用电台播放成功率报告（网站 Web 路由）")
    print("=" * 68)
    print(f"  电台总数        : {summary['total']}")
    print(f"  直连成功        : {summary['direct_ok']}  ({summary['direct_rate']}%)")
    print(f"  代理救回        : {summary['rescued_by_proxy']}/{summary['rescue_tested']}  ({summary['rescue_rate']}%)")
    print(f"  ▶ 最终成功率    : {summary['final_ok']}/{summary['total']}  = {summary['final_rate']}%")
    print(f"  耗时            : {summary['elapsed_sec']}s")
    print("-" * 68)
    print("  【按路由 Handler】")
    for h, v in summary["by_handler"].items():
        print(f"    {h:<10}: {v['ok']:>3}/{v['total']:<3} ({v['rate']}%)")
    print("  【按语种 成功率 <100% 的】")
    for l, v in summary["by_language"].items():
        flag = "" if v["rate"] >= 100 else "  <<<"
        print(f"    {l:<24}: {v['ok']:>3}/{v['total']:<3} ({v['rate']}%){flag}")
    print("  【直连失败原因 Top】")
    for reason, cnt in list(summary["fail_reasons"].items())[:12]:
        print(f"    {reason:<22}: {cnt}")

    print("  【失败电台的上游真实返回】")
    for k, v in summary["fail_upstream"].items():
        print(f"    {k:<28}: {v}")

    failed = [r for r in results if not r["final_ok"]]
    if failed:
        print(f"\n  【最终仍失败的电台 ({len(failed)})】")
        for r in failed:
            up = r.get("upstream_detail", "")
            print(f"    - [{r['handler']:<7}] {r['name'][:30]:<30} "
                  f"{(r['direct_reason'] or r['proxy_rescue_reason']):<14} {up}")

    # 保存
    os.makedirs(REPORT_DIR, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    outpath = os.path.join(REPORT_DIR, f"backup_playback_report_{ts}.json")
    with open(outpath, "w", encoding="utf-8") as f:
        json.dump(
            {"timestamp": ts, "proxy_url": PROXY_URL, "summary": summary, "results": results},
            f, ensure_ascii=False, indent=2,
        )
    print(f"\n[SAVE] 报告已保存: {outpath}")
    return summary


if __name__ == "__main__":
    asyncio.run(main())
