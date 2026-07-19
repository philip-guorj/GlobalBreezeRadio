-- 统计总收听记录数
SELECT count(*) as total FROM user_history;

-- 统计重复记录数量（按 station_id + user_id + session_id 分组，只保留时长）
SELECT
    station_id,
    user_id,
    session_id,
    COUNT(*) as dup_count
FROM user_history
GROUP BY station_id, user_id, session_id
HAVING COUNT(*) > 1;

-- 显示具体重复记录示例
SELECT
    a.*,
    b.id as dup_id,
    b.duration as dup_duration
FROM user_history a
JOIN user_history b ON
    b.user_id = a.user_id AND
    b.station_id = a.station_id AND
    b.session_id = a.session_id AND
    b.id < a.id
ORDER BY a.user_id, a.station_id, a.session_id, a.id
LIMIT 10;
