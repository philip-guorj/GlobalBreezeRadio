import sys; sys.path.insert(0,'scripts')
from ssh_client import get_ssh_client
c = get_ssh_client(); sftp = c.open_sftp()

sftp.get('/var/www/breezeradio/playlists_data.js', 'www/playlists_data.js')
import os; print(f"Downloaded {os.path.getsize('www/playlists_data.js')} bytes")
sftp.close(); c.close()
