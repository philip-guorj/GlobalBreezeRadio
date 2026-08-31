"""用真实土耳其电台测试 /stations/similar 的 SQL 执行路径"""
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


# 1. 从 builtin 找一个土耳其台
s, body = http_get("https://breezeradio.com.cn/api/v1/stations/builtin")
d = json.loads(body)
st = d.get("data", d) if isinstance(d, dict) else d
tr = None
for x in st:
    country = (x.get("country") or "").lower()
    lang = (x.get("language") or "").lower()
    cc = (x.get("countrycode") or "").lower()
    if "turkey" in country or "turk" in lang or "tr" in cc:
        tr = x
        break
if not tr:
    # 退而求其次：任何有 tags/language 的台
    tr = next((x for x in st if (x.get("tags") or x.get("language"))), None)
    print("!! 未找到土耳其台，用普通台测试")
print("测试电台:", tr.get("name"), "| country:", tr.get("country"), "| language:", tr.get("language"), "| tags:", str(tr.get("tags"))[:60])
uuid = tr.get("station_uuid") or tr.get("station_id") or tr.get("id")
print("uuid:", uuid)

# 2. 调用 similar 接口
s2, body2 = http_get(f"https://breezeradio.com.cn/api/v1/stations/similar?station_uuid={uuid}&limit=12")
d2 = json.loads(body2)
print("\n响应状态:", s2)
print("total:", d2.get("total"), "count:", d2.get("count"), "limit:", d2.get("limit"))
print("error:", d2.get("error"))
data = d2.get("data") or []
print("返回电台数:", len(data))
for x in data[:8]:
    print("  -", x.get("name"), "|", x.get("country"), "|", x.get("language"), "| tags:", str(x.get("tags"))[:40])

# 3. 输出该电台的完整字段（检查 station_uuid 是否存在）
print("\n测试电台完整字段 keys:", sorted(tr.keys()))
print("sample:", json.dumps({k: tr.get(k) for k in ["id", "station_uuid", "station_id", "name", "tags", "language", "languagecodes"]}, ensure_ascii=False))
