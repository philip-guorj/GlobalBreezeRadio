#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
完整对比同一英文电台 lang=zh / lang=en 的 AI 简介返回原文
"""
import sys
import os

if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ssh_client import get_ssh_client, run

SERVER_SCRIPT = r'''# -*- coding: utf-8 -*-
import urllib.request, urllib.parse, json, time

BASE = "http://127.0.0.1:8100"

def get(path, params=None, timeout=120):
    url = BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return int((time.time()-t0)*1000), body
    except urllib.error.HTTPError as e:
        return int((time.time()-t0)*1000), f"HTTP {e.code}: {e.read().decode('utf-8','replace')[:500]}"

# 找一台英文电台
ms, body = get("/api/v1/stations", {"language": "english", "limit": 1, "status": "online"})
data = json.loads(body)
st = data["data"][0] if data.get("data") else data["stations"][0]
uuid = st["station_uuid"]
name = st["name"]
print(f"测试电台: {name}  uuid={uuid}")
print()

for lang in ["zh", "en"]:
    print("=" * 66)
    print(f"lang={lang} 请求 /ai/describe")
    print("=" * 66)
    ms, body = get("/api/v1/ai/describe", {"station_uuid": uuid, "lang": lang}, timeout=120)
    print(f"耗时: {ms}ms")
    try:
        j = json.loads(body)
        print(f"source     : {j.get('source')}")
        print(f"subtitle   : {j.get('subtitle')}")
        print(f"description: {repr(j.get('description'))}")
    except Exception:
        print(body[:800])
    print()

# 再测一个不同语言的电台（比如中文电台）验证反向
print("=" * 66)
print("反向测试：中文电台 lang=zh")
print("=" * 66)
ms, body = get("/api/v1/stations", {"language": "chinese", "limit": 1, "status": "online"})
data = json.loads(body)
st2 = data["data"][0] if data.get("data") else data["stations"][0]
ms, body = get("/api/v1/ai/describe", {"station_uuid": st2["station_uuid"], "lang": "zh"}, timeout=120)
print(f"{st2['name']} {ms}ms -> {body[:500]}")
print("诊断完成")
'''


def main():
    print("完整对比 zh/en 简介 ...")
    client = get_ssh_client()
    script_path = "/tmp/diag_describe_full.py"
    sftp = client.open_sftp()
    with sftp.file(script_path, "w") as f:
        f.write(SERVER_SCRIPT)
    sftp.close()
    out, err = run(client, f"python3 {script_path}", timeout=500)
    print(out)
    if err:
        for line in err.splitlines():
            if line.strip():
                print(f"  [stderr] {line}")
    run(client, f"rm -f {script_path}", timeout=10)
    client.close()
    print("\n诊断完成")


if __name__ == "__main__":
    main()
