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
    # 2026-10-17：改用「线上生产真身的快照」作为唯一权威来源。
    # 原因：旧文件 _new_nginx.conf 早已与线上分叉（证书路径不同、
    # 且缺 /icons/ 块），误跑本脚本会把生产 nginx 静默整体替换掉。
    # 该旧文件已于同日删除，避免两份配置再次分叉。
    # 这份快照是从线上 /etc/nginx/sites-enabled/breezeradio 原样拉取的，
    # 因此正常情况下跑本脚本 = 无改动。
    nginx_conf_path = os.path.join(
        os.path.dirname(__file__), "deploy", "nginx", "breezeradio-prod.conf"
    )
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
    
    # ============ 旧域 301 跳转（独立文件，避免被 breezeradio 覆盖抹掉）============
    # 2026-10-09 事故：旧域跳转被塞进 breezeradio，被 deploy_nginx.py 的覆盖操作静默抹除。
    # 现改为独立 sites-available 文件 + symlink，每次部署 nginx 都重新挂上，杜绝复发。
    redirect_conf = os.path.join(os.path.dirname(__file__), "deploy", "nginx", "globalbreezeradio-redirect.conf")
    if os.path.exists(redirect_conf):
        with open(redirect_conf, "r", encoding="utf-8") as _f:
            _rcontent = _f.read()
        client.exec_command("cat > /tmp/globalbreezeradio-redirect << 'RDEOF'\n" + _rcontent + "\nRDEOF")
        sudo(client, "cp /tmp/globalbreezeradio-redirect /etc/nginx/sites-available/globalbreezeradio-redirect", password)
        sudo(client, "ln -sf /etc/nginx/sites-available/globalbreezeradio-redirect /etc/nginx/sites-enabled/globalbreezeradio-redirect", password)
        print("\n📤 旧域跳转配置已确保（独立文件，不随 breezeradio 覆盖而丢失）")
        _out, _err = sudo(client, "nginx -t 2>&1", password)
        _tr = _out + "\n" + _err
        print("  " + _tr.strip())
        if "successful" in _tr:
            sudo(client, "systemctl reload nginx", password)
            print("✅ nginx 重载完成（含旧域跳转）")
        else:
            print("❌ nginx -t 失败，旧域跳转配置可能有误，未重载")
    else:
        print("\n⚠️  找不到 deploy/nginx/globalbreezeradio-redirect.conf，跳过旧域跳转部署")

    client.close()

if __name__ == "__main__":
    main()