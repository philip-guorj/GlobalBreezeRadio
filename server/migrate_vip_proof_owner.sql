-- ============================================================
-- VIP 微信付款凭证：增加"提交时登录账号"快照列（6.17.7）
--
-- 背景：
--   * 凭证 5.1.1(v) 起允许匿名提交（user_id 可空，权益挂设备级）
--   * 匿名付款后运营在后台对账时"找不到用户邮箱"，无法把转账对应到账号
--   * 登录提交时按 uid 快照 users.name/email 进凭证行，后台据此开通/对账
--
-- 说明：
--   * owner_name/owner_email 仅在登录提交（user_id 非空）时有值；匿名提交为 NULL
--   * 匿名凭证靠 device_id + contact_email 对账（后台列表已展示）
--   * 服务端启动迁移 _run_startup_migrations 已内置同样 DDL，本脚本供手动/沙箱执行
--
-- 幂等：可重复执行
-- ============================================================
ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS owner_name VARCHAR(64);
ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS owner_email VARCHAR(254);

COMMENT ON COLUMN vip_payment_proofs.owner_name  IS '提交凭证时登录账号的昵称快照（匿名提交为 NULL）';
COMMENT ON COLUMN vip_payment_proofs.owner_email IS '提交凭证时登录账号的邮箱快照（匿名提交为 NULL；开通/对账以此为准）';
