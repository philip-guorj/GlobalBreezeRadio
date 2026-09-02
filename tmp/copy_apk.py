import shutil
import os

src = r"D:\Working\Claw\radio-pwa\android\app\build\outputs\apk\release"
dst = r"D:\Working\Claw\radio-pwa\releases"

# Find the APK
for f in os.listdir(src):
    if f.endswith(".apk"):
        src_path = os.path.join(src, f)
        dst_path = os.path.join(dst, f)
        print(f"Copying: {f}")
        shutil.copy2(src_path, dst_path)
        print(f"Copied to: {dst_path}")
        print(f"Size: {os.path.getsize(dst_path)} bytes")
        break
