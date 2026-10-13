#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""轻量部署：只上传 hourly_health.py 到服务器"""
import os
import sys

# Add project root to path
project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if project_root not in sys.path:
    sys.path.insert(0, project_root)

from scripts.ssh_client import get_ssh_client

LOCAL_FILE = r"d:\Working\Claw\radio-pwa\server\hourly_health.py"
REMOTE_FILE = "/home/ubuntu/hourly_health.py"

def main():
    if not os.path.exists(LOCAL_FILE):
        print(f"[FAIL] 文件不存在: {LOCAL_FILE}")
        sys.exit(1)
    
    # 1. 本地语法检查
    print("[CHECK] Local syntax check...")
    import py_compile
    try:
        py_compile.compile(LOCAL_FILE, doraise=True)
        print("[OK] Syntax OK")
    except py_compile.PyCompileError as e:
        print(f"[FAIL] Syntax error: {e}")
        sys.exit(1)
    
    # 2. SSH 连接
    print("[CONNECT] SSH to server...")
    try:
        client = get_ssh_client()
        sftp = client.open_sftp()
        
        try:
            # 3. 上传文件
            print(f"[UPLOAD] {LOCAL_FILE} -> {REMOTE_FILE}")
            sftp.put(LOCAL_FILE, REMOTE_FILE)
            print("[OK] Upload success")
            
            # 4. 远程语法验证
            print("[CHECK] Remote syntax validation...")
            stdin, stdout, stderr = client.exec_command(f"python -m py_compile {REMOTE_FILE}")
            err = stderr.read().decode().strip()
            if err:
                print(f"[FAIL] Remote syntax error: {err}")
                sys.exit(1)
            print("[OK] Remote syntax OK")
            
            # 5. 重启 timer（如果有的话）
            print("[RESTART] Restarting hourly_health timer...")
            stdin, stdout, stderr = client.exec_command("systemctl restart hourly_health.timer 2>&1 || echo TIMER_NOT_FOUND")
            result = (stdout.read() + stderr.read()).decode().strip()
            if "TIMER_NOT_FOUND" in result or "no such unit" in result.lower():
                print("[WARN] Timer not found (may use cron instead)")
            else:
                print("[OK] Timer restarted")
            
            print("\n[SUCCESS] Deployment complete!")
            
        finally:
            sftp.close()
            client.close()
            
    except Exception as e:
        print(f"[FAIL] SSH connection error: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)

if __name__ == "__main__":
    main()
