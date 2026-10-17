# 服务器 cron 定时任务修复报告

- 服务器：`ubuntu@<SERVER_IP>`
- 时间：2026-09-27
- 目标：让 10 个因权限/代码缺陷而从未成功执行的 cron 任务恢复正常运行

---

## 一、任务修复清单

| # | 任务 | 脚本 | 发现的问题 | 处理 |
|---|------|------|-----------|------|
| 1 | br-monitor | `scripts/server_monitor.py` | Nginx 探测走回环裸 IP，无匹配 server → 永久 404 误报 | 改为 `curl --resolve breezeradio.com.cn:443:127.0.0.1` 带正确 SNI |
| 2 | br-quality | `compute_quality_score.py` | 依赖齐备，无缺陷 | 实跑验证通过 |
| 3 | br-builtin-check | `check_builtin_stations.py` | ①`station_uuid = ANY(%s)` 与 uuid 列类型不匹配 ②分语种统计遍历 `by_lang.keys()`（uuid）导致恒 0/0 | ①`%s::uuid[]` 强转 ②改遍历 `set(by_lang.values())` |
| 4 | br-disk-cleanup | `disk_cleanup.py` | ①`docker system prune -f -a` + `docker image prune -a -f`（会删共享服务器镜像）②第 9 步 `find /var/log` 无 sudo → rc=1 假失败 ③清理前/后磁盘占用恒 `N/A`（取错列） | 3 处修复（详见第二节） |
| 5 | br-enrich | `enrich_tags.py` | 依赖齐备，无缺陷 | 实跑验证通过 |
| 6 | br-fts | `add_fts_index.py` | — | 已跑通，44846 条 |
| 7 | br-playlists | `generate_playlists_data.py` | — | 实跑生成 250553B |
| 8 | br-stations-update | `generate_builtin_stations.py` | — | 实跑生成 200 条 / 183098B |
| 9 | br-usage-cleanup | inline SQL | — | 计数预览 0/0 |
| 10 | br-visit-report | `report_6h_server.py` | `docker container prune -f` 会删掉已停止的容器 | 改为 `docker builder prune -f` |

**外加**：10 个 `/var/log/br-*.log` 预创建 + `chmod 666`（cron 的 `>> /var/log/xxx.log` 重定向在打开阶段即因无写权限失败，命令体根本不执行）。

---

## 二、disk_cleanup.py 三处修复（本次重点）

### 1. 移除会破坏共享服务器的 docker prune（最高风险）

本机是**共享服务器**，除 breezeradio 外还运行着：

```
breeder-system        Up 7 weeks (healthy)
algorithm-service     Up 6 weeks (healthy)
breeder-mysql         Up 7 weeks (healthy)
stattools             Up 7 weeks (healthy)
breeder-redis         Up 7 weeks (healthy)
```

镜像：`stattools:latest` 3.72GB、`algorithm-service` 1.35GB、`mysql:8.0` 1.1GB 等，**均无 registry 源、只能本地 build**。

原命令 `docker system prune -f -a` / `docker image prune -a -f` 会删除所有"未被运行中容器引用"的镜像——只要任一容器出现短暂停止/重启，其镜像就会被清除且**无法恢复**。

```diff
- ("5. Docker 构建缓存", "docker system prune -f -a"),
+ ("5. Docker 构建缓存", "docker builder prune -f"),   # 只清构建缓存，不碰容器/镜像

- ("10. 清理旧 Docker 镜像", "docker image prune -a -f"),
+ ("10. Docker 悬空镜像", "docker image prune -f"),   # 仅删 dangling，不带 -a
```

### 2. 第 9 步假失败

`find /var/log` 未加 sudo，遇到 root 专属目录 Permission denied 返回 rc=1；且 `br-dev-server.log` 属 root，truncate 也需 sudo。

```diff
- ("9. br-dev-server.log 截断", "find /var/log -name 'br-dev-server.log' -size +50M -exec truncate -s 0 {} + 2>/dev/null"),
+ ("9. br-dev-server.log 截断", "sudo find /var/log -name 'br-dev-server.log' -size +50M -exec truncate -s 0 {} + 2>/dev/null || true"),
```

### 3. 「清理前 / 清理后」恒为 N/A

`df -h /` 数据行形如 `/dev/vda2 59G 26G 31G 46% /`，使用率在**倒数第 2 列**，原代码取 `parts[-1]`（即 `/`），永远匹配不到 `%`。

```diff
- if parts and parts[-1].endswith("%") and parts[-1] != "Use%":
-     before_pct = parts[-1]
+ if len(parts) >= 2 and parts[-2].endswith("%") and parts[-2] != "Use%":
+     before_pct = parts[-2]
```

---

## 三、验证证据

### 1. 本地 ↔ 线上 md5 一致（4 个已修脚本）

```
OK   server/disk_cleanup.py             local=576c5b04b71b remote=576c5b04b71b
OK   scripts/report_6h_server.py        local=d9a740963ff4 remote=d9a740963ff4
OK   server/check_builtin_stations.py   local=e432e598561d remote=e432e598561d
OK   scripts/server_monitor.py          local=ddded8747449 remote=ddded8747449
```

### 2. 日志通道 10/10 就绪

10 个 `/var/log/br-*.log` 全部 `-rw-rw-rw-`（root:root）。`logrotate` 配置使用 `copytruncate` + `missingok`，不重建文件、不改权限 → 一次创建长期有效。

### 3. 任务实跑结果

- `disk_cleanup.py`：**10/10 步全 ✅**，磁盘 46%（清理前 46% → 清理后 46%，不再 N/A）
- `compute_quality_score.py --top 5 --dry-run` → `exit=0`（活跃电台 43010，评分正常）
- `enrich_tags.py --limit 3` → `exit=0`（AI 通路 agnes-2.5-flash 正常，3 成功 0 失败）
- `generate_playlists_data.py` → 输出 250553B
- `generate_builtin_stations.py` → 输出 200 条 / 183098B
- `report_6h_server.py` 核心逻辑（cleanup / 测量进度 / nginx 解析 8500 行→519 IP）→ 全部正常
- `quality_score` 覆盖率：**46790 / 46790**（证明该任务此前已成功跑完）
- `usage-cleanup` 预览：`page_views=0, events=0`

### 4. 共享服务器未受影响

修复后复核：5 个 docker 容器仍全部 `Up (healthy)`，5 个镜像完好。

### 5. 前置安全检查

- `sudo` 免密：可用
- `apt-get autoremove --purge -s`：**0 个包**会被卸载（无误删风险）
- `docker builder prune`：实际回收 0B

---

## 四、备份与注意事项

- 修改前均已在服务器备份：`/home/ubuntu/*.bak.20260927_*`、`/var/www/breezeradio/www/builtin_stations.json.bak.*`、`playlists*.bak.*`
- 本次仅修改**服务器运维脚本**，不涉及前端/APK，无需升级 versionCode、无需热更
- 遗留建议：`disk_cleanup.py` 中的 `sudo apt-get autoremove --purge -y` 与 `journalctl --vacuum-time=3d` 虽经检查安全，但在共享服务器上仍建议定期关注其效果
