# -*- coding: utf-8 -*-
"""查看服务器 db_config.py 内容，确定正确的连接方式"""
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/..")
from scripts.ssh_client import get_ssh_client, run_print

def main():
    client = get_ssh_client()
    out = run_print(client, "head -50 /home/ubuntu/db_config.py", "查看 db_config.py")
    client.close()

if __name__ == "__main__":
    main()
