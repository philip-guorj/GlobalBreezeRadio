# 测试数据库连接和 top-stations SQL 查询
# 直接通过 ssh 脚本执行，避免 PowerShell 引号问题

sudo -u postgres psql -d radiobreeze -c "SELECT id, email FROM users WHERE email LIKE '%philp%' LIMIT 3;"

echo "---"
echo "检查 user_history 表结构"
sudo -u postgres psql -d radiobreeze -c "\d user_history"

echo "---"
echo "检查 user_history 数据量"
sudo -u postgres psql -d radiobreeze -c "SELECT count(*) FROM user_history;"
