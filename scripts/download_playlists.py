#!/usr/bin/env python3
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client

c = get_ssh_client()
sftp = c.open_sftp()

# Download updated playlists_data.js
sftp.get('/var/www/breezeradio/playlists_data.js', 'www/playlists_data.js')
size = os.path.getsize('www/playlists_data.js')
print(f"Downloaded playlists_data.js ({size} bytes)")

sftp.close()
c.close()
