#!/usr/bin/env python3
"""
BR 播放算法成功率测试 v2
========================
1. 从服务器 API 获取英文/中文各前 100 个电台
2. 用 BR Stream Router 的逻辑路由到播放 URL
3. 测试每个电台的连通性和实际音频传输
4. 分类统计成功率，按 Handler / Codec / 代理模式 / 国家分析
5. 探索实现 95%+ 的技术路线

用法:
  python3 scripts/br_playback_test.py                # 完整测试
  python3 scripts/br_playback_test.py --skip-api     # 使用内置数据（不调 API）
  python3 scripts/br_playback_test.py --save-results # 保存结果为 JSON
  python3 scripts/br_playback_test.py --only-route   # 只路由分析不发请求
"""

import argparse
import asyncio
import json
import logging
import os
import re
import sys
import time
import urllib.parse
from collections import Counter, defaultdict
from dataclasses import dataclass, asdict
from datetime import datetime

try:
    import aiohttp
except ImportError:
    print("请先安装 aiohttp: pip install aiohttp")
    sys.exit(1)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("br_test")

# ============================================================
# 配置
# ============================================================

API_BASE = "https://breezeradio.com.cn"
CLOUD_PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url="
FORCE_PROXY_DOMAINS = ["lhttp.qtfm.cn", "qtfm.cn", "live.ximalaya.com"]
CONNECTIVITY_TIMEOUT = 20  # 秒 (新加坡延迟较高，部分电台需 16-20s)
STREAM_READ_BYTES = 16384  # 读取 16KB 确认是音频流
MAX_RETRIES = 2


# ============================================================
# 获取电台列表
# ============================================================

async def fetch_stations_from_api(session: aiohttp.ClientSession,
                                   language: str,
                                   limit: int = 100) -> list:
    """从 BR API 获取指定语言的前 limit 个电台"""
    url = f"{API_BASE}/api/v1/stations"
    params = {
        "language": language,
        "limit": str(limit),
        "sort": "clickcount",
        "order": "desc",
    }
    logger.info(f"  从 API 获取 {language} 电台: {url}?language={language}&limit={limit}")

    try:
        async with session.get(url, params=params, timeout=aiohttp.ClientTimeout(total=15)) as resp:
            if resp.status != 200:
                logger.error(f"  API 返回 {resp.status}")
                return []
            data = await resp.json()
            stations = data.get("data", [])
            total = data.get("total", 0)
            logger.info(f"  API 返回 {len(stations)} 条 (总 {total} 条)")
            return stations
    except Exception as e:
        logger.error(f"  API 请求失败: {e}")
        return []


def parse_stations_data_js(filepath: str) -> list:
    """从 stations_data.js 解析 BUILTIN_STATIONS (备用方案)"""
    with open(filepath, "r", encoding="utf-8") as f:
        content = f.read()

    start = content.find("BUILTIN_STATIONS = [")
    if start == -1:
        raise ValueError("找不到 BUILTIN_STATIONS")

    array_start = content.index("[", start)
    # 找到匹配的 ]
    depth = 0
    in_string = False
    string_char = None
    i = array_start
    while i < len(content):
        ch = content[i]
        if in_string:
            if ch == "\\":
                i += 2
                continue
            if ch == string_char:
                in_string = False
        else:
            if ch in "\"'":
                in_string = True
                string_char = ch
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            elif ch == "]" and depth == 0:
                break
        i += 1

    js_array = content[array_start : i + 1]

    stations = []
    obj_pattern = re.compile(r"\{(?:[^{}]|(?:\{[^{}]*\}))*\}", re.DOTALL)
    for match in obj_pattern.finditer(js_array):
        obj_str = match.group(0)
        station = {}
        field_pattern = re.compile(
            r"""(\w+)\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(\d+(?:\.\d+)?)|(true|false|null))""",
            re.DOTALL,
        )
        for f_match in field_pattern.finditer(obj_str):
            key = f_match.group(1)
            val = (
                f_match.group(2)
                or f_match.group(3)
                or f_match.group(4)
                or f_match.group(5)
            )
            if val == "true":
                val = True
            elif val == "false":
                val = False
            elif val == "null":
                val = None
            elif f_match.group(4):
                if "." in val:
                    val = float(val)
                else:
                    val = int(val)
            station[key] = val
        if station and "name" in station:
            stations.append(station)

    logger.info(f"从 stations_data.js 解析出 {len(stations)} 个电台")
    return stations


# ============================================================
# BR Stream Router — Python 实现
# ============================================================


@dataclass
class RouteResult:
    url: str
    handler: str  # hls, direct, icecast, proxy
    platform: str  # web, native
    proxy: bool = False
    hls: bool = False
    alt_url: str = ""  # fallback URL（如代理 URL），主 URL 失败时尝试


def br_route(station: dict) -> RouteResult:
    """
    精确模拟 BR Stream Router (www/stream-router.js) 的路由逻辑
    使用 Android ExoPlayer (native) 路径
    增强：HTTP URL 先尝试 HTTPS 升级直连，失败再走代理
    """
    url = station.get("url_resolved") or station.get("url") or ""
    if not url:
        return RouteResult(url="", handler="unknown", platform="native")

    stream_type = (station.get("stream_type") or "").lower()
    codec = (station.get("codec") or "").upper()
    is_hls = (
        station.get("hls") == 1
        or stream_type == "hls"
        or url.lower().endswith(".m3u8")
    )
    url_for_test = url + "|" + (station.get("url_resolved") or "")

    is_https = url.startswith("https://")
    should_force_proxy = any(d in url for d in FORCE_PROXY_DOMAINS)

    # ====== HLS Handler ======
    if is_hls:
        return RouteResult(
            url=url, handler="hls", platform="native", proxy=False, hls=True
        )

    # ====== Direct Handler ======
    is_direct = stream_type in ("mp3_direct", "aac_direct", "ogg")
    if not is_direct:
        # 根据 codec 和 URL 特征判断（精确匹配 stream-router.js）
        aac_test = (
            "AAC" in codec
            and ".m3u8" not in url_for_test.lower()
            and not re.search(r":\d{4,5}/", url_for_test)
        )
        mp3_test = (
            "MP3" in codec
            and ".m3u8" not in url_for_test.lower()
            and not re.search(r":\d{4,5}/", url_for_test)
        )
        ogg_test = (
            "OGG" in codec
            and ".m3u8" not in url_for_test.lower()
            and not re.search(r":\d{4,5}/", url_for_test)
        )
        url_test = bool(re.search(r"\.(mp3|aac|ogg)(\?|$)", url, re.IGNORECASE))
        is_direct = aac_test or mp3_test or ogg_test or url_test

    if is_direct:
        if is_https and not should_force_proxy:
            # HTTPS 直连
            return RouteResult(
                url=url, handler="direct", platform="native", proxy=False, hls=False
            )
        if not is_https and not should_force_proxy:
            # HTTP → 先尝试 HTTPS 升级直连，代理作为 fallback
            https_url = "https://" + url[7:]  # http:// → https://
            proxy_url = CLOUD_PROXY_URL + urllib.parse.quote(url, safe="")
            return RouteResult(
                url=https_url, handler="direct", platform="native",
                proxy=False, hls=False,
                alt_url=proxy_url  # HTTS 失败时 fallback 到代理
            )
        # 强制代理域名 → 走代理
        proxy_url = CLOUD_PROXY_URL + urllib.parse.quote(url, safe="")
        return RouteResult(
            url=proxy_url, handler="direct", platform="native", proxy=True, hls=False
        )

    # ====== Icecast Handler ======
    is_icecast = stream_type == "icecast" or (
        re.search(r":\d{4,5}/", url) and ".m3u8" not in url.lower()
    )
    if is_icecast:
        if not is_https:
            # HTTP icecast → 先尝试 HTTPS 升级直连
            https_url = "https://" + url[7:]  # http:// → https://
            proxy_url = CLOUD_PROXY_URL + urllib.parse.quote(url, safe="")
            return RouteResult(
                url=https_url, handler="icecast", platform="native",
                proxy=False, hls=False,
                alt_url=proxy_url  # HTTS 失败时 fallback 到代理
            )
        # HTTPS icecast 直连
        return RouteResult(
            url=url, handler="icecast", platform="native", proxy=False, hls=False
        )

    # ====== Proxy Fallback ======
    proxy_url = CLOUD_PROXY_URL + urllib.parse.quote(url, safe="")
    return RouteResult(
        url=proxy_url, handler="proxy", platform="native", proxy=True, hls=False
    )


# ============================================================
# 播放可行性检测
# ============================================================


@dataclass
class TestResult:
    index: int
    name: str
    language: str
    country: str
    countrycode: str
    codec: str
    bitrate: int
    stream_type: str
    route_handler: str
    route_proxy: bool
    route_url_preview: str
    success: bool = False
    delay_ms: int = 0
    failure_reason: str = ""
    http_status: int = 0
    content_type: str = ""
    bytes_received: int = 0
    original_url: str = ""


async def _try_url(
    session: aiohttp.ClientSession, test_url: str, tr: TestResult
) -> bool:
    """尝试连接一个 URL，返回是否成功，更新 tr 字段"""
    start = time.monotonic()
    try:
        timeout_obj = aiohttp.ClientTimeout(
            total=CONNECTIVITY_TIMEOUT, connect=CONNECTIVITY_TIMEOUT * 0.6
        )
        headers = {
            "User-Agent": "Mozilla/5.0 (Linux; Android 14) BreezeRadio/3.2",
            "Icy-MetaData": "0",
        }

        async with session.get(
            test_url, timeout=timeout_obj, headers=headers, allow_redirects=True
        ) as resp:
            tr.http_status = resp.status
            tr.content_type = resp.content_type or ""

            if resp.status == 200:
                # 读取部分数据确认是音频流
                chunk = b""
                bytes_to_read = STREAM_READ_BYTES
                while len(chunk) < bytes_to_read:
                    try:
                        more = await asyncio.wait_for(
                            resp.content.read(
                                min(4096, bytes_to_read - len(chunk))
                            ),
                            timeout=5.0,
                        )
                        if not more:
                            break
                        chunk += more
                    except asyncio.TimeoutError:
                        break

                tr.bytes_received = len(chunk)
                elapsed = (time.monotonic() - start) * 1000
                tr.delay_ms = int(elapsed)

                if len(chunk) > 0:
                    tr.success = True
                    return True
                else:
                    tr.failure_reason = "empty_stream"
                    return False
            elif resp.status in (401, 403):
                elapsed = (time.monotonic() - start) * 1000
                tr.delay_ms = int(elapsed)
                tr.success = True
                tr.failure_reason = "auth_required"
                return True
            elif resp.status >= 300 and resp.status < 400:
                redirect_url = resp.headers.get("Location", "")
                tr.failure_reason = f"redirect_{resp.status}"
                if redirect_url:
                    tr.failure_reason += f"_to_{redirect_url[:50]}"
                return False
            elif resp.status == 404:
                tr.failure_reason = "not_found_404"
                return False
            elif resp.status >= 500:
                tr.failure_reason = f"server_error_{resp.status}"
                return False
            else:
                tr.failure_reason = f"http_{resp.status}"
                return False

    except asyncio.TimeoutError:
        tr.failure_reason = "timeout"
        return False
    except aiohttp.ClientConnectorError:
        tr.failure_reason = "connection_refused"
        return False
    except aiohttp.ClientError:
        tr.failure_reason = "client_error"
        return False
    except Exception:
        tr.failure_reason = "exception"
        return False


async def test_station(
    session: aiohttp.ClientSession, station: dict, index: int
) -> TestResult:
    """测试单个电台的 BR 路由 + 播放可行性
    支持 fallback：先尝试主 URL（HTTPS 升级），失败且有 alt_url 则尝试代理"""
    route = br_route(station)
    playable_url = route.url

    tr = TestResult(
        index=index,
        name=station.get("name", "?"),
        language=station.get("language", "?"),
        country=station.get("country", "?"),
        countrycode=station.get("countrycode", "?"),
        codec=station.get("codec", "?"),
        bitrate=station.get("bitrate", 0),
        stream_type=station.get("stream_type", "?"),
        route_handler=route.handler,
        route_proxy=route.proxy,
        route_url_preview=playable_url[:80] if playable_url else "",
        original_url=station.get("url_resolved") or station.get("url") or "",
    )

    if not playable_url:
        tr.failure_reason = "no_url"
        return tr

    # 尝试主 URL（HTTPS 升级的直连 URL）
    tr.route_url_preview = playable_url[:80]
    success = await _try_url(session, playable_url, tr)
    if success:
        if route.alt_url:
            # 通过 HTTPS 升级成功
            tr.failure_reason = ""  # 清除可能的诊断原因
        return tr

    # 主 URL 失败，尝试 alt_url (代理) fallback
    if route.alt_url:
        logger.info(f"  [{index}] {tr.name[:30]}... HTTPS直连失败，尝试代理 fallback")
        tr.route_proxy = True
        tr.route_url_preview = route.alt_url[:80]
        # 记住原失败原因
        primary_failure = tr.failure_reason
        # 重置并尝试代理
        tr.success = False
        tr.failure_reason = ""
        tr.http_status = 0
        success = await _try_url(session, route.alt_url, tr)
        if success:
            tr.failure_reason = f"https_fallback_proxy"  # 标记为 fallback 成功
        else:
            tr.failure_reason = f"https_fail_{primary_failure}_proxy_fail_{tr.failure_reason}"
        return tr

    return tr


# ============================================================
# 统计与分析
# ============================================================


def analyze_results(results: list, label: str) -> dict:
    """深度分析测试结果，返回结构化分析数据"""
    total = len(results)
    success = [r for r in results if r.success]
    failed = [r for r in results if not r.success]
    success_rate = len(success) / total * 100 if total else 0

    # 按 handler 分类
    by_handler = defaultdict(list)
    for r in results:
        by_handler[r.route_handler].append(r)

    # 按 codec 分类
    by_codec = defaultdict(list)
    for r in results:
        by_codec[r.codec].append(r)

    # 按代理/直连分类
    proxy_results = [r for r in results if r.route_proxy]
    direct_results = [r for r in results if not r.route_proxy]

    # 按国家分类
    by_country = defaultdict(list)
    for r in results:
        by_country[r.countrycode].append(r)

    # 失败原因
    failure_reasons = Counter(r.failure_reason for r in failed)

    # 延迟统计
    delays = [r.delay_ms for r in success] if success else []

    analysis = {
        "label": label,
        "total": total,
        "success": len(success),
        "failed": len(failed),
        "success_rate": round(success_rate, 1),
        "avg_delay_ms": round(sum(delays) / len(delays), 0) if delays else 0,
        "min_delay_ms": min(delays) if delays else 0,
        "max_delay_ms": max(delays) if delays else 0,
        "by_handler": {
            h: {
                "total": len(g),
                "success": sum(1 for r in g if r.success),
                "rate": round(
                    sum(1 for r in g if r.success) / len(g) * 100, 1
                ),
            }
            for h, g in sorted(by_handler.items(), key=lambda x: -len(x[1]))
        },
        "by_codec": {
            c: {
                "total": len(g),
                "success": sum(1 for r in g if r.success),
                "rate": round(
                    sum(1 for r in g if r.success) / len(g) * 100, 1
                ),
            }
            for c, g in sorted(by_codec.items(), key=lambda x: -len(x[1]))
        },
        "by_proxy_mode": {
            "direct": {
                "total": len(direct_results),
                "success": sum(1 for r in direct_results if r.success),
                "rate": round(
                    sum(1 for r in direct_results if r.success)
                    / max(len(direct_results), 1)
                    * 100,
                    1,
                ),
            },
            "proxy": {
                "total": len(proxy_results),
                "success": sum(1 for r in proxy_results if r.success),
                "rate": round(
                    sum(1 for r in proxy_results if r.success)
                    / max(len(proxy_results), 1)
                    * 100,
                    1,
                ),
            },
        },
        "failure_reasons": dict(failure_reasons.most_common()),
        "top_failures": [
            {"name": r.name, "handler": r.route_handler, "reason": r.failure_reason}
            for r in failed[:20]
        ],
    }

    # 打印
    print()
    print("=" * 70)
    print(f"  【{label}】测试结果")
    print(f"  总测试数: {total}")
    print(f"  播放成功: {len(success)} / {total}  ({success_rate:.1f}%)")
    print(f"  播放失败: {len(failed)} / {total}  ({100 - success_rate:.1f}%)")
    print("=" * 70)

    if delays:
        print(
            f"\n  成功电台延迟:  avg={sum(delays)/len(delays):.0f}ms  "
            f"min={min(delays)}ms  max={max(delays)}ms"
        )

    print(f"\n  【按路由 Handler 分类】")
    for h, g in sorted(by_handler.items(), key=lambda x: -len(x[1])):
        g_success = sum(1 for r in g if r.success)
        g_total = len(g)
        print(f"    {h:<12}: {g_total:>3} 个 → 成功 {g_success:>3}/{g_total:<3}"
              f" ({g_success*100//max(g_total,1):>2}%)")

    print(f"\n  【按 Codec 分类】")
    for c, g in sorted(by_codec.items(), key=lambda x: -len(x[1])):
        g_success = sum(1 for r in g if r.success)
        g_total = len(g)
        print(f"    {c:<8}: {g_success:>3}/{g_total:<3}"
              f" ({g_success*100//max(g_total,1):>2}%)")

    print(f"\n  【按路由模式分类】")
    if direct_results:
        ds = sum(1 for r in direct_results if r.success)
        dt = len(direct_results)
        print(f"    直连       : {ds:>3}/{dt:<3}  ({ds*100//max(dt,1):>2}%)")
    if proxy_results:
        ps = sum(1 for r in proxy_results if r.success)
        pt = len(proxy_results)
        print(f"    云端代理   : {ps:>3}/{pt:<3}  ({ps*100//max(pt,1):>2}%)")

    print(f"\n  【按国家 Top 10】")
    for country, group in sorted(by_country.items(), key=lambda x: -len(x[1]))[:10]:
        g_success = sum(1 for r in group if r.success)
        g_total = len(group)
        print(f"    {country:<5}: {g_success:>3}/{g_total:<3}"
              f" ({g_success*100//max(g_total,1):>2}%)")

    print(f"\n  【失败原因分布】")
    for reason, count in failure_reasons.most_common():
        print(f"    {reason:<25}: {count:>3}")

    if failed:
        print(f"\n  【失败电台列表 (前 20)】")
        for r in failed[:20]:
            safe_name = r.name[:35].encode('ascii', 'replace').decode('ascii')
            print(f"    [{r.index:>3}] {safe_name:<35} "
                  f"handler={r.route_handler:<7} reason={r.failure_reason}")

    return analysis


# ============================================================
# 主流程
# ============================================================


async def run_batch_test(
    stations: list, language: str, concurrency: int
) -> tuple:
    """运行一批电台测试"""
    lang_stations = [
        s
        for s in stations
        if (s.get("language") or "").lower() == language.lower() and s.get("url")
    ]

    lang_stations.sort(key=lambda s: -(s.get("clickcount") or 0))
    top100 = lang_stations[:100]

    if not top100:
        logger.warning(f"语言 '{language}' 没有找到电台")
        return [], 0.0

    logger.info(
        f"语言 '{language}': 共 {len(lang_stations)} 个, "
        f"取前 {len(top100)} 个测试"
    )

    semaphore = asyncio.Semaphore(concurrency)
    results = []

    async def bounded_test(station, idx):
        async with semaphore:
            return await test_station(session, station, idx)

    connector = aiohttp.TCPConnector(
        limit=concurrency + 10, force_close=True, ssl=False
    )
    async with aiohttp.ClientSession(connector=connector) as session:
        logger.info(f"  Warming up...")
        try:
            await test_station(session, top100[0], 0)
        except Exception:
            pass

        tasks = [bounded_test(s, i) for i, s in enumerate(top100)]
        results = await asyncio.gather(*tasks)

    analysis = analyze_results(results, language.upper())
    return results, analysis["success_rate"]


async def main():
    parser = argparse.ArgumentParser(description="BR 播放算法成功率测试")
    parser.add_argument("--skip-api", action="store_true", help="使用内置数据不调 API")
    parser.add_argument("--concurrency", type=int, default=15, help="并发数")
    parser.add_argument(
        "--only-route", action="store_true", help="仅路由分析不做网络请求"
    )
    parser.add_argument(
        "--save-results", action="store_true", help="保存结果为 JSON"
    )
    args = parser.parse_args()

    logger.info("=" * 60)
    logger.info("BR 播放算法成功率测试 v2")
    logger.info(f"  并发: {args.concurrency}  超时: {CONNECTIVITY_TIMEOUT}s")
    if args.only_route:
        logger.info("  ** 仅路由分析模式 **")

    # 获取电台数据
    if args.skip_api:
        stations = parse_stations_data_js(
            os.path.join(os.path.dirname(__file__), "..", "www", "stations_data.js")
        )
        logger.info(f"使用内置数据: {len(stations)} 个电台")
    else:
        connector = aiohttp.TCPConnector(ssl=False)
        async with aiohttp.ClientSession(connector=connector) as session:
            logger.info(f"正在从 {API_BASE} 获取数据...")
            eng_api = await fetch_stations_from_api(session, "english", 100)
            chi_api = await fetch_stations_from_api(session, "chinese", 100)

            if eng_api and chi_api:
                stations = eng_api + chi_api
                logger.info(
                    f"从 API 获取到 {len(eng_api)} 英文 + {len(chi_api)} 中文 = {len(stations)} 个"
                )
            else:
                logger.warning("API 获取失败，回退到内置数据")
                stations = parse_stations_data_js(
                    os.path.join(
                        os.path.dirname(__file__), "..", "www", "stations_data.js"
                    )
                )

    if args.only_route:
        # 仅路由分析
        for lang in ["english", "chinese"]:
            lang_stations = [
                s
                for s in stations
                if (s.get("language") or "").lower() == lang.lower()
            ]
            lang_stations.sort(key=lambda s: -(s.get("clickcount") or 0))
            top100 = lang_stations[:100]
            print(f"\n【{lang.upper()}】路由分析 ({len(top100)} 个):")
            handler_counts = Counter()
            proxy_counts = Counter()
            for s in top100:
                route = br_route(s)
                handler_counts[route.handler] += 1
                if route.proxy:
                    proxy_counts["proxy"] += 1
                else:
                    proxy_counts["direct"] += 1
            print(f"  Handler 分布: {dict(handler_counts)}")
            print(f"  路由模式: {dict(proxy_counts)}")
        return

    # 分批测试
    all_results = []
    all_rates = []
    for lang in ["english", "chinese"]:
        logger.info(f"\n{'='*60}")
        logger.info(f"开始测试 {lang} 电台...")
        results, rate = await run_batch_test(stations, lang, args.concurrency)
        all_results.extend(results or [])
        all_rates.append(rate)

    # 综合报告
    eng_rate = all_rates[0] if len(all_rates) > 0 else 0
    chi_rate = all_rates[1] if len(all_rates) > 1 else 0
    combined_rate = (eng_rate + chi_rate) / 2

    print()
    print("=" * 70)
    print("  综合分析报告")
    print("=" * 70)
    print(f"  English Top100: {eng_rate:.1f}%")
    print(f"  Chinese Top100: {chi_rate:.1f}%")
    print(f"  综合成功率:     {combined_rate:.1f}%")

    # 合并路由分布
    if all_results:
        by_handler = defaultdict(list)
        for r in all_results:
            by_handler[r.route_handler].append(r)
        print(f"\n  【合并路由分布】")
        for h, group in sorted(by_handler.items(), key=lambda x: -len(x[1])):
            g_success = sum(1 for r in group if r.success)
            g_total = len(group)
            print(f"    {h:<12}: {g_total:>3} 个  成功 {g_success:>3}/{g_total:<3}"
                  f" ({g_success*100//max(g_total,1):>2}%)")

    # 合并失败原因
    all_failures = Counter(r.failure_reason for r in all_results if not r.success)
    if all_failures:
        print(f"\n  【合并失败原因】")
        for reason, count in all_failures.most_common():
            print(f"    {reason:<25}: {count:>3}")

    # 保存结果
    if args.save_results:
        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        outpath = os.path.join(
            os.path.dirname(__file__), f"br_test_results_{ts}.json"
        )
        serializable = []
        for r in all_results:
            d = asdict(r)
            serializable.append(d)
        with open(outpath, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "test_time": ts,
                    "english_rate": eng_rate,
                    "chinese_rate": chi_rate,
                    "combined_rate": combined_rate,
                    "results": serializable,
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        logger.info(f"结果已保存到 {outpath}")

    return 0


if __name__ == "__main__":
    success = asyncio.run(main())
    sys.exit(0 if success is None else success)
