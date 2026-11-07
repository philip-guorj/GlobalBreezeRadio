-- ============================================================================
-- server/citycols.sql
-- 城市维度表（候选/语义参考）
--
-- 字段
-- ----
--  city_code    : 城市码。业务自定，不强求世界标准；建议 `国家码-城市` 的
--                 可读编码（如 CN-BJS），便于迁移识别与去重。
--  city_name    : 城市显示名（中文/英文任选，推荐中文）
--  state        : 所在省份/州名（冗余，便于不走 provincecols 的查询）
--  province     : 省份名（可与 state 一样）
--  countrycode  : 所属国家 ISO 码
--  el           : 经度（可选，若本职业务有经纬度）
--  tel          : 电话/联系方式（可选）
--  notes        : 备注（迁移源、候选来源等）
--
-- 规则
-- ----
-- * 城市维度的值主要来源是：stations.state 字段、站点名称/网址里的城市名、
--   以及 Nominatim 等地址反查。由于真实数据差歪斜，本表按「候选」处理：
--     - candidate   语义/词法匹配（state 是规范省名；名称里含城市名）
--     - fuzzy       模糊匹配（URL 碎片、缩写、大小写差异）
--   判定“候选太多（>3）”就回退到 candidate；若一个台同时是“美国”又是
--   “英国”，仍保留，不 drop。
-- * 若城市维度真实交付，需要大量人工/半自动清洗；本表默认按“候选值”保留。
--
-- 操作
-- ----
-- psql -f server/citycols.sql
-- -- 派生导出（需先有 stations 表且有字段 city_code / city_name 等）
-- -- INSERT INTO citycols (...)
-- ============================================================================

DROP TABLE IF EXISTS citycols CASCADE;

CREATE TABLE citycols (
    city_code    text NOT NULL,
    city_name    text NOT NULL,
    state        text,
    province     text,
    countrycode  char(2) NOT NULL,
    el           text,
    tel          text,
    notes        text,
    PRIMARY KEY (city_code, countrycode)
);

-- 辅助索引：按国家 / 城市名 / 省份过滤
CREATE INDEX IF NOT EXISTS idx_citycols_countrycode
    ON citycols (countrycode);
CREATE INDEX IF NOT EXISTS idx_citycols_city_name
    ON citycols (city_name);
CREATE INDEX IF NOT EXISTS idx_citycols_province
    ON citycols (province);

-- 触发器：同步 updated_at
CREATE OR REPLACE FUNCTION trg_citycols_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_citycols_updated_at
    BEFORE UPDATE ON citycols
    FOR EACH ROW EXECUTE FUNCTION trg_citycols_updated_at();

-- 案例：从 stations 迁移（伪代码，实际需先做匹配）
-- INSERT INTO citycols (city_code, city_name, state, province, countrycode, notes)
-- SELECT
--     CONCAT(UPPER(s.countrycode), '-', split_part(s.state, ' ', 1)),
--     s.state,
--     s.state,
--     s.state,
--     s.countrycode,
--     'candidate/fuzzy'
-- FROM stations s
-- WHERE s.state <> '';
