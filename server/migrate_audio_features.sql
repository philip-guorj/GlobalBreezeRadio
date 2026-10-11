-- BR 音频特征分析 — 数据库迁移
-- 为 stations 表新增音频特征字段
-- 新建 user_preferences 表（用邮箱做标识）

-- =============================================
-- 1. stations 新增字段
-- =============================================
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_type TEXT;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_energy REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_pitch REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_speech_ratio REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_tempo REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_flux REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_analyzed_at TIMESTAMP;

-- =============================================
-- 2. 新建 user_preferences 表
-- =============================================
CREATE TABLE IF NOT EXISTS user_preferences (
    user_email          TEXT PRIMARY KEY,
    preferred_audio_type TEXT DEFAULT 'mixed',
    preferred_energy    REAL DEFAULT 0.5,
    preferred_pitch     REAL DEFAULT 2000.0,
    preferred_speech_ratio REAL DEFAULT 0.3,
    preferred_character TEXT DEFAULT 'neutral' CHECK (preferred_character IN ('calm', 'energetic', 'neutral')),
    analyzed_stations_count INTEGER DEFAULT 0,
    last_updated        TIMESTAMP DEFAULT NOW()
);

-- 索引：方便按音频特征查询
CREATE INDEX IF NOT EXISTS idx_stations_audio_type ON stations (audio_type);
CREATE INDEX IF NOT EXISTS idx_stations_audio_energy ON stations (audio_energy);
CREATE INDEX IF NOT EXISTS idx_stations_audio_pitch ON stations (audio_pitch);
