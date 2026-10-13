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
