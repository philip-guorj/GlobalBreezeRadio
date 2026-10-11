#!/usr/bin/env python3
"""Explore AzuraCast API endpoints on this instance"""
import httpx, json, asyncio

async def try_url(client, label, url):
    try:
        resp = await client.get(url, headers={"User-Agent": "BreezeRadio/4.4.32"})
        print(f"[{resp.status_code}] {label}: {url}")
        if resp.status_code == 200:
            data = resp.json()
            # print first 300 chars
            text = json.dumps(data, ensure_ascii=False)
            print(f"  -> {text[:500]}")
        return resp
    except Exception as e:
        print(f"[ERR]  {label}: {url} -> {e}")
        return None

async def main():
    # try various API endpoints
    base_urls = [
        "https://azuracast.vibesounds.in",
        "https://azuracast.vibesounds.in:8010",
    ]

    timeout = httpx.Timeout(10.0, connect=5.0)
    async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
        for base in base_urls:
            print(f"\n=== Base: {base} ===")
            await try_url(client, "nowplaying", f"{base}/api/nowplaying")
            await try_url(client, "nowplaying_static/radio", f"{base}/api/nowplaying_static/radio.json")

asyncio.run(main())
