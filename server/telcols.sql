-- ============================================================================
-- server/telcols.sql
-- 运营商/网络维度表（候选/语义参考）
--
-- 字段
-- ----
--  tel_code     : 运营商/网络码。业务自定，建议 `国家码-规范名` 编码。
--  tel_name     : 运营商/网络显示名（中/英文）
--  network      : 广播网络名（如 iHeart、BreezeRadio，可选）
--  countrycode  : 所属国家 ISO 码
--  lang         : 主要语言（可选）
--  notes        : 备注（来源：网址、名称、语义匹配等）
--
-- 规则
-- ----
-- * 运营商/网络的原始线索：stations 里 `name`、`url`，以及 upstream
--   import 的 source 字段。由于“运营商”定义在不同产品侧差异很大，本表
--   按候选值保留：标注 candidate（语义：名称中含“中国移动/China Mobile”等）
--   与 fuzzy（URL 里的域名品牌模型），不做精准断言。
-- * 若候选过多（>3），回退到 candidate；模糊和语义同名台同时存在时保留。
--
-- 操作
-- ----
-- psql -f server/telcols.sql
-- ============================================================================

DROP TABLE IF EXISTS telcols CASCADE;

CREATE TABLE telcols (
    tel_code     text NOT NULL,
    tel_name     text NOT NULL,
    network      text,
    countrycode  char(2),
    lang         text,
    notes        text,
    PRIMARY KEY (tel_code, countrycode)
);

CREATE INDEX IF NOT EXISTS idx_telcols_countrycode
    ON telcols (countrycode);
CREATE INDEX IF NOT EXISTS idx_telcols_tel_name
    ON telcols (tel_name);

CREATE OR REPLACE FUNCTION trg_telcols_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER trg_telcols_updated_at
    BEFORE UPDATE ON telcols
    FOR EACH ROW EXECUTE FUNCTION trg_telcols_updated_at();

-- 案例：从 stations 迁移（伪代码）
-- INSERT INTO telcols (tel_code, tel_name, network, countrycode, notes)
-- SELECT
--     CONCAT(UPPER(s.countrycode), '-', coalesce(s.language, 'UNKNOWN')),
--     coalesce(s.language, 'UNKNOWN'),
--     NULL,
--     s.countrycode,
--     'candidate'
-- FROM stations s
-- WHERE s.language <> '';
