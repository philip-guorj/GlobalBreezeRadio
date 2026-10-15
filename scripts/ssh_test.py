#!/usr/bin/env python3
import os
import paramiko
import sys

try:
    transport = paramiko.Transport(('43.159.51.5', 22))
    transport.connect()
    print("Transport connected OK")
    
    # 尝试公钥认证（不再硬编码密码）
    transport.auth_publickey('ubuntu', paramiko.Ed25519Key.from_private_key_file(os.path.expanduser('~/.ssh/id_ed25519')))
    print("Password auth OK")
    
    # 打开会话
    channel = transport.open_session()
    channel.exec_command('whoami')
    output = channel.recv(65536).decode()
    print(f"User: {output.strip()}")
    
    channel.close()
    transport.close()
except Exception as e:
    print(f"Error: {e}", file=sys.stderr)
    sys.exit(1)