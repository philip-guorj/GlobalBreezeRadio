#!/usr/bin/env python3
"""分享页 /live/{uuid} 播放回归测试。

覆盖四类 HLS 入口（这些正是历史上出过问题的地方）：
  1. 直连不可达主机（BBC a.files.bbci.co.uk）→ 必须走服务端代理
  2. CORS 受限域名（ifeng.com）→ 必须走服务端代理
  3. 国内 HLS（myalicdn 等）→ 直连
  4. 普通 HLS → 直连

回归要点（均曾真实出过 bug）：
  - 服务端 /proxy/audio 已把 m3u8 重写为 /proxy/audio?url=...
    客户端 ProxyLoader 不能再重写一次，否则套娃成
    /proxy/audio?url=http://host/proxy/audio?url=... 而 404
  - hls.js v1 若传入显式的 `loader: undefined`，会覆盖内置 XhrLoader，
    导致直连 HLS 完全不发起任何请求（无报错、静默失败）

用法：
    python scripts/test_live_page_playback.py                # 全部用例
    python scripts/test_live_page_playback.py --case bbc     # 单个用例
需要本地已安装 playwright + chromium。
"""
from __future__ import annotations

import argparse
import ast
import collections
import json
import re
import sys
import tempfile
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "server" / "api_server.py"
STATIONS_DATA = ROOT / "www" / "stations_data.js"
HLS_CDN = "https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js"
# 分享页模板里写的 CDN 地址（本地化时按它做替换）
HLS_CDN_IN_PAGE = "https://cdn.jsdelivr.net/npm/hls.js@latest"

BBC_RADIO_ONE = (
    "http://a.files.bbci.co.uk/ms6/live/3441A116-B12E-4D2F-ACA8-C1984642FA4B"
    "/audio/simulcast/hls/nonuk/pc_hd_abr_v2/cf/bbc_radio_one.m3u8"
)
PLAIN_HLS = "https://stream15.polskieradio.pl/pr24/pr24.sdp/playlist.m3u8"


def log(msg: str) -> None:
    print(msg, flush=True)


def extract_template() -> str:
    tree = ast.parse(SRC.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(
            getattr(t, "id", None) == "LIVE_PLAYER_HTML" for t in node.targets
        ):
            return node.value.value
    raise SystemExit("FAIL: 在 server/api_server.py 中找不到 LIVE_PLAYER_HTML")


def builtin_url(keyword: str) -> str | None:
    """从内置电台数据里挑一个含 keyword 的 m3u8 地址。"""
    if not STATIONS_DATA.exists():
        return None
    s = STATIONS_DATA.read_text(encoding="utf-8", errors="replace")
    for u in re.findall(r'"u":"(http[^"]*)"', s):
        if "m3u8" in u and keyword in u:
            return u
    return None


def build_cases() -> list[tuple[str, str, str]]:
    """返回 (case_id, 说明, url)。"""
    cases = [
        ("bbc", "BBC Radio 1（直连不可达主机）", BBC_RADIO_ONE),
        ("plain", "普通 HLS（直连）", PLAIN_HLS),
    ]
    ifeng = builtin_url("ifeng")
    if ifeng:
        cases.insert(1, ("ifeng", "ifeng（CORS 受限）", ifeng))
    myalicdn = builtin_url("myalicdn")
    if myalicdn:
        cases.insert(2, ("myalicdn", "myalicdn（国内 HLS）", myalicdn))
    return cases


def fetch_hls_vendor(dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 100_000:
        return
    import urllib.request

    data = urllib.request.urlopen(HLS_CDN, timeout=60).read()
    dest.write_bytes(data)
    log(f"  已下载 hls.js {len(data)} 字节")


def render(template: str, url: str, dest: Path) -> None:
    values = collections.defaultdict(str)
    values.update(
        {
            "lang": "zh-CN",
            "name": "回归测试",
            "station_json": json.dumps(
                {"name": "回归测试", "url": url, "url_resolved": url, "favicon": ""},
                ensure_ascii=False,
            ),
        }
    )
    html = template.format_map(values).replace(HLS_CDN_IN_PAGE, "hls_vendor.js")
    dest.write_text(html, encoding="utf-8", newline="")


def serve(directory: Path) -> tuple[ThreadingHTTPServer, int]:
    handler = partial(SimpleHTTPRequestHandler, directory=str(directory))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", help="只跑指定用例（bbc/ifeng/myalicdn/plain）")
    parser.add_argument("--wait", type=int, default=40, help="每例最长等待秒数")
    args = parser.parse_args()

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        log("FAIL: 未安装 playwright（pip install playwright && playwright install chromium）")
        return 2

    template = extract_template()
    cases = build_cases()
    if args.case:
        cases = [c for c in cases if c[0] == args.case]
        if not cases:
            log(f"FAIL: 未知用例 {args.case}")
            return 2

    with tempfile.TemporaryDirectory(prefix="br_live_test_") as td:
        tmpdir = Path(td)
        fetch_hls_vendor(tmpdir / "hls_vendor.js")
        srv, port = serve(tmpdir)
        log(f"本地服务 http://127.0.0.1:{port}/  （用例 {len(cases)} 个）")

        results = []
        with sync_playwright() as p:
            browser = p.chromium.launch(
                args=["--autoplay-policy=no-user-gesture-required"]
            )
            for case_id, label, url in cases:
                render(template, url, tmpdir / "case.html")
                page = browser.new_page()
                hosts = collections.Counter()
                errors: list[str] = []

                def on_request(req, h=hosts):
                    h[urlparse(req.url).hostname or ""] += 1

                page.on("request", on_request)
                page.on("pageerror", lambda e, errs=errors: errs.append(str(e)))

                page.goto(f"http://127.0.0.1:{port}/case.html", wait_until="load")
                page.wait_for_timeout(1000)
                page.evaluate("() => play()")

                state = {}
                for _ in range(args.wait):
                    page.wait_for_timeout(1000)
                    state = page.evaluate(
                        """() => {
                            const a = document.getElementById('audioPlayer');
                            return {
                                t: a.currentTime,
                                rs: a.readyState,
                                err: document.getElementById('errorMsg').textContent,
                                shown: document.getElementById('errorMsg').style.display,
                            };
                        }"""
                    )
                    if state.get("t", 0) > 1:
                        break
                page.close()

                # BBC 必须全程不直连 bbci 主机（其子域也算），且必须经过代理
                direct_bbc = sum(
                    n for h, n in hosts.items()
                    if h.endswith("bbci.co.uk")
                )
                via_proxy = sum(
                    n for h, n in hosts.items() if h.endswith("breezeradio.com.cn")
                )
                ok = state.get("t", 0) > 1 and not errors
                if case_id == "bbc":
                    ok = ok and direct_bbc == 0 and via_proxy > 0
                results.append((case_id, label, ok, state, dict(hosts), direct_bbc, via_proxy, errors))

                log(f"{'PASS' if ok else 'FAIL'}  {label}")
                log(f"      {url[:100]}")
                log(
                    f"      currentTime={state.get('t')} readyState={state.get('rs')} "
                    f"errShown={state.get('shown')} err={state.get('err')!r}"
                )
                log(
                    f"      直连BBC={direct_bbc} 经代理={via_proxy} hosts={dict(hosts)}"
                )
                if errors:
                    log(f"      JS错误={errors[:2]}")
                time.sleep(0.5)
            browser.close()
        srv.shutdown()

    log("\n==== 汇总 ====")
    for case_id, label, ok, *_ in results:
        log(f"{'PASS' if ok else 'FAIL'}  {label}")
    passed = sum(1 for r in results if r[2])
    log(f"通过 {passed}/{len(results)}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
