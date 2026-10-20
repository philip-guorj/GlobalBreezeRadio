-- user_history / listening_anon_log 新增 client_version 字段（收听记录的客户端版本号）
-- 执行方式: sudo -u postgres psql -d radiobreeze -f migrate_user_history_client_version.sql
-- 注：api_server.py 启动迁移已含等价 ALTER，此文件供手工/人工兜底使用。

ALTER TABLE user_history ADD COLUMN IF NOT EXISTS client_version VARCHAR(24) DEFAULT '';
ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS client_version VARCHAR(24) DEFAULT '';

COMMENT ON COLUMN user_history.client_version IS '客户端版本号（如 6.7.18/1052）；老客户端不传为空串';
COMMENT ON COLUMN listening_anon_log.client_version IS '客户端版本号（如 6.7.18/1052）；老客户端不传为空串';
