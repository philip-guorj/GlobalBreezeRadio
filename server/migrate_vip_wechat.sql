-- ============================================================
-- VIP 微信支付凭证（安卓专属；iOS 走 Apple IAP）
-- 幂等：可重复执行
-- 用法: python3 apply_sql.py migrate_vip_wechat.sql
--       python3 apply_sql.py migrate_vip_wechat.sql --dry-run
-- ============================================================

-- 付款凭证审核表：用户上传的微信支付截图 + OCR 结果 + 审核状态
-- 发放权益仍写入已有的 user_entitlements（source='wechat_pay'），
-- 此处只做"凭证流水 + 人工审核"记录，保证可审计、可防重放。
CREATE TABLE IF NOT EXISTS vip_payment_proofs (
    id               BIGSERIAL PRIMARY KEY,
    user_id          INTEGER NOT NULL,
    platform         TEXT NOT NULL DEFAULT 'android',
    transfer_no      TEXT NOT NULL,                 -- 微信转账单号（业务唯一，防重放）
    amount           NUMERIC(10,2),
    payee            TEXT,                          -- OCR 识别的收款人（弱校验）
    method           TEXT,                          -- 支付方式
    raw_json         JSONB,                         -- Agnes OCR 原始返回
    screenshot_path  TEXT,                          -- 私有目录路径（不暴露公网）
    status           TEXT NOT NULL DEFAULT 'pending',  -- pending/verified/rejected
    review_note      TEXT,
    reviewed_by      TEXT,
    reviewed_at      TIMESTAMPTZ,
    vip_expires_at   TIMESTAMPTZ,                   -- 发放后的会员到期时间
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 转账单号唯一：同一张截图 / 同一个单号只能成功提交一次（防重放薅羊毛）
CREATE UNIQUE INDEX IF NOT EXISTS uq_proof_transfer
    ON vip_payment_proofs (transfer_no);

CREATE INDEX IF NOT EXISTS idx_proof_user
    ON vip_payment_proofs (user_id);

CREATE INDEX IF NOT EXISTS idx_proof_status
    ON vip_payment_proofs (status);
