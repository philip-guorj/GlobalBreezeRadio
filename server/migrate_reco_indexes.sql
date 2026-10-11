-- 推荐引擎性能索引（幂等）
-- 推荐画像/协同查询以 station_id 为核心 join，补齐索引避免全表扫描
CREATE INDEX IF NOT EXISTS idx_user_history_station ON user_history(station_id);
CREATE INDEX IF NOT EXISTS idx_user_favorites_station ON user_favorites(station_id);
