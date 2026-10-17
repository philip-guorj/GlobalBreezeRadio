-- 收藏电台分组 跨设备同步（服务端表）
-- ============================================================
-- 背景：分组原本只存 localStorage['radioFavGroups']（www/station-groups.js 注释明确写「不云同步」）。
--       这里补服务端存储，让同账号的多台设备看到同一份分组。
--
-- 设计要点（详见 docs/fav-groups-sync-plan.md）：
--   1) 纯新增表，不动 user_favorites / users 等既有结构 → 老客户端零影响。
--   2) 成员锚点统一用 stations.id（与 user_favorites.station_id 同体系）。
--      url 会变、radio-browser uuid 本地/服务端两套，都不能当主键。
--   3) deleted_at 是墓碑而不是硬删：删除也当成一次「发生在后的事件」，
--      否则「A 离线删组 / B 在线加成员」重连后会互相翻盘。
--   4) 所有时间戳由服务端 NOW() 产生，客户端回传的时间不参与裁决 → 免设备时钟偏差。
--   5) 没有「全量替换」语义：只按行 upsert，结构上杜绝 user_favorites/sync 那种
--      「空列表清空云端」的事故类型（那条路径现在靠 EMPTY_SYNC_GUARD 兜着）。
--
-- 幂等：全部 IF NOT EXISTS，可重复执行。

CREATE TABLE IF NOT EXISTS user_fav_groups (
    user_id     INTEGER          NOT NULL,
    group_id    TEXT             NOT NULL,   -- 客户端生成 'g_<ts36><rand>'，按 user_id 隔离
    name        TEXT             NOT NULL DEFAULT '分组',
    sort_order  DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ,                 -- 墓碑：解散分组
    PRIMARY KEY (user_id, group_id)
);

CREATE TABLE IF NOT EXISTS user_fav_group_items (
    user_id     INTEGER     NOT NULL,
    group_id    TEXT        NOT NULL,
    station_id  INTEGER     NOT NULL,
    added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ,                 -- 墓碑：移出分组
    PRIMARY KEY (user_id, group_id, station_id)
);

CREATE INDEX IF NOT EXISTS idx_ufg_user         ON user_fav_groups (user_id);
CREATE INDEX IF NOT EXISTS idx_ufg_user_deleted ON user_fav_groups (user_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_ufgi_user        ON user_fav_group_items (user_id);
CREATE INDEX IF NOT EXISTS idx_ufgi_group       ON user_fav_group_items (user_id, group_id);
CREATE INDEX IF NOT EXISTS idx_ufgi_deleted     ON user_fav_group_items (user_id, deleted_at);

COMMENT ON TABLE user_fav_groups      IS '用户收藏分组（跨设备同步；仅 owner 可读，不参与推荐/统计）';
COMMENT ON TABLE user_fav_group_items IS '分组内电台（station_id 锚定 stations.id；deleted_at 为墓碑）';
