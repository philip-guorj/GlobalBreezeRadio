-- user_history 表新增 client 字段，用于区分客户端来源
-- 执行方式: sudo -u postgres psql -d radiobreeze -f migrate_user_history_client.sql

-- 1. 新增 client 字段
ALTER TABLE user_history ADD COLUMN IF NOT EXISTS client VARCHAR(32) DEFAULT '';

-- 2. 添加注释
COMMENT ON COLUMN user_history.client IS '客户端来源：web（网站）、radio-pwa（寰宇听风）、breezeradio（BreezeRadio）';

-- 3. 同样为匿名记录表添加
ALTER TABLE listening_anon_log ADD COLUMN IF NOT EXISTS client VARCHAR(32) DEFAULT '';

COMMENT ON COLUMN listening_anon_log.client IS '客户端来源：web（网站）、radio-pwa（寰宇听风）、breezeradio（BreezeRadio）';