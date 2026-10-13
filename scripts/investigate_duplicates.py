#!/usr/bin/env python3
"""调查重复电台和收藏问题"""
import sys, os, getpass, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

os.environ["BR_SSH_SERVER"] = "43.159.51.5"
if not os.getenv("BR_SSH_PASSWORD"):
    os.environ["BR_SSH_PASSWORD"] = getpass.getpass("Enter SSH password: ")

client = get_ssh_client()

with open('C:/Users/phili/AppData/Local/Temp/breez_result.txt', 'w', encoding='utf-8') as f:
    # 1. 检查所有重复的电台（同名）
    sql1 = """
    SELECT name, count(*) as cnt, string_agg(id::text, ',') as ids
    FROM stations 
    WHERE name ILIKE '%Breez%'
    GROUP BY name
    HAVING count(*) > 1
    ORDER BY cnt DESC;
    """
    
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql1)
        local_sql = tmp.name
    
    from scripts.ssh_client import get_ssh_client
    sftp = client.open_sftp()
    sftp.put(local_sql, '/tmp/query.sql')
    
    f.write("=" * 60 + "\n")
    f.write("1. 同名重复电台（Breez 相关）\n")
    f.write("=" * 60 + "\n")
    out, err = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query.sql")
    f.write(f"out: {out}\n")
    f.write(f"err: {err}\n")
    
    # 2. 检查所有 homepage 为空的电台数量
    f.write("\n" + "=" * 60 + "\n")
    f.write("2. homepage 为空的电台总数\n")
    f.write("=" * 60 + "\n")
    sql2 = "SELECT count(*) FROM stations WHERE homepage IS NULL OR homepage = '';"
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql2)
        local_sql2 = tmp.name
    sftp.put(local_sql2, '/tmp/query2.sql')
    out2, err2 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query2.sql")
    f.write(f"out: {out2}\n")
    f.write(f"err: {err2}\n")
    
    # 3. 检查 country 和 language 都为空的电台数量
    f.write("\n" + "=" * 60 + "\n")
    f.write("3. country 和 language 都为空的电台\n")
    f.write("=" * 60 + "\n")
    sql3 = "SELECT count(*) FROM stations WHERE (country IS NULL OR country = '') AND (language IS NULL OR language = '');"
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql3)
        local_sql3 = tmp.name
    sftp.put(local_sql3, '/tmp/query3.sql')
    out3, err3 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query3.sql")
    f.write(f"out: {out3}\n")
    f.write(f"err: {err3}\n")
    
    # 4. 检查所有 clickcount=0 的电台数量
    f.write("\n" + "=" * 60 + "\n")
    f.write("4. clickcount=0 的电台总数\n")
    f.write("=" * 60 + "\n")
    sql4 = "SELECT count(*) FROM stations WHERE clickcount = 0;"
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql4)
        local_sql4 = tmp.name
    sftp.put(local_sql4, '/tmp/query4.sql')
    out4, err4 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query4.sql")
    f.write(f"out: {out4}\n")
    f.write(f"err: {err4}\n")
    
    # 5. 检查所有同名重复电台的总数
    f.write("\n" + "=" * 60 + "\n")
    f.write("5. 所有同名重复电台统计\n")
    f.write("=" * 60 + "\n")
    sql5 = """
    SELECT count(DISTINCT name) as duplicate_count
    FROM (
        SELECT name FROM stations GROUP BY name HAVING count(*) > 1
    ) t;
    """
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql5)
        local_sql5 = tmp.name
    sftp.put(local_sql5, '/tmp/query5.sql')
    out5, err5 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query5.sql")
    f.write(f"out: {out5}\n")
    f.write(f"err: {err5}\n")
    
    # 6. 检查 user_favorites 表中是否有这两个电台的收藏
    f.write("\n" + "=" * 60 + "\n")
    f.write("6. 检查收藏表中是否有这两个电台\n")
    f.write("=" * 60 + "\n")
    sql6 = """
    SELECT uf.*, s.name 
    FROM user_favorites uf
    JOIN stations s ON s.id = uf.station_id
    WHERE s.id IN (33966, 37280);
    """
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql6)
        local_sql6 = tmp.name
    sftp.put(local_sql6, '/tmp/query6.sql')
    out6, err6 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query6.sql")
    f.write(f"out: {out6}\n")
    f.write(f"err: {err6}\n")
    
    # 7. 查看这两个电台的 url 是否被其他地方引用
    f.write("\n" + "=" * 60 + "\n")
    f.write("7. 检查 URL 是否有其他电台共用\n")
    f.write("=" * 60 + "\n")
    sql7 = """
    SELECT url, count(*) as cnt, string_agg(id::text, ',') as ids
    FROM stations 
    WHERE url IN (
        'http://radio.streemlion.com:3220/stream',
        'http://radio.streemlion.com:1400/stream'
    )
    GROUP BY url;
    """
    with tempfile.NamedTemporaryFile(mode='w', suffix='.sql', delete=False, encoding='utf-8') as tmp:
        tmp.write(sql7)
        local_sql7 = tmp.name
    sftp.put(local_sql7, '/tmp/query7.sql')
    out7, err7 = run(client, "sudo -u postgres psql -d radiobreeze -f /tmp/query7.sql")
    f.write(f"out: {out7}\n")
    f.write(f"err: {err7}\n")
    
    sftp.close()

client.close()
print("done")
