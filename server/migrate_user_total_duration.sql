-- 用户表新增收听总时长字段
-- 执行方式: psql -h <host> -U <user> -d <db> -f migrate_user_total_duration.sql

-- 1. 新增字段（如果不存在）
ALTER TABLE users ADD COLUMN IF NOT EXISTS total_listening_duration BIGINT DEFAULT 0;

-- 2. 从 user_history 表回填已有数据
UPDATE users u SET total_listening_duration = COALESCE((
    SELECT SUM(duration) FROM user_history WHERE user_id = u.id
), 0);

-- 3. 添加注释
COMMENT ON COLUMN users.total_listening_duration IS '用户累计收听总时长（秒）';