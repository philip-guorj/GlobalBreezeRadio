import sys; sys.path.insert(0,'scripts')
from ssh_client import get_ssh_client
c = get_ssh_client()

# Kill old process, restart
s,o,e = c.exec_command("pkill -f '/home/ubuntu/api_server.py' 2>/dev/null; sleep 1; nohup /usr/bin/python3 /home/ubuntu/api_server.py > /dev/null 2>&1 &")
print("Restarted:", o.read().decode(errors='replace').strip())

# Verify
s,o,e = c.exec_command("sleep 3; curl -s https://breezeradio.com.cn/api/v1/playlists | head -200")
print("Response:")
print(o.read().decode(errors='replace').strip()[:300])

c.close()
