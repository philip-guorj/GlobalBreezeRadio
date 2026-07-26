import subprocess

def ssh(cmd, timeout=12):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Test curl 1: basic - similar to subprocess args (using single quotes for SSH)
cmd1 = '''curl -s --no-buffer -L -H 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' -H 'Referer: https://playerservices.streamtheworld.com/' 'https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac' -m 5 | wc -c'''
print("Test 1: standard args:")
r = ssh(cmd1, 10)
print(f"  {r.strip()}")

# Test 2: curl without headers  
cmd2 = '''curl -s --no-buffer -L 'https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac' -m 5 | wc -c'''
print("Test 2: no headers:")
r = ssh(cmd2, 10)
print(f"  {r.strip()}")

# Test 3: Test the proxy endpoint with verbose to see what's happening
cmd3 = '''curl -s -m 5 -v 'http://localhost:8100/proxy/audio?url=https%3A%2F%2Fplayerservices.streamtheworld.com%2Fapi%2Flivestream-redirect%2FWRCAAMAAC.aac' 2>&1 | tail -20'''
print("Test 3: verbose proxy:")
r = ssh(cmd3, 10)
print(f"  {r[:500]}")

# Test 4: Check if the proxy returns any error response
cmd4 = '''curl -s -m 5 -D - 'http://localhost:8100/proxy/audio?url=https%3A%2F%2Fplayerservices.streamtheworld.com%2Fapi%2Flivestream-redirect%2FWRCAAMAAC.aac' -o /dev/null 2>&1 | head -15'''
print("Test 4: proxy headers:")
r = ssh(cmd4, 10)
print(f"  {r[:500]}")
