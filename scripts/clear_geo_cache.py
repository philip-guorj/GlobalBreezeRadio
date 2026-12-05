import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run
client = get_ssh_client()
pw = os.environ.get("BR_DB_PASSWORD", "")
out, _ = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -c \"DELETE FROM ip_geo_cache WHERE state IS NULL OR state='';\" 2>&1")
print(out)
client.close()
