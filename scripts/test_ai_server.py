"""完整验证 AI 功能"""
import sys, base64

sys.path.insert(0, "d:\\Working\\Claw\\radio-pwa\\scripts")
import ssh_client


def main():
    client = ssh_client.get_ssh_client()

    test_code = r'''
import urllib.request, urllib.parse, json
HOST = "http://127.0.0.1:8100"

def test(ep, label):
    try:
        r = urllib.request.urlopen(HOST + ep, timeout=60)
        data = json.loads(r.read())
        print(f"[{label}] HTTP {r.status}")
        return data
    except Exception as e:
        print(f"[{label}] FAIL: {e}")
        return None

# 1. AI Search - 中文
print("=" * 60)
print("1. AI 搜索 - 中文流行音乐")
print("=" * 60)
q = urllib.parse.quote("中文流行音乐")
data = test(f"/api/v1/ai/search?q={q}&limit=5", "AI Search")
if data:
    print(json.dumps(data, indent=2, ensure_ascii=False)[:800])
    print(f"\n结果数: {data.get('total', '(none)')}")
    print(f"AI 使用: {data.get('ai_used', '(none)')}")

# 2. AI Search - 英文
print("\n" + "=" * 60)
print("2. AI 搜索 - classical music")
print("=" * 60)
q2 = urllib.parse.quote("classical music")
data2 = test(f"/api/v1/ai/search?q={q2}&limit=3", "AI Search EN")
if data2:
    print(json.dumps(data2, indent=2, ensure_ascii=False)[:800])

# 3. AI Describe
print("\n" + "=" * 60)
print("3. AI 电台简介")
print("=" * 60)
stations = data.get("data", []) if data else []
stations2 = data2.get("data", []) if data2 else []
all_stations = stations + stations2
if all_stations:
    uuid = all_stations[0].get("station_uuid") or all_stations[0].get("id", "")
    if uuid:
        desc = test(f"/api/v1/ai/describe?station_uuid={uuid}", "AI Describe")
        if desc:
            print(json.dumps(desc, indent=2, ensure_ascii=False)[:500])
'''
    encoded = base64.b64encode(test_code.encode()).decode()
    out, err = ssh_client.run(client, f"python3 -c \"exec(__import__('base64').b64decode('{encoded}').decode())\"", timeout=120)
    print(out)
    if err:
        print(f"STDERR: {err[:500]}")

    client.close()


if __name__ == "__main__":
    main()
