import sys; sys.path.insert(0,'scripts')
from ssh_client import get_ssh_client
c = get_ssh_client(); sftp = c.open_sftp()

sftp.put('server/generate_playlists.py', '/var/www/breezeradio/server/generate_playlists.py')
print("Deployed generate_playlists.py")

# Regenerate
s,o,e = c.exec_command('cd /var/www/breezeradio/server && PYTHONPATH=/var/www/breezeradio/server /usr/bin/python3 generate_playlists.py 2>&1')
print(o.read().decode(errors='replace').strip())

# Convert to JS
s,o,e = c.exec_command('/usr/bin/python3 /var/www/breezeradio/server/generate_playlists_data.py 2>&1')
print(o.read().decode(errors='replace').strip())

# Verify filters
s,o,e = c.exec_command("python3 -c \"import json; d=json.load(open('/var/www/breezeradio/static/playlists.json')); [print(p['key'], p['count']) for p in d['playlists']]\"")
print("Stations per playlist:")
print(o.read().decode(errors='replace').strip())

sftp.close(); c.close()
