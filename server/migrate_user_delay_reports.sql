-- user_delay_reports: 用户播放延迟上报表
-- 每次用户播放电台时，前端上报实际连接延迟
-- 服务端聚合多人数据取中位数，作为电台的真实延迟值
CREATE TABLE IF NOT EXISTS user_delay_reports (
    id SERIAL PRIMARY KEY,
    station_uuid VARCHAR(36) NOT NULL,
    delay_ms INTEGER NOT NULL,
    success BOOLEAN NOT NULL DEFAULT true,
    source VARCHAR(32) DEFAULT 'playback',
    client_ip VARCHAR(45) DEFAULT '',
    reported_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delay_reports_station ON user_delay_reports(station_uuid);
CREATE INDEX IF NOT EXISTS idx_delay_reports_time ON user_delay_reports(reported_at);
