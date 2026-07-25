#!/usr/bin/env python3
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

c = get_ssh_client()

# Run generate_playlists.py for real (not dry-run)
s, o, e = c.exec_command('cd /var/www/breezeradio/server && PYTHONPATH=/var/www/breezeradio/server /usr/bin/python3 generate_playlists.py 2>&1')
print("Generate:", o.read().decode(errors='replace').strip())

# Then convert to JS
s, o, e = c.exec_command('/usr/bin/python3 /var/www/breezeradio/server/generate_playlists_data.py 2>&1')
print("Convert:", o.read().decode(errors='replace').strip())

# Verify delay_ms is present
s, o, e = c.exec_command("python3 -c \"import json; d=json.load(open('/var/www/breezeradio/static/playlists.json')); p=d['playlists'][0]; s=p['stations'][0]; print('keys:', list(s.keys())); print('delay_ms:', s.get('delay_ms'))\"")
print("Verify:", o.read().decode(errors='replace').strip())

c.close()
