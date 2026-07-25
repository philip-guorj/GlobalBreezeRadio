import sys, os, json, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REMOTE = "/var/www/breezeradio"
API_HOME = "/home/ubuntu"

c = get_ssh_client()
sftp = c.open_sftp()

files = [
    ('www/index.html', f'{REMOTE}/index.html'),
    ('www/breezeradio.css', f'{REMOTE}/breezeradio.css'),
    ('www/styles.css', f'{REMOTE}/styles.css'),
    ('www/station-manager.js', f'{REMOTE}/station-manager.js'),
    ('www/station-renderer.js', f'{REMOTE}/station-renderer.js'),
    ('www/station-favorites.js', f'{REMOTE}/station-favorites.js'),
    ('www/user-auth.js', f'{REMOTE}/user-auth.js'),
    ('www/i18n-manager.js', f'{REMOTE}/i18n-manager.js'),
    ('www/playlists_data.js', f'{REMOTE}/playlists_data.js'),
    ('www/station-data.js', f'{REMOTE}/station-data.js'),
    ('server/api_server.py', f'{API_HOME}/api_server.py'),
    ('server/generate_playlists.py', f'{REMOTE}/server/generate_playlists.py'),
    ('server/generate_playlists_data.py', f'{REMOTE}/server/generate_playlists_data.py'),
]
for local, remote in files:
    if os.path.exists(local):
        sftp.put(local, remote)

print("✅ Static files deployed")

# APK
apk_dir = os.path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release')
apks = [f for f in os.listdir(apk_dir) if f.endswith('.apk')]
apks.sort(key=lambda f: os.path.getmtime(os.path.join(apk_dir, f)), reverse=True)
local_apk = os.path.join(apk_dir, apks[0]); local_size = os.path.getsize(local_apk)
sftp.remove(f"{REMOTE}/breezeradio.apk")
sftp.put(local_apk, f"{REMOTE}/breezeradio.apk")

# app-version.json
with open(os.path.join(ROOT, 'android', 'version.properties')) as f:
    for line in f:
        if line.startswith('versionCode='): vc = int(line.split('=', 1)[1].strip())
        elif line.startswith('versionName='): vn = line.split('=', 1)[1].strip()
v = {"versionCode": vc, "versionName": vn, "apkUrl": f"/breezeradio.apk?v={vc}", "apkSize": local_size}
with tempfile.NamedTemporaryFile(mode='w', suffix='.json', delete=False) as f:
    json.dump(v, f, ensure_ascii=False, separators=(',', ':'))
    tf = f.name
sftp.put(tf, f"{REMOTE}/app-version.json")
os.unlink(tf)

# Verify sizes
s,o,e = c.exec_command("ls -la /var/www/breezeradio/breezeradio.apk | awk '{print $5}'")
remote_size = int(o.read().decode(errors='replace').strip())
size_ok = "✅" if local_size == remote_size else "❌"
print(f"APK {apks[0]}: local={local_size}, remote={remote_size} {size_ok}")
print(f"Version: {vn} (code={vc})")

sftp.close()
c.close()
