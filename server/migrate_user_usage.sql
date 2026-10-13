-- 用户行为追踪表
-- user_page_views: 每次页面访问记录
-- user_feature_events: 功能点击事件

CREATE TABLE IF NOT EXISTS user_page_views (
    id            BIGSERIAL PRIMARY KEY,
    user_id       VARCHAR(64),
    device_id     VARCHAR(128),
    ip_address    VARCHAR(64),
    page_url      VARCHAR(500) NOT NULL,
    page_title    VARCHAR(200),
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    browser       VARCHAR(32),
    ua            VARCHAR(300),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upv_created_at ON user_page_views (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upv_user_id ON user_page_views (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_upv_page_url ON user_page_views (page_url);

COMMENT ON TABLE user_page_views IS '用户页面访问记录';

CREATE TABLE IF NOT EXISTS user_feature_events (
    id            BIGSERIAL PRIMARY KEY,
    user_id       VARCHAR(64),
    device_id     VARCHAR(128),
    ip_address    VARCHAR(64),
    feature       VARCHAR(50) NOT NULL,
    target_id     VARCHAR(100),
    meta          TEXT,
    browser       VARCHAR(32),
    ua            VARCHAR(300),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ufe_created_at ON user_feature_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ufe_feature ON user_feature_events (feature);
CREATE INDEX IF NOT EXISTS idx_ufe_user_id ON user_feature_events (user_id) WHERE user_id IS NOT NULL;

COMMENT ON TABLE user_feature_events IS '用户功能事件记录';

-- user_usage_sessions: 会话活跃心跳表（前端每 30s 上报一次）
-- 驱动 admin 后台『当前在线』统计（近 3 分钟有心跳 = 在线）
CREATE TABLE IF NOT EXISTS user_usage_sessions (
    session_id      VARCHAR(64) PRIMARY KEY,
    user_id         VARCHAR(64),
    device_id       VARCHAR(128),
    page_url        VARCHAR(500),
    browser         VARCHAR(32),
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_active_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uus_active ON user_usage_sessions (last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_uus_user ON user_usage_sessions (user_id) WHERE user_id IS NOT NULL;

COMMENT ON TABLE user_usage_sessions IS '会话活跃心跳（近3分钟有心跳=在线）';

-- 授予 br_admin 访问权限（表由 postgres 创建时可能需要）
DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'br_admin') THEN
        GRANT ALL PRIVILEGES ON TABLE user_page_views TO br_admin;
        GRANT ALL PRIVILEGES ON TABLE user_feature_events TO br_admin;
        GRANT ALL PRIVILEGES ON TABLE user_usage_sessions TO br_admin;
        GRANT ALL PRIVILEGES ON SEQUENCE user_page_views_id_seq TO br_admin;
        GRANT ALL PRIVILEGES ON SEQUENCE user_feature_events_id_seq TO br_admin;
    END IF;
END $$;

-- 自动清理：保留最近 180 天的 page_views，365 天的 feature_events
-- 可通过 cron 每月执行：DELETE FROM user_page_views WHERE created_at < NOW() - INTERVAL '180 days';
