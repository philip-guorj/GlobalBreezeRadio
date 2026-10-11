-- ============================================================
-- 电台图标本地化：抓取台账表
-- ============================================================
-- 背景：客户端 <img> 直连第三方 favicon 成功率仅约 57%（跨域被 CDN 拦截、
--       wikimedia 在国内网络完全不可达），且前端把单次失败放大为「整域名
--       24h 拉黑」。改为服务端预取 + CDN 静态分发。
--
-- 命名规则：/icons/{hash 前2位}/{hash}.{ext}，hash 为 favicon URL 的
--           确定性 FNV-1a 双 32 位哈希（共 16 位十六进制）。
--           前端 www/station-renderer.js 用同一算法构造路径 —— 所以
--           请求链路上完全不查这张表，本表只用于抓取台账、断点续跑
--           和运维排查。这也是本方案不需要改动 api_server.py 的原因：
--           接口返回的 station 对象无需新增字段，localStorage 里的
--           历史缓存对象同样能命中本地图标。
--
-- state 取值：
--   ok    —— 已成功落盘（ext=实际存储格式）
--   miss  —— 源站明确返回 4xx/5xx，或响应不是图片（判定为源已失效）
--   error —— 网络异常/超时/出口全失败（可重试）
--   skip  —— 主动跳过（当前为 SVG：Pillow 无法栅格化，保留原有回落行为）
-- ============================================================

CREATE TABLE IF NOT EXISTS station_icons (
    favicon_url  TEXT PRIMARY KEY,
    icon_hash    CHAR(16)    NOT NULL,
    ext          VARCHAR(8)  NOT NULL DEFAULT 'png',
    bytes        INTEGER     NOT NULL DEFAULT 0,
    state        VARCHAR(12) NOT NULL,
    via          VARCHAR(16),
    http_status  INTEGER,
    error        TEXT,
    fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_station_icons_state ON station_icons (state);

COMMENT ON TABLE  station_icons IS '电台图标预取台账：每行对应一个去重后的 favicon URL';
COMMENT ON COLUMN station_icons.icon_hash IS 'FNV-1a 双32位确定性哈希，前端同算法构造本地路径';
COMMENT ON COLUMN station_icons.via       IS '实际取到数据的出口：direct/tencent/render';
