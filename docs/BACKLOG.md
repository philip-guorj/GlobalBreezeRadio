# BACKLOG（📝 记录类插话 / 未排期任务）

规则见全局 AGENTS.md「插话处理规则」。当前任务完成后按本表顺序接续；
标注「待批 / 待指令」的项须用户明确确认后执行，不得自行开工。

| 日期 | 事项 | 来源 | 状态 |
|------|------|------|------|
| 2026-11-07 | 🔴 插入修复：字母图标（monogram）有时覆盖电台本来有的台标。根因①：全来源链一次抓取失败即写 7 天 'mono' 锁且读侧长期采信（瞬态失败被锁字母图标 7 天）；根因②（验证期抓出更实锤）：终级兜底换 monogram dataURL 源后 load 回调把 dataURL 误记成「30 天真源」，真实图标台被字母图标锁 30 天。修法：真实图标台免写 'mono' 锁、三处读侧（卡片/迷你栏/通知栏解析）对陈旧 'mono' 锁与 dataURL 污染记忆一律失效删除并立即重走正常链路、_faviconLoadOk 只写真 http(s) 源、兜底清 onload；无真实图标的空字段台保留 7 天「确认无图标」记忆（防重探风暴不变）。1343+1344 双版本沙箱实测通过（污染台自愈/单元测写读两侧/回归 88 卡片无 JS 错） | 用户插入 2026-11-07（🔴） | ✅ 已修复，1343/1344 沙箱验证通过，随下次发放上生产 |
| 2026-11-07 | 电台图标治理：①字母图标泛滥——排查回退逻辑与 favicon 缺失原因（重点近两批入库 211 台+外部清单定时查新）；②页面卡片 / 迷你播放栏 / 通知栏（安卓原生+mediaSession）三处图标严格一致（单一真源解析，含回退） | 用户直接指令 2026-11-07（无前缀按📝记录） | ①已定位：52% 台空 favicon（外部清单入库 homepage/favicon 硬编码空）→ 服务器端 `scripts/backfill_favicons.py` 按 host 探测回填（运行中 pid 1213485，日志 /home/ubuntu/br_backfill_favicons.log）；②三处一致 1346 已实现：服务端新增 `/proxy/monogram`（与客户端 _favMonoDataUrl 同契约，512 落盘 /icons/mono/，CJK wqy-microhei 已装）+ Web mediaSession artwork 的 mono 台改用服务端 monogram + 安卓/iOS 原生「无真图标」终态推 monogram（不再清图落 App 图标）+ 图标落定追推原生（播放中变好也同步）——待沙箱验证后随发放（**发放需 br-api 重启**） |
| 2026-11-06 | 导航重构：①「探索+分类」合并至底部「探索」原位（样式按探索页；删顶部「分类」tab；大洲/类型/语言三组磁贴去重为单一 /api 源；1314 分类说明并入；「查看更多」由跳页改页内筛选）；②「历史（近期收听）」上移顶部替代「分类」位置（顶部视图=推荐/收藏/历史；底部收敛为 首页/探索/我的 三项）；③护栏：主页「常听 Top」加「继续收听」快捷条（直播最近台）、「我的」保留近期收听入口；④历史由独立 page 改首页内 view（回归：播放/收藏联动/分组/空态），全量 i18n 双键，App Store 审核材料页面结构描述同步 | 侧边会话·用户拍板「推进」2026-11-06 | 2026-11-06 已随磁贴墙迭代（1323/1324）与 i18n 补齐（1325）**发放生产 6.19.39**；生产浏览器中英双语实测通过（顶部三 tab 切换/磁贴墙四组手风琴/地区→国家 HK·MO 层级/搜索按钮顺序/迷你条英文 title），销项 |
| 2026-11-06 | admin 仪表盘加「实时收听数 + 全天每小时收听时长热力条」（**只在管理后台，不碰用户前端**）。① 时长：读现成 `user_history(played_at,duration)` 按 `extract(hour)` 聚合 24 格（今天/7×24），纯读库、零前端，admin_server.py 加 `get_listening_hourly()`；② 实时数：现无服务端数据，靠 proxy-server/br-api（可选 cf-worker）计活跃音频连接（长流 close 清理、HLS 按「近 N 秒拉过的去重台」滑窗），口径为**流经 proxy 的下界估算**，零前端。落点 `server/admin_server.py` + `admin_templates/` + `proxy-server/server.js`；4 阶段 P1 实时计数→P2 小时聚合→P3 admin 展示→P4 发放 | 侧边会话·管理后台仪表盘 | **范围 B 已定·本地代码已写完**（6 文件：migrate_listening_active.sql + api_server.py `POST /api/telemetry/active` + proxy-server/server.js + cf-worker/index.js + admin_server.py 两函数两端点 + dashboard.html 两块 UI；py3.14/esbuild/node/jinja 全验证通过）·✅ 已发放（br-api 端点+listening_active 表 / admin 仪表盘 / Node dev-server(/opt/br-proxy) / CF radio-pwa-edge 全上线；端到端验证 source=proxy+cf 上报 + 热力条今日真实数据。插曲：手动单推 api_server.py 漏 dedup_utils 致 br-api crash-loop，已补推修复。遗留：Render radio-proxy 未 deploy（代码已 commit db0167e）；BR_TELEMETRY_KEY 放行模式，可后续加固） |
| 2026-11-06 | **国外 HLS 台晚高峰卡顿（待批修法）**：客户端 `www/stream-router.js:37` 的 `HLS_PROXY_BASE` 写死腾讯机 `breezeradio.com.cn/proxy/audio.m3u8`，HLS 不受 `BR_EXIT_PRIORITY`（CF 优先）管；实测同 4 个分片耗时腾讯 16.9s / 9.6s vs CF 6.0s / 4.7s，分片 TTFB 腾讯 1.0–6.1s、CF 0.85–1.15s，下载耗时 ≥ 音频时长 → 缓冲打空。建议 HLS 基址按国内外分流（国外/未知 host → `proxy.breezeradio.com.cn/proxy/audio.m3u8`，国内仍走腾讯），腾讯留作首次失败回退；注意 CF 10 万请求/天 ≈ 110 听众·小时 | 今晚卡顿诊断（会话侧） | 待批 |

## 已完成
- 2026-11-07 电台卡片播放标识移到卡片最下行中间（6.19.55/1341：均衡器 1333/1338 已中置后，移除播放态剩余的主题色边框/内环/外发光渲染——.card-ring 内缘环+老 WebView 提层、category/search inset 内环、favGrid/分组/推荐卡主题色外影；旧列表行 .station-item 左色条/边框/底色同步移除，仅留台名主题色+圆点脉冲；收藏页星星闪烁按 11-06 用户指定保留。同批收尾 1339 抽屉死 CSS（brd-* 块，生产已带、git 未落）+ SW 缓存戳归位版本指纹）。2026-11-07 已发放生产：deploy_www（styles.css+index.html）+ hot_update_only（web-1341.zip、app-version.json→1341、minApkCode=0），线上健康检查全绿，生产浏览器实测首页/探索/收藏三处播放标识符合预期）
- 2026-11-06 推荐（猜你喜欢）页去掉「继续收听」快捷条（6.19.43/1329：删 _fillContinueListenBar 函数+容器+调用，continueListen 中英双键与 CSS 块同步清理）
- 2026-11-06 探索页省州下钻视图磁贴去掉图标（6.19.43/1329：全国 🌐 / 省州 🏙 两枚 flag 位；国家磁贴国旗不受影响）
- 2026-11-06 CN 省份列表数据修正（用户批）：Guangzhou 2 台并入广东；澳門 1 台归 MO（11→12）；Taiwan 1 台归 TW（156→157）。`/states?country=CN` 现正好 31 个大陆省级单位、无市级/非行政区残留；备份 `backup_cn_states_fix_2026-11-06.tsv`
- 2026-11-06 P0-1 systemd timer（主线程 72dc5ea9：crontab→timer 每时:55 已安装实测 🟢）
- 2026-11-06 DB 数据归并 CN·Hong Kong→HK（已批执行：18 行 / HK 76 台活跃，备份 `backup_cn_hongkong_18_2026-11-06.tsv` 留档，commit `3fada7c0`）
