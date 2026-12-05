"""重写推荐算法 v2：标签加权 + 多样性 + 时间衰减 + 收听深度 + AI全开放 + 缓存"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run

client = get_ssh_client()
pw = os.environ.get("BR_DB_PASSWORD", "")

# Step 1: Create cache table
out1, _ = run(client, f"""PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost <<'SQL'
CREATE TABLE IF NOT EXISTS recommend_cache (
    user_id INTEGER PRIMARY KEY,
    cache_key TEXT NOT NULL,
    result JSONB NOT NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL
);
COMMENT ON TABLE recommend_cache IS '推荐结果缓存，保留24小时';
SQL
""")
print("Cache table:", out1.strip())

# Step 2: Check if ai_service.recommend works without uid
out2, _ = run(client, """grep -n "def recommend" /var/www/breezeradio/server/ai_service.py | head -5""")
print("\nai_service recommend:", out2)

# Step 3: Check current api_server recommend function line range
out3, _ = run(client, """sed -n '997,1165p' /var/www/breezeradio/server/api_server.py | wc -l""")
print(f"\nCurrent function lines: {out3.strip()}")

client.close()
