import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
# Try downloading GeoLite2-City DB from a public mirror
cmd = """
# Download GeoLite2-City database (free, CC BY-SA 4.0)
# Using P3TERX mirror (fast, Asia)
cd /tmp && \
curl -sL -o GeoLite2-City.tar.gz "https://github.com/P3TERX/GeoLite.mmdb/raw/download/GeoLite2-City.mmdb" 2>/dev/null || \
curl -sL -o GeoLite2-City.tar.gz "https://git.io/GeoLite2-City.mmdb" 2>/dev/null || \
echo "FAILED"
"""
out, err = run(client, cmd)
print(out[:500])

# Check result
out2, _ = run(client, "ls -lh /usr/share/GeoIP/ 2>/dev/null; ls -lh /var/lib/GeoIP/ 2>/dev/null; find / -name '*.mmdb' -maxdepth 4 2>/dev/null | head -5")
print(out2[:500])

client.close()
