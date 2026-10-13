#!/usr/bin/env python3
"""深入调查 The Breez 搜索问题"""
import sys, os, getpass, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

with open('C:/Users/phili/AppData/Local/Temp/breez_result.txt', 'w', encoding='utf-8') as f:
    # 检查这两个电台的完整信息
    sql = """SELECT id, station_uuid, name, country, countrycode, language, languagecodes, 
             tags, tags_enriched, codec, bitrate, homepage, url, url_resolved,
             lastcheckok, delay_ms, clickcount
             FROM stations 
             WHERE id IN (37280, 33966);"""
    
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql)
        local_sql = tmp.name
    
    from scripts.ssh_client import get_ssh_client
    import paramiko
    sftp = client.open_sftp()
    sftp.put(local_sql, '/tmp/query.sql')
    
    f.write("=" * 60 + "\n")
    f.write("完整信息\n")
    f.write("=" * 60 + "\n")
    out, err = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query.sql")
    f.write(f"out: {out}\n")
    f.write(f"err: {err}\n")
    
    # 测试 API 搜索
    f.write("\n" + "=" * 60 + "\n")
    f.write("测试 API 搜索 'The Breez'\n")
    f.write("=" * 60 + "\n")
    out2, err2 = run(client, "curl -s 'https://breezeradio.com.cn/api/v1/stations?keyword=The+Breez&limit=10&offset=0&sort=clickcount&order=desc' | head -c 2000")
    f.write(f"out: {out2}\n")
    f.write(f"err: {err2}\n")
    
    # 测试 API 搜索 'Breez'
    f.write("\n" + "=" * 60 + "\n")
    f.write("测试 API 搜索 'Breez'\n")
    f.write("=" * 60 + "\n")
    out3, err3 = run(client, "curl -s 'https://breezeradio.com.cn/api/v1/stations?keyword=Breez&limit=10&offset=0&sort=clickcount&order=desc' | head -c 2000")
    f.write(f"out: {out3}\n")
    f.write(f"err: {err3}\n")
    
    sftp.close()

client.close()
print("done")
