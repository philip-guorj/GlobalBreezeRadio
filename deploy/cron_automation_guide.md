# 服务器定时任务自动化配置

## 概述

所有日常维护任务已迁移到服务器端自动执行，无需通过 SSH 远程连接。

## 定时任务列表

| 任务 | 执行时间 | 脚本 | 日志 |
|------|----------|------|------|
| 用户访问日报 | 每日 01:00 | `/home/ubuntu/run_daily_report_server.py` | `/var/log/br-daily-report.log` |
| 磁盘清理 | 每日 03:00 | `/home/ubuntu/disk_cleanup.py` | `/var/log/br-disk-cleanup.log` |
| 响度检测 | 每日 04:00 | `/home/ubuntu/radio/backend/measure_loudness.py` | `/var/log/br-loudness.log` |

## 邮件配置

### 配置文件
- 路径: `/home/ubuntu/.env_br_report`
- **该文件已存在**（日报、6h 报告等任务共用）
- 内容示例：
  ```
  SMTP_SERVER=smtp.qq.com
  SMTP_PORT=587
  SMTP_USER=philip.guo@foxmail.com
  SMTP_PASSWORD=你的授权码
  MAIL_TO=philip.guorj@gmail.com
  ```

### 复用情况
- ✅ `run_daily_report_server.py` - 已使用
- ✅ `report_6h_server.py` - 已使用  
- ✅ `disk_cleanup.py` - **已复用同一配置**
- ⚠️ `server_monitor.py` - 使用硬编码配置（建议后续迁移到 `.env_br_report`）

## 手动执行

如需手动执行某项任务：

```bash
# SSH 到服务器
ssh ubuntu@43.159.51.5

# 执行磁盘清理
python3 /home/ubuntu/disk_cleanup.py

# 执行日报分析
python3 /home/ubuntu/run_daily_report_server.py

# 执行响度检测
python3 /home/ubuntu/radio/backend/measure_loudness.py --skip-measured --workers 5
```

## 查看日志

```bash
# 查看磁盘清理日志
tail -f /var/log/br-disk-cleanup.log

# 查看日报日志
tail -f /var/log/br-daily-report.log

# 查看响度检测日志
tail -f /var/log/br-loudness.log
```

## 修改 crontab

```bash
# 查看当前 crontab
crontab -l

# 编辑 crontab
crontab -e

# 从本地文件安装
crontab /tmp/br-crontab.txt
```

## 部署更新

从本地部署到服务器：

```bash
# 一键部署（上传脚本 + 安装 crontab）
python scripts/deploy_disk_cleanup.py

# 或手动上传脚本
scp server/disk_cleanup.py ubuntu@43.159.51.5:/home/ubuntu/
```

## 注意事项

1. **权限**: `disk_cleanup.py` 需要使用 `sudo` 执行清理命令，确保 ubuntu 用户在 sudoers 列表中
2. **邮件配置**: `.env_br_report` 文件已存在，无需创建
3. **响度检测**: 耗时较长（可能几小时），不会发送邮件结果
4. **日志轮转**: 所有日志文件会持续增长，建议定期检查清理
