#!/bin/bash
# 检查数据库中重复的收听记录（只有时长不同）

SSH_KEY="C:/Users/phili/.ssh/tencent-vpn"

echo "=== 总收听记录数 ==="
ssh -i "$SSH_KEY" ubuntu@43.156.131.60 bash -c 'PGPASSWORD=123456 psql -U root -d radiobreeze -h localhost -c "SELECT count(*) as total FROM user_history;"'

echo -e "\n=== 重复记录数量（按 station_id + user_id + session_id 分组）==="
ssh -i "$SSH_KEY" ubuntu@43.156.131.60 bash -c 'PGPASSWORD=123456 psql -U root -d radiobreeze -h localhost -c "SELECT station_id, user_id, session_id, COUNT(*) as dup_count FROM user_history GROUP BY station_id, user_id, session_id HAVING COUNT(*) > 1;"'

echo -e "\n=== 具体重复记录示例（前 10 条）==="
ssh -i "$SSH_KEY" ubuntu@43.156.131.60 bash -c 'PGPASSWORD=123456 psql -U root -d radiobreeze -h localhost -c "SELECT a.*, b.id as dup_id, b.duration as dup_duration FROM user_history a JOIN user_history b ON b.user_id = a.user_id AND b.station_id = a.station_id AND b.session_id = a.session_id AND b.id < a.id ORDER BY a.user_id, a.station_id, a.session_id, a.id LIMIT 10;"'
