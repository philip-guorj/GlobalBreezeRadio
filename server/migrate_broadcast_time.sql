-- 为 stations 表增加时区和播出时间字段
-- timezone: 电台所在时区（如 "Asia/Shanghai", "America/New_York"）
-- broadcast_start: 每日开播时间（UTC，如 "06:00"）
-- broadcast_end: 每日下播时间（UTC，如 "22:00"）
-- broadcast_confidence: 播出时间置信度（0-100，通过连通性测试收敛）

ALTER TABLE stations ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT '';
ALTER TABLE stations ADD COLUMN IF NOT EXISTS broadcast_start TIME;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS broadcast_end TIME;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS broadcast_confidence INTEGER DEFAULT 0;

-- 为 station_submissions 表也增加相同字段
ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT '';
ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_start TIME;
ALTER TABLE station_submissions ADD COLUMN IF NOT EXISTS broadcast_end TIME;

-- 连通性测试记录表（用于收敛播出时间）
CREATE TABLE IF NOT EXISTS connectivity_log (
    id              SERIAL PRIMARY KEY,
    station_id      INTEGER NOT NULL,
    checked_at      TIMESTAMP DEFAULT NOW(),
    is_online       BOOLEAN NOT NULL,
    delay_ms        INTEGER DEFAULT 0,
    -- 记录检测时的 UTC 小时（0-23），用于分析播出规律
    check_hour      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connectivity_log_station ON connectivity_log (station_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_connectivity_log_hour ON connectivity_log (station_id, check_hour);
