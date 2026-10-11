#!/usr/bin/env python3
"""调试：为什么 asyncio curl 在服务器上不工作"""
import sys, os, asyncio, subprocess, json, time

test_url = "https://azuracast.vibesounds.in/api/nowplaying"

# 方法1: subprocess.run（已知可行）
print("=== subprocess.run ===")
t0 = time.time()
r = subprocess.run(["curl", "-s", "--max-time", "8", test_url, "-k"],
                    capture_output=True, text=True, timeout=10)
t1 = time.time()
print(f"  time={t1-t0:.2f}s, returncode={r.returncode}, stdout_len={len(r.stdout)}")
if r.stdout:
    try:
        data = json.loads(r.stdout)
        if isinstance(data, list):
            print(f"  OK: {len(data)} stations")
    except:
        print(f"  JSON FAIL: {r.stdout[:100]}")

# 方法2: asyncio.create_subprocess_exec
print("\n=== asyncio.create_subprocess_exec ===")
async def test_async():
    t0 = time.time()
    proc = await asyncio.create_subprocess_exec(
        "curl", "-s", "--max-time", "8", test_url, "-k",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), 10)
        t1 = time.time()
        print(f"  time={t1-t0:.2f}s, returncode={proc.returncode}, stdout_len={len(out)}")
        if out:
            print(f"  stdout: {out[:200]}")
        if err:
            print(f"  stderr: {err[:200]}")
    except asyncio.TimeoutError:
        print(f"  TIMEOUT after {time.time()-t0:.1f}s")
        proc.kill()
    except Exception as e:
        print(f"  ERROR: {type(e).__name__}: {e}")

asyncio.run(test_async())

# 方法3: 强制指定 curl 路径
print("\n=== asyncio with full path ===")
async def test_async2():
    for curl_path in ["/usr/bin/curl", "/bin/curl"]:
        if os.path.exists(curl_path):
            print(f"  found: {curl_path}")
            t0 = time.time()
            proc = await asyncio.create_subprocess_exec(
                curl_path, "-s", "--max-time", "8", test_url, "-k",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            try:
                out, err = await asyncio.wait_for(proc.communicate(), 10)
                print(f"  time={time.time()-t0:.2f}s, rc={proc.returncode}, out_len={len(out)}")
                break
            except Exception as e:
                print(f"  ERROR: {e}")
                proc.kill()

asyncio.run(test_async2())
