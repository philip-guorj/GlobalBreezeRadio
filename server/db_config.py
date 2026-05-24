"""
BR 数据库配置 — 统一从环境变量读取 DB 连接参数
所有 server/ 下的 Python 文件统一从此模块获取配置，消除重复代码。

环境变量 (可配 .env):
  BR_DB_HOST     默认 127.0.0.1
  BR_DB_PORT     默认 5432
  BR_DB_NAME     默认 radiobreeze
  BR_DB_USER     默认 br_admin
  BR_DB_PASSWORD 默认 Br@dio2026!
"""
import os

# 加载 .env 文件（本地开发用，服务器通过 systemd/env 传参）
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass


def get_db_config():
    """返回与原有 DB_CONFIG 字典结构完全一致的配置字典。"""
    return {
        "host": os.getenv("BR_DB_HOST", "127.0.0.1"),
        "port": int(os.getenv("BR_DB_PORT", "5432")),
        "dbname": os.getenv("BR_DB_NAME", "radiobreeze"),
        "user": os.getenv("BR_DB_USER", "br_admin"),
        "password": os.getenv("BR_DB_PASSWORD", "Br@dio2026!"),
    }


def get_conn():
    """快捷方法：直接返回 psycopg2 连接。"""
    import psycopg2
    return psycopg2.connect(**get_db_config())
