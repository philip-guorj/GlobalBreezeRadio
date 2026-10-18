-- ============================================================================
-- VIP 用户管理（后台 /admin/vip）——只读聚合视图
--
-- 设计口径（重要）：
--   * 会员状态的唯一真源是 user_entitlements（is_active + expires_at），本视图
--     只做「聚合展示」，不落任何状态、不可写；严禁另建 vip_users 物理表，
--     否则出现双真源、必然漂移。
--   * 一行 = 一个「已有会员权益」或「提交过付款凭证」的用户（含已过期/已撤销，
--     便于复购运营与对账）；无权益也无凭证的普通用户不在视图内。
--   * 付款信息取该用户最近一条微信凭证（vip_payment_proofs）。
--
-- 执行：python3 apply_vip_admin_sql.py
-- ============================================================================

CREATE OR REPLACE VIEW v_vip_users AS
SELECT
    u.id                                                      AS user_id,
    u.email,
    u.name,
    u.device_id,
    u.created_at                                              AS registered_at,
    u.last_login,
    -- ===== 会员状态（只看 is_active 的权益）=====
    COALESCE(e.vip_active, FALSE)                             AS vip_active,
    COALESCE(e.vip_permanent, FALSE)                          AS vip_permanent,
    CASE WHEN e.vip_permanent THEN NULL ELSE e.expires_at END AS expires_at,
    CASE
        WHEN e.vip_permanent THEN NULL
        WHEN e.expires_at IS NULL THEN NULL
        ELSE GREATEST(0, CEIL(EXTRACT(EPOCH FROM (e.expires_at - NOW())) / 86400))::int
    END                                                       AS remaining_days,
    CASE
        WHEN e.vip_permanent THEN 'permanent'
        WHEN e.vip_active AND e.expires_at <= NOW() + INTERVAL '7 days' THEN 'expiring'
        WHEN e.vip_active THEN 'active'
        WHEN e.has_active_expired THEN 'expired'
        WHEN e.has_revoked THEN 'revoked'
        ELSE 'none'
    END                                                       AS vip_status,
    COALESCE(e.active_entitlements, 0)                        AS active_entitlements,
    COALESCE(e.total_entitlements, 0)                         AS total_entitlements,
    e.sources,
    e.platforms,
    e.first_grant_at,
    e.last_change_at,
    -- ===== 最近一条微信付款凭证（对账用）=====
    p.id                                                      AS proof_id,
    p.transfer_no,
    p.amount                                                  AS proof_amount,
    p.payee,
    p.method                                                  AS proof_method,
    p.status                                                  AS proof_status,
    p.screenshot_path,
    p.created_at                                               AS proof_at
FROM users u
LEFT JOIN LATERAL (
    SELECT
        BOOL_OR(ue.is_active AND (ue.expires_at IS NULL OR ue.expires_at > NOW()))     AS vip_active,
        BOOL_OR(ue.is_active AND ue.expires_at IS NULL)                                AS vip_permanent,
        MAX(ue.expires_at)                                                             AS expires_at,
        BOOL_OR(ue.is_active AND ue.expires_at IS NOT NULL AND ue.expires_at <= NOW()) AS has_active_expired,
        BOOL_OR(NOT ue.is_active)                                                      AS has_revoked,
        COUNT(*) FILTER (WHERE ue.is_active)                                           AS active_entitlements,
        COUNT(*)                                                                       AS total_entitlements,
        STRING_AGG(DISTINCT ue.source, '+' ORDER BY ue.source)                         AS sources,
        STRING_AGG(DISTINCT ue.platform, '+' ORDER BY ue.platform)                     AS platforms,
        MIN(ue.created_at)                                                             AS first_grant_at,
        MAX(ue.updated_at)                                                             AS last_change_at
    FROM user_entitlements ue
    WHERE ue.user_id = u.id
) e ON TRUE
LEFT JOIN LATERAL (
    SELECT pp.id, pp.transfer_no, pp.amount, pp.payee, pp.method, pp.status,
           pp.screenshot_path, pp.created_at
    FROM vip_payment_proofs pp
    WHERE pp.user_id = u.id
    ORDER BY pp.created_at DESC
    LIMIT 1
) p ON TRUE
-- 注意：聚合子查询对「零权益」用户也会返回一行（COUNT=0），所以必须用 > 0 过滤，
-- 否则会把全部普通用户都算成「VIP 用户」。
WHERE e.total_entitlements > 0 OR p.id IS NOT NULL;

COMMENT ON VIEW v_vip_users IS
    'VIP 用户聚合视图（只读）：会员状态来自 user_entitlements（唯一真源），付款信息取最近一条微信凭证';
