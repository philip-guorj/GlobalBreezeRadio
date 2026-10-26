-- ============================================================
-- App Store 5.1.1(v) 修复：设备级权益（匿名购买支持）
-- 目的：允许未注册用户在 iOS 上直接购买 IAP，权益先挂在
--      device_id 上；用户后续注册/登录后可通过 attach 端点
--      将设备级权益迁移到账号级，实现多设备同步。
--
-- 执行: python3 apply_sql.py migrate_device_entitlements.sql
--       python3 apply_sql.py migrate_device_entitlements.sql --dry-run
--
-- 幂等：可重复执行
-- ============================================================

-- 1) 设备级权益（匿名购买场景）
--    与 user_entitlements 结构基本对齐，但以 device_id 代替 user_id。
--    一台设备同一笔订阅只保留一条记录，重复校验走 UPDATE。
CREATE TABLE IF NOT EXISTS device_entitlements (
    id                       BIGSERIAL PRIMARY KEY,
    device_id                TEXT NOT NULL,          -- br_device_id（本地 UUID）
    platform                 TEXT NOT NULL DEFAULT 'ios',
    source                   TEXT NOT NULL DEFAULT 'apple_iap',
    product_id               TEXT,
    original_transaction_id  TEXT,
    expires_at               TIMESTAMPTZ,            -- NULL 表示永久
    is_active                BOOLEAN NOT NULL DEFAULT TRUE,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_device_entitlement
    ON device_entitlements (device_id, platform, source, original_transaction_id);

CREATE INDEX IF NOT EXISTS idx_device_entitlement_dev
    ON device_entitlements (device_id);

CREATE INDEX IF NOT EXISTS idx_device_entitlement_tx
    ON device_entitlements (original_transaction_id);

CREATE INDEX IF NOT EXISTS idx_device_entitlement_expiry
    ON device_entitlements (expires_at);

-- 2) iap_transactions 表：匿名购买时也需记录 device_id（该列已在
--    migrate_iap_device.sql 中添加，此处兜底）
ALTER TABLE iap_transactions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);

-- 3) 设备级权益的 device_id 索引（iAP 交易流水）
CREATE INDEX IF NOT EXISTS idx_iap_tx_device
    ON iap_transactions (device_id);

-- 4) 微信通道：允许匿名付款（5.1.1(v)），user_id 可空 + 记录 device_id
ALTER TABLE vip_payment_proofs ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE vip_payment_proofs ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_proof_device
    ON vip_payment_proofs (device_id);
