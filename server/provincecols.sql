-- ============================================================================
-- server/provincecols.sql
-- 省份/州维度表（候选/语义参考）
--
-- 字段
-- ----
--  province_code : 省份码。业务自定，建议 `国家码-简写` 编码。
--  province_name : 省份/州显示名（中文/英文）
--  countrycode   : 所属国家 ISO 码
--  notes         : 备注
--
-- 规则
-- ----
-- * 省份/州维度主要来源是 stations.state 字段。中国（含港澳台）有规范
--   别名表（CN_STATES）做归并；其他国家州值分散（美 422 种），逐国建表
--   收益低，原样保留为候选。
-- * 国家/城市一样，不轻言精准：标注 candidate（语义）与 fuzzy（模糊）；
--   候选 >3 时回退 candidate；同名台保留不 drop。
--
-- 操作
-- ----
-- psql -f server/provincecols.sql
-- ============================================================================

DROP TABLE IF EXISTS provincecols CASCADE;

CREATE TABLE provincecols (
    province_code text NOT NULL,
    province_name text NOT NULL,
    countrycode   char(2) NOT NULL,
    notes         text,
    PRIMARY KEY (province_code, countrycode)
);

CREATE INDEX IF NOT EXISTS idx_provincecols_countrycode
    ON provincecols (countrycode);
CREATE INDEX IF NOT EXISTS idx_provincecols_province_name
    ON provincecols (province_name);

CREATE OR REPLACE FUNCTION trg_provincecols_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_provincecols_updated_at
    BEFORE UPDATE ON provincecols
    FOR EACH ROW EXECUTE FUNCTION trg_provincecols_updated_at();

-- 案例：从 stations 迁移（伪代码，中国侧遵循 CN_STATES 归并）
-- INSERT INTO provincecols (province_code, province_name, countrycode, notes)
-- SELECT
--     'CN-' || p,
--     p,
--     'CN',
--     'candidate'
-- FROM (VALUES
--     ('Beijing'), ('Tianjin'), ('Hebei'), ('Shanxi'), ('Inner Mongolia'),
--     ('Liaoning'), ('Jilin'), ('Heilongjiang'), ('Shanghai'), ('Jiangsu'),
--     ('Zhejiang'), ('Anhui'), ('Fujian'), ('Jiangxi'), ('Shandong'),
--     ('Henan'), ('Hubei'), ('Hunan'), ('Guangdong'), ('Guangxi'),
--     ('Hainan'), ('Chongqing'), ('Sichuan'), ('Guizhou'), ('Yunnan'),
--     ('Tibet'), ('Shaanxi'), ('Gansu'), ('Qinghai'), ('Ningxia'),
--     ('Xinjiang'), ('Hong Kong'), ('Macau'), ('Taiwan')
-- ) AS t(p)
-- WHERE EXISTS (SELECT 1 FROM stations WHERE countrycode = 'CN');
