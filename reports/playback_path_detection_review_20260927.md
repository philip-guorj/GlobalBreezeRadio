# 「播放路径检测」过去一周实况核查（2026-09-20 ~ 09-27）

- 核查时间：2026-09-27（服务器时间 02:5x）
- 线上版本：`5.37.11` / `versionCode=823`（nginx root = `/var/www/breezeradio`）
- 核查方式：只读。线上 crontab / syslog(近 7 天) / logrotate 归档 / DB / HTTP 实测，全部逐条取证

---

## 0. 一句话结论

**三路试播确实在跑，但跑在客户端；服务端的「延迟检测」只走直连一路，而且「最佳播放路径」从来没有落库。**
因此"过去一周最佳路径分布"这类统计**不存在、也拿不到**——想要它，必须新增上报字段。

---

## 1. 「播放路径检测」的真实结构（三层，只有第一层在做三路试播）

| 层 | 载体 | 是否三路试播 | 是否记录最佳路径 | 现状 |
| --- | --- | --- | --- | --- |
| ① 客户端运行时 | `www/proxy-config.js` + `www/station-manager.js` | ✅ 出口链 `0 直连/https → 1 主代理(腾讯) → 3 明文http → 2 CF Worker` | ✅ 但只写 localStorage `br_exit_pref`（逐设备、**不上报**） | 线上已生效 |
| ② 服务端延迟检测 | `check_connectivity.py`（每 6h）、`check_builtin_stations.py`（每日 06:30） | ❌ 只有**单一直连 HTTP** 探测 | ❌ 只写 `delay_ms` / `success` | connectivity 正常；builtin 见 §4 |
| ③ 落库 | `stations` / `user_delay_reports` | — | ❌ **无任何出口/路径字段** | — |

### 逐条证据

- 线上 `proxy-config.js`：md5 `7aa6b19b283f28278863a7c194360aa3`（与本地逐字节一致），含 `BR_CF_WORKER_PROXY_URL` 4 处、学习表 `br_exit_pref` / `brBestExit`。
- 线上 `station-manager.js`：`brBestExit` 命中 2 处（第 2389/2390 行，`getAudioUrl()` 里"出口偏好学习表优先"）。
- **但 `api-manager.js` / `user-behavior.js` 中没有任何"上报最佳出口"的调用** → 学习结果只留在用户设备里。
- 服务端两脚本 grep `workers.dev|proxy|exit|direct|tencent`：**唯一命中是 `sys.exit(main())`**（`check_connectivity.py:264`、`check_builtin_stations.py:303`）→ 服务端检测**零代理逻辑**。
- `stations` 表：无 exit/path/proxy 字段；全库 26 张表中**无** exit/path/proxy 相关表或列。
- `user_delay_reports` 字段：`id, station_uuid, delay_ms, success, source, client_ip, reported_at` —— **只有延迟与成败，没有"走哪个出口"**。

---

## 2. 过去一周真正跑出来的数据

### 2.1 服务端延迟检测（直连口径）—— 正常，满覆盖

- syslog 近 7 天派发 `check_connectivity` **28 次**（每 6h × 7 天 = 28）✅
- 最近一轮 2026-09-27 00:18 完成：

```
完成: 10568 在线, 1329 离线, 耗时 1092s
汇总: 39872/44846 在线 (88%)  延迟 avg=1186ms  min=3ms  max=18007ms
```

- DB 侧：`stations` 总数 44,846；`is_active` 41,283；**活跃且有 `delay_ms` = 41,283（100%）**；**活跃且 7 天内检测过 = 41,283（100%）**；活跃且 `lastcheckok=true` = 37,859（91.7%）。

### 2.2 用户端播放延迟上报（`source='playback'`）

| 来源 | 条数 | 平均延迟 | 成功 | 最近时间 |
| --- | --- | --- | --- | --- |
| `server_check` | 2,647,333 | 1110 ms | 2,378,873（89.9%） | 09-27 00:18:14 |
| `playback` | 85,134 | **3792 ms** | 60,139（70.6%） | 09-27 02:51:10 |

近 8 天逐日上报条数（近 7 天合计 **276,361** 条）：

| 日期 | 09-19 | 09-20 | 09-21 | 09-22 | 09-23 | 09-24 | 09-25 | 09-26 | 09-27 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 条数 | 22927 | 45879 | 35696 | 41620 | 28243 | 40131 | 44715 | 36086 | 12285* |

\* 09-27 当天未过完。

> 真机播放延迟（3792ms）是服务器直连（1110ms）的 3.4 倍，差额主要是用户侧网络 + 出口切换等待——**但这条数据里看不出是哪个出口造成的**。

### 2.3 唯一真正的三出口实测 = 本地手工三轮（**不是定时任务**）

| 轮次 | 日期 | 版本 | 可播 | 平均链长 | 首出口命中 | 报告 |
| --- | --- | --- | --- | --- | --- | --- |
| 812 | 09-25 | 5.37.0 / 812 | 192/200（96.0%） | 3.61 | 26 台 | `backup_playback_scan_812_20260925.md` |
| 813 | 09-26 | 5.37.1 / 813 | 191/200（95.5%） | **1.50** | **135 台** | `backup_playback_scan_813_20260926.md` |
| 821 | 09-27 | 5.37.9 / 821 | **196/200（98.0%）** | **1.25** | **160 台** | `backup_playback_scan_821_20260927_021412.md` |

821 轮出口对照（大陆家宽，200 台内置备用电台）：

| 出口 | 实测台数 | 成功 | 成功率 | TTFB 中位 |
| --- | --- | --- | --- | --- |
| e0 直连(https) | 186 | 146 | 78.5% | 2062 ms |
| e1 主代理（腾讯，breezeradio.com.cn） | 200 | 193 | 96.5% | 2390 ms |
| e2 CF Worker（proxy.breezeradio.com.cn） | 200 | 192 | **96.0%** | **1905 ms** |
| e3 明文(http) | 5 | 1 | 20.0% | 765 ms |

关键结论：
- **CF Worker 自定义域名在中国大陆已可用**（96.0%）；旧 `radio-proxy-cf.philip-guorj.workers.dev` 对照组 0/6 全超时（DNS 被污染到 `128.242.250.157`）。
- CF 与主代理互补：仅 CF 能救 3 台（Blues Radio、96.3 Beat Fm、国际新闻），仅主代理能救 4 台。
- 一周趋势：链长 3.61 → 1.50 → 1.25，首出口命中 26 → 135 → 160 台，可播率 96.0% → 95.5% → 98.0%。

---

## 3. 对照你的说法

| 你的预期 | 核查结果 |
| --- | --- |
| 延迟检测时对直连/主代理/CF 三路试播 | **部分成立**：客户端确实三路试播；服务端「延迟检测」只走直连一路 |
| 记录延迟数据 | ✅ 成立：`server_check` 264.7 万条 + `playback` 8.5 万条 |
| 记录最佳播放路径 | ❌ **不成立**：无出口字段，最佳路径只在用户设备 localStorage，服务端无法汇总 |
| 过去一周进展 | 服务端延迟检测正常满覆盖；三出口实测只有本地手工 3 轮（链长下降、可播率上升） |

---

## 4. 顺带查出的严重问题（建议优先处理）

### `ubuntu` 对 `/var/log` 无写权限 → 日志文件不存在的 cron 任务**根本不执行**

**机理**：cron 以 `ubuntu` 身份执行 `/bin/sh -c "cmd >> /var/log/br-xxx.log 2>&1"`。`/var/log` 是 `drwxrwxr-x root:syslog`，`ubuntu` 不在 `syslog` 组，**无法创建新文件**；shell 打开重定向失败即报错退出，**命令体不会被执行**（而那些日志已存在且是 `666` 的任务，追加正常，一直跑得好好的）。

**证据链**：
1. 干跑验证：`touch /var/log/_perm_test_br` → `Permission denied`；`id ubuntu` 组列表无 `syslog`。
2. crontab 全部日志目标存在性检查：22 个目标中 **10 个 MISSING**。
3. 独立副作用铁证：cron 近 7 天派发 `compute_quality_score` **7 次**，但 DB `stations.quality_updated_at` 最新值停在 **2026-07-24 15:19:50**（已 2 个月未更新），`quality_score` 非空 44,846 但带时间戳的只有 35,775。

**受影响的 10 个任务**：

| 任务 | 频率 | 日志目标 |
| --- | --- | --- |
| `server_monitor.py`（自监控+告警） | 每 5 分钟 | `/var/log/br-monitor.log` |
| `compute_quality_score.py` | 每日 04:00 | `/var/log/br-quality.log` |
| `check_builtin_stations.py`（备用电台可播性巡检） | 每日 06:30 | `/var/log/br-builtin-check.log` |
| `disk_cleanup.py` | 每日 03:00 | `/var/log/br-disk-cleanup.log` |
| `enrich_tags.py` | 每 6h | `/var/log/br-enrich.log` |
| `add_fts_index.py` | 每日 05:00 | `/var/log/br-fts.log` |
| `generate_playlists.py` + `generate_playlists_data.py` | 每日 04:15 / 04:20 | `/var/log/br-playlists.log` |
| `generate_builtin_stations.py` | 每月 1 日 03:00 | `/var/log/br-stations-update.log` |
| usage cleanup（月度） | 每月 1 日 04:00 | `/var/log/br-usage-cleanup.log` |
| `report_6h_server.py` | 每 6h | `/var/log/br-visit-report.log` |

**syslog 派发次数对照**（说明确实被 cron 派发，但没跑起来）：

| 任务 | 近 7 天派发 | 日志文件 | 结论 |
| --- | --- | --- | --- |
| `check_connectivity` | 28 | 存在(666) | ✅ 正常 |
| `server_monitor` | 2050 | **缺失** | ❌ 未执行 |
| `enrich_tags` | 29 | **缺失** | ❌ 未执行 |
| `report_6h_server` | 29 | **缺失** | ❌ 未执行 |
| `disk_cleanup` | 7 | **缺失** | ❌ 未执行 |
| `compute_quality_score` | 7 | **缺失** | ❌ 未执行（副作用已证实） |
| `add_fts_index` | 7 | **缺失** | ❌ 未执行 |
| `check_builtin_stations` | 0 | **缺失** | ⏳ 尚未到首次执行（09-27 06:30），按当前权限**必然失败** |

> 注：`hourly_health.py` 每小时报告里写「✅ Crontab: 全部存在」，但它只校验 crontab **条目存在**，不校验任务是否真的跑起来，所以这个问题一直没被报警。

**修法（二选一，建议①）**：
1. root 预创建 `/var/log/br-*.log` 并 `chmod 666`（与现有可正常工作日志一致）；
2. 或把这些任务的日志改到 `/home/ubuntu/logs/`（该目录 `ubuntu` 可写，`br-ranking` / `br-epg` / `br-discovery` 都在此且工作正常）。

---

## 5. 建议

1. **（高）** 修 §4 的日志权限，优先恢复 `server_monitor` 自监控、`compute_quality_score`、以及 09-27 06:30 的备用电台巡检。
2. **（中）** 若要把"最佳播放路径"变成可统计指标：客户端在 `playback` 上报中增加 `exit_index` / `exit_kind` / `ttfb_ms` 字段，落 `user_delay_reports` 或新表；否则永远只能依赖本地手工扫描，无法看趋势。
3. **（中）** 本地三出口扫描目前是手工执行（812/813/821），可固化为周报任务，但必须跑在**中国大陆家宽**环境，不能放到服务器上（服务器视角测不出大陆可达性）。

---

## 附：数据来源清单

- 线上 crontab（91 行，生效 31 行）与 `deploy/crontab.txt` 一致
- `/var/log/syslog` + `/var/log/syslog.1`（2026-09-20 00:00 ~ 09-27 02:53）
- `/var/log/br-connectivity.log`（09-27 00:18 完成轮）
- DB `stations` / `user_delay_reports`
- HTTP 实测 `https://127.0.0.1/`（Host: breezeradio.com.cn）取 version meta 与 `proxy-config.js` md5
- 本地报告：`reports/backup_playback_scan_812|813|821_*.md`
