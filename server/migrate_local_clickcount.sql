-- migrate_local_clickcount.sql
-- 2026-12-05：把「热度」拆成两段语义
--
-- 背景：
--   stations.clickcount 混了两种来源 ——
--     ① 新电台首次入库时带入的 radio-browser 累计点击量（这是对的，保留）
--     ② 本站真实的收听会话（每次 INSERT 历史记录时 +1）
--   两者混在一个字段里，导致首页「全球热播」排序的分母不一致：
--   本土台比值≈1.0，外部导入台可达 481~706 倍，榜单被外部点击量绑架。
--
-- 目标：
--   clickcount   → 只存 radio-browser 基线（外部来源）
--   local_clicks → 本站真实收听会话数（一次收听会话 = 一条历史记录 = +1）
--   heat         → 生成列 = clickcount + local_clicks，排序与展示统一用它
--
-- 回填口径：
--   历史上行数就是当初 +1 的次数（INSERT 才 +1，MERGE 不加），
--   故 local_clicks = user_history 行数 + listening_anon_log 行数；
--   同时从 clickcount 里扣掉同额，保证「总量不变、不重复计数」。
--   GREATEST(...,0) 兜底：少数小台 clickcount 小于本地会话数时钳到 0。
--
-- 备份：stations_clickcount_bak_20261205（迁移前快照，可回滚）

BEGIN;

CREATE TABLE IF NOT EXISTS stations_clickcount_bak_20261205 AS
SELECT id, clickcount FROM stations;

ALTER TABLE stations ADD COLUMN IF NOT EXISTS local_clicks INTEGER NOT NULL DEFAULT 0;

WITH u AS (
    SELECT station_id AS sid, count(*) AS n FROM user_history GROUP BY 1
), a AS (
    SELECT station_id AS sid, count(*) AS n FROM listening_anon_log GROUP BY 1
), agg AS (
    SELECT COALESCE(u.sid, a.sid) AS sid,
           COALESCE(u.n, 0) + COALESCE(a.n, 0) AS n
    FROM u FULL OUTER JOIN a ON u.sid = a.sid
)
UPDATE stations s
SET local_clicks = agg.n,
    clickcount   = GREATEST(COALESCE(s.clickcount, 0) - agg.n, 0)
FROM agg
WHERE s.id = agg.sid;

ALTER TABLE stations
    ADD COLUMN IF NOT EXISTS heat INTEGER
    GENERATED ALWAYS AS (COALESCE(clickcount, 0) + COALESCE(local_clicks, 0)) STORED;

CREATE INDEX IF NOT EXISTS idx_stations_heat ON stations (heat DESC NULLS LAST);

COMMIT;
