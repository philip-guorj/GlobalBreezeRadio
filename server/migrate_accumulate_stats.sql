-- BR 音频分析 — 累计统计迁移
-- 在 stations 表新增累计统计字段，支持多次分析结果累加

-- 1. 音频内容类型累计统计（JSONB 格式）
--    示例: {"speech": 5, "music": 2, "mixed": 1, "silence": 0, "total": 8}
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_content_stats JSONB;

-- 2. 累计分析次数
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_analysis_count INTEGER DEFAULT 0;

-- 3. 如果已有 audio_type 数据的电台，初始化统计（兼容已有数据）
UPDATE stations
SET audio_content_stats = jsonb_build_object(
    COALESCE(audio_type, 'mixed'), 1,
    'total', 1
),
    audio_analysis_count = 1
WHERE audio_type IS NOT NULL
  AND audio_content_stats IS NULL;

-- 索引
CREATE INDEX IF NOT EXISTS idx_stations_audio_analysis_count ON stations (audio_analysis_count);
