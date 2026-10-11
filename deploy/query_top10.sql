SELECT s.name AS station_name, s.country, s.language,
       ROUND(SUM(d.duration) / 60.0, 1) AS total_minutes,
       COUNT(*) AS play_count
FROM (
    SELECT station_id, duration FROM listening_anon_log
    WHERE played_at > NOW() - INTERVAL '7 days'
    UNION ALL
    SELECT station_id, duration FROM user_history
    WHERE played_at > NOW() - INTERVAL '7 days'
) d
LEFT JOIN stations s ON d.station_id = s.id
WHERE s.id IS NOT NULL
GROUP BY s.id, s.name, s.country, s.language
ORDER BY total_minutes DESC LIMIT 10;