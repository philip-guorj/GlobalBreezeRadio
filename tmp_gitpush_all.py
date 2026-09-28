import subprocess, os
from datetime import date
ROOT = "d:/Working/Claw/radio-pwa"
TOKEN = "REVOKED_GHP"
PROXY = "http://127.0.0.1:1080"
REMOTE = f"https://philip-guorj:{TOKEN}@github.com/philip-guorj/breezeradio.git"

def run(cmd, extra=""):
    full = (cmd + " " + extra).strip()
    print("\n$ " + full)
    r = subprocess.run(full, shell=True, cwd=ROOT,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       encoding="utf-8", errors="replace")
    out = (r.stdout or "") + (r.stderr or "")
    print(out[:4000])
    return out

# 读取版本号（沿用仓库惯例）
version = "unknown"
props = os.path.join(ROOT, "android", "version.properties")
if os.path.exists(props):
    with open(props, encoding="utf-8", errors="replace") as f:
        for line in f:
            if "=" in line:
                k, v = line.split("=", 1)
                if k.strip() == "versionName":
                    version = v.strip()
                    break
today = date.today().isoformat()
msg = f"v{version} ({today}) - 淡底纹跟随主题 --primary-rgb + upsert_batch 计数修正(xmax) + 同步全部待提交改动"
print("MSG:", msg)

run("git add -A")
out = run(f'git commit -m "{msg}"')
if "nothing to commit" in out or "nothing added" in out:
    print("[INFO] 无新改动需提交")
run(f"git -c http.sslVerify=false -c http.proxy={PROXY} -c https.proxy={PROXY} push {REMOTE} master")
print("GIT_ALL_DONE")
