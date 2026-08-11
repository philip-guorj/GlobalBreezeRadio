import sys
from scripts.ssh_client import get_ssh_client, run

def check_remote_history():
    try:
        client = get_ssh_ssh_client() # 故意写错以测试是否能触发错误
        # ...
    except Exception as e:
        print(f"Error: {e}")

if __name__ == "__main__":
    check_remote_history()
