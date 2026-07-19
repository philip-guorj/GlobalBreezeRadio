"""部署推荐算法 v2 到远程服务器"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()

# Step 1: Upload the new function file
with open(os.path.join(os.path.dirname(__file__), '..', 'server', 'recommend_v2.py'), 'r') as f:
    new_func_content = f.read()

run(client, f"cat > /tmp/recommend_v2_remote.py << 'ENDOFFILE'\n{new_func_content}\nENDOFFILE")
print("Step 1: New function uploaded to /tmp/recommend_v2_remote.py")

# Step 2: Replace lines 997-1164 in api_server.py
cmd = """python3 << 'PYEOF'
with open('/var/www/breezeradio/server/api_server.py', 'r') as f:
    lines = f.readlines()

with open('/tmp/recommend_v2_remote.py', 'r') as f:
    new_func = f.read()

# Line 997 is index 996, line 1164 is index 1163 (inclusive)
new_lines = lines[:996] + [new_func + '\\n'] + lines[1164:]

with open('/var/www/breezeradio/server/api_server.py', 'w') as f:
    f.writelines(new_lines)

print(f'Replaced lines 997-1164 with new function ({len(new_func.splitlines())} lines)')
print(f'Total lines in file now: {len(new_lines)}')
PYEOF
"""
out, err = run(client, cmd)
print("\nStep 2: Replacement result:")
print(out)
if err:
    print("ERR:", err)

client.close()
