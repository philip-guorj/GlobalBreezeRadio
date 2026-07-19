#!/bin/bash
echo "=== user_history 统计 ==="
sudo -u postgres psql -d radiobreeze << 'SQL'
SELECT count(*) as total FROM user_history WHERE played_at > NOW() - INTERVAL '7 days';
SQL

echo ""
echo "=== 重复记录 (同一用户+电台+session_id 有多条) ==="
sudo -u postgres psql -d radiobreeze << 'SQL'
SELECT user_id, station_id, session_id, count(*) as cnt 
FROM user_history 
WHERE played_at > NOW() - INTERVAL '7 days' 
  AND session_id IS NOT NULL AND session_id != '' 
GROUP BY user_id, station_id, session_id 
HAVING count(*) > 1 
ORDER BY cnt DESC LIMIT 10;
SQL

echo ""
echo "=== 需要删除的重复记录数 ==="
sudo -u postgres psql -d radiobreeze << 'SQL'
SELECT count(*) as to_delete FROM user_history a
USING user_history b
WHERE a.user_id = b.user_id AND a.station_id = b.station_id
  AND a.session_id = b.session_id AND a.id < b.id;
SQL
