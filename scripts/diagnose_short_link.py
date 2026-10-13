#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
诊断短链接 dgQRWc
"""
import subprocess
import sys
import io

# Fix stdout encoding
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

# 直接通过 SSH 执行诊断
ssh_cmd = '''
python3 << 'PYEOF'
import sqlite3, os, sys

# 切换到服务器上的路径
os.chdir("/var/www/breezeradio/server")

# 1. 检查短链接数据库
print("=" * 60)
print("🔍 诊断短链接: breezeradio.com.cn/s/dgQRWc")
print("=" * 60)

conn = sqlite3.connect("short_urls.db")
cursor = conn.cursor()

# 查找短码
cursor.execute("SELECT url, clicks, created_at FROM short_urls WHERE short_code = ?", ("dgQRWc",))
row = cursor.fetchone()

if not row:
    print("❌ 短码 dgQRWc 不存在")
    print("\n最近的短链接:")
    cursor.execute("SELECT short_code, url, clicks FROM short_urls ORDER BY created_at DESC LIMIT 15")
    for code, url, clicks in cursor.fetchall():
        url_preview = url[:80] + "..." if len(url) > 80 else url
        print(f"  {code} → {url_preview} (点击 {clicks})")
    conn.close()
    sys.exit(0)

url, clicks, created_at = row
print(f"\n✅ 找到短链接:")
print(f"  短码: dgQRWc")
print(f"  原始 URL: {url}")
print(f"  点击次数: {clicks}")
print(f"  创建时间: {created_at}")

# 提取 UUID
if "/live/" in url:
    uuid_part = url.split("/live/")[-1].split("?")[0]
    print(f"\n📡 电台 UUID: {uuid_part}")
    
    # 2. 检查 PostgreSQL
    try:
        import psycopg2
        from db_config import get_db_config
        pg = psycopg2.connect(**get_db_config())
        cur = pg.cursor()
        cur.execute("SELECT station_uuid, name, country, url, url_resolved FROM stations WHERE station_uuid = %s", (uuid_part,))
        station = cur.fetchone()
        if station:
            print(f"\n✅ 电台存在于数据库:")
            print(f"  名称: {station[1]}")
            print(f"  国家: {station[2]}")
            print(f"  流地址: {station[3]}")
            resolved = station[4] or "无"
            print(f"  解析地址: {resolved[:100]}{'...' if len(resolved) > 100 else ''}")
            
            # 检查流地址类型
            if resolved:
                if resolved.endswith(".m3u8") or "hls" in resolved.lower():
                    print(f"\n  ⚠️  这是 HLS 流 (m3u8)")
                elif resolved.startswith("http"):
                    print(f"\n  ✅ 这是 HTTP 流")
                else:
                    print(f"\n  ⚠️  流地址格式: {resolved[:20]}")
        else:
            print(f"\n❌ 电台不在数据库中（UUID 无效或已被删除）")
            print(f"\n💡 解决方案:")
            print(f"   这个短链接指向的电台已从数据库中删除")
            print(f"   用户分享后，电台可能被管理员删除或自动清理")
        cur.close()
        pg.close()
    except Exception as e:
        print(f"\n⚠️  PostgreSQL 查询失败: {e}")

conn.close()
PYEOF
'''

print("正在连接到服务器...")
result = subprocess.run(
    ["ssh", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=no", 
     "ubuntu@43.159.51.5", ssh_cmd],
    capture_output=True,
    text=True,
    timeout=30
)

print(result.stdout)
if result.stderr:
    print("STDERR:", result.stderr)
if result.returncode != 0:
    print(f"\n❌ SSH 命令失败，返回码: {result.returncode}")
