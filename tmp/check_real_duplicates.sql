-- 检查 user_id + station_id 在短时间内是否有重复记录
SELECT 
    user_id, station_id, count(*) as cnt, 
    min(played_at) as first_play, max(played_at) as last_play,
    max(duration) as max_duration
FROM user_history 
WHERE played_at > NOW() - INTERVAL '30 days'
GROUP BY user_id, station_id
HAVING count(*) > 1
ORDER BY cnt DESC
LIMIT 20;
