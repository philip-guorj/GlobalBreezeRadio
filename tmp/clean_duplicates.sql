-- 清理 user_history 中的重复记录：同一用户+电台+session_id 只保留 duration 最大的一条
DELETE FROM user_history a
USING user_history b
WHERE a.user_id = b.user_id
  AND a.station_id = b.station_id
  AND a.session_id = b.session_id
  AND a.id < b.id;
