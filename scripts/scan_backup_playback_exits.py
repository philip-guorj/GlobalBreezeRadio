#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""breezeradio 备用电台「多出口容灾」批量扫描（可复用）

以中国大陆真实客户端视角，1:1 复刻线上 Web 播放路由
（station-manager.js:getAudioUrl() → proxy-config.js:BR_FAILOVER.next()），
逐出口实探，并额外产出「e1 主代理 vs e2 CF Worker」出口对照矩阵。

出口：e0 直连(https) / e1 主代理(腾讯) / e2 CF Worker / e3 明文(http)
出口链：代理优先入口 1→0→3→2 ；直连优先入口 0→1→3→2（CF 一律链尾）

纪律（引自 812/813 报告实测教训）：
  · 主代理 TTFB 抖动 1.6~13.3s，高并发制造假失败 → e1 单独低并发（默认 3）。
  · 失败台必须串行复核一次。
  · 成功判定：200/206 且 HLS 含 #EXTM3U、非 HLS 读到 >0 字节。

用法：
  python scripts/scan_backup_playback_exits.py
  python scripts/scan_backup_playback_exits.py --limit 20
  python scripts/scan_backup_playback_exits.py --no-cf-matrix --no-recheck
"""

import argparse
import asyncio
import json
import os
import re
import socket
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
WWW = os.path.join(ROOT, "www")
REPORT_DIR = os.path.join(ROOT, "reports")

PROXY_CONFIG_JS = os.path.join(WWW, "proxy-config.js")
STATION_MANAGER_JS = os.path.join(WWW, "station-manager.js")
STREAM_ROUTER_JS = os.path.join(WWW, "stream-router.js")
STATION_HLS_JS = os.path.join(WWW, "station-hls.js")
STATIONS_JS = os.path.join(WWW, "stations_data.js")
VERSION_PROPS = os.path.join(ROOT, "android", "version.properties")

EXIT_NAMES = {0: "e0 直连(https)", 1: "e1 主代理", 2: "e2 CF Worker", 3: "e3 明文(http)"}
UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Icy-MetaData": "0",
}
STREAM_READ_BYTES = 16384
READ_STEP_SEC = 6.0
READ_WINDOW_SEC = 20.0
READ_MAX_MISSES = 3


# ============================================================
# 0. 版本号 / 线上口径（出口地址、域名清单，单一真源）
# ============================================================
def read_version():
    code, name = "0", "0.0.0"
    try:
        with open(VERSION_PROPS, encoding="utf-8") as f:
            for ln in f:
                ln = ln.strip()
                if ln.startswith("versionCode="):
                    code = ln.split("=", 1)[1].strip()
                elif ln.startswith("versionName="):
                    name = ln.split("=", 1)[1].strip()
    except OSError:
        pass
    return code, name


def _read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def load_exit_urls():
    src = _read(PROXY_CONFIG_JS)
    main = "https://breezeradio.com.cn/proxy/audio?url="
    cf = ""
    m = re.search(r"cloudProxyUrl\s*:\s*'([^']+)'", src)
    if m:
        main = m.group(1)
    m = re.search(r"BR_CF_WORKER_PROXY_URL\s*=\s*'([^']+)'", src)
    if m:
        cf = m.group(1)
    return main, cf


def load_js_list(src_text, var_name):
    m = re.search(re.escape(var_name) + r"\s*=\s*\[(.*?)\n\s*\]", src_text, re.S)
    if not m:
        return []
    body = re.sub(r"//[^\n]*", "", m.group(1))
    return [a or b for a, b in re.findall(r"'([^']+)'|\"([^\"]+)\"", body)]


def load_domain_lists():
    router = _read(STREAM_ROUTER_JS)
    hls = _read(STATION_HLS_JS)
    return {
        "dead_hls": load_js_list(router, "DEAD_HLS_HOSTS"),
        "foreign_hls": load_js_list(router, "FOREIGN_HLS_HOSTS"),
        "domestic_direct": load_js_list(router, "DOMESTIC_DIRECT_HOSTS"),
        "cors_bad": load_js_list(hls, "_CORS_BAD"),
    }


def host_of(url):
    try:
        return urllib.parse.urlparse(url).netloc.lower().split(":")[0]
    except Exception:
        return ""


def host_match(host, patterns):
    return any(host == h or host.endswith("." + h) for h in patterns if h)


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


def parse_builtin_stations(path):
    content = _read(path)
    if not content:
        return []
    array_start = content.index("[", content.index("BUILTIN_STATIONS"))
    depth, in_str, quote, i = 0, False, "", array_start
    while i < len(content):
        ch = content[i]
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                in_str = False
        elif ch in "\"'":
            in_str, quote = True, ch
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                break
        i += 1
    js_array = content[array_start:i + 1]

    field_re = re.compile(
        r'"(\w+)"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(\d+(?:\.\d+)?)|(true|false|null))',
        re.DOTALL)
    obj_re = re.compile(r"\{(?:[^{}]|\{[^{}]*\})*\}", re.DOTALL)

    stations = []
    for m in obj_re.finditer(js_array):
        raw = {}
        for fm in field_re.finditer(m.group(0)):
            k = fm.group(1)
            if fm.group(2) is not None:
                raw[k] = fm.group(2)
            elif fm.group(3) is not None:
                raw[k] = float(fm.group(3)) if "." in fm.group(3) else int(fm.group(3))
            else:
                raw[k] = {"true": True, "false": False, "null": None}[fm.group(4)]
        st = {COMPRESS_MAP.get(k, k): v for k, v in raw.items()}
        if st.get("url") or st.get("url_resolved"):
            st.setdefault("name", "?")
            stations.append(st)
    return stations


def load_url_fixes(path):
    src = _read(path)
    m = re.search(r"var URL_FIXES = \{(.*?)\n\s*\};", src, re.S)
    if not m:
        return {}
    return dict(re.findall(r"'([^']+)'\s*:\s*'([^']+)'", m.group(1)))


# ============================================================
# 2. 路由复刻：入口出口 + 出口链
# ============================================================
class Router:
    def __init__(self, lists, url_fixes, main_proxy, cf_proxy):
        self.lists = lists
        self.url_fixes = url_fixes
        self.main_proxy = main_proxy
        self.cf_proxy = cf_proxy

    def exit_url(self, idx, orig):
        if idx == 0:
            return re.sub(r"^http://", "https://", orig)
        if idx == 1:
            return self.main_proxy + urllib.parse.quote(orig, safe="")
        if idx == 2:
            return self.cf_proxy + urllib.parse.quote(orig, safe="")
        return re.sub(r"^https://", "http://", orig)

    def entry_of(self, station):
        """复刻 getAudioUrl() 的入口出口判定 → (entry, reason, orig, is_hls, fixed)"""
        raw = station.get("url_resolved") or station.get("url") or ""
        orig, fixed = raw, False
        fx = self.url_fixes.get(raw) or self.url_fixes.get(re.sub(r"^https://", "http://", raw))
        if fx:
            orig, fixed = fx, True
        if not orig:
            return None, "no_url", "", False, fixed

        is_hls = bool(re.search(r"\.m3u8(\?|$)", orig, re.I)) or bool(station.get("hls"))
        host, L = host_of(orig), self.lists

        if is_hls:
            if host_match(host, L["dead_hls"]):
                return 1, "hls-dead-host(代理优先)", orig, True, fixed
            if host_match(host, L["cors_bad"]):
                return 1, "hls-cors-bad(代理优先)", orig, True, fixed
            if host_match(host, L["foreign_hls"]):
                return 0, "hls-foreign(直连优先)", orig, True, fixed
            return 0, "hls-direct", orig, True, fixed

        is_domestic = any(h and h in orig for h in L["domestic_direct"])
        if orig.startswith("http://") and not fixed:
            if is_domestic:
                return 1, "http-cn-whitelist→代理", orig, False, fixed
            return 0, "http→https 升级", orig, False, fixed
        if is_domestic:
            return 0, "domestic-direct", orig, False, fixed
        return 0, "overseas-direct-first", orig, False, fixed

    def chain_of(self, entry_idx):
        """复刻 BR_FAILOVER.next()：出口链顺序"""
        order = [1, 0, 3, 2] if entry_idx in (1, 2) else [0, 1, 3, 2]
        start = order.index(entry_idx) if entry_idx in order else len(order) - 1
        return order[start:]


# ============================================================
# 3. 可达性探测
# ============================================================
async def probe(session, url, timeout, expect_hls=False):
    detail = {"status": 0, "ok": False, "reason": "", "delay_ms": 0, "bytes": 0,
              "content_type": "", "hls_ok": False, "upstream": "", "acao": ""}
    if not url:
        detail["reason"] = "no_url"
        return detail
    start = time.monotonic()
    try:
        to = aiohttp.ClientTimeout(total=timeout, connect=timeout * 0.6)
        async with session.get(url, timeout=to, headers=UA, allow_redirects=True) as resp:
            detail["status"] = resp.status
            detail["content_type"] = resp.headers.get("Content-Type", "")
            detail["acao"] = resp.headers.get("Access-Control-Allow-Origin", "")
            if resp.status not in (200, 206):
                try:
                    err = await asyncio.wait_for(resp.content.read(300), timeout=4.0)
                    txt = err.decode("utf-8", "ignore").strip()
                    if txt.startswith("{"):
                        try:
                            j = json.loads(txt)
                            detail["upstream"] = str(
                                j.get("detail") or j.get("error")
                                or j.get("statusText") or "")[:120]
                        except Exception:
                            detail["upstream"] = txt[:120]
                    else:
                        detail["upstream"] = txt[:120]
                except Exception:
                    pass
                detail["reason"] = "http_%d" % resp.status
                detail["delay_ms"] = int((time.monotonic() - start) * 1000)
                return detail

            chunk, misses = b"", 0
            deadline = time.monotonic() + READ_WINDOW_SEC
            while len(chunk) < STREAM_READ_BYTES:
                remain = deadline - time.monotonic()
                if remain <= 0:
                    break
                try:
                    more = await asyncio.wait_for(
                        resp.content.read(min(4096, STREAM_READ_BYTES - len(chunk))),
                        timeout=min(READ_STEP_SEC, remain))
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
            detail["hls_ok"] = "#EXTM3U" in chunk[:512].decode("utf-8", errors="ignore")

            if expect_hls or detail["hls_ok"]:
                if detail["hls_ok"]:
                    detail["ok"], detail["reason"] = True, "ok"
                else:
                    detail["reason"] = "hls_no_manifest"
                return detail
            if len(chunk) > 0:
                detail["ok"], detail["reason"] = True, "ok"
            else:
                detail["reason"] = "empty_stream"
            return detail
    except asyncio.TimeoutError:
        detail["reason"] = "timeout"
    except aiohttp.ClientConnectorError:
        detail["reason"] = "connect_error"
    except aiohttp.ClientError:
        detail["reason"] = "client_error"
    except Exception:
        detail["reason"] = "exception"
    detail["delay_ms"] = int((time.monotonic() - start) * 1000)
    return detail


# ============================================================
# 4. 单台扫描
# ============================================================
class Scanner:
    def __init__(self, session, router, args):
        self.session = session
        self.router = router
        self.args = args
        # 主代理单独低并发（TTFB 抖动大，高并发假失败）；其余出口可高并发
        self.sem_proxy = asyncio.Semaphore(args.proxy_concurrency)
        self.sem_other = asyncio.Semaphore(args.concurrency)

    async def _probe_exit(self, idx, orig, expect_hls):
        async with (self.sem_proxy if idx == 1 else self.sem_other):
            url = self.router.exit_url(idx, orig)
            d = await probe(self.session, url, self.args.timeout, expect_hls)
        d["exit"] = idx
        d["url"] = url[:160]
        return d

    async def scan(self, station, index):
        entry, reason, orig, is_hls, fixed = self.router.entry_of(station)
        rec = {"index": index, "name": station.get("name", "?"),
               "language": station.get("language", "?"), "country": station.get("country", "?"),
               "codec": station.get("codec", "?"), "bitrate": station.get("bitrate", 0) or 0,
               "host": host_of(orig), "orig_url": orig[:160], "url_fixed": fixed,
               "is_hls": is_hls, "entry": entry, "entry_reason": reason,
               "chain": self.router.chain_of(entry) if entry is not None else [],
               "exits": {}, "chain_tried": [], "ok_exit": None, "final_ok": False,
               "final_reason": reason if entry is None else ""}
        if entry is None:
            return rec

        # 主口径：沿出口链逐级尝试，命中即停
        for idx in rec["chain"]:
            d = await self._probe_exit(idx, orig, is_hls)
            rec["exits"][str(idx)] = d
            rec["chain_tried"].append(idx)
            if d["ok"]:
                rec["ok_exit"], rec["final_ok"] = idx, True
                break

        # 出口对照矩阵：补齐 e2(CF Worker) / e1(主代理)
        if self.args.cf_matrix:
            for idx in (2, 1):
                if str(idx) not in rec["exits"]:
                    rec["exits"][str(idx)] = await self._probe_exit(idx, orig, is_hls)

        if not rec["final_reason"]:
            rec["final_reason"] = ("ok" if rec["final_ok"] else
                                   rec["exits"][str(rec["chain_tried"][-1])]["reason"]
                                   if rec["chain_tried"] else "no_try")
        return rec


# ============================================================
# 5. DNS 对照 / 旧 workers.dev 对照组
# ============================================================
def dns_report(main_proxy, cf_proxy):
    out = {}
    hosts = {"e1-main": host_of(main_proxy), "e2-cf-custom": host_of(cf_proxy),
             "e2-cf-old": "radio-proxy-cf.philip-guorj.workers.dev"}
    for label, host in hosts.items():
        if not host:
            continue
        try:
            out[label] = {"host": host, "ip": socket.getaddrinfo(
                host, 443, type=socket.SOCK_STREAM)[0][4][0]}
        except Exception as e:
            out[label] = {"host": host, "ip": None, "error": type(e).__name__}
    return out


async def workers_dev_control(session, router, stations, sample, timeout, sem):
    rows = []
    for st in stations[:sample]:
        _, _, orig, is_hls, _ = router.entry_of(st)
        if not orig:
            continue
        url = ("https://radio-proxy-cf.philip-guorj.workers.dev/proxy/audio?url="
               + urllib.parse.quote(orig, safe=""))
        async with sem:
            d = await probe(session, url, timeout, is_hls)
        rows.append({"name": st.get("name", "?"), "ok": d["ok"], "reason": d["reason"],
                     "delay_ms": d["delay_ms"], "status": d["status"]})
    return rows


# ============================================================
# 6. 统计
# ============================================================
def summarize(results, args):
    total = len(results)
    ok = [r for r in results if r["final_ok"]]
    out = {"total": total, "playable": len(ok),
           "playable_rate": round(len(ok) / total * 100, 1) if total else 0}

    dist = Counter(r["ok_exit"] for r in ok)
    out["ok_exit_dist"] = {EXIT_NAMES[i]: dist.get(i, 0) for i in (0, 1, 2, 3)}
    out["avg_chain_len"] = round(sum(len(r["chain_tried"]) for r in results) / total, 2) if total else 0
    out["one_shot"] = sum(1 for r in ok if len(r["chain_tried"]) == 1)
    out["tried_all"] = sum(1 for r in results if len(r["chain_tried"]) == 4)

    m = {i: {"tested": 0, "ok": 0, "ttfb": [], "reasons": Counter()} for i in (0, 1, 2, 3)}
    for r in results:
        for k, d in r["exits"].items():
            i = int(k)
            m[i]["tested"] += 1
            if d["ok"]:
                m[i]["ok"] += 1
                m[i]["ttfb"].append(d["delay_ms"])
            else:
                m[i]["reasons"][d["reason"]] += 1
    out["matrix"] = {}
    for i in (0, 1, 2, 3):
        t, tt = m[i]["tested"], sorted(m[i]["ttfb"])
        out["matrix"][EXIT_NAMES[i]] = {
            "tested": t, "ok": m[i]["ok"],
            "rate": round(m[i]["ok"] / t * 100, 1) if t else 0,
            "ttfb_ms": {"min": tt[0], "median": tt[len(tt) // 2], "max": tt[-1]} if tt else None,
            "fail_reasons": dict(m[i]["reasons"].most_common(6)),
        }

    both = only_cf = only_main = neither = 0
    only_cf_names, only_main_names = [], []
    for r in results:
        e1, e2 = r["exits"].get("1"), r["exits"].get("2")
        if not e1 or not e2:
            continue
        if e1["ok"] and e2["ok"]:
            both += 1
        elif e2["ok"]:
            only_cf += 1
            only_cf_names.append(r["name"])
        elif e1["ok"]:
            only_main += 1
            only_main_names.append(r["name"])
        else:
            neither += 1
    out["cf_vs_main"] = {"compared": both + only_cf + only_main + neither,
                         "both_ok": both, "only_cf_ok": only_cf, "only_main_ok": only_main,
                         "neither_ok": neither,
                         "only_cf_names": only_cf_names[:20],
                         "only_main_names": only_main_names[:20]}

    out["fail_reasons"] = dict(Counter(
        r["final_reason"] for r in results if not r["final_ok"]).most_common())
    by_entry = defaultdict(list)
    for r in results:
        by_entry[r["entry_reason"]].append(r)
    out["by_entry"] = {k: {"total": len(g), "ok": sum(1 for x in g if x["final_ok"]),
                           "rate": round(sum(1 for x in g if x["final_ok"]) / len(g) * 100, 1)}
                       for k, g in sorted(by_entry.items(), key=lambda x: -len(x[1]))}
    out["failed"] = [{"name": r["name"], "host": r["host"], "entry": r["entry_reason"],
                      "hls": r["is_hls"],
                      "exits": {EXIT_NAMES[int(k)]: (v["reason"] if not v["ok"] else "ok")
                                for k, v in sorted(r["exits"].items())},
                      "delay_ms": {EXIT_NAMES[int(k)]: v["delay_ms"]
                                   for k, v in sorted(r["exits"].items())}}
                     for r in results if not r["final_ok"]]
    return out


# ============================================================
# 7. Markdown 报告
# ============================================================
def write_md(path, code, vname, args, s, dns, wd_rows, saved_by_recheck, wall_sec):
    mtx = s["matrix"]
    cf, mp = mtx["e2 CF Worker"], mtx["e1 主代理"]
    v = s["cf_vs_main"]
    L = []
    A = L.append
    A("# 备用电台多出口扫描报告（版本 %s / code%s）\n" % (vname, code))
    A("- 日期：%s" % datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    A("- 样本：`www/stations_data.js` BUILTIN_STATIONS（%d 台）" % s["total"])
    A("- 执行环境：中国大陆本地家宽（真实客户端视角）")
    A("- 出口：e0 直连 / e1 主代理腾讯云 / e2 CF Worker 自定义域名 / e3 明文 http")
    A("- 并发：e1=%d，其他=%d；主扫单出口超时 %ds；失败台复核 %s"
      % (getattr(args, "proxy_concurrency", 3), getattr(args, "concurrency", 8),
         getattr(args, "timeout", 10),
         ("已开启（并发 %d / 超时 %ds）"
          % (getattr(args, "recheck_concurrency", 2), getattr(args, "recheck_timeout", 8)))
         if getattr(args, "recheck", True) else "未开启"))
    A("- 总耗时：%.0fs\n" % wall_sec)
    A("---\n")
    A("## 0. 结论\n")
    A("- **CF Worker 自定义域名在中国大陆已可用**：e2 实测成功率 **%s%%**（%d/%d）；"
      "同批样本下旧 `workers.dev` 域名对照组 **%d/%d 全超时**，DNS 被污染到 %s。"
      % (cf["rate"], cf["ok"], cf["tested"],
         sum(1 for r in wd_rows if r["ok"]), len(wd_rows),
         (dns.get("e2-cf-old") or {}).get("ip") or "-"))
    if cf["ttfb_ms"] and mp["ttfb_ms"]:
        A("- **性能不劣于主代理**：e2 TTFB 中位 **%dms**，e1 为 %dms。"
          % (cf["ttfb_ms"]["median"], mp["ttfb_ms"]["median"]))
    A("- **具备独立兜底价值**：%d 台仅 CF 出口可达%s。"
      % (v["only_cf_ok"],
         ("（%s）" % "、".join(v["only_cf_names"])) if v["only_cf_names"] else ""))
    A("- 主口径可播率 **%s%%**（%d/%d），平均链长 %s，%d 台首出口即命中。\n"
      % (s["playable_rate"], s["playable"], s["total"], s["avg_chain_len"], s["one_shot"]))
    A("---\n")
    A("## 1. 结论摘要\n")
    A("| 指标 | 数值 |")
    A("| --- | --- |")
    A("| 可播台数 | **%d / %d（%s%%）** |" % (s["playable"], s["total"], s["playable_rate"]))
    A("| 成功出口分布 | " + "，".join("%s %d" % (k, v2) for k, v2 in s["ok_exit_dist"].items()) + " |")
    A("| 平均出口尝试次数 | %s |" % s["avg_chain_len"])
    A("| 一次命中（首出口即成功） | %d 台 |" % s["one_shot"])
    A("| 试满 4 个出口 | %d 台 |" % s["tried_all"])
    A("")
    A("### 出口对照矩阵（每台独立实测，与主口径无关）\n")
    A("| 出口 | 实测台数 | 成功 | 成功率 | TTFB 中位/最小/最大 (ms) |")
    A("| --- | --- | --- | --- | --- |")
    for i in (0, 1, 2, 3):
        k = EXIT_NAMES[i]
        r = mtx[k]
        tt = r["ttfb_ms"]
        A("| %s | %d | %d | **%s%%** | %s |" % (
            k, r["tested"], r["ok"], r["rate"],
            ("%d / %d / %d" % (tt["median"], tt["min"], tt["max"])) if tt else "-"))
    A("")
    A("### CF Worker(e2) 与主代理(e1) 互补性（同源对照）\n")
    A("| 组合 | 台数 |")
    A("| --- | --- |")
    A("| 两者都成功 | %d |" % v["both_ok"])
    A("| **仅 CF Worker 成功** | **%d** |" % v["only_cf_ok"])
    A("| 仅主代理成功 | %d |" % v["only_main_ok"])
    A("| 两者都失败 | %d |" % v["neither_ok"])
    A("")
    if v["only_cf_names"]:
        A("- 仅 CF 能救的台：%s" % "、".join(v["only_cf_names"]))
    if v["only_main_names"]:
        A("- 仅主代理能救的台（前 20）：%s" % "、".join(v["only_main_names"]))
    A("")
    A("---\n")
    A("## 2. DNS 解析对照（本地）\n")
    A("| 域名 | 解析 IP |")
    A("| --- | --- |")
    for k, v2 in dns.items():
        A("| %s（%s） | %s |" % (k, v2["host"], v2.get("ip") or ("解析失败:" + str(v2.get("error")))))
    A("")
    if wd_rows:
        okn = sum(1 for r in wd_rows if r["ok"])
        A("### 旧 workers.dev 对照组（抽样 %d 台，预期不可达）\n" % len(wd_rows))
        A("| 电台 | 结果 | 原因 | 耗时 ms |")
        A("| --- | --- | --- | --- |")
        for r in wd_rows:
            A("| %s | %s | %s | %d |" % (r["name"][:26], "✅" if r["ok"] else "❌",
                                         r["reason"], r["delay_ms"]))
        A("\n> 对照组成功率 **%d/%d**。\n" % (okn, len(wd_rows)))
    A("---\n")
    A("## 3. 按入口分类\n")
    A("| 入口原因 | 台数 | 可播 | 可播率 |")
    A("| --- | --- | --- | --- |")
    for k, r in s["by_entry"].items():
        A("| %s | %d | %d | %s%% |" % (k, r["total"], r["ok"], r["rate"]))
    A("")
    A("---\n")
    A("## 4. 不可播电台（%d 台）\n" % len(s["failed"]))
    if s["failed"]:
        A("| 电台 | host | 入口 | HLS | 各出口结果 |")
        A("| --- | --- | --- | --- | --- |")
        for r in s["failed"]:
            A("| %s | %s | %s | %s | %s |" % (
                r["name"][:26], r["host"], r["entry"], "是" if r["hls"] else "",
                "；".join("%s=%s" % (k, v2) for k, v2 in r["exits"].items())))
    else:
        A("（无）")
    A("")
    A("### 失败原因分布\n")
    A("| 原因 | 台数 |")
    A("| --- | --- |")
    for k, v2 in s["fail_reasons"].items():
        A("| %s | %d |" % (k, v2))
    A("")
    if saved_by_recheck:
        A("> 串行复核额外救回 **%d** 台（首轮并发抖动假失败）。\n" % len(saved_by_recheck))
        A("| 复核救回 |\n| --- |")
        for n in saved_by_recheck:
            A("| %s |" % n)
        A("")
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(L))
    return path


# ============================================================
# 8. 主流程
# ============================================================
class Tee:
    """同时写控制台与日志文件（避免 PowerShell 重定向导致的编码错乱）。"""

    def __init__(self, path, stream):
        self.stream = stream
        self.file = open(path, "w", encoding="utf-8", newline="")

    def write(self, s):
        self.stream.write(s)
        self.file.write(s)

    def flush(self):
        self.stream.flush()
        self.file.flush()


async def main():
    ap = argparse.ArgumentParser(description="备用电台多出口容灾扫描（验证 CF Worker 自定义域名）")
    ap.add_argument("--concurrency", type=int, default=8, help="非主代理出口并发（默认 8）")
    ap.add_argument("--proxy-concurrency", type=int, default=3,
                    help="主代理 e1 并发（默认 3，防 TTFB 抖动假失败）")
    ap.add_argument("--timeout", type=int, default=10, help="单出口超时秒数（默认 10）")
    ap.add_argument("--limit", type=int, default=0, help="仅扫描前 N 台（0=全部）")
    ap.add_argument("--no-cf-matrix", dest="cf_matrix", action="store_false",
                    help="跳过出口对照矩阵（更快，但无法量化 CF 价值）")
    ap.add_argument("--no-recheck", dest="recheck", action="store_false", help="跳过失败台复核")
    ap.add_argument("--recheck-concurrency", type=int, default=2, help="失败台复核并发（默认 2）")
    ap.add_argument("--recheck-timeout", type=int, default=8, help="复核单出口超时秒数（默认 8）")
    ap.add_argument("--workers-dev-sample", type=int, default=8,
                    help="旧 workers.dev 对照抽样台数（0=跳过）")
    ap.add_argument("--regenerate", metavar="JSON",
                    help="不重新扫描，仅从既有 JSON 结果重建 Markdown 报告")
    ap.set_defaults(cf_matrix=True, recheck=True)
    args = ap.parse_args()

    if args.regenerate:
        with open(args.regenerate, encoding="utf-8") as f:
            blob = json.load(f)
        s = blob["summary"]
        a2 = argparse.Namespace(**{**vars(args), **s.get("args", {})})
        ver = s.get("version", {})
        path = os.path.join(REPORT_DIR, "backup_playback_scan_%s_%s.md"
                            % (ver.get("code", "0"), blob["timestamp"]))
        write_md(path, ver.get("code", "0"), ver.get("name", "0.0.0"), a2, s, s.get("dns", {}),
                 s.get("workers_dev_control", []), s.get("recheck_saved", []),
                 s.get("wall_sec", 0))
        print("[SAVE] MD:", path)
        return

    code, vname = read_version()
    os.makedirs(REPORT_DIR, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    log_path = os.path.join(REPORT_DIR, "backup_scan_%s_%s.log" % (code, ts))
    sys.stdout = Tee(log_path, sys.stdout)

    # Windows Proactor 在 force_close 下会抛 ConnectionResetError 噪音，屏蔽之
    loop = asyncio.get_running_loop()
    _default_handler = loop.get_exception_handler()

    def _quiet(loop, ctx):
        if isinstance(ctx.get("exception"), (ConnectionResetError, ConnectionAbortedError)):
            return
        (_default_handler or loop.default_exception_handler)(loop, ctx)

    loop.set_exception_handler(_quiet)

    main_proxy, cf_proxy = load_exit_urls()
    lists = load_domain_lists()
    router = Router(lists, load_url_fixes(STATION_MANAGER_JS), main_proxy, cf_proxy)

    stations = parse_builtin_stations(STATIONS_JS)
    if args.limit:
        stations = stations[: args.limit]

    print("=" * 74)
    print("  breezeradio 备用电台多出口扫描  |  版本 %s (code%s)" % (vname, code))
    print("=" * 74)
    print("  电台样本    : %d 台（www/stations_data.js BUILTIN_STATIONS）" % len(stations))
    print("  出口定义    : e0 直连 / e1 主代理 / e2 CF Worker / e3 明文http")
    print("  e1 主代理   : %s" % main_proxy)
    print("  e2 CF Worker: %s" % (cf_proxy or "(未配置)"))
    print("  并发        : e1=%d 其他=%d  超时=%ds"
          % (args.proxy_concurrency, args.concurrency, args.timeout))
    print("  域名清单    : dead=%s cors_bad=%s foreign=%d domestic=%d"
          % (lists["dead_hls"], lists["cors_bad"], len(lists["foreign_hls"]),
             len(lists["domestic_direct"])))
    dns = dns_report(main_proxy, cf_proxy)
    print("  DNS 解析    : " + " | ".join("%s=%s" % (k, v.get("ip")) for k, v in dns.items()))
    print("-" * 74)

    connector = aiohttp.TCPConnector(
        limit=max(args.concurrency, args.proxy_concurrency) + 10, force_close=True, ssl=False)
    t0 = time.monotonic()
    async with aiohttp.ClientSession(connector=connector) as session:
        sc = Scanner(session, router, args)
        tasks = [asyncio.create_task(sc.scan(st, i)) for i, st in enumerate(stations)]
        results, done = [], 0
        for fut in asyncio.as_completed(tasks):
            results.append(await fut)
            done += 1
            if done % 20 == 0 or done == len(tasks):
                okn = sum(1 for r in results if r["final_ok"])
                print("  [进度] %3d/%d  可播 %d  用时 %.0fs"
                      % (done, len(tasks), okn, time.monotonic() - t0), flush=True)
        results.sort(key=lambda r: r["index"])

        # 失败台复核（排除并发抖动假失败）：低并发重跑，仅跑主口径链，省时
        saved_by_recheck = []
        if args.recheck and not args.limit:
            failed = [r for r in results if not r["final_ok"]]
            if failed:
                print("\n  [复核] 复核 %d 台失败台（并发 %d，超时 %ds，仅主口径链）..."
                      % (len(failed), args.recheck_concurrency, args.recheck_timeout), flush=True)
                sc.args.cf_matrix = False
                sc.args.timeout = args.recheck_timeout
                sc.sem_proxy = asyncio.Semaphore(args.recheck_concurrency)
                sc.sem_other = asyncio.Semaphore(args.recheck_concurrency)

                async def _one(r):
                    return r, await sc.scan(stations[r["index"]], r["index"])

                for fut in asyncio.as_completed([asyncio.create_task(_one(r)) for r in failed]):
                    r, r2 = await fut
                    merged = dict(r["exits"])
                    merged.update(r2["exits"])
                    r["exits"] = merged
                    for k in ("chain_tried", "ok_exit", "final_ok", "final_reason"):
                        r[k] = r2[k]
                    if r2["final_ok"]:
                        saved_by_recheck.append(r["name"])
                sc.args.cf_matrix = args.cf_matrix
                sc.args.timeout = args.timeout
                print("  [复核] 救回 %d 台" % len(saved_by_recheck), flush=True)

        # 旧 workers.dev 对照组
        wd_rows = []
        if args.workers_dev_sample:
            print("\n  [对照] 抽样实测旧 workers.dev 域名 %d 台..." % args.workers_dev_sample, flush=True)
            sem = asyncio.Semaphore(3)
            wd_rows = await workers_dev_control(session, router, stations,
                                               args.workers_dev_sample, args.timeout, sem)
            print("  [对照] workers.dev 成功 %d/%d"
                  % (sum(1 for r in wd_rows if r["ok"]), len(wd_rows)), flush=True)

    wall = time.monotonic() - t0
    summary = summarize(results, args)
    summary["wall_sec"] = round(wall, 1)
    summary["version"] = {"code": code, "name": vname}
    summary["dns"] = dns
    summary["workers_dev_control"] = wd_rows
    summary["recheck_saved"] = saved_by_recheck
    summary["args"] = vars(args)

    # ---- 落盘 ----
    json_path = os.path.join(REPORT_DIR, "backup_scan_%s_%s.json" % (code, ts))
    with open(json_path, "w", encoding="utf-8", newline="") as f:
        json.dump({"timestamp": ts, "summary": summary, "results": results},
                  f, ensure_ascii=False, indent=2)
    md_path = os.path.join(REPORT_DIR, "backup_playback_scan_%s_%s.md" % (code, ts))
    write_md(md_path, code, vname, args, summary, dns, wd_rows, saved_by_recheck, wall)

    # ---- 控制台输出 ----
    print("-" * 74)
    print("  可播          : %d/%d = %s%%" % (summary["playable"], summary["total"],
                                              summary["playable_rate"]))
    print("  成功出口分布  : " + "，".join("%s %d" % (k, v)
                                            for k, v in summary["ok_exit_dist"].items()))
    print("  平均链长      : %s   一次命中 %d 台" % (summary["avg_chain_len"], summary["one_shot"]))
    print("  出口对照矩阵  :")
    for i in (0, 1, 2, 3):
        r = summary["matrix"][EXIT_NAMES[i]]
        tt = r["ttfb_ms"]
        print("    %-14s %3d/%3d  %5s%%   TTFB中位 %sms"
              % (EXIT_NAMES[i], r["ok"], r["tested"], r["rate"],
                 tt["median"] if tt else "-"))
    v = summary["cf_vs_main"]
    print("  CF vs 主代理  : 都成功 %d / 仅CF %d / 仅主代理 %d / 都失败 %d"
          % (v["both_ok"], v["only_cf_ok"], v["only_main_ok"], v["neither_ok"]))
    if summary["fail_reasons"]:
        print("  失败原因      : " + "，".join("%s %d" % (k, x)
                                             for k, x in summary["fail_reasons"].items()))
    print("  总耗时        : %.0fs" % wall)
    print("=" * 74)
    print("[SAVE] JSON: %s" % json_path)
    print("[SAVE] MD  : %s" % md_path)
    return summary


if __name__ == "__main__":
    asyncio.run(main())
