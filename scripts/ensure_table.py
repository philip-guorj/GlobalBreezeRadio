#!/usr/bin/env python3
"""在服务器上确保 station_schedules 表存在"""
import sys, os

sys.path.insert(0, '/home/ubuntu')
from db_config import get_conn
import psycopg2

conn = get_conn()
cur = conn.cursor()
cur.execute("""
    CREATE TABLE IF NOT EXISTS station_schedules (
        id SERIAL PRIMARY KEY,
        station_uuid UUID UNIQUE NOT NULL REFERENCES stations(station_uuid) ON DELETE CASCADE,
        description TEXT DEFAULT '',
        programs JSONB DEFAULT '[]'::jsonb,
        timezone VARCHAR(50) DEFAULT 'UTC',
        source VARCHAR(30) DEFAULT '',
        source_url TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
    );
""")
conn.commit()
cur.close()
conn.close()
print("station_schedules 表已就绪")
