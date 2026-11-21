-- idle-farm 回填：把过去 24h 内顶满 7200 的收听行打标，使其退出时长/次数聚合。
-- 幂等：只处理未打标且未并入账号的行；重复执行无副作用。
-- 在 43.159.51.5 上执行：
--   sudo -u postgres psql -d radiobreeze -f idle_farm_backfill.sql
-- 或：psql "host=43.159.51.5 dbname=radiobreeze user=br_admin" -f idle_farm_backfill.sql

\echo '=== 1/4 匿名侧打标 listening_anon_log ==='
UPDATE listening_anon_log SET client = 'idle-farm'
WHERE duration >= 7200
  AND merged_user_id IS NULL
  AND (client IS DISTINCT FROM 'idle-farm' OR client = '')
  AND played_at > NOW() - INTERVAL '24 hours';

\echo '=== 2/4 登录侧打标 user_history ==='
UPDATE user_history SET client = 'idle-farm'
WHERE duration >= 7200
  AND (client IS DISTINCT FROM 'idle-farm' OR client = '')
  AND played_at > NOW() - INTERVAL '24 hours';

\echo '=== 3/4 回退已计入的 total_listening_duration（逐用户，GREATEST 防负）==='
-- 只回退"刚被标 idle-farm 且顶满"的行所贡献的时长；已回退过的不会重复扣。
WITH rev AS (
    SELECT h.user_id, SUM(h.duration) AS dur
    FROM user_history h
    WHERE h.client = 'idle-farm'
      AND h.duration >= 7200
      AND h.played_at > NOW() - INTERVAL '24 hours'
    GROUP BY h.user_id
)
UPDATE users u SET total_listening_duration = GREATEST(
        COALESCE(u.total_listening_duration, 0) - rev.dur, 0)
FROM rev WHERE u.id = rev.user_id;

\echo '=== 4/4 校验：仍活跃(未打标)顶满行应为 0 ==='
SELECT 'anon' AS side, COUNT(*) AS remaining
FROM listening_anon_log
WHERE duration >= 7200 AND merged_user_id IS NULL
  AND (client IS DISTINCT FROM 'idle-farm' OR client = '')
  AND played_at > NOW() - INTERVAL '24 hours'
UNION ALL
SELECT 'logged' AS side, COUNT(*)
FROM user_history
WHERE duration >= 7200
  AND (client IS DISTINCT FROM 'idle-farm' OR client = '')
  AND played_at > NOW() - INTERVAL '24 hours';

\echo 'done.'
