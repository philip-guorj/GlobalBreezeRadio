-- 电台登记提交表（用户提交 → 管理员审核 → 录入 stations）
CREATE TABLE IF NOT EXISTS station_submissions (
    id              SERIAL PRIMARY KEY,
    -- 电台基本信息
    name            TEXT NOT NULL,
    url             TEXT NOT NULL,
    homepage        TEXT DEFAULT '',
    favicon         TEXT DEFAULT '',
    country         TEXT DEFAULT '',
    countrycode     TEXT DEFAULT '',
    language        TEXT DEFAULT '',
    tags            TEXT DEFAULT '',
    codec           TEXT DEFAULT '',
    bitrate         INTEGER DEFAULT 0,
    hls             BOOLEAN DEFAULT FALSE,
    -- 时区和播出时间
    timezone        TEXT DEFAULT '',
    broadcast_start TIME,
    broadcast_end   TIME,
    -- 用户描述
    description     TEXT DEFAULT '',
    -- 提交者信息（可选）
    submitter_name  TEXT DEFAULT '',
    submitter_email TEXT DEFAULT '',
    -- 审核状态
    status          TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_notes     TEXT DEFAULT '',
    -- 审核通过后关联的电台 ID
    station_id      INTEGER,
    reviewed_at     TIMESTAMP,
    created_at      TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_station_submissions_status ON station_submissions (status);
CREATE INDEX IF NOT EXISTS idx_station_submissions_created ON station_submissions (created_at DESC);
