-- 多设备登录：同一账号允许多个有效 token 并存
-- ============================================================
-- 背景：users.token 是「单列单 token」，同账号在第二台设备登录会立刻覆盖它，
--       第一台设备的 token 随即失效（401 → 客户端清 token 并弹登录框）。
--       跨设备同步（收藏 / 分组）在此前提下名存实亡，所以先修这一层。
--
-- 兼容策略：
--   1) /auth/login 仍然照写 users.token —— 老客户端、老查询、admin 面板都不受影响；
--      同时在 user_tokens 里插一行。登录返回的 token 就是这一行。
--   2) 新增视图 br_active_tokens，把「users.token（兼容）」与「user_tokens（多设备）」
--      合并成一份有效 token 来源；各模块统一从这里查 token → user_id，
--      避免 server/ 里四处各写一份 SQL（api_server / auth_api / entitlement 都查过）。
--   3) 登出只删当前 token（user_tokens 对应行 + users.token 兼容清理）。
--
-- 幂等：全部 IF NOT EXISTS / CREATE OR REPLACE，可重复执行。

CREATE TABLE IF NOT EXISTS user_tokens (
    token        TEXT        PRIMARY KEY,
    user_id      INTEGER     NOT NULL,
    device_id    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_tokens_user    ON user_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_user_tokens_expires ON user_tokens (expires_at);

COMMENT ON TABLE user_tokens IS '多设备登录 token 表（users.token 之外的额外有效 token）';

-- 有效 token 统一视图（DISTINCT 去重：新登录时同一 token 会同时出现在两处）
CREATE OR REPLACE VIEW br_active_tokens AS
SELECT DISTINCT token, user_id FROM (
    SELECT token, id AS user_id
      FROM users
     WHERE token IS NOT NULL AND token_exp IS NOT NULL AND token_exp > NOW()
    UNION ALL
    SELECT token, user_id
      FROM user_tokens
     WHERE expires_at > NOW()
) t;

COMMENT ON VIEW br_active_tokens IS '有效 token → user_id 的唯一来源（users.token 兼容 + user_tokens 多设备）';
