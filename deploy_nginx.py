#!/usr/bin/env python3
"""部署 nginx 配置到服务器"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scripts.ssh_client import get_ssh_client, run_print

def main():
    client = get_ssh_client()
    
    print("📤 上传 nginx 配置...")
    
    # 读取本地 nginx 配置
    nginx_conf_path = os.path.join(os.path.dirname(__file__), "_new_nginx.conf")
    if not os.path.exists(nginx_conf_path):
        print(f"  ❌ 找不到 {nginx_conf_path}")
        return
    
    with open(nginx_conf_path, "r", encoding="utf-8") as f:
        content = f.read()
    
    # 上传到服务器
    tmp_path = "/tmp/nginx.conf"
    escaped = content.replace("'", "'\\''")
    stdin, stdout, stderr = client.exec_command(
        f"cat > {tmp_path} << 'NGINXEOF'\n{content}\nNGINXEOF"
    )
    (stdout.read() + stderr.read()).decode()
    
    # 备份现有配置
    run_print(client, "sudo cp /etc/nginx/sites-enabled/breezeradio /etc/nginx/sites-enabled/breezeradio.bak", "备份现有配置")
    
    # 上传新配置
    run_print(client, f"sudo cp {tmp_path} /etc/nginx/sites-enabled/breezeradio", "部署新配置")
    
    # 测试配置
    print("\n🔍 测试 nginx 配置...")
    stdin, stdout, stderr = client.exec_command("sudo nginx -t 2>&1")
    test_result = (stdout.read() + stderr.read()).decode()
    print(f"  {test_result}")
    
    if "successful" in test_result:
        # 重载 nginx
        print("\n♻️  重载 nginx...")
        run_print(client, "sudo systemctl reload nginx", "重载 nginx")
        print("✅ nginx 配置部署成功！")
    else:
        print("\n❌ nginx 配置测试失败，恢复备份...")
        run_print(client, "sudo cp /etc/nginx/sites-enabled/breezeradio.bak /etc/nginx/sites-enabled/breezeradio", "恢复备份")
        run_print(client, "sudo systemctl reload nginx", "重载 nginx")
        print("⚠️  已恢复备份配置")
    
    client.close()

if __name__ == "__main__":
    main()