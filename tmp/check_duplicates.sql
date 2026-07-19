-- Check: how many duplicates exist?
SELECT count(*) as total FROM user_history WHERE played_at > NOW() - INTERVAL '7 days';
SELECT count(*) as potential_deletes FROM user_history a
WHERE EXISTS (
    SELECT 1 FROM user_history b
    WHERE b.user_id = a.user_id AND b.station_id = a.station_id
      AND b.session_id = a.session_id AND b.id < a.id
);
