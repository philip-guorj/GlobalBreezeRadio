-- 邀请码表：用于「邀请码送免费 VIP」活动
-- 用法示例（生成一张 30 天、仅可用 1 次的邀请码）：
--   INSERT INTO invite_codes (code, vip_days, quota)
--   VALUES ('WELCOME30', 30, 1);
-- 批量生成 N 张可在此脚本后用随机串 INSERT，或由运营后台写入。

CREATE TABLE IF NOT EXISTS invite_codes (
    code         TEXT PRIMARY KEY,                       -- 邀请码（建议大写，兑换时统一 upper）
    vip_days     INTEGER NOT NULL DEFAULT 30,           -- 兑换后赠送的 VIP 天数
    quota        INTEGER NOT NULL DEFAULT 1,            -- 该码最大可兑换次数（1=单次）
    used_count   INTEGER NOT NULL DEFAULT 0,            -- 已兑换次数（原子递增）
    active       BOOLEAN NOT NULL DEFAULT TRUE,         -- 是否启用
    created_by   INTEGER,                               -- 创建者用户 id（可选，留空为系统）
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ,                           -- 邀请码自身有效期（NULL=永久有效）
    note         TEXT                                   -- 备注（如活动名）
);

CREATE INDEX IF NOT EXISTS idx_invite_active ON invite_codes (active);
CREATE INDEX IF NOT EXISTS idx_invite_code_active ON invite_codes (code, active);

-- 说明：
-- 1) 兑换逻辑见 server/entitlement.py: redeem_invite_code()
--    原子认领：UPDATE ... SET used_count=used_count+1 WHERE code=? AND active
--              AND used_count<quota AND (expires_at IS NULL OR expires_at>NOW()) RETURNING vip_days
--    认领成功后才写入 user_entitlements(source='invite_code')，并失效 VIP 缓存。
-- 2) 会员判定沿用既有规则：user_entitlements.is_active=TRUE 且
--    (expires_at IS NULL OR expires_at>NOW())。邀请码发放亦写此表，故 Apple/网页/邀请
--    三种来源的会员在任意端（iOS/Web/Android）通用。
-- 3) 部署：将本文件交给 apply_sql.py / 运维在数据库执行一次即可（IF NOT EXISTS 幂等）。
