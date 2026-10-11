-- 电台分享记录表
-- 记录谁（用户/IP）在什么时间分享了哪个电台
CREATE TABLE IF NOT EXISTS station_share_log (
    id BIGSERIAL PRIMARY KEY,
    ip_address VARCHAR(45),
    user_id INTEGER,
    station_uuid VARCHAR(64) NOT NULL,
    short_code VARCHAR(20),
    shared_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_share_log_ip ON station_share_log(ip_address);
CREATE INDEX IF NOT EXISTS idx_share_log_user ON station_share_log(user_id);
CREATE INDEX IF NOT EXISTS idx_share_log_station ON station_share_log(station_uuid);
CREATE INDEX IF NOT EXISTS idx_share_log_time ON station_share_log(shared_at);
