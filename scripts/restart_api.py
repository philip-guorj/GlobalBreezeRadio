"""检查 br-api 配置和重启"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print
client = get_ssh_client()
run_print(client, 'cat /etc/systemd/system/br-api.service 2>/dev/null || echo NOT_FOUND', 'br-api service')
run_print(client, 'sudo systemctl restart br-api; sleep 2; sudo systemctl status br-api --no-pager | head -15', '重启后状态')
client.close()
