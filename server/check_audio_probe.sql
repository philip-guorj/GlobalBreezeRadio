-- 只读检查：新列是否已就位，以及可复用样本规模
-- 单条语句、必定返回一行，保证 apply_sql.py 输出完整（psycopg2 多语句只返回最后一条）。
-- 用法: cd /tmp/audioprobe_deploy && PYTHONPATH=/home/ubuntu/radio/backend \
--        python3 apply_sql.py check_audio_probe.sql

SELECT
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'stations' AND column_name = 'audio_rms')          AS has_audio_rms,
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'stations'
        AND column_name = 'audio_probe_loudness_db')                        AS has_probe_loud,
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'stations' AND column_name = 'audio_probe_at')     AS has_probe_at,
    (SELECT count(*) FROM stations)                                          AS total,
    (SELECT count(*) FROM stations
      WHERE audio_analyzed_at IS NOT NULL AND loudness_db IS NOT NULL)      AS reuse_target;
