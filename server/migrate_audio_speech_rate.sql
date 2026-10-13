-- BR 语速检测 — 数据库迁移
-- 为 stations 表新增语速字段（SPM 音节/分钟）
-- 执行方式: psql -f migrate_audio_speech_rate.sql 或通过 Python 脚本执行

ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_speech_rate REAL;

-- 索引：方便按语速筛选电台（将来支持"慢速英语新闻"等场景）
CREATE INDEX IF NOT EXISTS idx_stations_audio_speech_rate ON stations (audio_speech_rate);
