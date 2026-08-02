#!/usr/bin/env python3
import sys
PROJECT_ROOT = r"d:\Working\Claw\radio-pwa"
sys.path.insert(0, PROJECT_ROOT)
from scripts.ssh_client import get_ssh_client, run_print  # noqa: E402
from dotenv import load_dotenv  # noqa: E402

load_dotenv()
client = get_ssh_client()
run_print(client, "cat /home/ubuntu/db_config.py", "查看 db_config.py")
client.close()
