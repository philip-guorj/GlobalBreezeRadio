-- ============================================================
-- App Store 5.1.1(v) 修复（微信通道）：允许未登录直接付款开通
--
-- 原先 vip_payment_proofs.user_id 为 NOT NULL 且提交必须登录，
-- 与「购买不得强制注册」冲突。改为：
--   * user_id 可空（匿名提交时为空）
--   * 新增 device_id 列，匿名付款的权益落到 device_entitlements
--   * contact_email 仍保留（仅作联系/发确认邮件用，不构成账号注册）
--
-- 幂等：可重复执行
-- 执行: python3 apply_device_entitlement_sql.py（已包含本文件）
--      或 python3 apply_sql.py migrate_vip_wechat_anon.sql
-- ============================================================

ALTER TABLE vip_payment_proofs ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);
ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS contact_email TEXT;

CREATE INDEX IF NOT EXISTS idx_proof_device
    ON vip_payment_proofs (device_id);
