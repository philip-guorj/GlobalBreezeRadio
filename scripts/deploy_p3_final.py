#!/usr/bin/env python3
"""Final P3 deployment - upload to ROOT /var/www/breezeradio/"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client

c = get_ssh_client()
sftp = c.open_sftp()

# Upload modified files to ROOT directory (nginx serves from here)
files = [
    ('www/index.html', '/var/www/breezeradio/index.html'),
    ('www/styles.css', '/var/www/breezeradio/styles.css'),
    ('www/station-manager.js', '/var/www/breezeradio/station-manager.js'),
]

for local, remote in files:
    sftp.put(local, remote)
    print(f'Uploaded {os.path.basename(local)} -> {remote}')

sftp.close()

# Verify playlists_data.js is served
s, o, e = c.exec_command("curl -sI https://breezeradio.com.cn/playlists_data.js | grep content-length")
print(o.read().decode(errors='replace'))

# Verify index.html now has playlists_data script tag
s, o, e = c.exec_command("curl -s https://breezeradio.com.cn/ | grep 'playlists_data'")
print("=== index.html check ===")
text = o.read().decode(errors='replace')
if text.strip():
    print(text)
else:
    print("(NOT FOUND - need to fix)")

# Verify station-manager.js has PLAYLISTS_DATA
s, o, e = c.exec_command("curl -s https://breezeradio.com.cn/station-manager.js | grep -c 'PLAYLISTS_DATA'")
print("=== station-manager.js check ===")
print(o.read().decode(errors='replace'))

# Verify styles.css has playlist styles
s, o, e = c.exec_command("curl -s https://breezeradio.com.cn/styles.css | grep -c 'playlist-hero'")
print("=== styles.css check ===")
print(o.read().decode(errors='replace'))

c.close()
print("\n✅ Deployment complete!")
