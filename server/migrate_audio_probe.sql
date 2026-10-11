-- BR 音频探测复用 — 数据库迁移
--
-- 目的: 让 analyze_audio_content.py 在同一次 15s@44.1kHz 解码中顺带产出
--       rms 与 volumedetect 平均响度，供 verify_audio.py 复用免二次解码，
--       最终把「出声验证 + 内容分类 + 响度测量」三路重复解码收敛为一路。
--
-- 安全性: 全部为可空附加列，不修改任何既有列的语义，也不改动既有判定逻辑。
--         回滚只需 DROP COLUMN，不影响 audio_type/loudness_db/lastcheckok。
--
-- 幂等: 全用 IF NOT EXISTS，可重复执行。

ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_rms REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_probe_loudness_db REAL;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS audio_probe_at TIMESTAMP;

COMMENT ON COLUMN stations.audio_rms IS
    '内容分析同路解码的全局 RMS(0~1)，供 verify_audio 复用判定是否出声';
COMMENT ON COLUMN stations.audio_probe_loudness_db IS
    '同路解码 volumedetect 的 mean_volume(dBFS)，独立于 loudness_db，不参与客户端增益';
COMMENT ON COLUMN stations.audio_probe_at IS
    'audio_rms / audio_probe_loudness_db 的取得时间（用于时效性判断）';
