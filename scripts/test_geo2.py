import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
cmd = """
python3 -c "
import geoip2.database, json
reader = geoip2.database.Reader('/home/ubuntu/GeoLite2-City.mmdb')
for ip in ['8.8.8.8', '50.225.8.2', '31.13.24.0']:
    try:
        resp = reader.city(ip)
        d = {
            'ip': ip,
            'country': resp.country.name,
            'country_iso': resp.country.iso_code,
            'subdivisions': [(s.name, s.iso_code) for s in resp.subdivisions],
            'city': resp.city.name if resp.city else None,
        }
        print(json.dumps(d, ensure_ascii=False))
    except Exception as e:
        print(f'{ip}: {e}')
reader.close()
" 2>&1
"""
out, _ = run(client, cmd)
print(out)

# Also check file size to confirm it's City DB
out2, _ = run(client, "ls -lh /home/ubuntu/GeoLite2-City.mmdb 2>&1")
print(f"\nDB 文件: {out2.strip()}")
client.close()
