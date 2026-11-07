-- ============================================================================
-- server/cityprovincecols.sql
-- 城市 -> 省份映射表
--
-- 字段
-- ----
--  city_code     : 城市码（与 citycols.city_code 一致）
--  province_code : 省份码（与 provincecols.province_code 一致）
--
-- 语义
-- ----
-- 把城市（可能已经是“市”级别）映射到省份/州，供省份过滤与“附近电台”优化。
-- 数据来源：主要是 Nominatim 反查／stations.state 中包含城市名时，按
-- 城市到省份的常识/字典映射。由于城市属省错综复杂（如“Dalian”属于
-- Liaoning、“Chongqing”是直辖市），本表按候选保留，不做精确断言。
--
-- 操作
-- ----
-- psql -f server/cityprovincecols.sql
-- ============================================================================

DROP TABLE IF EXISTS cityprovincecols CASCADE;

CREATE TABLE cityprovincecols (
    city_code     text NOT NULL,
    province_code text NOT NULL,
    PRIMARY KEY (city_code, province_code)
);

CREATE INDEX IF NOT EXISTS idx_cityprovincecols_province_code
    ON cityprovincecols (province_code);

CREATE OR REPLACE FUNCTION trg_cityprovincecols_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_cityprovincecols_updated_at
    BEFORE UPDATE ON cityprovincecols
    FOR EACH ROW EXECUTE FUNCTION trg_cityprovincecols_updated_at();

-- 案例：从城市名到省份的常识映射（伪代码）
-- INSERT INTO cityprovincecols (city_code, province_code)
-- SELECT
--     'CN-DAL',
--     'CN-LN'
-- WHERE EXISTS (SELECT 1 FROM cities WHERE city = 'Dalian');
