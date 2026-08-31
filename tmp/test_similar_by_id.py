"""测试：用 station_uuid vs 只用数字 id 请求 similar 接口的差异"""
import json
import ssl
import urllib.request

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE


def http_get(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    r = urllib.request.urlopen(req, timeout=timeout, context=ctx)
    return r.status, r.read().decode("utf-8", errors="ignore")


# 拿一个真实电台
s, body = http_get("https://breezeradio.com.cn/api/v1/stations/builtin")
d = json.loads(body)
st = d.get("data", d) if isinstance(d, dict) else d
tr = st[0]
name = tr.get("name")
uid = tr.get("station_uuid") or tr.get("station_id")
did = tr.get("id")
print(f"测试电台: {name} | station_uuid={uid} | id={did}")
print("字段 keys:", sorted(tr.keys()))
print()

# A. 用 station_uuid 请求
s1, b1 = http_get(f"https://breezeradio.com.cn/api/v1/stations/similar?station_uuid={uid}&limit=12")
d1 = json.loads(b1)
print(f"A. 用 station_uuid 请求: count={d1.get('count')} error={d1.get('error')}")

# B. 用数字 id 请求
s2, b2 = http_get(f"https://breezeradio.com.cn/api/v1/stations/similar?station_uuid={did}&limit=12")
d2 = json.loads(b2)
print(f"B. 只用数字 id 请求: count={d2.get('count')} error={d2.get('error')}")

# C. 确认 stations_data.js 展开后是否有 station_uuid（本地模拟）
import re
js = open("www/stations_data.js", encoding="utf-8").read()
m = re.search(r"for \(var _i = 0.*?\n}", js, re.S)
expand_block = m.group(0) if m else ""
has_uid_expand = "uid" in expand_block and "station_uuid" in expand_block
print("\nC. stations_data.js 展开逻辑是否含 uid->station_uuid:", has_uid_expand)
if expand_block:
    for line in expand_block.splitlines()[:25]:
        print("   |", line)
