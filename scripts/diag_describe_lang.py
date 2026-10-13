#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
诊断：同一英文电台，lang=zh 与 lang=en 下 /ai/describe 返回差异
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
# 先找一台英文电台
def get(path, params=None, timeout=60):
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
        return int((time.time()-t0)*1000), f"HTTP {e.code}: {e.read().decode('utf-8','replace')[:300]}"

print("1. 找一台英文电台 ...")
ms, body = get("/api/v1/stations", {"language": "english", "limit": 1, "status": "online"})
print(f"   {ms}ms -> {body[:500]}")

# 提取第一台的 uuid 和 name
try:
    data = json.loads(body)
    st = None
    if "data" in data and data["data"]:
        st = data["data"][0]
    elif "stations" in data and data["stations"]:
        st = data["stations"][0]
    elif isinstance(data, list) and data:
        st = data[0]
    else:
        st = data
    uuid = st.get("station_uuid") or st.get("stationuuid") or st.get("id")
    name = st.get("name")
    print(f"   选中: {name}  uuid={uuid}")
except Exception as e:
    print(f"   解析失败: {e}")
    uuid = None

if not uuid:
    print("无法获取英文电台，退出")
else:
    print()
    print("2. lang=zh 测试（第1次）...")
    ms, body = get("/api/v1/ai/describe", {"station_uuid": uuid, "lang": "zh"}, timeout=120)
    print(f"   {ms}ms")
    print(f"   {body[:600]}")
    print()

    print("3. lang=en 测试 ...")
    ms, body = get("/api/v1/ai/describe", {"station_uuid": uuid, "lang": "en"}, timeout=120)
    print(f"   {ms}ms")
    print(f"   {body[:600]}")
    print()

    print("4. lang=zh 测试（第2次，观察熔断）...")
    ms, body = get("/api/v1/ai/describe", {"station_uuid": uuid, "lang": "zh"}, timeout=120)
    print(f"   {ms}ms")
    print(f"   {body[:600]}")
    print()
print("诊断完成")
'''


def main():
    print("诊断 describe 语言差异 ...")
    client = get_ssh_client()
    script_path = "/tmp/diag_describe_lang.py"
    sftp = client.open_sftp()
    with sftp.file(script_path, "w") as f:
        f.write(SERVER_SCRIPT)
    sftp.close()
    out, err = run(client, f"python3 {script_path}", timeout=400)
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
