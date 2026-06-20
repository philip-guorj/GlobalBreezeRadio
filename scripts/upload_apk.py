import os
import sys
import subprocess

LOCAL_DIR = os.path.dirname(os.path.abspath(__file__))

def main():
    apk_dir = os.path.join(LOCAL_DIR, "..", "android", "app", "build", "outputs", "apk", "release")
    apk_files = [f for f in os.listdir(apk_dir) if f.endswith(".apk")]
    
    if not apk_files:
        print("未找到 APK 文件")
        return
    
    apk_file = sorted(apk_files, reverse=True)[0]
    local_path = os.path.join(apk_dir, apk_file)
    remote_path = f"ubuntu@43.159.51.5:/var/www/breezeradio/{apk_file}"
    
    print(f"上传 {apk_file} ...")
    result = subprocess.run(["scp", local_path, remote_path], capture_output=True, text=True)
    if result.returncode == 0:
        print(f"  ✅ 已上传到 {remote_path}")
        print(f"✅ APK 文件已同步到 https://breezeradio.com.cn/{apk_file}")
    else:
        print(f"  ❌ 上传失败: {result.stderr}")

if __name__ == "__main__":
    main()
