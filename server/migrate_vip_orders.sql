-- ============================================================
-- VIP 充值流水统一表 vip_orders + user_entitlements.ref_code
-- 幂等：可重复执行
-- 用法: python3 apply_sql.py migrate_vip_orders.sql
--       python3 apply_sql.py migrate_vip_orders.sql --dry-run
-- ============================================================

-- 统一充值/发放流水：Apple IAP / 微信充值 / 手动发放 / 邀请码 全部入此表，
-- 后台「充值记录」只查这一张表。历史数据用 backfill_vip_orders.py 灌入。
CREATE TABLE IF NOT EXISTS vip_orders (
    id              BIGSERIAL PRIMARY KEY,
    user_id         INTEGER NOT NULL,
    channel         TEXT NOT NULL,          -- apple_iap / google_play / wechat_pay / manual / invite_code
    platform        TEXT,                   -- ios / android / web（购买来源端 / 实际 App 端）
    order_no        TEXT,                   -- 外部交易号 / 微信转账单号 / 手动标记
    product_id      TEXT,
    amount          NUMERIC(10,2),          -- 实付金额；非付费渠道为 NULL
    currency        TEXT,
    vip_days        INTEGER,                -- 发放的会员天数
    vip_expires_at  TIMESTAMPTZ,
    status          TEXT NOT NULL DEFAULT 'success',  -- success/pending/rejected/revoked
    operator        TEXT,                   -- 手动操作的管理员标识
    raw_json        JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vip_orders_user ON vip_orders(user_id);
CREATE INDEX IF NOT EXISTS idx_vip_orders_channel ON vip_orders(channel);

-- 记录用掉的邀请码文本，便于后台展示「哪个邀请码」
ALTER TABLE user_entitlements ADD COLUMN IF NOT EXISTS ref_code TEXT;

-- 权限（与 user_usage 迁移保持一致；角色不存在时跳过）
DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'br_admin') THEN
        GRANT ALL PRIVILEGES ON TABLE vip_orders TO br_admin;
        GRANT ALL PRIVILEGES ON SEQUENCE vip_orders_id_seq TO br_admin;
    END IF;
END $$;
