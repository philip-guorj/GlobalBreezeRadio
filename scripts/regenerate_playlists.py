#!/usr/bin/env python3
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

c = get_ssh_client()
sftp = c.open_sftp()

# 1. Deploy fixed generate_playlists.py
sftp.put('server/generate_playlists.py', '/var/www/breezeradio/server/generate_playlists.py')
print("  server/generate_playlists.py")

# 2. Regenerate playlists.json (need DB access)
s, o, e = c.exec_command('cd /var/www/breezeradio/server && PYTHONPATH=/var/www/breezeradio/server /usr/bin/python3 generate_playlists.py --dry-run 2>&1 | head -10')
print("  Dry-run:", o.read().decode(errors='replace')[:300])

# 3. Also deploy generate_playlists_data.py
sftp.put('server/generate_playlists_data.py', '/var/www/breezeradio/server/generate_playlists_data.py')
print("  server/generate_playlists_data.py")

# 4. Manually run the conversion so we get updated data now
s, o, e = c.exec_command('/usr/bin/python3 /var/www/breezeradio/server/generate_playlists_data.py 2>&1')
print("  Convert:", o.read().decode(errors='replace').strip())

# 5. Check the output has delay_ms
s, o, e = c.exec_command("python3 -c \"import json; d=json.load(open('/var/www/breezeradio/static/playlists.json')); p=d['playlists'][0]; print('stations:', len(p['stations'])); s=p['stations'][0]; print('keys:', list(s.keys())); print('delay_ms:', s.get('delay_ms'))\"")
print("  Check:", o.read().decode(errors='replace').strip())

sftp.close()
c.close()
