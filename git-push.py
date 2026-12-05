#!/usr/bin/env python3
"""
一键推送到 GitHub：git add → commit（版本号+日期）→ push
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent
PROXY = "http://127.0.0.1:1080"
# 最新有效 GitHub PAT（Classic，含 repo 权限）
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")


def run(cmd, capture=False):
    r = subprocess.run(cmd, shell=True, cwd=str(ROOT), capture_output=capture, text=True)
    if r.returncode != 0 and not capture:
        print(f"[ERROR] {cmd}\n{r.stderr}")
        sys.exit(1)
    return r


def get_version():
    props = ROOT / "android" / "version.properties"
    if not props.exists():
        return "unknown"
    for line in props.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            if k.strip() == "versionName":
                return v.strip()
    return "unknown"


def main():
    print("=" * 50)
    print("  一键推送 GitHub")
    print("=" * 50)

    # 1. git add
    print("\n[1/4] git add -A ...")
    run("git add -A")

    # 2. git commit
    version = get_version()
    from datetime import date
    today = date.today().isoformat()
    msg = f"v{version} ({today})"
    print(f"\n[2/4] git commit -m \"{msg}\" ...")
    r = run(f'git commit -m "{msg}"', capture=True)
    out = r.stdout.strip() + r.stderr.strip()
    if "nothing to commit" in out or "nothing added" in out:
        print("  [OK] 没有新的更改需要提交")
    else:
        print(f"  [OK] {out.split(chr(10))[-1]}")

    # 3. 配置代理
    print("\n[3/4] 检查 Git 代理 ...")
    r = run("git config --global http.proxy", capture=True)
    if not r.stdout.strip():
        print("  [INFO] 设置代理 ...")
        run(f'git config --global http.proxy {PROXY}')
        run(f'git config --global https.proxy {PROXY}')
    else:
        print(f"  [OK] 代理已配置: {r.stdout.strip()}")

    # 4. git push（使用 token 直接指定 remote URL）
    print("\n[4/4] git push origin master ...")
    remote_url = f"https://philip-guorj:{GITHUB_TOKEN}@github.com/philip-guorj/breezeradio.git"
    r = run(f'git -c http.sslVerify=false push {remote_url} master')
    print(f"\n{'=' * 50}")
    print("[OK] 推送完成！")
    print(f"{'=' * 50}")


if __name__ == "__main__":
    main()
