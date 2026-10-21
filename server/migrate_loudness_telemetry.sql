-- 众包收听响度遥测样本表
CREATE TABLE IF NOT EXISTS station_loudness_samples (
    id BIGSERIAL PRIMARY KEY,
    station_id INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL,            -- 本次有效收听/采样时长（秒，>=30）
    mean_db REAL NOT NULL,                    -- 客户端实测的有效 RMS 响度 (dBFS)
    peak_db REAL,                             -- 客户端实测的有效峰值 (dBFS)
    sample_count INTEGER,                     -- 参与计算的有效采样帧数
    device_id VARCHAR(64),
    client VARCHAR(32),
    created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_loudness_samples_station ON station_loudness_samples(station_id, created_at DESC);

-- 为 stations 表增加众包样本累计计数（如果尚未存在）
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'stations' AND column_name = 'loudness_sample_count'
    ) THEN
        ALTER TABLE stations ADD COLUMN loudness_sample_count INTEGER DEFAULT 0;
    END IF;
END $$;
