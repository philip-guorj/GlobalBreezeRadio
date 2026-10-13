"""通过 subprocess 调用 SSH 执行数据库检查"""
import subprocess

script = r"""
import sys
sys.path.insert(0, '/home/ubuntu')
from db_config import DB_CONFIG
import psycopg2

conn = psycopg2.connect(**DB_CONFIG)
cur = conn.cursor()

print('=== 1. user_history 表结构 ===')
cur.execute("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name='user_history' ORDER BY ordinal_position")
for r in cur.fetchall():
    print(f'  {r[0]:20s} {r[1]:20s} nullable={r[2]}')

print()
print('=== 2. user_history 总记录数 ===')
cur.execute('SELECT count(*) FROM user_history')
print(f'  总数: {cur.fetchone()[0]}')

print()
print('=== 3. 有历史记录的用户数 ===')
cur.execute('SELECT count(DISTINCT user_id) FROM user_history')
print(f'  有记录的用户数: {cur.fetchone()[0]}')

print()
print('=== 4. 最新10条历史记录 ===')
cur.execute('SELECT id, user_id, station_id, duration, source, played_at, session_id, device_id FROM user_history ORDER BY played_at DESC LIMIT 10')
for r in cur.fetchall():
    print(f'  id={r[0]} user={r[1]} station={r[2]} dur={r[3]} src={r[4]} at={r[5]} sid={r[6]} dev={r[7]}')

print()
print('=== 5. users 表总用户数 ===')
cur.execute('SELECT count(*) FROM users')
print(f'  用户数: {cur.fetchone()[0]}')

print()
print('=== 6. 最新注册的5个用户 ===')
cur.execute('SELECT id, name, email, created_at FROM users ORDER BY id DESC LIMIT 5')
for r in cur.fetchall():
    print(f'  id={r[0]} name={r[1]} email={r[2]} created={r[3]}')

print()
print('=== 7. 最后10个用了 token 的用户(token过期检查) ===')
cur.execute("SELECT id, name, email, token_exp, NOW() as now FROM users WHERE token IS NOT NULL ORDER BY id DESC LIMIT 10")
for r in cur.fetchall():
    exp = r[3]
    now = r[4]
    status = '已过期' if exp and exp < now else ('有效' if exp else '无过期时间')
    print(f'  id={r[0]} name={r[1]} email={r[2]} token_exp={exp} now={now} status={status}')

conn.close()
"""

cmd = [
    'ssh', 'ubuntu@breezeradio.com.cn',
    'python3', '-c', script
]

result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
print(result.stdout)
if result.stderr:
    print('STDERR:', result.stderr[:2000])
