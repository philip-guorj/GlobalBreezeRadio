#!/usr/bin/env python3
"""Dump raw /status-json.xsl response to see structure"""
import httpx, json, asyncio

async def main():
    url = "https://azuracast.vibesounds.in:8010/status-json.xsl"
    timeout = httpx.Timeout(10.0, connect=5.0)
    async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
        resp = await client.get(url, headers={"User-Agent": "BreezeRadio/4.4.32"})
        print(f"Status: {resp.status_code}")
        data = resp.json()
        print(json.dumps(data, ensure_ascii=False, indent=2))

asyncio.run(main())
