#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断失败电台在「多出口容灾链」下的真实可达性：
   主代理(腾讯) → 备代理(Render) → 源站直连(https) → 源站直连(http降级)
"""
import asyncio, glob, json, urllib.parse, sys, time
import aiohttp

sys.stdout.reconfigure(encoding="utf-8")

CLOUD = "https://breezeradio.com.cn/proxy/audio?url="
RENDER = "https://radio-proxy-oozf.onrender.com/proxy/audio?url="
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36", "Icy-MetaData": "0"}


async def probe(session, url, timeout=25, hls=False):
    t = time.monotonic()
    try:
        to = aiohttp.ClientTimeout(total=timeout, connect=timeout * 0.6)
        async with session.get(url, timeout=to, headers=UA, allow_redirects=True) as r:
            if r.status != 200:
                return False, f"http_{r.status}", int((time.monotonic() - t) * 1000)
            buf = b""
            while len(buf) < 8192:
                try:
                    m = await asyncio.wait_for(r.content.read(4096), timeout=6)
                except asyncio.TimeoutError:
                    break
                if not m:
                    break
                buf += m
            head = buf[:256].decode("utf-8", "ignore")
            if hls or "#EXTM3U" in head:
                return ("#EXTM3U" in head), ("ok" if "#EXTM3U" in head else "no_manifest"), int((time.monotonic() - t) * 1000)
            return (len(buf) > 0), ("ok" if buf else "empty"), int((time.monotonic() - t) * 1000)
    except asyncio.TimeoutError:
        return False, "timeout", int((time.monotonic() - t) * 1000)
    except Exception as e:
        return False, type(e).__name__, int((time.monotonic() - t) * 1000)


async def main():
    f = sorted(glob.glob(r"d:/Working/Claw/radio-pwa/reports/backup_playback_report_*.json"))[-1]
    d = json.load(open(f, encoding="utf-8"))
    fails = [r for r in d["results"] if not r["final_ok"]]
    print(f"失败电台 {len(fails)} 个，报告: {f.split(chr(92))[-1]}\n")

    conn = aiohttp.TCPConnector(limit=20, force_close=True, ssl=False)
    async with aiohttp.ClientSession(connector=conn) as s:
        print("[预热 Render 备出口] ...")
        ok, det, ms = await probe(s, RENDER + urllib.parse.quote("https://stream.zeno.fm/yextksspwp0tv", safe=""), timeout=60)
        print(f"  warmup: {ok} {det} {ms}ms\n")

        saved = 0
        print(f"{'电台':<26}{'主代理':<14}{'Render备':<14}{'源直连https':<14}{'源直连http':<14}")
        print("-" * 84)
        for r in fails:
            orig = r["original_url"]
            hls = r["handler"] == "hls"
            enc = urllib.parse.quote(orig, safe="")
            (o1, d1, _), (o2, d2, _) = await asyncio.gather(
                probe(s, CLOUD + enc, 15, hls), probe(s, RENDER + enc, 30, hls)
            )
            h_ok, h_det, _ = await probe(s, orig.replace("http://", "https://", 1), 15, hls) if not hls else (False, "hls-direct", 0)
            if hls:
                h_ok, h_det, _ = await probe(s, orig, 20, True)
            p_ok, p_det, _ = await probe(s, orig.replace("https://", "http://", 1) if orig.startswith("https://") else orig, 15, hls)
            if o2 or h_ok or p_ok:
                saved += 1
            print(f"{r['name'][:24]:<26}{('OK' if o1 else d1):<14}{('OK' if o2 else d2):<14}{('OK' if h_ok else h_det):<14}{('OK' if p_ok else p_det):<14}")
        print("-" * 84)
        print(f"容灾链可救回: {saved}/{len(fails)}   |  容灾后最终成功率 ≈ {(187 - 13 + saved)}/200 = {round((187 - 13 + saved) / 200 * 100, 1)}%")


if __name__ == "__main__":
    asyncio.run(main())
