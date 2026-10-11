#!/usr/bin/env python3
"""查询 The Breez 电台"""
import sys, os, getpass, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

with open('C:/Users/phili/AppData/Local/Temp/breez_result.txt', 'w', encoding='utf-8') as f:
    # 创建 SQL 文件
    sql_content = """
SELECT id, station_uuid, name, country, language, tags, 
       COALESCE(NULLIF(tags_enriched,''), tags) as search_tags, 
       codec, bitrate, homepage 
FROM stations 
WHERE name ILIKE '%Breez%';
"""
    
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql_content)
        sql_file = tmp.name
    
    f.write("=" * 60 + "\n")
    f.write("1. 查询 'The Breez'\n")
    f.write("=" * 60 + "\n")
    out, err = run(client, f"sudo -u postgres psql -d radiobreeze -f {sql_file}")
    f.write(f"out: {out}\n")
    f.write(f"err: {err}\n")
    
    # 搜索 Breez
    sql2 = """
SELECT id, name, COALESCE(NULLIF(tags_enriched,''), tags) as search_tags 
FROM stations 
WHERE (name ILIKE '%Breez%' OR COALESCE(NULLIF(tags_enriched,''), tags) ILIKE '%Breez%');
"""
    
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql2)
        sql_file2 = tmp.name
    
    f.write("\n" + "=" * 60 + "\n")
    f.write("2. 搜索 'Breez'\n")
    f.write("=" * 60 + "\n")
    out2, err2 = run(client, f"sudo -u postgres psql -d radiobreeze -f {sql_file2}")
    f.write(f"out: {out2}\n")
    f.write(f"err: {err2}\n")
    
    # 查看滚动字幕中的电台
    f.write("\n" + "=" * 60 + "\n")
    f.write("3. 查看滚动字幕中的电台 (name 包含 'Easy Listening')\n")
    f.write("=" * 60 + "\n")
    sql3 = "SELECT id, name, homepage FROM stations WHERE name ILIKE '%Easy Listening%';"
    
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql3)
        sql_file3 = tmp.name
    
    out3, err3 = run(client, f"sudo -u postgres psql -d radiobreeze -f {sql_file3}")
    f.write(f"out: {out3}\n")
    f.write(f"err: {err3}\n")

client.close()
print("done")
