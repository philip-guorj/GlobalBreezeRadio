#!/usr/bin/env python3
"""生成最新的全球热播和本地热播排行榜，并下载新文件"""
import sys
sys.stdout.reconfigure(encoding='utf-8')
import paramiko

SSH_HOST = '43.159.51.5'
SSH_PORT = 22
SSH_USER = 'ubuntu'
SSH_PASSWORD = 'gRj!0@0711'

def main():
    print('[INFO] 连接服务器...')
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(SSH_HOST, SSH_PORT, SSH_USER, SSH_PASSWORD, timeout=10)
    
    # 创建 Python 脚本
    script = '''
import psycopg2
import json
from datetime import datetime

conn = psycopg2.connect(host='127.0.0.1', port=5432, dbname='radiobreeze', user='br_admin', password='Br@dio2026!')
cur = conn.cursor()

print('[INFO] 查询过去 7 天收听数据...')
cur.execute("""
    SELECT s.id, s.name, s.url, s.url_resolved, s.favicon,
           s.country, s.countrycode, s.state,
           s.language, s.languagecodes,
           s.tags, s.codec, s.bitrate,
           s.delay_ms, s.lastcheckok, s.lastchecktime,
           s.clickcount,
           COALESCE(SUM(d.duration), 0) AS total_duration,
           COUNT(*) AS play_count
    FROM (
        SELECT station_id, duration FROM listening_anon_log
        WHERE played_at > NOW() - INTERVAL '7 days'
        UNION ALL
        SELECT station_id, duration FROM user_history
        WHERE played_at > NOW() - INTERVAL '7 days'
    ) d
    JOIN stations s ON d.station_id = s.id
    WHERE s.is_active = true
    GROUP BY s.id, s.name, s.url, s.url_resolved, s.favicon,
             s.country, s.countrycode, s.state,
             s.language, s.languagecodes,
             s.tags, s.codec, s.bitrate,
             s.delay_ms, s.lastcheckok, s.lastchecktime,
             s.clickcount
    ORDER BY total_duration DESC
    LIMIT 50;
""")
rows = cur.fetchall()

def serialize(obj):
    if isinstance(obj, datetime):
        return obj.isoformat().replace('T', ' ')[:19]
    if isinstance(obj, bytes):
        return obj.decode('utf-8', errors='replace')
    return obj

stations = []
for r in rows:
    d = {
        'id': str(r[0]),
        'name': r[1],
        'url': r[2],
        'url_resolved': r[3],
        'favicon': r[4],
        'country': r[5],
        'countrycode': r[6],
        'state': r[7],
        'language': r[8],
        'languagecodes': r[9],
        'tags': r[10],
        'codec': r[11],
        'bitrate': r[12],
        'delay_ms': r[13],
        'lastcheckok': r[14],
        'lastchecktime': serialize(r[15]),
        'clickcount': r[16],
        'total_duration': float(r[17]) if r[17] else 0,
        'play_count': int(r[18]) if r[18] else 0
    }
    stations.append(d)

print('\\n[INFO] 最新全球热播 TOP 10:')
print('{:<6} {:<12} {:<12} {}'.format('排名', '收听次数', '时长(分)', '电台名称'))
print('-' * 90)
for i, s in enumerate(stations[:10], 1):
    mins = round(s['total_duration'] / 60, 1)
    print('{:<6} {:<12} {:<12} {}'.format(i, s['play_count'], mins, s['name'][:50]))

# 检查 WNYC-FM
wnyc = [s for s in stations if 'WNYC' in s.get('name', '')]
if wnyc:
    print('\\n[INFO] WNYC-FM 排名:')
    for w in wnyc:
        print('  名称: {}'.format(w['name']))
        print('  播放次数: {}'.format(w['play_count']))
        print('  总时长: {} 秒 ({:.1f} 分钟)'.format(w['total_duration'], w['total_duration'] / 60))
else:
    print('\\n[WARN] WNYC-FM 未进入 TOP 50')

# 生成 JS 文件
js_header = """/**
 * stations_top.js - 全球播放时长 Top 50 电台（每日由后端自动生成）
 * 生成时间: {gen_time}
 * 字段：name, url, url_resolved, favicon, country, countrycode, language, tags,
 *        codec, bitrate, delay_ms, lastcheckok, lastchecktime, clickcount,
 *        total_duration（秒）, play_count
 */
var TOP_DURATION_STATIONS = {stations_data};
""".format(
    gen_time=datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    stations_data=json.dumps(stations, ensure_ascii=False, indent=2)
)

output_path = '/tmp/stations_top_new.js'
with open(output_path, 'w', encoding='utf-8') as f:
    f.write(js_header)

print('\\n[OK] 已生成 {}'.format(output_path))

cur.close()
conn.close()
'''

    # 上传脚本
    print('[INFO] 上传脚本到服务器...')
    sftp = ssh.open_sftp()
    sftp.putfo(__import__('io').BytesIO(script.encode('utf-8')), '/tmp/update_ranking.py')
    sftp.close()
    
    # 执行脚本
    print('[INFO] 执行脚本...')
    stdin, stdout, stderr = ssh.exec_command('python3 /tmp/update_ranking.py', timeout=60)
    output = stdout.read().decode('utf-8').strip()
    error = stderr.read().decode('utf-8').strip()
    
    if output:
        print(output)
    if error and 'Traceback' in error:
        print('[ERROR] {}'.format(error))
    
    # 下载新文件
    print('\n[INFO] 下载新 stations_top.js...')
    sftp = ssh.open_sftp()
    sftp.get('/tmp/stations_top_new.js', 'www/stations_top_new.js')
    sftp.close()
    
    # 清理
    ssh.exec_command('rm -f /tmp/update_ranking.py /tmp/stations_top_new.js')
    ssh.close()
    print('\n[OK] 完成')

if __name__ == '__main__':
    main()
