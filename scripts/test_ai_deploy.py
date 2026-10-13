"""验证 AI 部署是否成功"""
import urllib.request, urllib.parse, json

HOST = "http://43.159.51.5:8100"

def test(endpoint, label):
    try:
        resp = urllib.request.urlopen(HOST + endpoint, timeout=15)
        data = json.loads(resp.read())
        print(f"[{label}] ✅  {json.dumps(data, indent=2, ensure_ascii=False)[:200]}")
        return data
    except Exception as e:
        print(f"[{label}] ❌  {e}")
        return None

# 1. Root
test("/", "Root")

# 2. Health
test("/health", "Health")

# 3. AI Search
print("\n=== AI 搜索测试 ===")
q = urllib.parse.quote("中文流行音乐")
data = test(f"/api/v1/ai/search?q={q}&limit=3", "AI Search")
if data and data.get("data"):
    for s in data["data"][:3]:
        reason = s.get("ai_reason", "")
        print(f"  - {s['name']} ({s.get('country','')}) {'→ '+reason if reason else ''}")

# 4. AI Describe
print("\n=== AI 电台简介测试 ===")
# Find a station UUID from the search
if data and data.get("data"):
    uuid = data["data"][0].get("station_uuid", "")
    if uuid:
        test(f"/api/v1/ai/describe?station_uuid={uuid}", "AI Describe")
