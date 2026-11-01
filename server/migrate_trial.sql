-- ============================================================
-- 7天免费 VIP 体验（注册登录自动发放）建表脚本
-- 幂等：可重复执行。
-- 用法（服务器）: python3 apply_trial_sql.py
--
-- 说明：
--   · 沙箱 br-api-dev 与生产 br-api 共用同一 radiobreeze 库，
--     本脚本在目标库一次性建好两张表后，两端同时生效。
--   · 建表 = 改数据库结构，属「发放」动作，需用户明确指令后再执行。
-- ============================================================

-- 1) 试用发放台账：按「设备指纹」限 1 次（device_id 为主键），
--    记录该设备曾发给哪个账号、哪条权益，便于防薅 + 统计 + 吊销。
CREATE TABLE IF NOT EXISTS trial_grants (
    device_id      TEXT NOT NULL,
    user_id        INTEGER NOT NULL,
    email          TEXT NOT NULL,
    entitlement_id BIGINT,
    granted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_id)
);
CREATE INDEX IF NOT EXISTS idx_trial_grants_user ON trial_grants (user_id);
CREATE INDEX IF NOT EXISTS idx_trial_grants_created ON trial_grants (granted_at);

-- 2) 一次性邮箱域名黑名单：命中则不发放试用（仍可登录，只是没有 7 天 VIP）。
CREATE TABLE IF NOT EXISTS trial_blocked_domains (
    domain     TEXT PRIMARY KEY,
    added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note       TEXT
);

-- 3) 种子：常见一次性/匿名邮箱域名（可持续增删，改数据无需改代码）。
INSERT INTO trial_blocked_domains (domain, note) VALUES
    ('mailinator.com',            '一次性邮箱'),
    ('10minutemail.com',          '一次性邮箱'),
    ('10minmail.com',             '一次性邮箱'),
    ('guerrillamail.com',         '一次性邮箱'),
    ('guerrillamailblock.com',    '一次性邮箱'),
    ('sharklasers.com',           '一次性邮箱'),
    ('grr.la',                    '一次性邮箱'),
    ('tempail.com',               '一次性邮箱'),
    ('temp-mail.org',             '一次性邮箱'),
    ('tempmail.org',              '一次性邮箱'),
    ('tempmail.net',              '一次性邮箱'),
    ('throwawaymail.com',         '一次性邮箱'),
    ('disposablemail.com',        '一次性邮箱'),
    ('fakeinbox.com',             '一次性邮箱'),
    ('trashmail.com',             '一次性邮箱'),
    ('trash-mail.com',            '一次性邮箱'),
    ('maildrop.com',             '一次性邮箱'),
    ('getnada.com',               '一次性邮箱'),
    ('nada.email',                '一次性邮箱'),
    ('yopmail.com',              '一次性邮箱'),
    ('moic.ai',                   '一次性邮箱'),
    ('mailnesia.com',            '一次性邮箱'),
    ('inboxtemp.com',            '一次性邮箱'),
    ('mail.tm',                   '一次性邮箱'),
    ('tmpmail.org',              '一次性邮箱'),
    ('safetymail.info',         '匿名邮箱'),
    ('proton.me',               '匿名邮箱（可自选匿名邮箱名，常用于薅羊毛）'),
    ('tmail.in',                '一次性邮箱'),
    ('spam4.me',                '一次性邮箱')
ON CONFLICT (domain) DO NOTHING;
