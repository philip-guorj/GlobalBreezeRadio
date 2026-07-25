#!/usr/bin/env python3
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client
c = get_ssh_client()
sftp = c.open_sftp()
sftp.put(os.path.join(os.path.dirname(__file__), '..', 'server', 'generate_playlists_data.py'), '/var/www/breezeradio/server/generate_playlists_data.py')
sftp.close()
print("Uploaded")
s, o, e = c.exec_command('cd /var/www/breezeradio/server && PYTHONPATH=. /usr/bin/python3 generate_playlists_data.py 2>&1')
print(o.read().decode(errors='replace'))
c.close()
