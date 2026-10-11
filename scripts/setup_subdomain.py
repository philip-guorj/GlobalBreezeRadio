#!/usr/bin/env python3
"""Setup s.breezeradio.com.cn subdomain: SSL cert + nginx config"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print
from dotenv import load_dotenv

def sudo(client, cmd, password):
    """Execute sudo command with password via stdin"""
    stdin, stdout, stderr = client.exec_command(f'sudo -S {cmd}')
    stdin.write(password + '\n')
    stdin.flush()
    out = stdout.read().decode('utf-8', errors='replace')
    err = stderr.read().decode('utf-8', errors='replace')
    return out.strip(), err.strip()

def main():
    load_dotenv()
    password = os.getenv("BR_SSH_PASSWORD", "")
    client = get_ssh_client()

    print("\n" + "="*60)
    print("STEP 1: Get SSL cert for s.breezeradio.com.cn")
    print("="*60)
    cmd = "certbot certonly --nginx -d s.breezeradio.com.cn --non-interactive --agree-tos --email phili8888@gmail.com 2>&1"
    out, err = sudo(client, cmd, password)
    print(out[-2000:] if len(out) > 2000 else out)
    if err:
        print(f"[ERR] {err[:500]}")

    print("\n" + "="*60)
    print("STEP 2: Add nginx server block for s.breezeradio.com.cn")
    print("="*60)
    
    nginx_block = '''
server {
    listen 443 ssl;
    server_name s.breezeradio.com.cn;

    ssl_certificate /etc/letsencrypt/live/s.breezeradio.com.cn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/s.breezeradio.com.cn/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    # 短链接子域名：直接代理到 API 服务器的 /s/ 端点
    location / {
        rewrite ^/(.+)$ /s/$1 break;
        proxy_pass http://127.0.0.1:8100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }

    # 也支持直接访问 s.breezeradio.com.cn（显示说明）
    location = / {
        return 200 "Breeze Radio Short Links";
        add_header Content-Type text/plain;
    }
}

server {
    listen 80;
    server_name s.breezeradio.com.cn;
    return 301 https://$host$request_uri;
}
'''

    # Write to temp file then copy
    tmp = "/tmp/s_subdomain.conf"
    stdin, stdout, stderr = client.exec_command(f"cat > {tmp} << 'NGINXEOF'\n{nginx_block}\nNGINXEOF")
    (stdout.read() + stderr.read()).decode()

    # Copy to nginx sites-enabled
    out, err = sudo(client, f"cp {tmp} /etc/nginx/sites-enabled/s_subdomain", password)
    print("  Copy:", out[:200] if out else "OK")
    if err:
        print(f"  [ERR] {err[:300]}")

    # Test nginx config
    print("\nTesting nginx config...")
    out, err = sudo(client, "nginx -t 2>&1", password)
    print(f"  {out[:500]}")
    if err:
        print(f"  [ERR] {err[:300]}")

    if "successful" in out:
        # Reload nginx
        print("\nReloading nginx...")
        sudo(client, "systemctl reload nginx", password)
        print("  ✅ nginx reloaded")
    else:
        print("\n❌ nginx config test failed, not reloading")
    
    print("\n" + "="*60)
    print("STEP 3: Verify")
    print("="*60)
    run_print(client, "curl -s -o /dev/null -w 'HTTP %{http_code}, Size: %{size_download}\\n' 'https://s.breezeradio.com.cn/dgQRWc'", "", max_lines=2)
    
    client.close()

if __name__ == "__main__":
    main()
