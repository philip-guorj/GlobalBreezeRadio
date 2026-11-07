-- ============================================================================
-- server/remote_countries.sql
-- 前端“目标国家”候选列表（countrycode 的精简副本）
--
-- 用途
-- ----
-- 前端后台“接受源”筛选里，用户勾选「目标国家」。该列表需要独立一张表是
-- 为了（a）前端可直接点选而不必回传全部国家表；（b）按国家过滤时执行计划
-- 稳定且可与 indexes 同用；（c）后续可按热度 / 活跃度分页。
--
-- 语义
-- ----
-- 本表与 countrycode 同义或为其子集。选取「至少有一个采集状态为活跃」
-- 的国家，作为候选；若实在无数据，用国家标准词典的全部国家做兜底。
-- 派生关系：remote_countries <= countrycode（按 country 排序）。
--
-- 操作
-- ----
-- psql -f server/remote_countries.sql
-- 每次执行前 会 DROP + CASCADE 清理旧表/视图，保证重建干净。
-- ============================================================================

-- 清理：级联删除依赖本表的视图/函数（如有）
DROP TABLE IF EXISTS remote_countries CASCADE;

CREATE TABLE remote_countries (
    countrycode char(2) PRIMARY KEY,
    country     text NOT NULL,
    source      text NOT NULL DEFAULT 'remote',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 辅助索引：前端按国家名过滤
CREATE INDEX IF NOT EXISTS idx_remote_countries_country
    ON remote_countries (country);

-- 触发器：同步 updated_at
CREATE OR REPLACE FUNCTION trg_remote_countries_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_remote_countries_updated_at
    BEFORE UPDATE ON remote_countries
    FOR EACH ROW EXECUTE FUNCTION trg_remote_countries_updated_at();

-- 案例：从 countrycode 导出（需先有 countrycode 表）
-- INSERT INTO remote_countries (countrycode, country)
-- SELECT countrycode, country FROM countrycode
-- ORDER BY country;
