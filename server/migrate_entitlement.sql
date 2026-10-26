-- ============================================================
-- 方案B：会员权益（entitlement）相关表
-- 幂等：可重复执行
-- 用法: python3 apply_sql.py migrate_entitlement.sql
--       python3 apply_sql.py migrate_entitlement.sql --dry-run
-- ============================================================

-- 1) 会员权益（账号级：iOS 购买的会员在 Web / Android 同样有效）
CREATE TABLE IF NOT EXISTS user_entitlements (
    id                       BIGSERIAL PRIMARY KEY,
    user_id                  INTEGER NOT NULL,
    platform                 TEXT NOT NULL DEFAULT 'ios',   -- 购买来源: ios/android/web
    source                   TEXT NOT NULL DEFAULT 'apple_iap', -- apple_iap/google_play/web_pay/manual
    product_id               TEXT,
    original_transaction_id  TEXT,
    expires_at               TIMESTAMPTZ,                   -- NULL 表示永久
    is_active                BOOLEAN NOT NULL DEFAULT TRUE,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一账号同一笔订阅只保留一条记录，重复校验走 UPDATE
CREATE UNIQUE INDEX IF NOT EXISTS uq_entitlement
    ON user_entitlements (user_id, platform, source, original_transaction_id);

CREATE INDEX IF NOT EXISTS idx_entitlement_user
    ON user_entitlements (user_id);

CREATE INDEX IF NOT EXISTS idx_entitlement_expiry
    ON user_entitlements (expires_at);


-- 2) IAP 交易流水（对账 / 防重复发放）
CREATE TABLE IF NOT EXISTS iap_transactions (
    id                       BIGSERIAL PRIMARY KEY,
    user_id                  INTEGER,
    platform                 TEXT NOT NULL,
    environment              TEXT,                          -- production / sandbox
    transaction_id           TEXT,
    original_transaction_id  TEXT,
    product_id               TEXT,
    purchase_date            TIMESTAMPTZ,
    expires_date             TIMESTAMPTZ,
    raw                      JSONB,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_iap_tx
    ON iap_transactions (platform, transaction_id);

CREATE INDEX IF NOT EXISTS idx_iap_tx_user
    ON iap_transactions (user_id);


-- 3) AI 每日配额（非会员在豁免平台如 Android 的用量控制）
CREATE TABLE IF NOT EXISTS ai_daily_usage (
    user_key    TEXT NOT NULL,          -- user:<id> 或 dev:<device_id>
    day         DATE NOT NULL,
    used        INTEGER NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_key, day)
);


-- 4) App Store Server Notifications V2 回调记录（幂等 + 审计）
--    Apple 会对同一事件重发（含 TEST 通知），且网络重试会导致重复到达；
--    notification_id（notificationUUID）唯一索引用于去重。
CREATE TABLE IF NOT EXISTS iap_notifications (
    id                       BIGSERIAL PRIMARY KEY,
    notification_id          TEXT NOT NULL,   -- notificationUUID
    notification_type        TEXT NOT NULL,   -- DID_RENEW / REFUND / REVOKE ...
    subtype                  TEXT,
    original_transaction_id  TEXT,
    action                   TEXT,            -- granted / revoked / ignored
    payload                  JSONB,
    received_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_iap_notification
    ON iap_notifications (notification_id);

CREATE INDEX IF NOT EXISTS idx_iap_notification_tx
    ON iap_notifications (original_transaction_id);


-- ============================================================
-- 5.1.1(v) 设备级权益兜底：若独立脚本 migrate_device_entitlements.sql
-- 尚未在目标库执行，此处一并创建（幂等），保证新部署一条 SQL 可用。
-- ============================================================

CREATE TABLE IF NOT EXISTS device_entitlements (
    id                       BIGSERIAL PRIMARY KEY,
    device_id                TEXT NOT NULL,
    platform                 TEXT NOT NULL DEFAULT 'ios',
    source                   TEXT NOT NULL DEFAULT 'apple_iap',
    product_id               TEXT,
    original_transaction_id  TEXT,
    expires_at               TIMESTAMPTZ,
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

ALTER TABLE iap_transactions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_iap_tx_device
    ON iap_transactions (device_id);
