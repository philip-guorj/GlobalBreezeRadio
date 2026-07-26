import subprocess

def ssh(cmd, timeout=35):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

r = ssh("python3 /tmp/test_httpx_stream.py 2>&1", 35)
print(r[:3000])
