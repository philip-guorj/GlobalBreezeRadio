# -*- coding: utf-8 -*-
"""在服务器实测 /api/v2/usage/* 三个端点: 直连 8100 vs 经 nginx(breezeradio.com.cn)"""
import os
import json
import paramiko

SERVER = "43.159.51.5"
USER = "ubuntu"
KEY = os.path.expanduser("~/.ssh/tencent-vpn")

ssh = paramiko.SSHClient()
ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
ssh.connect(SERVER, port=22, username=USER, pkey=paramiko.RSAKey.from_private_key_file(KEY), timeout=15)

payloads = {
    "page-view": {"user_id": "", "device_id": "diag-test-curl", "page_url": "/diag-curl-test",
                  "page_title": "diag", "duration_seconds": 1, "browser": "curl", "ua": "curl"},
    "event": {"user_id": "", "device_id": "diag-test-curl", "feature": "diag_curl",
              "target_id": "x", "meta": '{"n":1}', "browser": "curl", "ua": "curl"},
    "heartbeat": {"user_id": "", "device_id": "diag-test-curl", "page_url": "/diag", "browser": "curl", "ua": "curl"},
}

bash = r'''
set -e
for ep in page-view event heartbeat; do
  body=$(python3 -c "import sys,json;d=json.load(open('/tmp/pl_$ep.json'));print(json.dumps(d))")
  echo "=== $ep direct(127.0.0.1:8100) ==="
  curl -s -o /dev/null -w "http_code=%{http_code}\n" -X POST -H "Content-Type: application/json" -d "$body" http://127.0.0.1:8100/api/v2/usage/$ep || echo curl-fail
  echo "=== $ep via nginx(breezeradio.com.cn) ==="
  curl -s -w "\nhttp_code=%{http_code}\n" -X POST -H "Content-Type: application/json" -d "$body" https://breezeradio.com.cn/api/v2/usage/$ep | head -c 400
  echo
done
echo "=== nginx location /api/ match rules ==="
grep -rn "location\|proxy_pass" /etc/nginx/sites-enabled/ 2>/dev/null | grep -i api || echo "no sites-enabled api rules"
grep -rn -A2 "location /api" /etc/nginx/conf.d/ /etc/nginx/sites-available/ 2>/dev/null | head -40 || echo none
'''

# 写 payload 文件
sftp = ssh.open_sftp()
for ep, p in payloads.items():
    with sftp.open(f"/tmp/pl_{ep}.json", "w") as f:
        f.write(json.dumps(p))

_, out, err = ssh.exec_command(bash, timeout=60)
print(out.read().decode("utf-8", errors="replace"))
print(err.read().decode("utf-8", errors="replace"))
ssh.close()
