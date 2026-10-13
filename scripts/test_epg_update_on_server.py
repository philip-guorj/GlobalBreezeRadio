#!/usr/bin/env python3
"""测试修复后的 EPG AzuraCast 更新"""
import sys, os, json, asyncio

sys.path.insert(0, "/home/ubuntu")
from epg_fetcher import fetch_azuracast_schedules, _load_azuracast_cache, _upsert_schedule

cache = _load_azuracast_cache()
items = list(cache.items())[:50]  # 测试前 50 个
print(f"缓存共 {len(cache)} 个，本次测试前 {len(items)} 个\n")


async def test():
    total = 0
    ok = 0
    for hp, info in items:
        wu = info.get("web_url", f"https://{hp}")
        scheds = await fetch_azuracast_schedules(hp, wu)
        status = f"[OK]" if scheds else "[-]"
        print(f"  {status} {hp:35s} | {len(scheds):2d} schedules")
        total += len(scheds)
        if scheds:
            ok += 1
            # 写入数据库
            for s in scheds:
                # 暂时只打印，不写入（等全量通过再写）
                pass

    print(f"\n结果: {ok}/{len(items)} 个实例有节目表, 共 {total} 个电台节目")
    return ok, total

ok, total = asyncio.run(test())
print(f"\n测试完成")
