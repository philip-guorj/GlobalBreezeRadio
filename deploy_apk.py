import paramiko, os, sys, json, tempfile
sys.path.insert(0, 'D:\\Working\\Claw\\radio-pwa')
from dotenv import load_dotenv
load_dotenv()
ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(os.getenv('BR_SSH_SERVER'), username=os.getenv('BR_SSH_USER'), password=os.getenv('BR_SSH_PASSWORD'), timeout=30)
sftp = ssh.open_sftp()
# APK
apk_local = r'D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release\寰宇听风-4.4.6.apk'
sftp.put(apk_local, '/var/www/breezeradio/breezeradio.apk')
apk_size = os.path.getsize(apk_local)
print(f"✅ APK v4.4.6 ({apk_size} bytes)")
# AAB
sftp.put(r'D:\Working\Claw\radio-pwa\android\app\build\outputs\bundle\release\寰宇听风-release.aab', '/var/www/breezeradio/downloads/breezeradio.aab')
print("✅ AAB")
# app-version.json
v = {"versionCode":431,"versionName":"4.4.6","apkUrl":"/breezeradio.apk?v=431","apkSize":apk_size}
tmp = os.path.join(tempfile.gettempdir(),"br-v.json")
with open(tmp,"w",encoding="utf-8") as f: json.dump(v,f,ensure_ascii=False,separators=(",",":"))
sftp.put(tmp,"/var/www/breezeradio/app-version.json")
print("✅ app-version v4.4.4")
sftp.close()
ssh.close()
