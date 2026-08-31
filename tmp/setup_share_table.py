
import psycopg2
import sys
import os
import secrets
import string
from datetime import datetime, timedelta

# 将 server 目录添加到 python 路径，以便导入 db_config
sys.path.append(os.path.join(os.getcwd(), 'server'))
from db_config import get_conn

def generate_token(length=12):
    """生成随机分享 Token"""
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(length))

def setup_share_table():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 创建分享配置表
            sql = """
                CREATE TABLE IF NOT EXISTS user_share_configs (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    share_token TEXT UNIQUE,
                    is_public BOOLEAN DEFAULT FALSE,
                    expires_at TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT NOW()
                )
            """
            cur.execute(sql)
            print("✅ Table 'user_share_configs' created or already exists.")
        conn.commit()
    except Exception as e:
        print(f"❌ Error creating table: {e}")
    finally:
        conn.close()

if __name__ == "__main__":
    setup_share_table()
