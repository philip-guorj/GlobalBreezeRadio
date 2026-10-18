-- ============================================================
-- station_reports 电台举报表（2026-10-18 新增）
-- 背景：App Store 审核要求对第三方电台内容提供「举报」渠道（1.2 内容治理）。
-- 用户在播放详情页一键举报，落到本表，人工在 admin 后台跟进处理。
-- 设计：
--   * 匿名可用：只需播放器持有的 device_id，不要求登录；
--   * 唯一索引 (station_uuid, device_id) 保证同一设备对同一电台仅记录一次，
--     重复提交由服务端捕 UniqueViolation 后返回幂等提示；
--   * ip_address 仅内部风控使用，不下发到任何前端接口。
-- 幂等：重复执行安全（CREATE IF NOT EXISTS + 条件建索引）。
-- ============================================================
CREATE TABLE IF NOT EXISTS station_reports (
    id             BIGSERIAL PRIMARY KEY,
    station_uuid   VARCHAR(64)  DEFAULT '',     -- Radio Browser 的 station_uuid
    station_id     INTEGER,                     -- 本站 stations.id（可为空：可能举报的是未收录台）
    station_name   VARCHAR(300) DEFAULT '',
    reason         VARCHAR(32) NOT NULL,        -- nsfw / violence / copyright / broken / other
    detail         VARCHAR(500) DEFAULT '',     -- 用户补充说明（可选，已由服务端截断）
    contact_email  VARCHAR(254) NOT NULL DEFAULT '',  -- 举报人联系邮箱（必填，处理结果反馈用）
    device_id      VARCHAR(64)  DEFAULT '',     -- 前端 br_device_id（匿名维度）
    ip_address     VARCHAR(45)  DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'pending',  -- pending / verified / handled / feedbacked / closed / dismissed
    review_note    TEXT,
    reviewed_at    TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_station_reports_status
    ON station_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_station_reports_station
    ON station_reports (station_uuid);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'uq_station_reports_device') THEN
        CREATE UNIQUE INDEX uq_station_reports_device
            ON station_reports (station_uuid, device_id)
            WHERE station_uuid <> '' AND device_id <> '';
    END IF;
END $$;

-- ============================================================
-- v2（2026-10-18 第二批）：状态六态流转 + 联系邮箱
--   * status 六态：pending 待处理 / verified 已核实 / handled 已处置 /
--     feedbacked 已反馈 / closed 处理完毕 / dismissed 已驳回（误报）
--   * 旧值一次性迁移：processed → handled
--   * contact_email：举报人联系邮箱（提交举报时必填，用于把处理结果反馈给举报人）
-- 全部幂等，可重复执行。
-- ============================================================
ALTER TABLE station_reports
    ADD COLUMN IF NOT EXISTS contact_email VARCHAR(254) NOT NULL DEFAULT '';
UPDATE station_reports SET status = 'handled' WHERE status = 'processed';
