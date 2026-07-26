import asyncio
import httpx


async def test():
    url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
    headers = {"User-Agent": "Mozilla/5.0", "Accept": "audio/*,*/*;q=0.8"}
    limit = 500000

    for name, fwd in [("follow_redirects=True", True), ("follow_redirects=False manual", False)]:
        total = 0
        print(f"=== {name} ===")
        try:
            async with httpx.AsyncClient(follow_redirects=fwd, timeout=httpx.Timeout(connect=10, read=None)) as c:
                async with c.stream("GET", url, headers=headers) as resp:
                    ct = resp.headers.get("content-type", "")
                    tc = resp.headers.get("transfer-encoding", "")
                    cn = resp.headers.get("connection", "")
                    print(f"Status: {resp.status_code}, CT: {ct}, TE: {tc}, Conn: {cn}")
                    async for chunk in resp.aiter_bytes(chunk_size=8192):
                        total += len(chunk)
                        if total >= limit:
                            print(f"REACHED {limit} bytes")
                            break
        except Exception as e:
            print(f"Error: {e}")
        print(f"Total: {total}")
        print()


asyncio.run(test())
