-- Clean: for each (user_id, station_id), keep only the row with max id
DELETE FROM user_history a
USING (
    SELECT user_id, station_id, MAX(id) as max_id
    FROM user_history
    GROUP BY user_id, station_id
    HAVING COUNT(*) > 1
) b
WHERE a.user_id = b.user_id 
  AND a.station_id = b.station_id 
  AND a.id < b.max_id;
