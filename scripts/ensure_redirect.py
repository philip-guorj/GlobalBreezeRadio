#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""确保旧域 301 跳转配置就位（独立文件 + symlink），并重载 nginx、验证跳转。

幂等：多次运行结果一致。无论 breezeradio 主配置如何被覆盖，本脚本都会把
globalbreezeradio.com 的跳转重新挂上，杜绝「静默丢失」。

用法：python scripts/ensure_redirect.py
"""
import os
import sys
import time

import paramiko

# 修复 Windows GBK 控制台无法编码 emoji/中文的问题
if sys.stdout.encoding and sys.stdout.encoding.upper() in ("GBK", "GB2312", "CP936"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONF_LOCAL = os.path.join(REPO, "deploy", "nginx", "globalbreezeradio-redirect.conf")

HOST = "43.159.51.5"
USER = "ubuntu"
KEY = r"C:\Users\phili\.ssh\tencent-vpn"

AVAIL = "/etc/nginx/sites-available/globalbreezeradio-redirect"
ENAB = "/etc/nginx/sites-enabled/globalbreezeradio-redirect"


def main():
    if not os.path.exists(CONF_LOCAL):
        raise SystemExit("找不到配置: " + CONF_LOCAL)
    with open(CONF_LOCAL, "r", encoding="utf-8") as f:
        content = f.read()

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    for i in range(1, 9):
        try:
            client.connect(HOST, username=USER, key_filename=KEY,
                           timeout=30, banner_timeout=30, auth_timeout=30,
                           allow_agent=False, look_for_keys=False)
            break
        except Exception as e:
            print("retry %d: %s" % (i, e))
            time.sleep(2)
    else:
        raise SystemExit("connect fail")

    sftp = client.open_sftp()
    sftp.put(CONF_LOCAL, "/tmp/globalbreezeradio-redirect")
    sftp.close()

    def run(cmd):
        stdin, stdout, stderr = client.exec_command(cmd, timeout=120)
        out = stdout.read().decode("utf-8", "replace").strip()
        err = stderr.read().decode("utf-8", "replace").strip()
        return out, err

    print("📤 写入 sites-available ...")
    run("sudo cp /tmp/globalbreezeradio-redirect %s" % AVAIL)
    print("🔗 创建 symlink ...")
    run("sudo ln -sf %s %s" % (AVAIL, ENAB))

    out, err = run("sudo nginx -t 2>&1")
    print("🔍 nginx -t:\n" + (out + "\n" + err).strip())
    if "successful" in (out + err):
        run("sudo systemctl reload nginx")
        print("♻️  nginx 已重载")
    else:
        print("❌ nginx -t 失败，未重载，请检查配置")
        client.close()
        sys.exit(1)

    # 验证跳转（经 Cloudflare，贴近真实用户链路）
    for domain in ("http://globalbreezeradio.com/", "https://globalbreezeradio.com/"):
        stdin, stdout, stderr = client.exec_command(
            "curl -s -o /dev/null -w '%%{http_code} %%{redirect_url}' --max-time 8 %s" % domain)
        res = (stdout.read() + stderr.read()).decode().strip()
        print("   %s -> %s" % (domain, res))

    client.close()
    print("✅ 旧域跳转已确保")


if __name__ == "__main__":
    main()
