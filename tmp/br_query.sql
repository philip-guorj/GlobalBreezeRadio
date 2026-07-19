SELECT count(*) as total FROM user_history WHERE played_at > NOW() - INTERVAL '7 days';
SELECT count(distinct user_id||'_'||station_id||'_'||date_trunc('minute',played_at)) as unique_per_min FROM user_history WHERE played_at > NOW() - INTERVAL '7 days';
SELECT station_id, count(*) as cnt FROM user_history WHERE played_at > NOW() - INTERVAL '7 days' GROUP BY station_id ORDER BY cnt DESC LIMIT 10;
SELECT station_id, count(*) as cnt, count(distinct session_id) as sessions, count(distinct user_id) as users FROM user_history WHERE played_at > NOW() - INTERVAL '7 days' AND session_id IS NOT NULL AND session_id != '' GROUP BY station_id ORDER BY cnt DESC LIMIT 5;
