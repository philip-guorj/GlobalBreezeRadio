-- 为 user_history 表添加 session_id 列，用于精确合并同一播放会话的记录
-- 每次播放开始时前端生成唯一 session_id，同一会话的所有上报只保留一条记录

ALTER TABLE user_history ADD COLUMN IF NOT EXISTS session_id VARCHAR(32);

-- 创建索引加速按 session_id 查询
CREATE INDEX IF NOT EXISTS idx_user_history_session_id ON user_history(user_id, station_id, session_id) WHERE session_id IS NOT NULL AND session_id != '';

-- 为 listening_anon_log 也添加 session_id 支持
ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS session_id VARCHAR(32);
CREATE INDEX IF NOT EXISTS idx_anon_log_session_id ON listening_anon_log(ip_address, station_id, session_id) WHERE session_id IS NOT NULL AND session_id != '';
