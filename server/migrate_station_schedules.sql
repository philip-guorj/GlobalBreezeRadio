-- ============================================================
-- BR Station Schedules (EPG) 表
-- 存储从电台官网提取的节目时间表
-- ============================================================
CREATE TABLE IF NOT EXISTS station_schedules (
    id              SERIAL PRIMARY KEY,
    station_uuid    TEXT NOT NULL,
    description     TEXT DEFAULT '',              -- AI 生成的电台简介
    programs        JSONB DEFAULT '[]'::jsonb,  -- [{"time": "HH:MM", "program": "节目名称"}, ...]
    timezone        TEXT DEFAULT '',              -- 提取到的时区（如 Asia/Shanghai）
    source_url      TEXT DEFAULT '',              -- 来源官网 URL
    source          TEXT DEFAULT 'ai_extracted',  -- ai_extracted, official, user_submitted
    created_at      TIMESTAMP DEFAULT NOW(),
    updated_at      TIMESTAMP DEFAULT NOW()
);

-- 唯一索引：每个电台只有一条节目表记录（upsert 用 station_uuid 匹配）
CREATE UNIQUE INDEX IF NOT EXISTS idx_station_schedules_uuid ON station_schedules (station_uuid);
