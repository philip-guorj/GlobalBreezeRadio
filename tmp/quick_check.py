import subprocess

def ssh(cmd, timeout=12):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Quick test: can curl reach streamtheworld?
r = ssh("curl -s -m 8 -L -w 'HTTP:%{http_code}' -o /dev/null 'https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac' -H 'User-Agent: Mozilla/5.0' 2>&1", 12)
print(f"Direct curl: {r.strip()}")

# Check deployed code
r = ssh("grep -n 'def proxy_audio\\|import asyncio\\|curl\\|aiter_bytes\\|asyncio\\.create_subprocess' /home/ubuntu/api_server.py | head -10", 8)
print(f"\nServer code check:\n{r}")
