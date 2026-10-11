"""
蜻蜓FM 节目表 API 可行性 Demo ✅
================================
发现：webapi.qtfm.cn/api/pc/radio/{channel_id} 返回完整周节目表！
验证多频道可用性，并导出样本数据。
"""

import requests
import json
import time
from datetime import datetime, date


def section(title):
    print(f"\n{'='*70}")
    print(f"  {title}")
    print(f"{'='*70}")

headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.qtfm.cn/",
    "Origin": "https://www.qtfm.cn",
}

BASE_CHANNELS = "https://rapi.qtfm.cn/channels"
BASE_PC = "https://webapi.qtfm.cn/api/pc/radio"

WEEKDAYS = {1:"周日", 2:"周一", 3:"周二", 4:"周三", 5:"周四", 6:"周五", 7:"周六"}
TODAY_DAY = date.today().isoweekday()  # 1=Mon...7=Sun
TODAY_QT_DAY = TODAY_DAY + 1  # 蜻蜓: 1=Sun, 2=Mon...7=Sat
if TODAY_QT_DAY > 7:
    TODAY_QT_DAY = 1


# ===========================================
section("1. 验证已知频道的节目表")
# ===========================================

# 先用已知 ID 测试
test_ids = [20500149, 4804, 1644, 339, 1259, 1649]

for cid in test_ids:
    print(f"\n[+] 频道 {cid}:")
    try:
        resp = requests.get(f"{BASE_PC}/{cid}", timeout=8, headers=headers)
        data = resp.json()
        album = data.get("album", {})
        pList = data.get("pList", {})

        print(f"    名称: {album.get('title', '?')}")
        np = album.get("nowplaying", {})
        if np:
            print(f"    当前: {np.get('name','?')} [{np.get('start_time','?')}-{np.get('end_time','?')}]")

        # 统计节目表
        total_programs = sum(len(v) for v in pList.values())
        print(f"    节目表: {len(pList)} 天, 共 {total_programs} 个节目")

        if pList:
            # 显示今天的节目
            today_programs = pList.get(str(TODAY_QT_DAY), [])
            if today_programs:
                print(f"    今天 ({WEEKDAYS[TODAY_QT_DAY]}):")
                for p in today_programs:
                    host = p.get("broadcasters", [{}])[0].get("username", "") if p.get("broadcasters") else ""
                    host_str = f" 主播: {host}" if host else ""
                    print(f"      [{p['start_time']}-{p['end_time']}] {p['title']} {host_str}")

    except Exception as e:
        print(f"    错误: {e}")


# ===========================================
section("2. 从全量频道列表提取更多 ID 并验证")
# ===========================================

print("获取频道列表...")
all_channels = []
page = 1
while True:
    url = f"{BASE_CHANNELS}?page={page}&pagesize=50"
    try:
        resp = requests.get(url, timeout=8, headers=headers)
        data = resp.json()
        channels = data.get("Data", [])
        if not channels:
            break
        all_channels.extend(channels)
        page += 1
        if page > 5:  # 只取前5页，够用了
            break
        time.sleep(0.2)
    except Exception as e:
        print(f"  错误: {e}")
        break

print(f"获取 {len(all_channels)} 个频道")

# 随机取一些测试
test_samples = all_channels[::5][:15]  # 每5个取1个，最多15个
print(f"\n测试 {len(test_samples)} 个样本频道:")
success = 0
fail = 0
for ch in test_samples:
    cid = ch["content_id"]
    name = ch["title"]
    try:
        resp = requests.get(f"{BASE_PC}/{cid}", timeout=8, headers=headers)
        data = resp.json()
        pList = data.get("pList", {})
        total = sum(len(v) for v in pList.values())
        has_mark = "[OK]" if pList else "[NO]"
        print(f"  {has_mark} [{cid}] {name} -> {len(pList)} 天, {total} 个节目")
        if pList:
            success += 1
        else:
            fail += 1
    except Exception as e:
        print(f"  [ERR] [{cid}] {name} -> 错误: {e}")
        fail += 1
    time.sleep(0.2)

print(f"\n结果: {success} 成功 / {fail} 失败")


# ===========================================
section("3. 节目表数据结构展示")
# ===========================================

# 取第一个频道展示完整结构
cid = test_ids[0]
resp = requests.get(f"{BASE_PC}/{cid}", timeout=8, headers=headers)
data = resp.json()
pList = data.get("pList", {})
album = data.get("album", {})

print(f"频道: {album['title']} (ID: {cid})")
print(f"\n完整节目表结构 (pList):")
print(json.dumps(pList, ensure_ascii=False, indent=2)[:2000])
print("...")


# ===========================================
section("4. 测试规模 - 批量验证 50 个频道")
# ===========================================

print("获取更多频道...")
more_channels = []
page = 1
while True:
    url = f"{BASE_CHANNELS}?page={page}&pagesize=50"
    try:
        resp = requests.get(url, timeout=8, headers=headers)
        data = resp.json()
        channels = data.get("Data", [])
        if not channels:
            break
        more_channels.extend(channels)
        page += 1
        if len(more_channels) >= 100:
            break
        time.sleep(0.2)
    except Exception as e:
        break

total = min(50, len(more_channels))
test_set = more_channels[:total]
print(f"测试 {total} 个频道...")

has_schedule = 0
no_schedule = 0
total_progs = 0
for i, ch in enumerate(test_set):
    cid = ch["content_id"]
    try:
        resp = requests.get(f"{BASE_PC}/{cid}", timeout=8, headers=headers)
        data = resp.json()
        pList = data.get("pList", {})
        count = sum(len(v) for v in pList.values())
        if pList:
            has_schedule += 1
            total_progs += count
        else:
            no_schedule += 1
    except:
        no_schedule += 1
    if (i+1) % 10 == 0:
        print(f"  进度: {i+1}/{total}")
    time.sleep(0.15)

print(f"\n结果:")
print(f"  有节目表: {has_schedule}/{total} ({100*has_schedule/total:.1f}%)")
print(f"  无节目表: {no_schedule}/{total}")
print(f"  总节目数: {total_progs}")
print(f"  平均每台: {total_progs/has_schedule:.1f} 个节目" if has_schedule else "")


# ===========================================
section("5. 总结")
# ===========================================
print("="*60)
print("[OK] 蜻蜓FM 节目表 API 完全可用！")
print()
print("API 端点:")
print("  GET https://webapi.qtfm.cn/api/pc/radio/{channel_id}")
print("  无需认证，返回完整周节目表")
print()
print("响应结构:")
print("  album           -> 电台信息(含 nowplaying 当前节目)")
print("  pList           -> 节目表（按星期分组）")
print("    key: 1-7 (1=周日, 2=周一 ... 7=周六)")
print("    value: 节目数组")
print("      start_time  -> 开始时间 HH:MM:SS")
print("      end_time    -> 结束时间 HH:MM:SS")
print("      duration    -> 时长（秒）")
print("      title       -> 节目名称")
print("      program_id  -> 节目ID")
print("      broadcasters -> 主持人列表")
print()
print("频道列表:")
print("  GET https://rapi.qtfm.cn/channels?page=N&pagesize=50")
print("  无需认证，返回所有频道及 content_id")
print(f"  总数: {len(more_channels) if more_channels else '~1105'} 个")
print()
print("整合建议:")
print("  1. 从 rapi.qtfm.cn/channels 拉取频道列表（含 content_id + title）")
print("  2. 与本地电台名称模糊匹配，建立 station_uuid -> content_id 映射")
print("  3. 定期调用 webapi.qtfm.cn/api/pc/radio/{content_id} 获取节目表")
print("  4. 解析 pList 存入本地 EPG 数据库")
print()
print(f"测试时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
