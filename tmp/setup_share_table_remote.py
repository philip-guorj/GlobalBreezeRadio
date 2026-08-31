
import psycopg2
import sys
import os

# 这是一个在服务器上运行的脚本
# 假设它被上传到 /home/ubuntu/setup_share_table.py
try:
    from db_config import get_conn
except ImportError:
    # 如果在 /home/ubuntu 运行，尝试从当前目录导入
    import sys
    sys.path.append('/home/ubuntu')
    from db_config import get_conn

def setup_share_table():
    print("Connecting to database...")
    conn = get_conn()
    try:
        with conn.cursor() as cur:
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
