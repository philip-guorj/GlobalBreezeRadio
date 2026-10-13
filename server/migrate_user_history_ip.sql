-- 给 user_history 表增加 IP 地址列
ALTER TABLE user_history ADD COLUMN IF NOT EXISTS ip_address VARCHAR(45);
