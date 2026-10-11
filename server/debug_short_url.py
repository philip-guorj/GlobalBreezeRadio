#!/usr/bin/env python3
"""
诊断短链接 dgQRWc 指向的电台
"""
import sqlite3
import sys

DB_PATH = 'short_urls.db'

def main():
    short_code = 'dgQRWc'
    
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    # 查找短码对应的原始 URL
    cursor.execute("SELECT url, clicks, created_at FROM short_urls WHERE short_code = ?", (short_code,))
    row = cursor.fetchone()
    
    if not row:
        print(f"❌ 短码 {short_code} 不存在于数据库中")
        print("\n所有短码:")
        cursor.execute("SELECT short_code, url, clicks FROM short_urls LIMIT 20")
        for code, url, clicks in cursor.fetchall():
            print(f"  {code} → {url} (点击 {clicks})")
        conn.close()
        return
    
    url, clicks, created_at = row
    print(f"✅ 找到短链接:")
    print(f"  短码: {short_code}")
    print(f"  原始 URL: {url}")
    print(f"  点击次数: {clicks}")
    print(f"  创建时间: {created_at}")
    
    # 提取 UUID
    if '/live/' in url:
        uuid_part = url.split('/live/')[-1].split('?')[0]
        print(f"\n📡 电台 UUID: {uuid_part}")
        
        # 尝试查询 PostgreSQL
        try:
            import psycopg2
            from db_config import get_db_config
            pg_conn = psycopg2.connect(**get_db_config())
            with pg_conn.cursor() as cur:
                cur.execute("SELECT station_uuid, name, url, url_resolved FROM stations WHERE station_uuid = %s", (uuid_part,))
                station = cur.fetchone()
                if station:
                    print(f"\n✅ 电台存在于数据库:")
                    print(f"  名称: {station[1]}")
                    print(f"  流地址: {station[2]}")
                    print(f"  解析地址: {station[3] or '无'}")
                else:
                    print(f"\n❌ 电台不在数据库中（可能已被删除）")
            pg_conn.close()
        except ImportError:
            print(f"\n⚠️  无法连接 PostgreSQL，请手动检查")
        except Exception as e:
            print(f"\n⚠️  数据库查询错误: {e}")
    
    conn.close()

if __name__ == '__main__':
    main()
