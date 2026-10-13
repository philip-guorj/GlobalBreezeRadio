-- 清理 user_history 中的重复记录：同一用户、同一电台、30分钟内只保留最后一条（时长最大）
-- 执行前先备份！此操作不可逆

-- 1. 先查看有多少重复记录
SELECT user_id, station_id, COUNT(*) as cnt, MAX(duration) as max_dur
FROM user_history
WHERE played_at > NOW() - INTERVAL '30 days'
GROUP BY user_id, station_id, DATE_TRUNC('hour', played_at)
HAVING COUNT(*) > 1
ORDER BY cnt DESC
LIMIT 20;

-- 2. 合并重复记录（保留时长最大的，删除其余）
-- 使用 CTE 标记要删除的记录
WITH ranked AS (
    SELECT id, user_id, station_id, duration, played_at,
           ROW_NUMBER() OVER (
               PARTITION BY user_id, station_id, DATE_TRUNC('hour', played_at)
               ORDER BY duration DESC, played_at DESC
           ) as rn
    FROM user_history
    WHERE played_at > NOW() - INTERVAL '30 days'
)
DELETE FROM user_history
WHERE id IN (
    SELECT id FROM ranked WHERE rn > 1
);

-- 3. 查看清理结果
SELECT COUNT(*) as remaining_records FROM user_history;
