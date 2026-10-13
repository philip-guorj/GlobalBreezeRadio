import subprocess
import os

def run_remote_command(command):
    print(f"Executing: {command}")
    result = subprocess.run(['ssh', 'ubuntu@breezeradio.com.cn', command], capture_output=True, text=True)
    if result.returncode != 0:
        print(f"Error: {result.stderr}")
    else:
        print(result.stdout)
    return result.stdout

# 1. Upload script and db_config to server
# Using scp to upload the script and the config it depends on
# The script is in scripts/ and db_config is in server/
# On server, we'll put them in /home/ubuntu/tmp_dedup/
run_remote_command('mkdir -p /home/ubuntu/tmp_dedup')

# Local paths
local_script = 'd:/Working/Claw/radio-pwa/scripts/dedup_stations_by_quality.py'
local_config = 'd:/Working/Claw/radio-pwa/server/db_config.py'

# Upload using scp (via subprocess)
subprocess.run(['scp', local_script, 'ubuntu@breezeradio.com.cn:/home/ubuntu/tmp_dedup/dedup_stations_by_quality.py'])
subprocess.run(['scp', local_config, 'ubuntu@breezeradio.com.cn:/home/ubuntu/tmp_dedup/db_config.py'])

# 2. Run the script on server
# We run it from /home/ubuntu/tmp_dedup so that 'import db_config' works
run_remote_command('cd /home/ubuntu/tmp_dedup && python3 dedup_stations_by_quality.py --dry-run')
