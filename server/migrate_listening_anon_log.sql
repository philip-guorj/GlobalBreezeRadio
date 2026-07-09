-- 匿名收听记录表
-- 记录未登录用户的收听行为，按 IP 地址和 device_id 追踪
CREATE TABLE IF NOT EXISTS listening_anon_log (
    id BIGSERIAL PRIMARY KEY,
    ip_address VARCHAR(45) NOT NULL,
    device_id VARCHAR(64) DEFAULT '',
    station_id INTEGER NOT NULL,
    duration INTEGER NOT NULL DEFAULT 0,
    source VARCHAR(20) NOT NULL DEFAULT 'play',
    played_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- 索引：按 IP 查询
CREATE INDEX IF NOT EXISTS idx_anon_log_ip ON listening_anon_log(ip_address);
-- 索引：按电台查询
CREATE INDEX IF NOT EXISTS idx_anon_log_station ON listening_anon_log(station_id);
-- 索引：按时间范围查询
CREATE INDEX IF NOT EXISTS idx_anon_log_played ON listening_anon_log(played_at);
-- 索引：按设备 UUID 查询
CREATE INDEX IF NOT EXISTS idx_anon_log_device ON listening_anon_log(device_id);
-- 复合索引：IP + 电台（常用查询模式）
CREATE INDEX IF NOT EXISTS idx_anon_log_ip_station ON listening_anon_log(ip_address, station_id);

-- 为已有表添加 device_id 列（幂等：列已存在时忽略）
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='listening_anon_log' AND column_name='device_id'
    ) THEN
        ALTER TABLE listening_anon_log ADD COLUMN device_id VARCHAR(64) DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_anon_log_device ON listening_anon_log(device_id);
    END IF;
END $$;
