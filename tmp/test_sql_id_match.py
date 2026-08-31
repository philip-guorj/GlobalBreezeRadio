"""在服务器上用 psycopg2 直接验证核心 SQL：数字 id 能匹配到电台"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

client = get_ssh_client()

# 服务器上跑一段 python 验证：1) 数字 id 匹配 2) similar 查询主 SQL 正常
py_code = r'''
import sys
sys.path.insert(0, "/home/ubuntu")
import psycopg2
from psycopg2.extras import RealDictCursor
from db_config import get_conn

conn = get_conn()
cur = conn.cursor(cursor_factory=RealDictCursor)

# 1) 取一个 tags 丰富、有较多相似台的电台
cur.execute("""
    SELECT s.id, s.station_uuid, s.name, s.language, s.tags
    FROM stations s
    WHERE s.is_active=true AND s.tags IS NOT NULL AND s.tags != ''
    AND EXISTS (
        SELECT 1 FROM stations s2
        WHERE s2.is_active=true AND s2.id <> s.id
        AND string_to_array(COALESCE(NULLIF(s2.tags_enriched,''), s2.tags), ',') && string_to_array(COALESCE(NULLIF(s.tags_enriched,''), s.tags), ',')
    )
    ORDER BY s.clickcount DESC LIMIT 1
""")
me = cur.fetchone()
print("真实电台:", me["name"], "| id:", me["id"], "| station_uuid:", me["station_uuid"])

# 2) 用数字 id 通过新 SQL 匹配
cur.execute("SELECT station_uuid, name FROM stations WHERE (station_uuid::text=%s OR id::text=%s) AND is_active=true", (str(me["id"]), str(me["id"])))
found = cur.fetchone()
print("数字id匹配:", found["name"] if found else "FAIL", "| 真实uuid:", found["station_uuid"] if found else "N/A")

# 3) 模拟前端传数字 id 走完整 similar 查询（标签匹配部分）
if found:
    my_tags = [t.strip().lower() for t in (me["tags"] or "").split(",") if t.strip()]
    tag_hits = """
    COALESCE((SELECT count(*) FROM unnest(
        string_to_array(COALESCE(NULLIF(s.tags_enriched,''), s.tags), ',')
    ) AS t(tag) WHERE lower(btrim(t.tag)) = ANY(%s)), 0)"""
    q = f"""
        SELECT s.id, s.station_uuid, s.name, {tag_hits} AS sim_score
        FROM stations s
        WHERE s.is_active = true AND s.station_uuid <> %s
          AND ({tag_hits} > 0)
        ORDER BY sim_score DESC, s.clickcount DESC LIMIT 5
    """
    cur.execute(q, (my_tags, found["station_uuid"], my_tags))
    rows = cur.fetchall()
    print("数字id传入 similar 查询结果:", len(rows), "个")
    for r in rows[:5]:
        print("   -", r["name"], "| score:", r["sim_score"])

conn.close()
print("DONE")
'''
# 通过 stdin 方式传给远端 python（避免引号问题）
stdin, stdout, stderr = client.exec_command("python3 -")
stdin.write(py_code)
stdin.flush()
stdin.channel.shutdown_write()
out = stdout.read().decode()
err = stderr.read().decode()
print(out)
if err.strip():
    print("STDERR:", err[-2000:])
client.close()
