"""通过 SSH 在服务器上执行 PostgreSQL DDL"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

client = get_ssh_client()

run_print(client,
    'sudo -u postgres psql -d radiobreeze -c "ALTER TABLE public.stations ADD COLUMN IF NOT EXISTS tags_enriched TEXT DEFAULT \'\';"',
    "添加 tags_enriched 列")

run_print(client,
    'sudo -u postgres psql -d radiobreeze -c "ALTER TABLE public.stations ADD COLUMN IF NOT EXISTS search_vector tsvector;"',
    "添加 search_vector 列")

run_print(client,
    'sudo -u postgres psql -d radiobreeze -c "GRANT UPDATE (tags_enriched) ON TABLE public.stations TO br_admin;"',
    "授权 tags_enriched")

run_print(client,
    'sudo -u postgres psql -d radiobreeze -c "GRANT UPDATE (search_vector) ON TABLE public.stations TO br_admin;"',
    "授权 search_vector")

client.close()
print("DDL 完成!")
