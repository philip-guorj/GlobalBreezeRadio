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

-- 为已有表添加 merged_user_id / merged_at 列（幂等）
-- 用途：匿名记录被并入账号 user_history 后打标（见 api_server.py 的 /me/history/merge-device），
--       保证「并入」可反复调用而不重复计入，同时保留匿名侧原始数据供统计使用。
ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS merged_user_id INTEGER;
ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS merged_at TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_anon_log_merged ON listening_anon_log(device_id, merged_user_id);
