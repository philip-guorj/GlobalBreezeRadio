#!/usr/bin/env python3
import paramiko
import sys

print("Starting SSH test...", file=sys.stderr)

try:
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print("Connecting...", file=sys.stderr)
    ssh.connect('43.159.51.5', username='ubuntu', key_filename=__import__('os').path.expanduser(__import__('os').environ.get('BR_SSH_KEY', '~/.ssh/rw-server')), password=None)
    print("Connected!", file=sys.stderr)
    
    stdin, stdout, stderr = ssh.exec_command('whoami')
    output = stdout.read().decode()
    error = stderr.read().decode()
    
    print(f"=== Output ===")
    print(output)
    print(f"=== Error ===")
    print(error if error else "(none)")
    
    ssh.close()
except Exception as e:
    print(f"Error: {e}", file=sys.stderr)
    import traceback
    traceback.print_exc()