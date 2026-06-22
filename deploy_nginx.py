#!/usr/bin/env python3
"""部署 nginx 配置到服务器"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scripts.ssh_client import get_ssh_client, run_print
from dotenv import load_dotenv

def sudo(client, cmd, password):
    """执行 sudo 命令，自动传递密码"""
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
    stdin, stdout, stderr = client.exec_command(
        f"cat > {tmp_path} << 'NGINXEOF'\n{content}\nNGINXEOF"
    )
    (stdout.read() + stderr.read()).decode()
    
    # 备份现有配置
    sudo(client, "cp /etc/nginx/sites-enabled/breezeradio /etc/nginx/sites-enabled/breezeradio.bak", password)
    print("  ✅ 备份完成")
    
    # 上传新配置
    sudo(client, f"cp {tmp_path} /etc/nginx/sites-enabled/breezeradio", password)
    print("  ✅ 新配置已部署")
    
    # 测试配置
    print("\n🔍 测试 nginx 配置...")
    out, err = sudo(client, "nginx -t 2>&1", password)
    test_result = out + "\n" + err
    print(f"  {test_result.strip()}")
    
    if "successful" in test_result:
        # 重载 nginx
        print("\n♻️  重载 nginx...")
        sudo(client, "systemctl reload nginx", password)
        print("✅ nginx 配置部署成功！")
    else:
        print("\n❌ nginx 配置测试失败，恢复备份...")
        sudo(client, "cp /etc/nginx/sites-enabled/breezeradio.bak /etc/nginx/sites-enabled/breezeradio", password)
        sudo(client, "systemctl reload nginx", password)
        print("⚠️  已恢复备份配置")
    
    client.close()

if __name__ == "__main__":
    main()