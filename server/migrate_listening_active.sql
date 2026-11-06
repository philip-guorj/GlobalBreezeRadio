-- ============================================================
-- listening_active: 实时收听活跃会话表（范围 B：Node proxy + CF Worker）
--
-- 各音频转发点（proxy-server / cf-worker）在转发音频期间，周期性 upsert 一行
-- （ON CONFLICT 更新 last_seen）。admin 仪表盘读「最近 90s 内活跃」即得
-- 当前在线收听估算 —— 口径为「流经 proxy/CF 的下界」（直连第三方台不计入）。
--
-- 写入方：br-api 端点 POST /api/telemetry/active（本仓 server/api_server.py），
-- 由 proxy-server（Node）与 cf-worker（CF）带 X-Br-Telemetry-Key 调用。
-- 读取方：admin_server.py get_realtime_listeners()。
-- ============================================================

CREATE TABLE IF NOT EXISTS listening_active (
    session_key  TEXT PRIMARY KEY,             -- source|client_ip|url
    source       TEXT NOT NULL,                -- 'proxy' | 'cf'
    client_ip    TEXT NOT NULL,
    url          TEXT,
    url_host     TEXT,
    station_uuid TEXT,
    last_seen    TIMESTAMP NOT NULL DEFAULT NOW(),
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_la_last_seen ON listening_active(last_seen);

-- 兜底清理：只保留近 1 天活跃会话（历史实时态无意义，防表膨胀）。
-- 幂等：可被 cron / 启动 ensure 反复执行。
DELETE FROM listening_active WHERE last_seen < NOW() - INTERVAL '1 day';
