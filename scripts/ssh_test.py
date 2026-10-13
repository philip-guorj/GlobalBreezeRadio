#!/usr/bin/env python3
import paramiko
import sys

try:
    transport = paramiko.Transport(('43.159.51.5', 22))
    transport.connect()
    print("Transport connected OK")
    
    # 尝试密码认证
    transport.auth_password('ubuntu', 'gRj!0@0711')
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