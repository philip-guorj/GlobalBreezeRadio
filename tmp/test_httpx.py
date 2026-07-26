import subprocess

def ssh(cmd, timeout=30):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Test httpx streaming directly on server using Python
script = '''
import asyncio, httpx, sys

async def test():
    url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"
    headers = {
        "User-Agent": "Mozilla/5.0...",
        "Accept": "audio/*,*/*;q=0.8",
    }
    total = 0
    limit = 500000
    
    # Test 1: with follow_redirects=True, stream=True
    print("=== Test 1: follow_redirects=True, stream=True ===")
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(connect=10, read=None)) as c:
            async with c.stream("GET", url, headers=headers) as resp:
                print(f"Status: {resp.status_code}, Headers: {{k:v for k,v in resp.headers.items() if k in ('content-type','transfer-encoding','connection','content-length')}}")
                async for chunk in resp.aiter_bytes(chunk_size=8192):
                    total += len(chunk)
                    if total >= limit:
                        print(f"REACHED {limit} bytes")
                        break
                    if total >= 32768 and total < 65536:
                        print(f"Past 32KB: {total}")
    except Exception as e:
        print(f"Error: {e}")
    print(f"Test 1 total: {total}")
    
    # Test 2: follow_redirects=False, manual
    total = 0
    print("\\n=== Test 2: follow_redirects=False, manual redirect ===")
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=httpx.Timeout(connect=10, read=None)) as c:
            resp = await c.get(url, headers=headers)
            # Follow redirect
            redirects = 0
            while resp.status_code in (301,302,303,307,308) and redirects < 5:
                loc = resp.headers.get("location","")
                print(f"Redirect {redirects+1}: {loc[:80]}")
                resp = await c.get(loc, headers=headers)
                redirects += 1
            print(f"Final status: {resp.status_code}, Headers: {{k:v for k,v in resp.headers.items() if k in ('content-type','transfer-encoding','connection','content-length')}}")
            async for chunk in resp.aiter_bytes(chunk_size=8192):
                total += len(chunk)
                if total >= limit:
                    print(f"REACHED {limit} bytes")
                    break
    except Exception as e:
        print(f"Error: {e}")
    print(f"Test 2 total: {total}")

asyncio.run(test())
'''

# Write to server and run
import base64
encoded = base64.b64encode(script.encode()).decode()
r = ssh("python3 -c \"exec(__import__('base64').b64decode('" + encoded + "').decode())\" 2>&1", 30)
print(r[:3000])
