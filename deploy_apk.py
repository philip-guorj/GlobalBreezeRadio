import paramiko, os, sys, json, tempfile
sys.path.insert(0, 'D:\\Working\\Claw\\radio-pwa')
from dotenv import load_dotenv
load_dotenv()

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'), key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=os.getenv('BR_SSH_PASSWORD'), timeout=30)
sftp = ssh.open_sftp()

# APK - 动态匹配最新版本
apk_dir = r'D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release'
apk_files = [f for f in os.listdir(apk_dir) if f.endswith('.apk')]
if not apk_files:
    print("ERROR No APK found in release directory")
    sys.exit(1)
apk_local = os.path.join(apk_dir, apk_files[0])
sftp.put(apk_local, '/var/www/breezeradio/breezeradio.apk')
apk_size = os.path.getsize(apk_local)
print(f"OK APK {apk_files[0]} ({apk_size} bytes)")

# AAB
try:
    sftp.put(r'D:\Working\Claw\radio-pwa\android\app\build\outputs\bundle\release\寰宇听风-release.aab', '/var/www/breezeradio/downloads/breezeradio.aab')
    print(f"OK AAB")
except Exception as e:
    print(f"WARN AAB upload failed: {e}")

# app-version.json - 从本地文件读取最新配置
version_file = r'D:\Working\Claw\radio-pwa\www\app-version.json'
with open(version_file, 'r', encoding='utf-8') as f:
    v = json.load(f)
    v['apkSize'] = apk_size # 确保大小是最新的

tmp = os.path.join(tempfile.gettempdir(),"br-v.json")
with open(tmp,"w",encoding="utf-8") as f: 
    json.dump(v,f,ensure_ascii=False,separators=(",",":"))
sftp.put(tmp,"/var/www/breezeradio/app-version.json")
print(f"OK app-version {v['versionName']} (v{v['versionCode']})")

sftp.close()
ssh.close()
