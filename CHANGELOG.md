# 版本记录（CHANGELOG）

本文件是项目的**唯一版本台账**，记录每一次版本变更。

- **唯一真源**：`android/version.properties`（`versionCode` + `versionName`）；
  `android/app/build.gradle` 直接读它决定 APK 版本。
- **派生副本**（由脚本同步，**禁止手改**）：`www/index.html`、`capacitor.config.json`、`package.json`
- **升版入口**：`python scripts/bump_version.py`（自增并记台账）
- **仅同步入口**：`python scripts/sync_version.py`（不改真源，构建 APK 前对齐副本）
- **一致性校验**：`python scripts/version_sync.py --check`
- **版本规则**：新功能/模块 → minor；bug fix/优化 → patch；`versionCode` 每次 +1
- **归档**：热更包 `releases/web-{versionCode}.zip`；APK/AAB 同样归档在 `releases/`
- **build 号备注（2026-11-03）**：iOS 签名链路测试 build 已占用 ASC 构建号 **1245**（6.17.5/1245，ASC VALID，新证书 537D31 签名）；下次发版 `versionCode` 从 **1246** 起。

> 任何代码改动（JS / Python / server / www）都必须先升版，否则会导致热更死锁：
> 老设备已标记旧 `versionCode`，只有检测到更新的版本号才会放行下载。

## 版本历史（最新在上）

| versionCode | versionName | 日期 | 类型 | 说明 |
| --- | --- | --- | --- | --- |
| 1740 | 7.11.1 | 2026-11-24 | patch | 非英语台彻底关闭字幕（用户指定）：字幕入口不再走云端 SVIP 路径（原先中文台仍显示 CC 按钮），整个字幕框隐藏；toggle 对非英语台直接拒绝；换台到非英语台时清屏并停掉端侧采集/云端轮询 |
| 1739 | 7.11.0 | 2026-11-24 | minor | 英文台字幕改为「音频不停顿」模式（用户指定）：DelayAudioProcessor.DELAY_MS 6s→**0**（音频立刻出声、无启动静音），字幕算完即显示；ASR 分段 2s→**1.5s** 加快轮换，实测滞后稳定约 2.5 秒（远小于 6 秒要求）。保留一键切回真同步：DELAY_MS=3000 即可（代价 3 秒启动静音） |
| 1738 | 7.10.1 | 2026-11-24 | patch | 非英语台加双重闸门（防英文乱码字幕）：①前端 toggleLocal 拒绝非英语台并提示；②原生 ensureReady 加 MODEL_ENGLISH_ONLY 闸门，非英语源直接回 unsupported-lang 不启动识别；③前端处理该状态并提示"端侧字幕目前仅支持英语电台" |
| 1737 | 7.10.0 | 2026-11-24 | minor | 端侧字幕定位明确为「英语电台」功能（用户决定暂不做中文）：新增 localSupportsStation()，仅英语台显示 CC 入口并走端侧；非英语台自动回落云端 SVIP 字幕（识别在服务端做，不受 Whisper 英语限制）；换台到非英语台时自动停掉端侧采集，不再产出英文乱码字幕。中文识别需换 Qwen3-ASR（960MB/30语言/22方言），后续再议 |
| 1736 | 7.9.2 | 2026-11-24 | patch | 修正译文为空：翻译触发改用 ASR 实际输出语言（Whisper-Tiny 固定英语）判断，而非电台标记语言——中文台(language=chinese→srcLang=zh)+中文界面会误判"同语言不翻译"，导致只能看到英文原文、译文永远空 |
| 1735 | 7.9.1 | 2026-11-24 | patch | 修复换台后旧台译文残留：翻译回调补加会话代际校验（换台瞬间未返回的旧台翻译请求会被丢弃，不再写回新台字幕行） |
| 1734 | 7.9.0 | 2026-11-24 | minor | 换台字幕不断流（用户指定）：新增 onStationChanged() 直接把音频源切到新电台（tap 单例复用新 player），不再 stopFromService 等前端重启；换台即清屏+重置延时缓冲（防旧台声音混入）；ASR 分段 3s→2s、积压上限 8→4 块，字幕刷新更快且滞后不累积（稳定在"一段+推理"≈2.5s，远小于 6s 音频延时预算） |
| 1733 | 7.8.6 | 2026-11-24 | patch | 修复电台语言映射（影响翻译方向）：stations 的 language 是完整语言名（Chinese/French/German/Italian/Dutch/Spanish/Arabic/Hindi…），旧 langOf 只按 zh 前缀匹配 → Chinese 被当成英文、其余多数语言误判；改为完整映射表+多值取首+BCP-47 子标签兜底；原生 normalizeLang 改为通用取主语言子标签 |
| 1732 | 7.8.5 | 2026-11-24 | patch | 译文目标语言不再写死中文：改为跟随界面语言（中文界面→zh、英文界面→en）；源语言与目标语言相同时（英语台+英文界面）跳过翻译只显示原文，省掉无意义的"英译英"请求 |
| 1731 | 7.8.4 | 2026-11-24 | patch | 换台即刻清屏（playStation 钩子，不再等 poll 的 800ms）；stop() 保留已加载模型不关闭，ensureReady 秒开；去掉多余的 finishStream 避免干扰复用实例 |
| 1730 | 7.8.3 | 2026-11-24 | patch | 恢复音频延后6秒（用户指定，保证音字同步；预热期输出等长静音不刹车）；字幕改为按"停顿处完整句子"显示，去掉 2 行 line-clamp 硬限制，自然换行（原文15px/译文12px 不变） |
| 1729 | 7.8.2 | 2026-11-24 | patch | 取消音频延时（用户指定）：点字幕后音频继续正常播放不中断，移除 DelayAudioProcessor；字幕算完即按时间戳显示，落后声音约3~4秒（"必须先听到才能识别"的物理下限）；保留会话代际防换台串台 |
| 1728 | 7.8.1 | 2026-11-24 | patch | 修复预加载时序：原在能力探测未完成(cache=null)时直接跳过，导致预加载从不执行；改为后台等探测结果（最多3秒）后再预加载 |
| 1727 | 7.8.0 | 2026-11-24 | minor | 端侧字幕启动提速：①App 启动后后台预加载模型（点 CC 免去约5秒加载）②ASR 分段 4s→3s，首句再快约1秒（实测 3s 段推理仅 ~0.5s，余量充足）。实测音字已同步：字幕按"段起点+6s"显示，算完后等 1.6~2.1s 正好赶上声音 |
| 1726 | 7.7.15 | 2026-11-24 | patch | 字幕启动不再显示任何占位文字（字幕行只留给真实字幕）；transcribe 增加耗时日志以便诊断推理是否跟得上实时 |
| 1725 | 7.7.14 | 2026-11-24 | patch | 换台严格清理：新增会话代际，换台/停播时作废所有已排队待显示字幕（原会串到新台），立即停采集并清屏；音频预热期输出等长静音保持连续不断（AudioTrack 单次 start 实测），字幕就绪即显示（max(now, 段起点+6s)） |
| 1724 | 7.7.13 | 2026-11-24 | patch | 音字同步（用户指定）：新台起播音频延后6秒（DelayAudioProcessor 预热期输出等长静音，避免播放器饥饿"刹车"），字幕 tap 前置，字幕按"段起点+6s"显示与声音同时出现；换台即停字幕清屏，新台700ms后自动重启字幕 |
| 1723 | 7.7.12 | 2026-11-24 | patch | 修正渐进对齐基准：改为"算完时刻+递减缓冲"（原用音频段起点，4秒攒满时该时刻已过期→实际无缓冲）；缓冲1.5s起、10秒内线性衰减到0 |
| 1722 | 7.7.11 | 2026-11-24 | patch | 修复端侧字幕一条不出：移除 endOfStream=true 的静音预热（它会结束流式会话，导致后续 transcribe 空转、PCM 队列积压丢帧）；去掉"正在聆听"占位以免盖住字幕行 |
| 1721 | 7.7.10 | 2026-11-24 | patch | 渐进对齐提速（用户指定10秒收敛）：显示缓冲1.5s→0 线性衰减，速率150ms/s，每条字幕提前约600ms平滑推进；仍保留换台停字幕+新台6s后重启 |
| 1720 | 7.7.9 | 2026-11-24 | patch | 换台字幕处理（用户指定）：立即停止采集并清空字幕防串台；新电台起播6秒后自动重新拉起字幕（无需再点CC）；显示缓冲6s→0在30秒内平滑收敛 |
| 1719 | 7.7.8 | 2026-11-24 | patch | 字幕对齐改为渐进式（用户指定）：移除 DelayAudioProcessor 不再延时音频（避免"刹车"感），字幕侧显示缓冲从1.2s在30秒内线性收敛到0；active 状态不再用浮层遮盖字幕；原文15px主行/译文12px辅助 |
| 1718 | 7.7.7 | 2026-11-24 | patch | 字幕与音频真同步：新增 DelayAudioProcessor（音频压后6秒，tap 挂在延时前），字幕按 segTapStart+6000ms 精确定时显示；关字幕即零延迟透传 |
| 1717 | 7.7.6 | 2026-11-24 | patch | 端侧字幕首次推理预热：模型就绪后先喂一段静音消化首次加载(实测~10s)，首条字幕从14.5s降到约4-5s；排版确认原文上/译文下各2行 |
| 1716 | 7.7.5 | 2026-11-24 | patch | 端侧字幕：Whisper 30s窗口改为每4秒分段+endOfStream强制结算（首字延迟从30s+降到约4~6s，积压超限丢旧块追实时）；字幕原文在上译文在下、各限2行 |
| 1715 | 7.7.4 | 2026-11-24 | patch | 端侧字幕改 LiteRT/MediaPipe(模型按需下载不进APK)+翻译多Provider降级(Agnes→DeepSeek→端侧原文) |
| 1714 | 7.7.3 | 2026-11-24 | patch | 恢复端侧字幕并修复起播崩溃：Media3多processor链下EMPTY_BUFFER.put(EMPTY_BUFFER)抛出"The source buffer is this buffer"，Gain与字幕processor加零长度守卫 |
| 1713 | 7.7.2 | 2026-11-24 | patch | 回退7.7.0端侧字幕原生改动到7.6.2基线，恢复电台播放 |
| 1712 | 7.7.1 | 2026-11-24 | patch | 修复端侧字幕能力探测阻塞主线程导致点播放无响应 |
| 1711 | 7.7.0 | 2026-11-24 | minor | 安卓端侧字幕：旗舰机 ML Kit 端侧识别+翻译双行，PCM 从 ExoPlayer 旁路 tap，零网络零鉴权 |
| 1710 | 7.6.2 | 2026-11-24 | patch | 切台源 chips 栏恒贴极简播放页底部，横屏/分栏不再移到页面中部 |
| 1709 | 7.6.1 | 2026-11-24 | patch | 修 7.5.3 引入的回归：BBC 这类「MP3 主条目 + 同播 HLS 变体」的台，开字幕时客户端会把音频切到 HLS 变体，换绑播放器会让 `_currentPlayingStation` 变 id / 短暂为 null，而 7.5.3 的「换台即停」把它当成了用户换台 → 字幕被直接停掉（表现为「发放后 BBC 字幕出不来」）。改：`switchToHlsThenStart` 记录 `hlsTargetUrl`；poll 换台判断里若新台 url 就是自己切的 HLS 目标（或 `st.switching` 中），原地换绑继续而不停；`_currentPlayingStation` 短暂为 null 时容忍 5 次轮询（~4s）再判停。用户真实换台仍立即停 + 清屏 |
| 1708 | 7.6.0 | 2026-11-24 | minor | 桌面小部件新增均衡器播放标识，播放态持久化修复冷启动状态滞后 |
| 1707 | 7.5.4 | 2026-11-24 | patch | **live 字幕永远出不来**（美国直连台「加载很久也不出来」）：worker 抓取窗口 12s + ASR 3s ≈ 15~17s，而分片窗口只有 8s，且只回查 `edgeWin-1`——字幕写好时窗口已经翻篇，永远不会被客户端取到（实测 22 次轮询 45s，captions 恒为 0）。worker 改：窗口 8→5s、抓取 12→6s、计时从拿到响应头开始、`reader.cancel()` 不再 await（实测省 3~4s）、抓取重试 3 次/3s 间隔 → 2 次/1s、回查最近 4 个窗口（backlog）而不是只查前一个。客户端改：`liveSn` 的窗口长度跟随 Worker 返回的 `avg_duration_s`（原来硬编码 8）。本地 wrangler dev 实测：首条字幕 ~9s 出现并持续更新（改前恒为空） |
| 1706 | 7.5.3 | 2026-11-24 | patch | **切台即停字幕、清屏，不自动跟台**（用户指令：「切换电台时，字幕功能马上停止，并清空字幕内容；新电台播放后，再显示字幕按钮，等待用户点击后再加载字幕。」）：`poll()` 换台分支原来会「新台支持就自动重启一轮」，改为 `stop(false)` 直接停、不再自动重启；`hideOverlay()` 补上兜底浮层的文本清空（之前只去掉 visible 类，会闪上一句旧字幕）；轮询响应加 `reqUrl === st.url` 校验，防止换台瞬间旧台的响应串到新台。按钮显隐仍由 boot 每秒按 `supportedStation()` 计算，停掉后新台播放中即重新出现 |
| 1705 | 7.5.2 | 2026-11-24 | patch | 修 7.5.1 回归：字幕按钮消失（用户报「沙箱APP更新后，字幕按钮不见了」）。7.5.1 删白名单时按函数区间剪切，把紧随其后的 `isVip` / `loadTrial` / `saveTrial` / `trialLeft` 一起删了，boot() 调 `loadTrial()` 抛 ReferenceError → 整个 IIFE 中断 → `window.BRSubtitle` 未定义 → CC 按钮不出现。恢复这四个函数，复核函数清单：净变化仅剩 `inWhitelist`/`loadWhitelist` 两处（白名单移除本身）。沙箱用 Playwright 实测：`BRSubtitle` 已定义、无 pageerror |
| 1704 | 7.5.1 | 2026-11-24 | patch | **字幕去掉直连流白名单门槛**（用户指令：「可以去掉白名单限制么？」）：此前非 HLS 台（MP3/AAC 直连流）要走服务端白名单（收藏 ∪ 30 天 TOP200 ∪ 新闻访谈 TOP200，305 台）才启用字幕，NPR 24h / NBC News Radio / Fox News Radio 这类不在名单里的台表现为「没有字幕」。成本已有三层兜底（SVIP 订阅/15 分钟试用 + 每日 60 分钟 + Worker 端 1h/设备 KV 额度），白名单属冗余限制，故整块移除：删 `inWhitelist`/`loadWhitelist`/`wlIds`/`WL_KEY` 与三处拦截（start 的 live 分支、换台判断、supportedStation），顺带消掉「白名单 localStorage 缓存 24h 导致新台要等一天」的坑。服务端 /api/v2/subtitle/stations 保留（不再被客户端使用）。沙箱实测：NPR(32220)/NBC(303981)/Fox News Radio(32203) 直连流播放中均出现 CC 入口并可出字。生产未发放 |
| 1703 | 7.5.0 | 2026-11-24 | minor | 字幕 v0.3：Worker live 模式（MP3/AAC 按墙钟窗口）+ HLS 低延迟同步（liveSyncDurationCount 1）+ 白名单扩到新闻/访谈 TOP200 |
| 1702 | 7.4.49 | 2026-11-24 | patch | VIP 试用结束时稳定弹出 SVIP 购买窗（toast 异常不再阻断） |
| 1701 | 7.4.48 | 2026-11-24 | patch | VIP 字幕试用改为 15 分钟（超时提示 SVIP 单独收费） |
| 1700 | 7.4.47 | 2026-11-24 | patch | 字幕每日额度改为 1 小时；Worker 侧 KV 按 IP/设备兜底（防刷） |
| 1699 | 7.4.46 | 2026-11-24 | patch | 白名单放行「有同播 HLS 变体」的 MP3 台（BBC World Service） |
| 1698 | 7.4.45 | 2026-11-24 | patch | 字幕成本收敛：白名单=收藏∪近7天TOP50（服务端接口）+ 每人每日120分钟额度 |
| 1697 | 7.4.44 | 2026-11-24 | patch | 修复字幕 SVIP 越权：user 3（philip.guorj，主 VIP 但无 subtitle 订单）在生产仍见字幕——根因是 subtitle-client.js 的 testFlag() 无门控认 localStorage[br_svip_subtitle_entitled]（沙箱测试残留），控制台 setItem 即可白嫖。改为仅沙箱域 dev.breezeradio.com.cn 认 ?sub=1 与 localStorage 标记，生产域一律走 /api/v2/subtitle/status 账号级校验（只认 vip_orders 里 subtitle% 成功未过期订单） |
| 1697 | 7.4.44 | 2026-11-24 | patch | 字幕 SVIP 测试后门（?sub=1 / localStorage 标记）限沙箱域，生产强制账号级校验 |
| 1696 | 7.4.43 | 2026-11-24 | patch | 字幕方案A：HLS 台全量 + 按台语言参数化（src/dst 传给 Worker，同语种不翻译） |
| 1695 | 7.4.42 | 2026-11-24 | patch | BBC World Service 开字幕时切到同播 HLS 变体（主条目是 MP3，无分片无法对齐），失败回退 MP3 |
| 1694 | 7.4.41 | 2026-11-24 | patch | 修「单屏」档：从双栏内嵌切到单屏时极简页改回全屏显示，不再消失 |
| 1693 | 7.4.40 | 2026-11-24 | patch | 分栏方向新增「单屏」档（不分栏） |
| 1692 | 7.4.39 | 2026-11-24 | patch | 修 APK 内字幕购买接口（相对路径打到 https://localhost）→ 改用 getApiUrl 绝对基址 |
| 1691 | 7.4.38 | 2026-11-24 | patch | 修字幕两处：去掉迷你栏上方浮动 CC；付款截图上传保留 input 并加预览（原替换 label 文本把 input 从 DOM 删了） |
| 1690 | 7.4.37 | 2026-11-23 | patch | 字幕在 APK ExoPlayer 下可开启（start 接受原生播放器） |
| 1689 | 7.4.36 | 2026-11-23 | patch | 字幕支持 APK ExoPlayer：原生位置桥 + 按播放进度对齐分片 |
| 1688 | 7.4.35 | 2026-11-23 | patch | 字幕 SVIP 购买 + 极简页字幕（沙箱 APP 验证版） |
| 1687 | 7.4.34 | 2026-11-23 | patch | 字幕沙箱接入（SVIP 权益占位）：① 字幕 Worker 参数化（/api/subtitle?url=&sn=）——按 HLS 媒体序号 sn 出字，彻底对齐音画（不再固定 BBC、不再一次性 12 条）；只转写客户端前方 8 段、每分片结果进 Cache 反复用，控 AI 成本；② 前端新增 subtitle-client.js：播放页 CC 开关 + 悬浮字幕条，按 hls.js fragPlaying.sn 判断「播到哪段才显示哪段」，非 HLS 台/未授权自动降级；③ i18n 中英双语文案；④ SVIP 权益门槛为占位实现（?sub=1 沙箱测试通道） |
| 1687 | (发放集) | 2026-11-23 | patch | 生产发放 1674-1685：小组件「载入窗口小部件时出现问题」修复（TextViewClock 回退+App 分钟 tick 时钟）；迷你播放栏点台标起播旋转/呼吸不亮修复；单台连续收听 2h 封顶（可配置 关/1h/2h/4h）；极简页播放时图标概率不旋转修复；widget 切台（上/下一台/切源）回填 App 内迷你播放栏与极简页（即时 evaluateJavascript + 共享 prefs 启动回正） |
| 1686 | 7.4.33 | 2026-11-23 | patch | 修复安卓收听时长被成倍重复累计（用户 835 一天 32.5h、真实约 3.3h）：根因是 11-22「按 session 合并」上线后，安卓原生每次 5 分钟自动上报都重新生成随机 session_id，服务端按 session 永远命不中 → 每次上报都新插一行，每行都是本会话累计时长；修复四处：① 原生改为复用一个会话起点时间戳做 session_id（一次收听事件=一条记录）；② 服务端 session 未命中时回退合并：同 user+station 2h 内、时长只增且增长不超墙上时间（±120s 缓冲口吻）即 UPDATE 同一行，已安装的老 APK 无需升级也生效，切走再切回（时长变小）仍另起一行；③ 新增 server/cleanup_cumulative_listening.py（默认 dry-run、迭代收敛）清洗存量：user_history 17,584→15,340 行、3,623h→3,166h（少计 457h 虚高），user 835 由 32.5h 还原为 3.3h，并按删除行数回减 stations.clickcount 2,512 次；④ 取消「同台 24h 已有 2h 就拒收」预拒收（会吞掉同日第二段正经收听），挂机识别阈值 2→4 段顶满 |
| 1685 | 7.4.32 | 2026-11-22 | patch | widget 切台（上一台/下一台/切源）回填 App 内迷你播放栏与极简页：widget 走原生切台不经 JS，新增 ① App 前台时 evaluateJavascript 即时调 window.onWidgetStationChanged；② 共享 prefs pending_station，App 启动/轮询经 getWidgetStationChanged 回正；JS 侧 www/widget-station-sync.js 按 url/uuid 匹配 window.stations，匹配上同步 currentStationIndex/高亮/迷你栏（不触发 play，避免回环），匹配不上仅更台名/图标不动索引 |

| 1684 | 7.4.31 | 2026-11-22 | patch | 封顶到点提示改用**播放通知**承载（真机根因：Android 13+ 本应用 POST_NOTIFICATIONS 未授予，独立通知被系统静默丢弃；前台服务通知豁免该权限）——暂停时通知副标题变「已暂停：单台连续收听已达上限，点「继续播放」可续听」，并在动作位加「继续播放」（点击 = RESUME 并重新起算）。真机闭环已过：2 分钟临时封顶 → 到点 PAUSED + 通知 6 个动作 → 点续播 → 恢复播放且剩余重新 119s |
| 1683 | 7.4.30 | 2026-11-22 | patch | 修极简页播放时电台图标概率不旋转：① openCore 已开页分支（分栏迁移/形态切换）按当前播放态重对齐 pl-is-playing；② bindAudioSync 加 playIcon class 的 MutationObserver（ExoPlayer 路径播放态不触发 audio 事件，原 300ms 轮询外的窗口期不转）；③ 迷你栏点台标/播放按钮起停播即时调 PureListen.syncPlayState 同步极简页旋转类；④ 清理 station-player-page.js 重复的台标分支 |
| 1681 | 7.4.28 | 2026-11-22 | patch | 还原封顶默认 120 分钟（覆盖 1680 的临时 2 分钟验证包）；封顶链路真机确认：起播/切台均重新起算并重排闹钟 |
| 1680 | 7.4.27 | 2026-11-22 | patch | TEMP 封顶临时改 2 分钟做真机到点验证（已作废，勿用；1681 已还原 120 分钟） |
| 1679 | 7.4.26 | 2026-11-22 | patch | 修封顶在「播放中切台」不重置：armListenCap 原放在 startPlayback 之前，而常见切台走 ExoPlayer 复用分支会提前 return，那条路到不了 → 移到 play() 入口（重置容灾链之后），切台即重新计时；同时在该入口撤掉上一条「继续播放」提示 |
| 1678 | 7.4.25 | 2026-11-22 | patch | 封顶链路补日志（armListenCap/clearListenCap 打实际停播剩余），用于定位「切台后封顶闹钟消失」；沙箱验证用 |
| 1677 | 7.4.24 | 2026-11-22 | patch | 生产发放 1676：单台连续收听上限（封顶）默认 2h 可配置（关/1h/2h/4h），起播+切台重新计时，到点暂停弹通知可续播；迷你播放栏点台标起播后旋转/呼吸动画不亮修复；小组件载入崩溃修复（回退 TextViewClock，时钟改 App 分钟 tick 驱动） |
| 1676 | 7.4.23 | 2026-11-22 | patch | 单台连续收听上限（封顶）：默认 2 小时（可关/1h/2h/4h），每个播放事件（起播 + 播放中切台）重新计时；到点自动暂停并弹系统通知「继续播放」可续听（点击 = 重开 2 小时），不退出 App；手动定时关闭仍优先（取更早者）；小组件时钟区只显示手动定时倒计时（封顶不占显示）；设置入口：我的 → 播放设置 → 单台连续收听上限 |
| 1675 | 7.4.22 | 2026-11-22 | patch | 修迷你播放栏点台标起播后台标不旋转：点台标后立即同步 mini.playing 类与播放按钮图标（原逻辑等 playIcon 隐藏 img 的 class 翻转，安卓原生桥起播时未必及时翻转，logo 旋转/呼吸动画不亮） |
| 1674 | 7.4.21 | 2026-11-22 | patch | 修 1673 桌面小组件「载入窗口小部件时出现问题」：系统 TextViewClock 在本机 OPPO ColorOS launcher（系统组件无法替换）inflate 失败 → 整个 RemoteViews apply 崩。回退双时钟叠放为普通 TextView；日常时钟改由 App 分钟 tick 驱动（播放中每整分刷一次，与手机时钟同步 ±1min；暂停/停止即停，零开销）。保留 widget_layout3_* 新资源名（相对线上 1672 仍强制重新 inflate） |
| 1673 | 7.4.20 | 2026-11-22 | patch | 小组件：日常时钟改系统 TextViewClock（HH:mm 由 Android 时钟服务秒级驱动，与状态栏/锁屏同源同步，App 零开销）；设定时时切回 mm:ss 倒计时 TextView，双时钟叠放按状态互斥显隐；布局改名 widget_layout3_* 强制重新 inflate。迷你播放栏：点台标由「进极简播放页」改为切换播放/暂停（极简页仍可从展开箭头进入） |
| 1672 | 7.4.19 | 2026-11-22 | patch | 生产发放 1671：小组件定时关闭（台名行右端时钟/倒计时，循环 15/30/45/60，到点闹钟自动停播）+ 倒计时 mm:ss 秒级刷新 + 闹钟图标；时钟区布局/视觉三轮修正（widget_layout2 强制重新 inflate、白色 13sp、三主题字色提亮）；探索页大洲磁贴口径对齐（大洲映射补全 + UPPER 归并 + TTL 60s） |
| 1671 | 7.4.18 | 2026-11-22 | patch | 小组件倒计时 mm:ss 显示 + 秒级刷新；时钟态显示闹钟图标 |
| 1670 | 7.4.17 | 2026-11-22 | patch | 倒计时mm:ss |
| 1669 | 7.4.16 | 2026-11-22 | patch | 小组件时钟左移+闹钟emoji |
| 1668 | 7.4.15 | 2026-11-22 | patch | 小组件时钟区改白色 13sp |
| 1667 | 7.4.14 | 2026-11-22 | patch | 小组件台名行右端时钟/倒计时区视觉修正：字号 9→11sp、三主题字色提亮（银 #33363D / 橙 #7A5548 / 深灰 #4A4E57），解决 1666「灰暗看不清」；需原生 APK |
| 1666 | 7.4.13 | 2026-11-22 | patch | 修 1665 小组件时钟区不显示：布局改名为 widget_layout2_* 强制重新 inflate |
| 1665 | 7.4.12 | 2026-11-22 | patch | 桌面小组件定时关闭（原生功能正式升版）：台名行右端日常显示时钟 HH:mm，点按循环 15→30→45→60→取消（回时钟），设定时后变倒计时「⏱ 剩余分钟」，到点由系统闹钟自动停播（App 未打开也生效）；与 App 内「定时关闭」共用同一设定；**原生改动需安装新 APK，热更不生效** |
| 1664 | 7.4.11 | 2026-11-22 | patch | 桌面小组件定时关闭：台名行右端日常显示时钟 HH:mm，点按循环设定时 15→30→45→60→取消（回时钟），设定时后该位置显示倒计时「⏱ 剩余分钟」；到点由系统闹钟自动停播（App 未打开也生效），分钟级滴答刷新倒计时；与 App 内「定时关闭」共用同一到点时间戳（WidgetStateStore.KEY_SLEEP_END），App 内设定时桌面同步显示倒计时；需原生 APK（沙箱/生产） |
| 1663 | 7.4.10 | 2026-11-22 | patch | 生产发放 1662：小组件喇叭图标微调（inset 4dp、图标格 padding 1dp，可见尺寸 81dp 贴左上角）；品牌双行 15sp/9.5sp 居中图标下方、英文字距 0.02；纯白配色下线（回落亮银） |
| 1662 | 7.4.9 | 2026-11-22 | patch | 小组件：图标 inset 4dp + 图标格 padding 1dp（再大 4dp），英文名字距 0.06→0.02 |
| 1661 | 7.4.8 | 2026-11-22 | patch | 小组件：喇叭图标格改 2:1 比例自适应 + inset 5dp（图标比 1659 略大），靠左上角；品牌双行居中在图标下方，字号 13sp/8sp → 15sp/9.5sp |
| 1660 | 7.4.7 | 2026-11-22 | patch | 小组件：喇叭图标 inset 10dp→7dp 稍放大并靠左上角；品牌双行「寰宇听风/GLOBAL BREEZE」上移到上下居中 |
| 1659 | 7.4.6 | 2026-11-22 | patch | 小组件：喇叭图标改走 inset drawable + action 下发（真机生效，不再依赖重新 inflate）；去掉纯白主题（回退为三色板） |
| 1658 | 7.4.5 | 2026-11-22 | patch | 小组件：喇叭图标 padding 3dp→5dp 观感缩小；橙红主题色板与品牌红对齐；新增纯白主题（4 色板）；帮助文案补纯白；i18n 同步 |
| 1657 | 7.4.4 | 2026-11-22 | patch | 同 ID+电台 24h 只保留 1 条 2h：上报侧拒收（已有 ≥7200s 不再插新行），统计侧过滤 idle-farm 打标行，清洗脚本删 idle-farm 行 |
| 1656 | 7.4.3 | 2026-11-22 | patch | 收听历史按 session 去重：上报侧合并键改 device_id+session_id（不再按 IP，避免出口 IP 轮转导致同 session 拆多行），统计侧 get_listening_hourly/hour_detail 按 (scope,session,station) 取 MAX 去重，新增 cleanup_duplicate_listening.py 历史清洗脚本 |
| 1655 | 7.4.2 | 2026-11-22 | patch | 用户协议补充Google Play订阅条款；帮助文件修正Play版开通/续费口径，并新增「我的页功能速查」7条（桌面小组件/配色、界面语言、字号、收听模式、自动播放、音量稳定） |
| 1654 | 7.4.1 | 2026-11-22 | patch | Play购买弹窗优化：不透明背景提升对比度、商品信息异步到达自动刷新、按钮加载态与明确价格引导 |
| 1653 | 7.4.0 | 2026-11-22 | minor | 补齐Play Billing客户端：新增iap-google.js，接入Google Play订阅校验；Play版独占内购出口，保留原有提示兜底 |
| 1652 | 7.3.70 | 2026-11-20 | patch | 小部件切台通知栏固定回落App图标，消除旧台logo串台 |
| 1651 | 7.3.69 | 2026-11-20 | patch | 修复无图标电台通知栏误显示上一台台标：页面台标读取改为权威槽位存在即终结 |
| 1650 | 7.3.68 | 2026-11-20 | patch | 统一图标双通道：_pushStationIcon 与预写同用 _pageIconUrlFor，删 stationIconCandidates 通道，消除第二遍延迟/图标抖动 |
| 1649 | 7.3.67 | 2026-11-20 | patch | 通知栏图标收敛收口：_pushStationIcon 页面读不到台标改清图，删候选链外网下载（去其它来源） |
| 1648 | 7.3.66 | 2026-11-20 | patch | 通知栏图标只读页面台标：setStationIcon 预写取 sppMiniLogo/plArt 实际 src，删候选链/本地库/mono 旁路；原生侧回干净 |
| 1647 | 7.3.65 | 2026-11-20 | patch | （未发放，已被 1648 取代）mono 短路方案作废，改"只读页面台标" |
| 1646 | 7.3.64 | 2026-11-20 | patch | 极简页/小部件切台图标滞后：预写URL与小部件播放列表icon均改存本地库URL（faviconLocalUrl 同步源），三切台路径同源 |
| 1645 | 7.3.63 | 2026-11-20 | patch | 通知栏图标收敛：预写 URL 取页面台标 img 实际 src，与页面渲染同源，消除猜 URL 致台标卡住 |
| 1644 | 7.3.62 | 2026-11-20 | patch | 修 readLog 只读文件头32KB致诊断日志停摆 |
| 1643 | 7.3.61 | 2026-11-20 | patch | admin_server 总收听时长统计修复：listening_anon_log 聚合 SQL 统一加 merged_user_id IS NULL 过滤，避免已 merge 进 user_history 的行被双计 |
| 1642 | 7.3.60 | 2026-11-20 | patch | 图标下载观测日志：外网优先代理分支加 logToFile，便于真机诊断 |
| 1641 | 7.3.59 | 2026-11-20 | patch | 通知栏/锁屏图标卡顿修复（原生）：图标下载顺序反转——外网直连源优先走 /proxy/icon 本地库代理（命中落盘 ~1s + immutable 缓存；未落盘服务端现抓+转PNG+落盘），失败再回退直连；本地库源（breezeradio /icons/）保持直连优先。真机日志实证双 play 假设已排除，真因为外网源首次现下载慢。原生 RadioService.java 改动，需重建 APK |
| 1640 | 7.3.58 | 2026-11-19 | patch | VIP双套餐：28元年度/99元永久；经营收款码换APP图标；后端按实付金额反推套餐、后台审核支持永久 |
| 1639 | 7.3.57 | 2026-11-19 | patch | 修复生产收款码换图后CDN/ServiceWorker仍显示旧图：给收款码URL加app-version-code指纹 |
| 1638 | 7.3.56 | 2026-11-19 | patch | 紧凑视图改为默认开启（我的→外观）：仅显式关闭才关，新用户/未设置默认开 |
| 1637 | 7.3.55 | 2026-11-19 | patch | VIP收款码再裁剪：只留完整二维码与APP图标，去掉绿边/金额/收款人文字 |
| 1636 | 7.3.54 | 2026-11-19 | patch | VIP微信收款码换新图：中间照片替换为APP图标、去掉¥28金额文字、保留固定金额码与收款人 |
| 1635 | 7.3.53 | 2026-11-19 | patch | TODO: 填写改动摘要 |
| 1634 | 7.3.52 | 2026-11-19 | patch | TODO: 填写改动摘要 |
| 1633 | 7.3.51 | 2026-11-19 | patch | TODO: 填写改动摘要 |
| 1632 | 7.3.50 | 2026-11-19 | patch | TODO: 填写改动摘要 |
| 1631 | 7.3.49 | 2026-11-19 | patch | TODO: 填写改动摘要 |
| 1630 | 7.3.48 | 2026-11-19 | patch | 小组件配色正式版：清除 BR-WIDGET 调试日志 |
| 1629 | 7.3.47 | 2026-11-19 | patch | 小组件配色：加诊断日志验证 refresh 链路是否真正执行 |
| 1628 | 7.3.46 | 2026-11-19 | patch | 移除配色按钮禁用与『需更新到7.3.40』提示（7.3.40+ 均含配色桥，禁用逻辑误判） |
| 1627 | 7.3.45 | 2026-11-19 | patch | 小组件限制为单实例（App内添加前检查已有实例）+ 配色改按主题选独立布局 |
| 1626 | 7.3.44 | 2026-11-19 | patch | 小组件配色改按主题选独立布局：修同layoutId复用旧视图树致换色失败 |
| 1625 | 7.3.43 | 2026-11-19 | patch | 配色桥缺失时明确提示（不再静默无反应），色板禁用态 |
| 1624 | 7.3.42 | 2026-11-19 | patch | 修我的页添加小组件卡片不显示：卡片原在被隐藏的 mineGroupMore 内，移到一级 |
| 1623 | 7.3.41 | 2026-11-19 | patch | 修我的页添加小组件卡片不显示：桥注入时序改为事件+轮询兜底 |
| 1622 | 7.3.40 | 2026-11-19 | patch | 小组件支持配色主题选择（亮银/橙红/深空灰）：我的页色板切换，官方API实现无反射 |
| 1621 | 7.3.39 | 2026-11-19 | patch | 桌面小组件改亮银主题：机身银灰渐变、台名窗/胶囊深灰、前景改深色保证对比 |
| 1620 | 7.3.38 | 2026-11-19 | patch | 小组件回退1615全部改动修载入失败，并加onUpdate兜底布局 |
| 1619 | 7.3.37 | 2026-11-18 | patch | 小组件回退台名TextView到1614已验证配置，修「载入窗口小部件时出现问题」 |
| 1618 | 7.3.36 | 2026-11-18 | patch | 小组件修复：移除setBoolean致载入失败；布局改名强制重膨胀免卸载 |
| 1617 | 7.3.35 | 2026-11-18 | patch | 小组件台名改滚动显示（marquee + setSelected 双保险），去掉手动截断 |
| 1616 | 7.3.34 | 2026-11-18 | patch | 小组件台名改两行显示（权重26→34），截断上限10→22字；附marquee属性 |
| 1615 | 7.3.33 | 2026-11-18 | patch | 小组件自动刷新：APK更新后主动重推、resize重推、播放态变化统一刷新 |
| 1614 | 7.3.32 | 2026-11-18 | patch | 小组件微调：品牌双行上移8dp、台名字号 14sp→12sp 防显示不全 |
| 1613 | 7.3.31 | 2026-11-18 | patch | 小组件改 4x2：品牌双行、切源双箭头加大、修播放态与切台台名 |
| 1612 | 7.3.30 | 2026-11-18 | patch | 小组件改比例化布局（方案C）：背景图拆分独立素材，修复任意尺寸下文字错位 |
| 1611 | 7.3.29 | 2026-11-18 | patch | 桌面小部件播放控件精确落位：三个旋钮各配独立透明热区对准底座中心，间隙5dp不重叠 |
| 1610 | 7.3.28 | 2026-11-18 | patch | 桌面小部件改方案B橙红主题(SANGEAN参考造型)：左大喇叭+右侧三行(台名/播放控件/换源行)，品牌字移至喇叭下方 |
| 1609 | 7.3.27 | 2026-11-18 | patch | 桌面小部件改极简页压缩版：去唱片盘，台名+我的收藏切源行+三键；widget可点击切源并反向同步App极简页 |
| 1608 | 7.3.26 | 2026-11-18 | patch | 桌面小部件改4×3横条：左右对称喇叭+品牌、中部脉冲柱逐帧动画、台名独立一行；底部三旋钮 |
| 1607 | 7.3.25 | 2026-11-18 | patch | 桌面小部件改4×2横条信息条；我的页新增App内添加组件入口(requestPinAppWidget) |
| 1606 | 7.3.24 | 2026-11-18 | patch | 修 RemoteViews 载入失败(载入窗口小部件时出现问题)：热区纯View改ImageButton、vector图标改PNG、去TextView shadow |
| 1605 | 7.3.23 | 2026-11-18 | patch | 修桌面小部件在部分启动器小部件面板找不到：previewImage 由 XML drawable 改为直接引用 PNG bitmap |
| 1604 | 7.3.22 | 2026-11-18 | patch | 桌面小部件需重新安装 APK 才能生效：标记 minApkCode=1604 强制沙箱设备装包 |
| 1603 | 7.3.21 | 2026-11-18 | patch | ① 新增 Android 桌面小部件（1×2）：点击播放/暂停上次台、前后台切台；JS 桥持久化播放台/列表/默认台到 SharedPreferences；② 探索页语种问候语图标改为固定 66px 宽：JS 用 canvas 实测文本像素宽（--greet-w100），CSS min() 反算字号——短词跟随全局文字档位、长词（如こんにちは）自动缩小至 9.4px，不撑大图标 |
| 1602 | 7.3.20 | 2026-11-18 | patch | 探索页语种问候语图标：字号上限 15px→11px（用户反馈顶格偏大），并改为乘 --font-scale 跟随全局文字大小档位 |
| 1601 | 7.3.19 | 2026-11-18 | patch | PWA 鸿蒙 NEXT 兼容：MediaSession 降级、支付提示、添加到桌面引导 |
| 1600 | 7.3.18 | 2026-11-18 | patch | 通知栏/锁屏电台图标换台滞后修复：从页面直读台标（补迷你条/卡片选择器 + 等图加载 ≤1.2s + 音频路径先绑迷你条再推图标）；配合 br-api 图标抗洪，图标抓取不再卡死整站 |
| 1599 | 7.3.17 | 2026-11-17 | patch | br-api 代理抗洪补强：图标再加 40 并发子限额（全局 100），图标风暴不再挤占音频起播槽位 |
| 1598 | 7.3.16 | 2026-11-17 | patch | 修复 br-api 全站 504 风暴：图标请求改走独立短超时连接池；/proxy/* 加全局并发闸门（超限 503+Retry-After，流式在生成器内释放）；修掉 /proxy/icon 与 /proxy/monogram 里 threading.Event.wait 阻塞事件循环 |
| 1597 | 7.3.15 | 2026-11-17 | patch | 修复登录页在小屏幕上拉不到底、看不到「开始畅听」按钮的问题 |
| 1596 | 7.3.14 | 2026-11-17 | patch | 帮助文件新增「九、VIP 会员」整章 5 问：权益清单（7 项）、如何开通、7 天免费试用、到期与续费、换机迁移。开通方式按平台自适应渲染（iOS→App Store 订阅、Play 合规版→指引 Play Billing、Android/Web→充值订阅+微信扫码），避免单一静态文案在 iOS 上写出站外支付路径（3.1.1 审核风险）。邀请码已下线故不写入 |
| 1595 | 7.3.13 | 2026-11-17 | patch | 帮助文件去掉浮动播放页表述（该页已移除、由极简页替代，代码 openStationPlayerPage 现直接调 PureListen.open）：Q28 改为「如何退出极简页、回到主界面」并给出真实路径（左上返回/关闭双栏 + 顶部下滑），归入「五、极简模式」章节；Q6 改为「点迷你条展开极简页」；Q36 分栏表述改「极简页」；同步修注释 |
| 1594 | 7.3.12 | 2026-11-17 | patch | 用户协议 §6 精简：删除「Android / Web：提供本地支付通道与邀请码等开通方式」中文条目及英文段落末句（保留 iOS 自动续订与购买免注册条款） |
| 1593 | 7.3.11 | 2026-11-17 | patch | 移除录音功能：删录音页 DOM/CSS/i18n 帮助章节、page-router 路由与埋点、Android RECORD_AUDIO+MODIFY_AUDIO_SETTINGS 权限、iOS NSMicrophoneUsageDescription、两端 downloadBase64 死接口（前端已无调用）；语音搜索随之移除。保留 APK 下载 download() 与热更 downloadUpdate() 两条通道（一行未动，已实测 200 且大小与清单一致）；downloadFile 默认文件名 recording_→download_ |
| 1592 | 7.3.10 | 2026-11-17 | patch | 定时关闭统一到一个触发点：新增 sleep-timer.js 作唯一管理器（状态/计时/持久化/原生兜底/到点行为），标准模式与极简模式降为渲染适配层并共享同一份状态；档位统一 15/30/45/60（原极简页为 30/60/90）；极简页补上原生 setSleepTimer，修熄屏后定时失效；旧键 brPureSleepEnd 自动迁移。帮助文件按实际功能更新：新增「极简模式」章节、纠正收听历史口径（7天按日期分组、不显示时长）、补界面个性化三项、更新日期 |
| 1591 | 7.3.9 | 2026-11-16 | patch | 通知栏/锁屏台标改为直接读页面上已渲染的图：readIconFromPage 优先取极简页 .pl-art（同源直接读像素、跨域把页面已验证的 URL 交原生下载，绕开 CORS 且拿 128px 原图）；无图标台（页面已落 app-icon.png）立即清图不再空等 8s×N，修「无图标电台卡住」 |
| 1590 | 7.3.8 | 2026-11-16 | patch | 修通知栏/锁屏电台大图标滞后：RadioService 新增 LruCache 图标内存缓存（8MB），play() 同步命中即换图取代每次现下载（原最坏约20s）；移除全部 5 处位图 recycle 改由缓存持有，buildNotification 加 isRecycled 守卫 |
| 1589 | 7.3.7 | 2026-11-16 | patch | 相似电台页筛选理由改为置顶（flex order:-1 提到网格之前，DOM 不动）：与网格留 14px、与页标题保持保护间距（矮横屏单独抬到 16px 避免贴住标题）；空态不占位 |
| 1588 | 7.3.6 | 2026-11-16 | patch | 极简页翻页控件行拉长到与播放控件同宽：.pl-dots 改定宽居中（基准/内嵌 222、矮横屏 184、上下分栏 186），箭头贴两端、三点紧凑居中；左右分栏 dots 在右屏故保持跨屏铺开并显式重置定宽 |
| 1587 | 7.3.5 | 2026-11-16 | patch | 极简页：去掉操作提示文字（原与三点重叠33px）；切台源行（我的收藏）改为置底横栏，样式对齐主页底部栏目 .bottom-nav（贴底/磨砂/上边框/上投影/等分/active主题橙浅底），底栏预留104px 并把控制区沉到栏上方；上下分栏时该行钉在折痕下部顶边（去上投影避免跨折痕） |
| 1586 | 7.3.4 | 2026-11-16 | patch | 相似电台卡片与主页电台卡完全统一：按压态改为主页口径（scale .95 + 阴影 0.06，亮色底色不变、暗色 gray-200），网格间隙 14→10px，并删除上一轮误加的暗色 4% 阴影（实测暗色主页卡为 none） |
| 1585 | 7.3.3 | 2026-11-16 | patch | 修复分栏下主页上滑时铰链处拉出黑线（根因 index.html 关键样式 html,body 深底 #040a1c + body 高度锁 100%，分栏态把 html 一并拉平到 var(--gray-100)）；相似电台卡片回到与主页电台卡完全同口径（撤销 1561 灰底，补齐台名 gray-800 与暗色 4% 阴影） |
| 1584 | 7.3.2 | 2026-11-16 | patch | 极简三页（播放/信息/相似）底色统一取主页 var(--gray-100)，去掉深底+白/黑雾 scrim；移除铰链折痕阴影与播放微光，分栏死区与两侧同色 |
| 1583 | 7.3.1 | 2026-11-15 | patch | 闲鱼库存号 VIP 惰性激活：开号挂 xianyu_account_pending（永久兜底不过期），买家首次登录自动转正为「登录起 365 天」（auth_api 登录钩子，SAVEPOINT 降级不影响登录）；到期日 CSV/交付口径同步为「登录起N天」 |
| 1582 | 7.3.0 | 2026-11-15 | minor | 闲鱼渠道：scripts/xianyu_batch_open.py 批量开号器——随机英文词库昵称（邮箱=昵称@globalbreezeradio.com 严格成立），--dry-run 本地预览 / --check 只读诊断 / --run 经 SSH 送服务器执行（预建 users + user_entitlements 手动 VIP 绑 user_id + vip_orders 对账，事务整体回滚保护，不改任何现有服务）；营销素材 xianyu/（750 方首图 + 深浅两版详情页） |
| 1581 | 7.2.23 | 2026-11-15 | patch | 修复相似页关闭再打开后永久加载中；AI简介加载中提示+失败兜底；相似页超时可重试；右上角×改左上角返回 |
| 1580 | 7.2.22 | 2026-11-15 | patch | 1576：折叠屏铰链凹槽——双栏/分栏 24px 死区从纯白带改为折痕阴影凹槽（浅色深墨脊线/深色微亮脊线，柔和衰减模拟真机折痕投影），播放中脊线透出主题色微光并极慢呼吸（prefers-reduced-motion 退静态）；播放态由 renderPlayState 镜像到 html.br-hinge-playing |
| 1579 | 7.2.21 | 2026-11-15 | patch | 修复 iOS WKWebView 极简页隐藏页内容透出：移除 .pl-panel 的 preserve-3d，非当前页加 visibility:hidden 硬兜底（visibility 延迟 .48s 保留翻页动效） |
| 1578 | 7.2.20 | 2026-11-15 | patch | 折叠内屏电台卡片尺寸对齐外屏：>=480px 列宽 标准110→99 / 紧凑82→74 |
| 1577 | 7.2.19 | 2026-11-14 | patch | 1577：外屏竖向显示极简页时旋转屏幕不再回到主页——applyMainSplit 的「无分栏意图」分支旧版无条件 closeEmbed()，会把独立全屏极简页（_embed=false 且 state.open=true）一并 close()，转屏即回主界面；改为仅当确实处于双栏/内嵌形态（had 或 _embed）才收起，独立全屏极简页跳过 close、由 applyFoldMode 按新方向重算布局 |
| 1576 | 7.2.18 | 2026-11-14 | patch | 1576：补紧凑视图(html.br-compact)的高特异性 1fr 覆盖漏洞——同档网格改固定 82px 列宽/gap10/center，保证所有档位卡片跨内外屏恒定；卡片探针扩到标准/暗色/大字/紧凑 8 用例 |
| 1575 | 7.2.17 | 2026-11-14 | patch | 折叠屏1575：旋转时左右/上下分屏直接迁移形态不经过满屏；电台卡片列宽钉死110px、gap12px，内外屏尺寸恒定且内屏由7列扩到8列 |
| 1574 | 7.2.16 | 2026-11-14 | patch | 用户口径「左右分屏限定在一个屏幕方向，另外一个上下分屏」：新增 splitDirection() 单一真源（auto=横左右/竖上下，swap=互换，h=总是左右，v=总是上下）；h 方向才允许主界面左右双栏，v 方向点箭头退回全屏极简页并挂 pl-fold-split 上下分栏（上半屏身份+下半屏主体）；applyFoldMode 在 h 方向清空全部 pl-fold-* 使两套分栏严格互斥；上下分栏对非 VIP 开放（下半屏是封面控制区，VIP 差异仍由 setPane 内容门控）；新增 API getSplitDirection() |
| 1573 | 7.2.15 | 2026-11-14 | patch | 主界面分栏设计修正：① 双栏阈值 840→620（短边 560），修复折叠内屏（690~780）进不了双栏、点箭头只得到「全屏极简页左右分栏 = 左封面右信息」的问题；② 几何可分栏时极简页不再自带 pl-fold-*（两套分栏互斥）；③ 去掉「必须横向」门槛，点箭头是显式意图，近方形内屏竖持也能分栏；④ 左栏 = 半屏 min(560px,50dvw-12px)，显示主页/搜索/我的；右栏 = 极简页/电台信息/相似电台三页；右栏 × 关闭后恢复横屏单栏 |
| 1572 | 7.2.14 | 2026-11-14 | patch | 主界面双栏改为按需触发：默认宽屏单栏，点迷你播放栏右端箭头才进双栏（左栏竖屏页面 + 右栏极简页），右栏×退出回单栏 |
| 1571 | 7.2.13 | 2026-11-14 | patch | 主界面双栏：右栏极简页保留 × 关闭按钮，点击关闭双栏恢复单栏（本会话内不自动重开）；手势与 document 级切页/下拉刷新隔离 |
| 1570 | 7.2.12 | 2026-11-14 | patch | 主界面折叠双栏：展开态左栏主页/探索/我的 + 右栏极简播放页（非VIP仅封面，VIP可切信息/相似） |
| 1569 | 7.2.11 | 2026-11-14 | patch | 极简播放页呼出对全体用户开放（非 VIP 也能打开封面页）；「电台信息」「相似电台」两页保持 VIP 门控：setPane 内容层拦截 + showVipPrompt；折叠分栏形态仅 VIP（非 VIP 单屏封面）；新增 i18n 键 vipFeatPurePages（zh/en） |
| 1568 | 7.2.10 | 2026-11-14 | patch | 相似卡紧凑档网格锁列宽(auto-fill,minmax(0,84px))，根治紧凑+宽屏(外屏横放/分屏)下1fr撑大放大；删冗余窄屏3列特例；**已发放生产**（2026-11-14，生产 1561→1568，APK 通道，1562-1567 随本版一并上线）；**已上传 ASC/TestFlight**（2026-11-14 10:09，iOS build 1568 状态 VALID，自动签名导出，未提交审核） |
| 1567 | 7.2.9 | 2026-11-14 | patch | agent 编辑→部署循环多 bump 一版（auto-sync 不 bump，仅提交工作树）——实际改动见相邻版本；紧凑锁宽同 1568 |
| 1566 | 7.2.8 | 2026-11-14 | patch | 相似卡列宽锁上限(minmax(0,84px))下沉到基础.pl-sim-grid，根治外屏横放(单栏)等所有形态放大；保持尺寸+行自动多列折叠 |
| 1565 | 7.2.7 | 2026-11-14 | patch | agent 编辑→部署循环多 bump 一版（auto-sync 不 bump，仅提交工作树）——实际改动见相邻版本；基础下沉同 1566 |
| 1564 | 7.2.6 | 2026-11-14 | patch | 相似卡图标锁列宽扩展覆盖左右分栏/外屏横放(pl-fold-vsplit)，与上下分屏同口径：不放大、多余自动换行 |
| 1563 | 7.2.5 | 2026-11-14 | patch | agent 编辑→部署循环多 bump 一版（auto-sync 不 bump，仅提交工作树）——实际改动见相邻版本；vsplit 锁宽同 1564 |
| 1562 | 7.2.4 | 2026-11-14 | patch | 上下分屏(pl-fold-split)相似卡图标锁列宽上限84px不放大，多余自动换行成多行 |
| 1561 | 7.2.3 | 2026-11-14 | patch | **极简页相似卡：亮色下降为浅灰，消除「白纸浮在灰雾上」**（用户指令「按卡片降浅灰改」）：\n\n**问题定位**：这不是扁平化指标问题，而是**配色反差**。对用户截图做像素分析并复现，实测（380×872 亮色）：页面底色亮度 **167**（极简页是深蓝黑 `#10131F` + 80% 白 scrim 混出的灰雾），卡片纯白亮度 **255**，**反差 87** —— 卡片像白纸浮在雾上；且 4 张卡横向间隙仅 10px，白对白连成一条白带。暗色下反而和谐（页面 5 / 卡片 18，反差 13），**问题只在亮色**。\n\n**选色依据（实测渲染值，非 token 色值）**：极简页有半透明白雾叠层，token ≠ 渲染值，必须按渲染值判断。候选反差：`gray-200`→67、`gray-300`→48、`gray-400`→20。**采纳 `gray-300`**（`#dcd7cf`，渲染 `rgb(224,224,224)`）：反差从 87 降到 57（降 34%），台名文字对比 **6.7:1** 远超 WCAG AA 的 4.5:1。不选 `gray-400` 因反差仅 20，卡几乎糊进背景、台标失去承载面反显脏。\n\n**具体改动**：① 亮色卡片底色 `--card-surface`(\#fff) → `--gray-300`；② 阴影 `4%` → `none`（灰底上 4% 本就不可见），改「无阴影 + 极细暖边 `rgba(20,14,10,.05)`」，靠边界而非投影界定，这才是扁平语言；③ 按压 `4%→6% 阴影微调` 在灰卡上看不出，改「底色压深到 `gray-400`」；④ 卡片横向间隙 **10px → 14px**（灰卡需明确留白才不粘连）；⑤ **暗色完全不动**（已足够克制，动它会失去分层）。\n\n**验证**：`probe_sim_card_style.mjs` 扩到 **42 项 / FAILS=0** —— 新增「亮色卡片为浅灰(非纯白)」（亮度 <245）、「亮色卡与页面反差合理」（150–245）两条；原「亮色边框/阴影与主页逐项一致」两条**按新设计意图改写**为「无重阴影(扁平)」「边框极淡(扁平)」——因为相似卡改为灰底后不再与白卡主页同口径，这是刻意的调整而非回归。实测：亮色卡 `rgb(224,224,224)` 亮度 224；暗色仍 `rgb(18,19,22)` 不变；横间隙 14px。回归：`probe_sim_card_padding`、`probe_compact_icon`、`probe_explore_dot_gap`、`probe_fav_back_btn`、`probe_scene_to_moods`、`probe_explore_search_btn`、`probe_mini_marquee` 全 0 失败；`vitest` 6 文件 69 项通过。**已发放生产（hot_update_only.py 纯前端热更，2026-11-14，线上 7.1.76/1529 → 7.2.3/1561）** |
| 1560 | 7.2.2 | 2026-11-14 | patch | **相似电台卡补齐「扁平化轻版」，与主页方卡完全同口径**（用户提议「相似电台，电台卡片也可以做成扁平化，提升高级感？」—— 采纳）：\n\n**核查发现**：扁平化块（`styles.css:7187`）覆盖了 `.recommend-card` / `.station-card` / `.category-card` / `.spp-rec-item` 四类，**独漏 `.pl-sim-card`**，所以它还留着旧一套语言。实测三项偏离：\n| 项 | 主页卡 | 相似卡（修前） |\n|---|---|---|\n| 暗色边框 | `transparent` | `rgba(255,255,255,.07)` 可见边框 |\n| 按压反馈 | 阴影微调 | `scale(.95)` + 背景变色（偏「弹」） |\n| 台标内层底色 | `transparent` | `gray-200` / 暗色 `gray-300` 灰底 |\n（亮色下阴影 4% 与圆角 12px 本已一致，无需改。）\n\n**修法**（用户拍板：按压与主页一致、暗色边框透明）：① 暗色去可见边框，靠卡面 vs 页面底分层；② 取消 `scale(.95)`，改为主页同档「阴影 4%→6% 微调」，暗色下无阴影；③ 台标去灰底透出卡面。\n\n**踩的坑（特异性）**：台标那条第一版写 `.pl-sim-card .pl-sim-box` 无效 —— `7430` 行 `html.br-dark-mode .pl-sim-box` 带 `html` 前缀，特异性更高，暗色实测仍是 `rgb(26,27,30)`。改成 `html .pl-sim-card .pl-sim-box` + `html.br-dark-mode .pl-sim-card .pl-sim-box` 两条才生效。**又一次印证：改 CSS 必须先算特异性层级。**\n\n**验证**：`scripts/probe_sim_card_style.mjs` 扩到 **38 项 / FAILS=0** —— 新增亮色三项（边框/阴影/台标底色与主页一致）+ **暗色独立一轮**（边框透明、阴影 none、台标底色透明、按压 transform 为 none）。覆盖 紧凑ON/OFF × 亮/暗 四种组合。回归：`probe_sim_card_padding` 3 组、`probe_compact_icon` 11 项、`probe_explore_dot_gap` 13 项、`probe_fav_back_btn` 14 项、`probe_scene_to_moods` 16 项、`probe_explore_search_btn` 16 项、`probe_mini_marquee` 13 项、`vitest` 6 文件 69 项全通过。**生产 / 发放未做** |
| 1559 | 7.2.1 | 2026-11-14 | patch | **相似电台页卡片全面对齐主页方卡**（用户指令「相似电台页面的电台卡片样式学习主页的电台卡片，尺寸、内容和样式」）：\n\n**实测基线（改动前，350px）**：紧凑 OFF 下两卡已基本一致；**紧凑档有 4 项偏离** —— 图标占卡宽 59.2% vs 63.9%、卡片圆角 10px vs 12px、内距 `4px 4px 5px` vs `6px 5px`、台名字号 10px vs 11px。根因是紧凑块里为相似卡留着**另一套自定值**（`minmax(56px,1fr)` / 内距 4px / 圆角 10 / 图标 70% / 台名 10px）。\n\n**尺寸与样式**：紧凑档改为主页同值 —— `repeat(4,minmax(0,1fr))` + gap 10px、内距 `6px 5px`、圆角 12px、图标 76%、台名 `var(--font-11)` + `padding-top:2px / margin-bottom:3px`；≤349px 跟主页一样降到 3 列。\n\n**内容**：相似卡原本只有「台标 + 台名」，现补齐与主页同构的 meta —— **延迟圆点**（`window.delayClass` 着色）**+ 音质签**（`window.qualityTagHtml`），并沿用主页那套定位：meta 归零只当挂载点、圆点 `absolute left:7px bottom:5px` 钉左下、`q-tag` `right:7px bottom:5px` 钉右下。**不加国旗/国家名** —— 1422 有用户明确记录要求相似卡去掉该行，不能借这次对齐改回来。\n\n**踩到的一个坑**：补齐后紧凑档仍矮 18px（99 vs 117）。查明主页紧凑档的 meta 保留了 **22px 高度**（历史规则 `html.br-compact … .recommend-card-meta{height:22px}` 因多一个 html 元素而赢过归零规则），相似卡 meta 被压成 0 → 整卡偏矮。补同高后实测差 **4–5px**（来自台名保留两行 min-height，属合理）。\n\n**验证**：新增 `scripts/probe_sim_card_style.mjs` **17 项 / FAILS=0**（紧凑 ON/OFF 各 8 项 + 1 项总计）——图标占卡宽、正方形、图标圆角、卡片圆角、内距、台名字号、**卡片高度差 ≤8px**、有 meta、有延迟圆点、**无国旗(1422)**、圆点钉左下（偏移 [8,6]）、音质签钉右下、无 JS 报错。实测：紧凑 OFF 主页 122 / 相似 127；紧凑 ON 主页 117 / 相似 121。回归：`probe_sim_card_padding` 3 组、`probe_compact_icon` 11 项、`probe_explore_dot_gap` 13 项、`probe_fav_back_btn` 14 项、`probe_scene_to_moods` 16 项、`probe_explore_search_btn` 16 项、`probe_mini_marquee` 13 项、`vitest` 6 文件 69 项全通过。**生产 / 发放未做** |
| 1558 | 7.2.0 | 2026-11-14 | minor | **「场景」英文统一为 Moods（含极简页）+ 版本跨度到 7.2.0**：\n\n**需求**（用户）：「把场景的英文统一成 Moods，包括极简页面」，并追加「Playlists 改成 Moods」。\n\n**改动（英文侧 9 处，中文侧不动）**：\n| 位置 | 原文 | 现文 |\n|---|---|---|\n| 分类页磁贴 | `Scenes` | **`Moods`** |\n| 探索页磁贴 | `Scenes` | **`Moods`** |\n| 极简页来源 chip | `Playlists` | **`Moods`** |\n| 全场景歌单标题 | `🎵 All Scene Playlists` | **`🎵 All Mood Playlists`** |\n| 分类页副标题 | `Browse by scene, music, …` | **`Browse by mood, music, …`** |\n| 探索页副标题 | `Filter by region, type and scene` | **`… and mood`** |\n| 探索页提示 | `… by region, type and scene, …` | **`… and mood, …`** |\n| 帮助问答 | `… Global Hot / Scene Playlists` | **`… / Mood Playlists`** |\n| 源码注释 | `Scene playlist label…` | **`Mood playlist label…`** |\n\n中文侧保持「场景」「场景歌单」不变（用户只要求改英文）。\n\n**为什么用 Moods**：同类产品（Spotify / Apple Music）对「心情/时刻」类歌单普遍用 Mood，比 Scene（偏戏剧场面）更贴英文用户直觉。\n\n**验证**：新增 `scripts/probe_scene_to_moods.mjs` **16 项 / FAILS=0** —— 英文 8 个主键全部为 Mood(s)、**全量扫描无残留 scene**、**极简页来源 chip 实际渲染为 Moods 且不再出现 Playlists**、中文 4 项保持不变、中英均无 JS 报错。\n\n**版本**：按用户指令从 7.1.103 跨到 **7.2.0**（minor 升级）。 |
| 1557 | 7.1.104 | 2026-11-14 | patch | **极简播放页图标改为相对定位：表盘中心锚定页面上部 1/4（25dvh）**（用户指令「极简播放页面，图标的位置是相对的，放在页面上部1/4高度处。可行？」；确认口径：**表盘中心**在 25%、**全形态统一** + 重装 iPad 对比）：\n\n**现状实测（改前，6 视口 Playwright 几何探针）**：图标（.pl-dial，台标与之同心）中心并不在 1/4，且随形态漂移 —— 手机 390x844 **23.3%**、430x932 **21.1%**、iPad 竖 1032x1376 左右分栏 **12.3%**、iPad 横 1376x1032 **16.4%**、折叠内屏竖 691x763 上下分栏 **9.7%**、矮横屏 844x390 **23.1%**。\n\n**根因**：.pl-hero 用固定 margin-top: 52px（单栏）/ 0（分栏），.pl-dial 尺寸在 5 处分支各写一套（min(64vw,250px) / 26vh,132px / 32vh,150px / 40vh,120px / vsplit 带折痕约束），没有任何规则按视口高度定位 —— 屏幕越高、分栏 padding 越小，图标越贴顶。另发现旧 .pl-hero 的 margin-top 里又叠了一次 env(safe-area-inset-top)，而 .pl-panel 的 padding-top 已含一次，真机上 safe-area 被**双计**。\n\n**改法（www/styles.css）**：不动 flex 文档流（避免台名/播放键脱流错位），抽三个变量 --pl-cover-pt / --pl-dial-size / --pl-hero-anchor(=25dvh)，.pl-hero 的 margin-top 改为 max(0px, calc(var(--pl-hero-anchor) - var(--pl-cover-pt) - var(--pl-dial-size) / 2))，使 dial 中心恒等于 25dvh；.pl-dial 的 width 统一读 var(--pl-dial-size)，5 处分支只改变量值（单栏 / 矮横屏 / pl-fold-split / pl-fold-vsplit / 矮横屏+vsplit）。--pl-cover-pt 与各分支 .pl-panel padding-top 同口径，顺带修掉 safe-area 双计。矮横屏（<=500px 高）保留 .pl-panel-cover 的 justify-content:center 兜底：实测中心 26.7%（误差 <2pp）、控制区与页脚重叠 0px；若强行改 flex-start 会把 .pl-ctrls 压住 .pl-dots 约 17px，故不拉平。\n\n**验证（真实 CSS，非注入模拟）**：改后同 6 视口 .pl-dial 中心 = 手机 25.0% / 25.0%、iPad 竖 25.0%、iPad 横 25.0%、折叠内屏竖 25.0%、矮横屏 26.7%；heroMt 分别为 66.2 / 88 / 175 / 89 / 116.75 / 27.1px；所有视口 .pl-ctrls 与 .pl-dots / .pl-hint 重叠 **0px**，台名/播放键未被裁，JS 报错 0。改前先把同一公式注入页面做只读预演，5/6 视口精确 25%、零重叠，确认可行后才落源码。\n\n**落地验证（2026-11-14 00:2x–00:4x）**：新增 `scripts/probe_pl_dial_25.mjs`（自带静态服务、6 视口、7 类断言）**FAILS=0**，输出 `docs/PROBE-pl-dial-25-1557.txt`；`vitest` 6 文件 69 项全通过。\n\n**折叠屏回归**：`probe_fold_split` 8 组 / `probe_fold_vsplit` 8 组均 PROBE_DONE 且页脚重叠 0；`probe_fold_vsplit_dots` 首轮 FAILS=3（均为「下一页/上一页后 on 状态采样过早」，左屏几何、点阵、箭头尺寸全 PASS），**连跑 3 轮均 FAILS=0**，判定为探针冷启动时序抖动（该探针历史上有同类随机失败记录），非本次 CSS 改动引起。用户取消了 8099 常驻静态服务后，改用**进程内一次性 8138 服务**跑支持 `BR_PROBE_URL` 的 3 个探针；另 4 个硬编码 8099 的既有探针本轮未跑。\n\n**iPad 设备验证**：`npx cap copy ios` 后 `index.html` / `styles.css` / `pure-listen.js` 与包内 md5 逐文件一致；`xcodebuild -sdk iphonesimulator -derivedDataPath /tmp/br_sim_build_1558` **BUILD SUCCEEDED**，包内 Info.plist 7.2.0/1558、`__diag`=0、含 `--pl-hero-anchor`。覆盖安装到 iPad Pro 13-inch (M5) 后抓图 `docs/PROBE-ipad-1558-dial25-vsplit.png`：左右分栏正常（左极简播放 + 右电台信息）、无诊断条；对截图左半屏近白台标做像素定位，中心 y=686/2752 = **24.9%**，与 25dvh 目标一致（改前同视口同分栏本地探针为 12.3%）。包版本 1558/7.2.0 是并发会话的 minor 升版，包含本改动及其它并发改动。\n\n**数据边界**：25dvh 按视口高度计算，未在 iPhone 刘海/动态岛真机验证 safe-area 视觉（探针 env() 恒为 0）；设备截图用像素法测台标中心（误差约 ±0.5pp），未在设备内读 DOM 数值；矮横屏 26.7% 是刻意保留的兜底偏差；4 个硬编码 8099 的既有折叠探针本轮未跑。生产 / 发放 / 沙箱未做。 |
| 1556 | 7.1.103 | 2026-11-14 | patch | **探索页搜索结果卡：延迟圆点改为固定在卡片左下角**（用户指令「圆点位置需要固定在卡片的左下角」）：\n\n**问题**：1555 版为解决「圆点压文字」，我把圆点改成了 `position:static + margin-left:auto`（想让它在流内仍靠右）。间距问题解决了，但**圆点跟着 flex 排到了右边** —— 实测距卡左 **81px**、而卡片只有 95px 宽；且位置会随内容宽度漂移，不符合「固定左下角」。\n\n**修复**：圆点改回 `position:absolute; left:6px; bottom:5px`，钉死左下角（卡片本身已是 `position:relative`，无需额外处理）；原「空一行」的间距改由**卡片 `padding-bottom`** 承担（常规 16px / 紧凑 14px），文字不再被压。首页方卡本就是这套方案，本次让探索页与之一致。\n\n**实测（350px）**：\n| 档位 | 距卡左 | 距卡底 | 定位 | 文字到圆点 | 名称被压 |\n|---|---|---|---|---|---|\n| 紧凑 OFF | **7px** | **6px** | absolute | +20px | 否 |\n| 紧凑 ON | **7px** | **6px** | absolute | +15px | 否 |\n两档位置**完全一致**（7,6），不再随内容/档位漂移。\n\n**验证**：`scripts/probe_explore_dot_gap.mjs` 判据升级为 **13 项 / FAILS=0** —— 新增「圆点绝对定位」「圆点固定左下角（距左≤10、距底≤10）」「**两档圆点位置一致**」；保留「文字与圆点不重叠」「圆点在卡片内」「卡片高度合理」「无 JS 报错」。**首页方卡回归确认未被带跑**：图标仍 63×63 / 46×46 正方形、圆点仍 absolute。回归：`probe_compact_icon` 11 项、`probe_fav_back_btn` 14 项、`probe_explore_search_btn` 16 项、`probe_mini_marquee` 13 项、`probe_sim_card_padding` 3 组、`probe_fold_no_overlap` 5 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1555 | 7.1.102 | 2026-11-14 | patch | **探索页搜索结果卡：延迟圆点与台名之间空一行**（用户指令「紧凑视图下，探索页面-搜索结果电台卡片，延迟标识距离文字太近了，中间空一行」）：\n\n**这个圆点的定位机制很绕，先弄清结构**：`.category-card-meta` 原被一条共用规则**显式归零**（`width/height/min-height/margin/padding` 全 0），只当**绝对定位挂载点**；圆点 `.category-card-dot` 是 `position:absolute; left:7px; bottom:5px`，参照的就是那个零尺寸 meta —— **不是卡片底边**。\n\n**实测基线（350px）**：紧凑 OFF 名称底 451 / 圆点顶 449（**重叠 2px**）；紧凑 ON 名称底 430 / 圆点顶 425（**重叠 5px**）。\n\n**三次尝试，前两次均失败（过程记下防复蹈）**：\n- 方案A「给 meta 加 margin/min-height」→ **无效**：被归零规则压过，读数纹丝不动。\n- 方案B「调圆点 bottom」→ **方向反直觉**：值越大圆点越往上（设 10px 时重叠从 -2 恶化到 -7）；设 -8px 虽能分开（+11px），但圆点溢出卡片底部被列表裁掉。\n- **方案C（正解）**：把 `.explore-results … .category-card-meta` **从那条归零规则的选择器组里摘出来**（原组已随之修复，避免选择器断裂 —— 中途我删行时曾把选择器组切断，已即时修复），让它恢复为正常流内元素（`min-height:12px + margin-top:6px`），圆点同步改回 `position:static`、`margin-left:auto` 仍靠右，参与布局不再浮动失控。首页方卡保留原绝对定位方案不动。\n\n**验证**：新增 `scripts/probe_explore_dot_gap.mjs` **14 项 / FAILS=0**（紧凑 ON/OFF 各 7 项）——文字与圆点不重叠、间距 ≥5px（实测 OFF **8px** / ON **6px**）、圆点完整在 meta 盒内、圆点完整在卡片盒内、meta 恢复有高度（12/10px）、卡片高度合理（132/107px）、无 JS 报错。**首页方卡回归确认未被带跑**：图标仍 63×63 / 46×46 正方形、圆点仍为 `position:absolute`、meta 保持归零设计。回归：`probe_compact_icon` 11 项、`probe_fav_back_btn` 14 项、`probe_explore_search_btn` 16 项、`probe_mini_marquee` 13 项、`probe_sim_card_padding` 3 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1554 | 7.1.101 | 2026-11-14 | patch | **修复收藏页「← 主页」返回按钮消失**（用户反馈「收藏页面，没有了回主页的按钮」）：**按钮元素其实存在、display:block、visibility:visible，但宽度只有 24px、文字为空字符串** —— 视觉上等于没有。真机实测 `rect=[0,86,24,44]`、`textContent=""`。\n\n**根因**：`i18n-manager.js` 的 `applyTranslations()` 里 `el.textContent = t.favBackHome`，而 **`favBackHome` 只在英文块定义过**（`'← Home'`），中文块缺失 → `t('favBackHome')` 返回 `undefined` → `textContent = undefined` 被浏览器转成空字符串 → 按钮塌成无文字的窄条。\n\n**修复两处**：① 中文块补 `favBackHome: '← 主页'`；② 赋值处加兜底 `t.favBackHome || '← 主页'`，防止以后再因任何键缺失把按钮写成空。\n\n**验证**：新增 `scripts/probe_fav_back_btn.mjs` **14 项 / FAILS=0**（中英双语各 7 项）——推荐视图按钮隐藏、收藏视图可见、文字非空且含「主页/Home」、**宽度 ≥56px**（塌成 24px 是历史 bug 指纹，实测中文 70px / 英文 79px）、点击后确实回到 recommend 分类、无 JS 报错；另加 4 项运行时 `t()` 抽检（`favBackHome` 返回 `← 主页`、`appTitle`/`searchPlaceholder`/`navHome` 均有值）。\n\n**探针自身的两次误报（记下，别再犯）**：i18n 齐备性我本想用源码正则分析，结果连错两次 —— 第一次 `^\\s*` 限定了缩进，而英文块缩进 16 空格、中文 8 空格，导致英文键全漏、误报「仅中文有 13 个」；第二次改全局匹配后，又把**英文文本内容里的 `word:` 形态**当成键，误报「仅中文 53 个」。最终**放弃源码正则，改为运行时调 `t()` 比对返回值**——这才是「用户实际看到什么」的唯一真相。**教训：分析 i18n 齐备性必须走运行时，源码正则不可靠**（缩进不定、一行多键、文本含冒号）。\n\n回归：`probe_compact_icon` 11 项、`probe_mini_marquee` 13 项、`probe_explore_search_btn` 16 项、`probe_sim_card_padding` 3 组、`probe_fold_no_overlap` 5 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1553 | 7.1.100 | 2026-11-14 | patch | **iPad 极简页三屏/分栏修复：大屏无折痕设备统一左右分栏**（用户反馈「ipad上极简页面等三个显示不出来，分屏更是没有」，并澄清「三个页面，是指极简播放、电台信息和相似电台」）：\n\n**诊断（设备级，非推测）**：向 /tmp 构建副本的 index.html 注入只读诊断脚本后，在 iPad Pro 13-inch (M5) 竖屏 1032×1376 真包内读到 VIP=true、mode=pure、ls.brListenMode=pure、plView=pl-view pl-active op=1、panels=3 —— 三页 DOM 与极简页都在，不是 VIP 门控、不是模式未生效、不是 DOM 缺失。截图表现为顶部小表盘+台名、底部 chips/播放键/切页点，中间约 1000px 全空。\n\n**根因**：html 误挂 pl-fold-split（上下分栏）。该版式是给半开折叠屏「物理折痕」设计的：上半屏放身份、下半屏放主体，中间留 50dvh 折痕缓冲带；iPad 是连续屏没有折痕，这半屏留白把三页内容挤没，视觉上就是「三页都不显示、分屏也没有」。方向来自 foldEnvDefault() 的 auto 档历史口径「高>宽 → 上下分栏」，iPad 竖屏恰好命中。\n\n**修复（www/pure-listen.js）**：新增 LARGE_SCREEN_MIN_SHORT = 900；auto 档下短边 >= 900 的原生壳/沙箱环境不分横竖，一律返回 plvfold（pl-fold-vsplit 左右分栏：左屏极简播放常驻 + 右屏电台信息/相似电台切换）。swap 档是用户显式「互换」语义，保持原方向规则不被覆盖；h/v 强制档与显式 URL/localStorage 参数优先级均不变。阈值下界有实测依据：OPPO PLP110 折叠内屏 691×763 / 763×691、iPhone Duo 669×951、普通手机短边 < 600 全部 < 900，折叠屏与手机行为不变；CSS 已在 1540 去掉 orientation 外壳，竖屏挂 vsplit 可正常生效。\n\n**验证**：node --check www/pure-listen.js 通过；vitest 6 文件 69 项通过；Playwright 分栏探针 6 组（手机 390×844 / Duo 669×951 / 折叠内屏竖 691×763 / 折叠内屏横 763×691 / iPad 竖 1032×1376 / iPad 横 1376×1032）打开极简页后全部 PASS —— iPad 竖/横均为 vsplit，左屏封面宽 504 / 676px，面板为 cover+info；Duo 竖仍 split、折叠内屏横仍 vsplit、手机仍单栏。诊断脚本仅存在于 /tmp 副本，已用 1545 干净包覆盖恢复（包内 __diag 计数 0）。\n\n**1553 重装 iPad 实测闭环（2026-11-14 00:04–00:10）**：`npx cap copy ios` 后 www 与包内 index.html / pure-listen.js / styles.css 逐文件 md5 一致（pure-listen.js `35a11112aef6a93b36246683f094f3b9`）；`xcodebuild -sdk iphonesimulator -derivedDataPath /tmp/br_sim_build_1553` **BUILD SUCCEEDED**，包内 Info.plist = 7.1.100/1553、index.html meta = 7.1.100/1553、`__diag` 计数 0。注入只读脚本的诊断副本（`/tmp/br_ipad_1553_diag`）在 iPad 竖屏读到 `vp=1032x1376 | html=br-light-mode br-native-shell br-font-large pl-fold-vsplit`（**不再是 pl-fold-split**）`| plView=pl-view pl-active op=1 | panels=3 | on=[0:0,0 504x1376 + 1:528,0 504x1376]`；点「下一页」后 `on=[0:0,0 504x1376 + 2:528,0 504x1376]`，右栏由电台信息切为相似电台卡片网格，左栏极简播放常驻。`ls.pldevfold / plfold / plvfold` 全为 null、`brFoldAxis=auto`、`brListenMode=pure`，证明走的是新增的环境默认而非显式参数覆盖。截图：`docs/PROBE-ipad-1553-vsplit-info.png`（右栏信息页）、`docs/PROBE-ipad-1553-vsplit-similar.png`（右栏相似页）、`docs/PROBE-ipad-1545-split-blank.png`（修复前中间约 1000px 全空）。随后用干净包 `/tmp/br_sim_build_1553/.../App.app` 覆盖恢复，包内 `__diag=0`、appinfo 7.1.100/1553，最终截图 `docs/PROBE-ipad-1553-vsplit-clean.png` **无诊断条且仍为左右分栏**（左极简 + 右信息），证明效果来自代码而非注入脚本。\n\n**数据边界**：900px 阈值是按现有实测视口选定的经验分界，未在其它平板/桌面大屏逐一实测；右栏内容仍集中在上半屏、下半屏是面板背景留白（属面板自然布局，已不是折痕缓冲带），本次未做二次版式优化；iPad 覆盖安装会保留 localStorage，诊断期间写入的 `brListenMode=pure` 未清理（保留为用户已选收听模式）；本 iPad 装的是 1553 包，工作区真源已由并发会话升到 1554/7.1.101（收藏页「← 主页」按钮修复），该改动不在此包内。生产 / 发放 / 沙箱未做。 |
| 1552 | 7.1.99 | 2026-11-13 | patch | **紧凑视图：主页电台卡片图标恢复正方形、与探索页结果卡对齐**（用户指令「紧凑视图下，主页电台卡片的样式学习探索页面-搜索结果电台卡片，当前电台图标太小了」）：\n\n**根因（实测）**：紧凑块里有一条 `html.br-compact #pageHome .recommend-grid .recommend-card-icon { height: 22px }` —— 把图标高度**写死 22px**，而宽度仍随卡片走 76%（收窄到 46px），**图标被压扁成 46×22**；紧凑 OFF 下是 63×63 正方形，探索页结果卡紧凑态也是 46×46 正常 —— 这就是用户说的「图标太小」。\n\n**修复两处**：\n① **图标改回与探索页完全同口径**：移除写死的 `height:22px`，统一为 `width:76% + height:auto + aspect-ratio:1/1`，随网格列宽自然缩放，不再写死任何一边。实测紧凑 ON：首页 46×46、探索 46×46，占比均 63.3%，**完全一致**。\n② **顺带收紧密凑档名称间距**：原 `styles.css:7110` 那条 `#pageHome .recommend-grid .recommend-card .recommend-card-name`（4 层选择器）里的 `padding-top:4px` + `margin-bottom:6px` 未随紧凑档下调，两行名称占 34px、整卡撑到 121px（探索卡仅 82px）。现按紧凑档下调为 `line-height:1.3 / padding-top:2px / margin-bottom:3px`，名称高 34→31px、卡高 121→117px。**覆盖时必须带 `.recommend-card` 这一层用同等特异性**，否则被 7110 顶回去（第一版只写了 3 层，实测无效）。\n\n**验证**：新增 `scripts/probe_compact_icon.mjs` **11 项 / FAILS=0**——紧凑ON 图标正方形（46×46）、图标高≠22px（历史 bug 指纹）、与探索页同口径（占比差 ≤1.5pp）、图标未被过度缩小（46/63=73%≥68%）、两页列数一致（4 列）、名称未被裁、卡高差距合理（36px，来自首页 meta 行）、紧凑OFF 两页图标仍 63×63 正方形同宽、无 JS 报错。**真机实测（350×805 外屏）**：紧凑 ON 图标 46×46、占比 63.3%，与探索页逐项一致。回归：`probe_mini_marquee` 13 项、`probe_explore_search_btn` 16 项、`probe_sim_card_padding` 3 组、`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_axis_entry` 27 项、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1551 | 7.1.98 | 2026-11-13 | patch | **迷你栏滚动参数微调（同版追加）**：把 `@keyframes spp-mini-scroll-x` 的首尾停顿由 8% 收小到 **2%**，时长上限由 24s 收到 **18s**。原因：时长按文本长度换算（6–18s），8% 停顿在 18–24s 下等于**静止 1.44–1.7s**，观感上容易被误认为「根本没在滚」——真机 21.53s 时长时首次采样撞在停顿区间内，肉眼与探针都读不出位移。改后 2%×18s≈0.36s，实测 10.59s 时长下停顿仅 **0.21s**，且 transform 在 1.6s 内由 `-7.40` 推进到 `-50.18`。同步在 `probe_mini_marquee.mjs` 补两条防回归断言：「动画确实推进」（两次采样 transform 必须不同）、「开头静默不过长」（`2%×时长 < 0.6s`）。探针 **13 项 / FAILS=0**。 |
| 1550 | 7.1.97 | 2026-11-13 | patch | **迷你栏滚动参数微调（同版追加）**：把 `@keyframes spp-mini-scroll-x` 的首尾停顿由 8% 收小到 **2%**，时长上限由 24s 收到 **18s**。原因：时长按文本长度换算（6–18s），8% 停顿在 18–24s 下等于**静止 1.44–1.7s**，观感上容易被误认为「根本没在滚」——真机 21.53s 时长时首次采样撞在停顿区间内，肉眼与探针都读不出位移。改后 2%×18s≈0.36s，实测 10.59s 时长下停顿仅 **0.21s**，且 transform 在 1.6s 内由 `-7.40` 推进到 `-50.18`。同步在 `probe_mini_marquee.mjs` 补两条防回归断言：「动画确实推进」（两次采样 transform 必须不同）、「开头静默不过长」（`2%×时长 < 0.6s`）。探针 **13 项 / FAILS=0**。 |
| 1549 | 7.1.96 | 2026-11-13 | patch | **① 「AI接入」文案简化为「AI」（采纳用户建议）+ ② 迷你播放栏台名滚动恢复**：\n\n**① 文案简化（用户：「文字只保留『AI』如何？」）**：原中文 `AI接入` / 英文 `AI access`（实测文字宽 35 / 54px）。英文比中文长约 19px，而搜索按钮是**绝对定位居中**的，左侧可用空间只有 (行宽-按钮)/2 —— 350px 英文下胶囊与按钮**重叠 9px**、320px 重叠 11px。改文案为统一的 `AI`（文字宽 11px）后矛盾从根上消失：实测 **中英双语境 × 5 屏宽（320/350/360/691/763）全部零重叠、居中偏差 0px**。同时删除此前为腾空间加的两层紧凑断点（≤399px / ≤329px 的按钮收窄与字号降级），仅保留胶囊内边距微调。**演进记录（勿走回头路）**：flex 居中→整组居中按钮偏左；三栏 grid `1fr auto 1fr`→`1fr` 实为 `minmax(auto,1fr)`，极窄屏两列不等宽偏 24px；改 `minmax(0,1fr)` 后等宽但左列被压到 67px 装不下胶囊；曾用 `@media(max-width:359px)` **隐藏文字**——错误方向，用户外屏正好 350px 直接看不见。最终解：文案简化 + 绝对定位居中。\n\n**② 迷你栏台名滚动恢复（用户：「迷你播放栏上的电台名称滚动没有了。修一下」）**：根因是 `styles.css:7878` 的 `.spp-mini.playing .spp-mini-text { animation: none !important }`（1453 界面审计为「台名不跑马」所加）；且同一提交给 `.spp-mini-text` 加了 `overflow:hidden + text-overflow:ellipsis`，而旧机制依赖 `padding-left:100%`——文字会被自身裁掉，故单纯删掉 `animation:none` 也滚不起来。**重写为按需滚动**：新增 `_syncMiniMarquee()`（JS 只判断是否真溢出，超出才打 `.spp-scrolling` 并写 `--spp-scroll-dist`（= −溢出宽）/ `--spp-scroll-dur`（约 34px/s，6–24s 夹取）），动画交 CSS 并由 `.playing` 门控；首尾各留 8% 停顿便于读；尊重 `prefers-reduced-motion`；`resize/orientationchange` 防抖重算 + `MutationObserver` 监听台名改写。**收益**：短台名不再空转、速度恒定、位移精确等于溢出宽（尾部刚好停住）。\n\n**验证**：新增 `scripts/probe_mini_marquee.mjs` **12 项 / FAILS=0**——长名滚动（`anim=spp-mini-scroll-x`、`dist=-270px` 与溢出宽一致、`overflow:visible/text-overflow:clip` 未被裁）、短名不滚（`anim=none`）、未播放门控关闭、改写后自动重算、内屏短名不滚、`reduced-motion` 不滚、无 JS 报错；另采样 transform 确认动画推进（`-2.77 → -20.8 → -38.9 → -57.0`）。`probe_explore_search_btn` 扩到 **4 视口 × 16 项 / FAILS=0**（新增「文案为 AI」断言）。回归：`probe_sim_card_padding` 3 组、`probe_fold_axis_entry` 27 项、`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1548 | 7.1.95 | 2026-11-13 | patch | **探索页搜索按钮改为「AI 接入与重置的正中间」+ 排列升级**（用户澄清：「搜索按钮移到下一行中央，**AI接入和重置的中间**；排列要高级」——此前理解为「重置左侧」，实为两者正中）：① 布局从「flex + justify-content:center（整组居中，按钮被左侧 AI 胶囊压得偏左）」改为 **三栏 grid `minmax(0,1fr) auto minmax(0,1fr)`**——左列贴左放 AI 接入、中列 auto 由按钮自身宽度决定、右列贴右放重置，中间列天然位于整行正中，且不受左右元素宽度影响。**踩坑**：初版写 `1fr auto 1fr` 在 320px 极窄屏失效——`1fr` 实为 `minmax(auto,1fr)`，列宽下限是内容最小宽度，左列要容「AI 接入」胶囊（≈87px）、右列只需容「重置」（≈39px），两列不再等宽 → 中间列被推右 **实测偏 24px**（三栏为 87.36/111.28/39.36）；改 `minmax(0,1fr)` 后两列严格等宽（实测 52.33/133.33/52.34），偏差归零。极窄屏再补 `@media (max-width:359px)` 隐藏 AI 胶囊文字只留勾选框，避免文字被压扁。② **排列升级**：搜索升为主 CTA（胶囊 `border-radius:999px`、`min-width:104px`、`font-weight:600`、`letter-spacing:.04em`、`box-shadow`、按下位移 1px 反馈）；重置降为次要纯文字（opacity .88）；AI 接入保持细边框胶囊作辅助层级——三级视觉权重拉开。顺带清掉 `styles.css:7061` 残留的 `.explore-ai-opt{margin:10px 2px 0}` 与新规则冲突（会把整行顶偏），在 `.explore-search-meta .explore-ai-opt` 内显式 `margin:0`。验证：`scripts/probe_explore_search_btn.mjs` **4 视口 × 15 项 / FAILS=0**（外屏 350×805 / 展开竖屏 691×763 / 展开横屏分栏 763×691 / 极窄 320×640），新增断言「按钮中心=行内容中心偏差≤2px」（实测全部 **0px**）、「位于 AI 与重置之间」、「三栏左右对称（±2px）」，并新增「强制显示 AI」测量组（Chromium 下该胶囊默认 hidden，之前只测到了隐藏态）。**真机实测（7.1.93→本版，外屏 350×805）**：按钮 [335,243,417,291]、输入框底 229 → 确在下一行；重置 [427,245,459,289] → 在右侧且同行（Δtop=2）；组居中偏差 1–2px；真实点击 handler 触发 1 次；**三页切换 6 次每次可见页数=1**（同时修复上一轮调试脚本写入 `pe.style.display='block'` 内联样式导致的主页/探索/我的三页叠加事故，已清除全部残留并把探针改为走官方 `window.switchPage`）。回归：`probe_sim_card_padding` 3 组、`probe_fold_axis_entry` 27 项、`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1547 | 7.1.94 | 2026-11-13 | patch | 安卓折叠机展开内屏「图标放大」修复（用户口径：不放大图标和电台卡片，可以扩列）：① 大字档固定 3 列断点 800px→479px，>=480px（含 PLP110 内屏 691/763）一律 auto-fill 扩列；② 给首页/分类/探索方卡设 max-width:110px + 居中、台标 max-width:84px，消除 auto-fill 1fr 随容器涨宽。实测内屏竖 5 列、内屏横 6 列，卡片 110px/台标 74px，标准档与大字档一致；手机 3 列 101/67 不变 |
| 1546 | 7.1.93 | 2026-11-13 | patch | **探索页：搜索按钮移到下一行居中、排在重置左侧**（用户指令「探索页面，搜索按钮移到下一行中央，重置的左边」）+ **修复调试脚本污染导致的页面叠加事故**：① 搜索按钮原在 `.explore-search-hero` 内、与输入框**同一行**（真机实测 top 均为 172），重置在下一行 `.explore-search-meta` 靠右（`space-between`）。改为把按钮移入 `.explore-search-meta`、该行 `justify-content: center`，元素顺序 = 大白话(可选) → 搜索 → 重置，整行居中。② **事故修复（我造成的）**：上一轮为在真机测探索页布局，用 CDP 执行了 `pe.style.display = 'block'`，给 `#pageExplore` 写入了**内联 display**，它盖过了页面路由基于 `.active` 类的显隐逻辑 → 用户反馈「主页、探索、我的三个页面混在一起」。已在设备上清除全部残留内联样式，并用 `window.switchPage` 逐一验证 8 次切换：每次「可见页数=1 且可见页===active 页」，三页严格互斥。③ **探针根治**：`probe_explore_search_btn.mjs` 原也手写 `pe.style.display='block'`，已改为走官方 `window.switchPage('explore')`，杜绝再次污染。验证：该探针 **4 视口 × 10 项 / FAILS=0**——外屏 350×805、展开竖屏 691×763、展开横屏分栏 763×691、极窄 320×640；判据含「按钮在输入框下一行」「按钮在重置左侧」「两者同一行」「**按钮组整体居中（组中心 vs 卡片内容中心偏差 ≤2px）**」「`大白话`显示/隐藏两态都成立」「输入框仍独占整行未被挤窄」。**注意居中口径**：断言的是「按钮组」而非按钮自身——重置在右，按钮自身必然偏左（实测隐藏态组中心=内容中心，偏差 0px；显示态偏差 1px）。**另一个发现（非产品缺陷）**：探索页场景下 `app-container` 为滚动容器且 `body` 有 `overflow-x:clip`，headless Chromium 命中测试会把整页所有元素都判为 body（对照组底部导航/输入框同样不可点），故探针不用 `elementFromPoint`，改为静态遮挡检查（pointer-events/visibility/display/尺寸/offsetParent）。**生产 / 发放 / 沙箱未做** |
| 1545 | 7.1.92 | 2026-11-13 | patch | 修复 iPad/桌面宽屏「图标太大、字体太小」：大字档（br-font-large，brFontScale>=1.15）无条件固定 3 列的规则限定到 max-width:800px；>=801px 回 auto-fill，使卡片/台标不再随宽屏无限放大。手机与 480-800px 行为不变 |
| 1544 | 7.1.91 | 2026-11-13 | patch | **相似电台页：卡片顶部预留空白提高一档**（用户指令「相似电台页面，电台卡片顶部预留空白高一档」）：`.pl-sim-grid` 原 `padding: 4px 2px`（上下都只有 4px），而卡片圆角是 12px —— 滚动到顶部时第一排卡片的圆角几乎贴着滚动区边缘，视觉上像被「切」掉一块。改为 `padding: 12px 2px 4px`：**顶部 4px → 12px**（与卡片圆角同档，让圆角有呼吸空间），**底部保持 4px**（下方紧跟 `.pl-sim-reason`，其自带 `margin-top: 14px`，无需再加）。**真机实测依据（OPPO PLP110 外屏 350×805）**：改前「首卡顶到网格顶 = 4px」；CDP 注入同规则后实测变为 12px，滚动到中间（scrollTop=300）再回顶，首卡顶仍距网格顶 12px、**未被裁切**；网格仍可滚动、卡片不被压缩。验证：新增 `scripts/probe_sim_card_padding.mjs` **3 场景 × 7 项 / FAILS=0**——外屏竖屏 350×805（标题间距 72px）、展开竖屏 691×763（间距 369px）、展开横屏分栏 763×691（间距 15px，分栏下网格有独立 max-height/overflow 覆盖，确认 padding 仍生效）；判据含 `padding-top=12px`、`padding-bottom 保持 4px`、首卡顶=网格顶+12、标题与网格不重叠、可滚动、滚动回顶首卡不被裁、无 JS 报错。回归：`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_axis_entry` 27 项、`probe_fold_vsplit_dots` 8 组、`probe_fold_vsplit` 8 组、`probe_fold_split` 8 组、`vitest` 6 文件 69 项全通过。**生产 / 发放 / 沙箱未做** |
| 1543 | 7.1.90 | 2026-11-13 | patch | 例行 patch 升版（用户指令：构建新的 APP 推送到 iPad 模拟器前先升版）；本版无新增代码改动，仅版本号递增，用于本地 simulator 构建 |
| 1542 | 7.1.89 | 2026-11-13 | patch | **追加修复：`setFoldAxis()` 未同步入口 UI**（同一问题排查中发现的第二处缺陷）：`setFoldAxis()` 只写了 localStorage、重算分栏、重跑 `setPane`，**唯独没有调用 `syncFoldAxisEntry()`**；UI 同步原先只靠「点击事件委托」里那一次补调，因此**直接调 API 时会出现「存储值已变、行值与高亮仍停在旧档」**——真机 CDP 实测：连续切 auto→h→v，`localStorage=auto/h/v` 但行值一直卡在「互换」、高亮一直卡在 `swap`（每档稳定复现，非偶发）。用户点击按钮的路径因为有事件委托补调而侥幸正常，但 API 不自洽、极易在后续复用中踩坑。修复：把 `syncFoldAxisEntry()` 收进 `setFoldAxis()` 内部，让 UI 同步由 API 自身负责、不依赖调用方；同时移除事件委托里那次重复补调的必要性（保留幂等调用无害）。验证：`scripts/probe_fold_axis_entry.mjs` 断言从 15 项扩到 **27 项 / FAILS=0**，新增 12 项专门断言「直接调 API 逐档切换后 存储/行值/高亮 三处必须一致」（auto/h/v/swap 各 3 项）。回归：`probe_fold_axis_setting` 9 组、`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`probe_fold_android_env` 10 组、`probe_fold_vsplit` 8 组、`probe_fold_split` 8 组、`probe_dev_fold_default` 14 组（0 FAIL）、`vitest` 6 文件 69 项、`node --check` 全通过。**打包状态**：已构建 `releases/寰宇听风-7.1.89-sandbox.apk`，但推送时手机 USB 断连（`adb: no devices/emulators found`），**尚未装到设备**；手机上现为 7.1.88（含白名单修复，点击路径可用，仅缺本次 API 自洽性修复） |
| 1541 | 7.1.88 | 2026-11-13 | patch | **修复「我的 → 外观 → 分栏方向」入口不可见**（用户反馈「没有看到有这个内容」）：卡片本身写在 `index.html` 里、也已进包，但**被分组逻辑漏掉并连带隐藏**。根因：`station-categories-3.js` 的 `setupMineHub()` 把「我的」页一级设置重建成 4 个 `<details class="mine-hub">` 分组，白名单为 `mineHubLanguage / mineHubAppearance / mineHubListen / mineHubData`；其中「外观」`mineHubAppearance` 的 `cards` 只有 `['mineThemeCard','mineFontSizeCard','mineCompactCard']`。新增的 `mineFoldAxisCard` 不在任何白名单 → 留在旧分组 `mineGroupCommon`，而该分组随后被 `oldCommon.style.display='none'` **整个隐藏** → 卡片存在但不可见（真机 DOM 实测：`存在=true` 但 `parentId=mineGroupCommon`、`rect=[0,0,0,0]`）。修复两处：① 把 `mineFoldAxisCard` 加进 `mineHubAppearance` 白名单（排在紧凑视图之后，语义归「外观」）；② 补 `syncFoldAxisEntry()` 的**启动时调用** —— 原先只在 `open()`（打开极简播放页）里调用，用户直接进「我的」时行值与四个按钮全为空/未高亮（实测 `mineFoldAxisValue=""`、`data-foldaxis` 按钮 `active` 全 false）；现在 DOMContentLoaded 后立即同步并补 400ms / 1200ms 两档兜底（`setupMineHub` 搬卡片时机不定）。验证：新增 `scripts/probe_fold_axis_entry.mjs` **15 项断言 / FAILS=0**（zh-CN 语境，与真机一致）——卡片挂在外观分组、分组标题=外观、卡片标题=分栏方向、行值=自动、说明非空、四个按钮中文且恰好一个高亮、高亮与 localStorage 一致、旧分组仍 `display:none`（确认不是靠旧分组显示）、点「互换」后存储/行值/说明/高亮即时同步、无 JS 报错。回归：`probe_fold_axis_setting` 9 组、`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`probe_fold_android_env` 10 组、`probe_fold_vsplit` 8 组、`probe_fold_split` 8 组、`probe_dev_fold_default` 14 组（0 FAIL）、`vitest` 6 文件 69 项、`node --check` 全通过。**教训**：新增「我的」页卡片必须同步进 `setupMineHub` 的 defs 白名单，否则会被当成孤儿留在被隐藏的旧分组里；这类「DOM 存在但不可见」只能靠真机 DOM 断言发现，不能只看代码写了没。**生产 / 发放 / 沙箱未做** |
| 1540 | 7.1.87 | 2026-11-13 | patch | **分栏方向改为用户可设**（用户反馈「安卓折叠屏的方向判断反了，展开横屏和展开竖屏判断反了」，并指出「我这个手机横拿是高度大于宽度，不同手机的长宽比可能不同，没准需要用户来设置一下」）：根因不是简单的判断颠倒，而是**宽高比自动判断在近方形折叠屏上失效**——OPPO Find N5（用户机型 PLP110）内屏 2248×2480 宽高仅差约 10%，横拿时用户主观是横屏、但比例仍近 1:1，且不同机型差异大（Pixel Fold 2208×1840、Z Fold5 2176×1812），无法用单一阈值覆盖。修复分三部分：① **新增「我的 → 外观 → 分栏方向」四档设置**（`auto` 宽>高左右/高>宽上下 · `swap` 互换 · `h` 总是左右 · `v` 总是上下），持久化 `localStorage(brFoldAxis)`，切换后即时重算并重跑 `setPane`（避免 1532 修过的封面残留重叠），中英双语文案；② **CSS 去掉两个 `@media (orientation: …)` 外壳**（原分别包裹 `pl-fold-split` 与 `pl-fold-vsplit` 全部规则），改由 JS 挂类全权决定——否则用户选「总是左右」时竖屏下 CSS 不会命中，出现「类挂上了但样式不生效」的错位；`vsplitOn()` 同步改为**只看 class**（不再叠加 orientation），保证 CSS 与 JS 口径永远一致；③ **方向判定改用 `innerWidth > innerHeight`** 而非 `matchMedia('(orientation: landscape)')`——折叠屏上 orientation 媒体查询可能滞后于视口尺寸更新，宽高比永远与当前排版一致。**回归修复**：去掉 media 外壳后，显式实验参数 `?plvfold=0.5` 在竖屏也会真的左右分栏（旧行为是被 media query 挡住）——补上「显式参数只在对应方向生效」校验，保持实验参数历史语义；「不分横竖强制方向」走 `brFoldAxis` 的 h/v 档，两条通道互不混用。验证：新增 `scripts/probe_fold_axis_setting.mjs` **9 组 / FAILS=0**——4 档设置 × 横竖两方向逐一断言 class 与设置一致、两类互斥、无重叠、`pl-pane-on` 数量正确（vsplit=2 含封面、split=1），外加「运行时 auto→h 不刷新即生效」；**真机实测（OPPO PLP110，真实 WebView + CDP）**：展开内屏横拿 763×691 → `pl-fold-vsplit`（`on=[0,1]` 两页并排不重叠、切页器 2 点 44×44 可点、点下一页 0,1→0,2 正常）；竖拿 691×763 → `pl-fold-split`（封面在上半屏 hero 41–201、内容在下半屏 infoCard 394–689）；横→竖切换后 `on=[1]` 无重叠；外屏折叠态 350×805 短边 <600 正确单栏；`isNative=true / platform=android / proto=https:` 证明安卓原生壳判定生效；`safe-area top=33px` 实测非 0。回归：`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`probe_fold_android_env` 10 组、`probe_fold_vsplit` 8 组、`probe_fold_split` 8 组、`probe_dev_fold_default` 14 组（0 FAIL，其中 `?plvfold` 竖屏用例期望按新语义更新）、`vitest` 6 文件 69 项、`node --check` 全通过。**生产 / 发放 / 沙箱未做** |
| 1539 | 7.1.86 | 2026-11-13 | patch | **安卓原生壳分栏默认开启修复**（用户确认有安卓折叠屏真机，追问「安卓上也能适配了吗」）：实测发现安卓原生壳的 origin 是 `https://localhost`——Capacitor 的 `androidScheme` 默认 `"https"`（`Bridge.CAPACITOR_HTTPS_SCHEME`）、`hostname` 默认 `"localhost"`（`CapConfig`），而本项目 `capacitor.config.json` 只有 `ios` 段、未覆盖 android。但 `pure-listen.js` 的分栏环境默认判定只嗅探三种协议 `capacitor: / capacitor-file: / file:`，安卓因此永远走不到分栏默认值。**四 origin 对照实测**（同一份 www/）：`https://localhost` 951×669 横屏 → cls 无任何 pl-fold-* 类（OFF）、`capacitor://` → OFF（探针无法导航，Chromium 不支持自定义协议）、沙箱 dev 域 → `pl-fold-vsplit`（ON）、生产 PWA → OFF。即「Duo 上的分屏效果装到安卓折叠屏不会自动出现」。修复：在协议嗅探之外补 Capacitor 官方能力判定 —— `window.Capacitor.isNativePlatform()` 为真则视作原生壳（iOS/Android 一次覆盖）；比硬编码 `https://localhost` 稳，不会把本地 http 调试误判成原生。验证：新增 `scripts/probe_fold_android_env.mjs` **10 组断言 / FAILS=0**（6 环境 × 横竖两方向）——安卓原生横屏 → `pl-fold-vsplit`、竖屏 → `pl-fold-split`、两类互斥；沙箱域开启；生产 PWA 与本地 http 探针（无壳）双双关闭；本地 http + 注入壳开启（证明判定走能力而非域名）。iOS 的 `capacitor://` 组因 Chromium 不支持自定义协议导航标 SKIP（原协议判断未改动，不构成回归面）。回归：`probe_fold_no_overlap` 5 组、`probe_fold_state_switch` 7 组、`probe_fold_vsplit_dots` 8 组、`probe_dev_fold_default` 14 组全绿；`node --check` 通过。**已知待真机确认**（本机无安卓模拟器，无法自测）：① 安卓 WebView 的 `env(safe-area-inset-*)` 大概率全 0（`MainActivity` 未重写 `onCreate`、未设 `setDecorFitsSystemWindows(false)`/`layoutInDisplayCutoutMode`），而 `html.br-native-shell` 的 44px 顶部兜底只在 `@media (max-width:800px)` 内、内屏横屏约 841px 宽不命中 → 内屏可能有遮挡风险；② 600px 短边护栏在安卓的实际数值（按 DPR 估算 Pixel Fold 内屏≈841×701、Z Fold5 内屏≈829×690 会分屏；外屏与 Z Flip 系≈1005×411 单栏）；③ 最新 APK 停在 7.1.49（11-11），当前代码已 7.1.85，线上安卓用户手上无任何折叠适配。**生产 / 发放 / 沙箱未做** |
| 1538 | 7.1.85 | 2026-11-13 | patch | EN UI: language display exonyms (新闻语种 card) |
| 1537 | 7.1.84 | 2026-11-13 | patch | compact view: apply tile wall + country drill to explore page |
| 1536 | 7.1.83 | 2026-11-13 | patch | **外屏横放不分屏、且彻底消除页面重叠**（用户指令：「外屏横放，不用分屏，也不要有页面重叠。」）：① 不分屏已成立——环境默认的 600px 短边护栏对 678×466（短边 466）否决 `pl-fold-vsplit`/`pl-fold-split`，实测 cls 无分栏类；本次用探针锁死该行为防回归。② 重叠根因是 **3D 翻页动画本身**：矮横屏 466px 高时「旧页翻出 + 新页翻入」两页同时可见且带 `rotateY(±24deg)/translateX(±15%)/scale`——实测外屏横放翻页中新页右沿一度到 x=707（视口宽 678）；展开竖屏上下分栏 +150ms 时两页都是满屏矩形相交（op 0.32/0.68）。修复：`setPane()` 在**矮横屏**（`(orientation: landscape) and (max-height: 500px)`，覆盖外屏横放 678×466 与常规手机横屏 844×390）与**上下分栏**（`pl-fold-split`，展开竖屏）下一律走 `instant` 瞬时切页，任何时刻只有一页 `opacity>0`；左右分栏原本已强制 instant，普通手机竖屏保留翻页动画。③ 顺带修 `setPane._t` 清理泄漏：原定时器只清 `outP`，快速连滑时被 `clearTimeout` 取消后上一次的 `outP` 永久残留 `pl-flip-leave-*`（实测连滑 3 次后 panel1 残留）；因 flip 类在样式表中排在 `.pl-pane-on` 之后（同权重后到者胜），残留类会让该页日后被激活时仍算 `opacity:0`（「切到某页是空白」隐患）。改为清理**全部**面板。验证：新增 `scripts/probe_fold_no_overlap.mjs` **5 组 / FAILS=0**——外屏横放 678×466 与矮横屏 844×390「空间重叠帧=0/24、最多可见=1」；展开横屏分栏 951×669「重叠帧=0、两页并排 on=[0,2]」；展开竖屏分栏 669×951「重叠帧=0、最多可见=1」；**并断言普通手机竖屏 390×844 必须保留翻页动画**（同显帧 15/24），防止「顺手把正常手机动画也关了」。回归：`probe_fold_state_switch.mjs` 7 组 FAILS=0、`probe_fold_vsplit_dots.mjs` **连跑 10 轮 FAILS=0**、`probe_fold_vsplit.mjs` 8 组、`probe_fold_split.mjs` 8 组、`probe_dev_fold_default.mjs` 14 组（0 FAIL）、`vitest` 6 文件 69 项、`node --check` 全通过。**探针稳定性（本轮踩坑）**：`probe_fold_vsplit_dots.mjs` 曾随机 FAILS=1/2/4，逐项排查确认非产品缺陷——(a) 用 `getBoundingClientRect` 比「左屏几何不变」会被台标旋转/呼吸动画带出 4px 抖动；(b) 逐子元素 `offset*` 严格全等会被字体 hinting 的 1px 抖动误判；(c) 首组用例冷启动时可能采样到样式未应用完的中间态（整块上移 44px）。最终改为「面板级语义不变式」（封面 `paddingTop/paddingLeft/.pl-src position` 必须一致、左右边界 ±2px）+ `stableSnap`（连续两次采样一致才采用）+ 冷启动预热，连跑 10 轮稳定零失败。**数据边界**：内屏横屏/外屏横放真机实测仍受「折叠态无法 CLI 触发、本机无 Simulator.app」所限，几何证据为 Playwright 对应实测视口（951×669 / 678×466 / 669×951）；生产 / 发放 / 沙箱未做 |
| 1535 | 7.1.82 | 2026-11-13 | patch | mine order swap + mine page EN completion + English UI audit (fav back, install hint, install guide) |
| 1534 | 7.1.81 | 2026-11-13 | patch | 我的页栏目排序：外观与收听栏目互换位置 |
| 1533 | 7.1.80 | 2026-11-13 | patch | 完成我的页翻译：清理外观项静态中文、补齐 i18n 键、由 i18n 渲染（字号/紧凑/主题/法律/隐私/举报/帮助等）；紧凑视图开关由用户自调（与字号同级），卡片一档缩小 |
| 1532 | 7.1.79 | 2026-11-13 | patch | **修复分栏状态切换后页面重叠**（用户反馈「从展开横屏极简播放页+（电台信息或相似电台）切换到其它状态（展开竖屏、外屏横屏），页面内容出现重叠，没有清晰准确切换正确的显示状态」）：分栏类切换本身正确（vsplit→split→无，两类互斥），**唯一缺陷是 `pl-pane-on` 残留**——左右分栏下 `setPane()` 会给封面页额外挂 `pl-pane-on`（`i === state.pane || (vs \&\& i === 0)`，左屏常驻），而 1530 的跃变处理只覆盖了「进入分栏」（`if (nowV \&\& state.pane === 0)`），**退出方向什么都没做** → 封面那份 `pl-pane-on` 不被摘掉，退出分栏后「封面 + 当前页」两页同时 `opacity:1`，实测重叠面积 = 整个视口（669×951 / 678×466 / 466×678 三态全部复现）。修复：跃变时**无条件** `setPane(state.pane, true)`——vs=true 时 pane=0 归一到 1（与打开口径一致）、pane=1/2 保持；vs=false 时原样保留、只挂那一页。验证：新增 `scripts/probe_fold_state_switch.mjs` **7 组 / FAILS=0**，走**真实环境默认路径**（沙箱域 dev.breezeradio.com.cn + 本地磁盘直出、**不带任何显式分栏参数**，让 `foldEnvDefault()` 按方向 + 600px 短边护栏自行决定，与真机一致；首版误用 `?plvfold=0.5` 会绕过护栏，测出的不是用户场景，已纠正）。覆盖：横屏分栏(简介/相似)→展开竖屏 669×951（`on=[1]`/`on=[2]`）、→外屏横屏 678×466、→折叠外屏竖屏 466×678、往返 横→竖→横、以及反向「竖屏/外屏封面→展开横屏分栏」必须落 `on=[0,1]`（1530 的右屏空白防回归）。判据含：分栏类互斥、`pl-pane-on` 数量（分栏=2 含封面、非分栏=1）、可见面板两两不相交、无 3D 翻面类残留、当前页未 inert。另测竖屏 split 下三页内容完整性（上半屏标题/台标 + 下半屏内容 + 控制区），确认 `on=[2]` 时显示完整不空白。回归：`probe_fold_vsplit_dots.mjs` 连跑 4 轮 FAILS=0、`probe_fold_vsplit.mjs` 8 组、`probe_fold_split.mjs` 8 组、`probe_dev_fold_default.mjs` 14 组（0 FAIL）、`vitest` 6 文件 69 项。**顺带修探针稳定性**：`probe_fold_vsplit_dots.mjs` 的「左屏几何不变」原用 JSON 全等，撞上亚像素抖动会假失败（偶发 1 条、连跑 3 轮又全绿），改为矩形逐项 ±2px 容差。**数据边界**：内屏横屏真机实测仍受折叠态无法 CLI 触发所限，几何证据为 Playwright 951×669（与 Duo 内屏实测视口一致）；生产 / 发放 / 沙箱未做 |
| 1531 | 7.1.78 | 2026-11-13 | patch | TODO: 填写改动摘要 |
| 1530 | 7.1.77 | 2026-11-13 | patch | **分栏右屏补页面切换入口**（用户反馈「展开横屏下极简播放页在左侧、电台信息页在右侧，但信息页上没有页面切换按钮，不能切到相似电台页」）：左右分栏 `pl-fold-vsplit` 下 `.pl-dots` 原被 `display:none` 整个隐藏，右屏（简介/相似）成了没有任何切页控件的死区，只能靠横滑且无处发现。三处改动：① `styles.css` 把切页器收进右屏范围（`left: calc(var(--pl-fold-x)*100dvw + var(--pl-hinge-x)/2)`、`right: env(safe-area-inset-right)`），点阵隐藏第 1 个点（封面页在左屏常驻，右屏只需「简介/相似」两点），箭头放大到 44×44 并提高不透明度以便触控；② `pure-listen.js` 修转屏半生效缺陷：`applyFoldMode()` 只切 class 不动 `state.pane`，停在封面页（pane=0）转入分栏时右屏简介/相似都不挂 `pl-pane-on` → 右屏整块空白，现于 resize 重算里补 `setPane(1,true)` 归一到简介；同时在重算中刷新提示语；③ 新增 `pureHintVsplit` 中英文案（左屏上滑换台 · 右屏点箭头或左右滑切换简介/相似 · 顶部下滑退出），原来只有「左右滑翻页」、用户不知道右屏可点。验证：新增 `scripts/probe_fold_vsplit_dots.mjs` **8 组 / FAILS=0**（951×669 Duo 内屏实测视口下切页器 rect `488..951` 完整落在右屏、两箭头 44×44 命中自身、点下一页 `on=[0,1]→[0,2]` 相似页出现、点上一页回 `[0,1]`、左屏几何逐项不变；矮横屏 844×390 与 844×780/900×720 同绿；`?plvfold=off`/baseline/竖屏回归三点居中不变；新增转屏用例 780×844→951×669→780×844 验证「右屏不空白 + hint 切分栏版 + 转回竖屏恢复居中三点」）。回归：`probe_fold_vsplit.mjs` 8 组、`probe_fold_split.mjs` 7 组、`probe_dev_fold_default.mjs` 14 组全绿；`vitest` 6 文件 69 项通过。**修复一处自引入竞态**：初版把「转屏后归一 pane + 刷提示语」放在每次 resize 防抖里无条件执行，实测 951×669 下与用户点箭头切页抢时序，出现「点下一页没切过去」+「左屏 hero 上移 28px」（文案行数变化引起布局抖动），失败率随机（0/4 条）。改为只在**分栏状态真正跃变**时干预（`_wasVsplit` 在 `applyFoldMode()` 后立即取初值，不留 null 懒初始化——否则「首次 resize 正好是转屏」会被跳过、右屏空白），连跑 3 轮 `FAILS=0` 稳定。**顺带修正两条过期探针判据**（1525 方向对调后失效，非本版代码问题）：`probe_dev_fold_default.mjs` 的「CSS生效」原按 `portrait ? coverW<W*0.9 : infoPadTop>40`，会误报 `file-780x844` 与 `http-390x844(?plvfold)`；改为按实际挂载的分栏类 + 方向判定，此前 2 条假 FAIL 归零。**数据边界**：内屏横屏真机实测仍受折叠态无法 CLI 触发所限，几何证据为 Playwright 951×669（与 Duo 内屏实测视口一致）；生产 / 发放 / 沙箱未做 |
| 1529 | 7.1.76 | 2026-11-13 | patch | 紧凑视图自选开关：我的页新增「外观」栏目「紧凑视图」开关，卡片一档缩小；根因（卡片未挂载到动态外观行）已修复，卡片随主题色/文字大小同行显示。补充英文文案（Compact view / On / Off）与外观副标（含 紧凑视图），并完成 7.1.76 生产发放（app-version.json code=1529）。 |
| 1528 | 7.1.75 | 2026-11-13 | patch | **修复登录页点击无反应**（用户反馈「Duo 上登录页点击没有反应 / 卡片在，按钮点不动」）：根因是四个业务弹窗（VIP `#br-vip-modal`、Apple 内购 `#br-iap-modal`、微信支付 `#br-vip-wechat-modal`、分享 `#_shareOverlay`）均为 `position:fixed;inset:0;z-index:99999`，而登录层 `.br-auth-overlay` 只有 `z-index:30000`；只要其中任一弹窗在登录页出现时仍在 DOM 中，就会整屏压在登录卡之上并吞掉全部点击——视觉上「卡片看得见」但「按钮点不动」。`showLogin()` 原有的 `_removeAllOverlays()` 类名清单不含这四者，故残留不会被清理。修复两处：① `.br-auth-overlay` z-index `30000 → 100000`，登录层成为全站最高层；② 新增 `_dismissHighZModals()` 并在 `showLogin()` 入口调用，VIP 弹窗走自身 `Entitlement._closeModal(false)`（同时解绑 keydown 焦点陷阱），其余按 id 摘除节点。验证：新增 `scripts/probe_auth_click_reentry.mjs`（466×678，A 冷启动 / B 极简页后重弹 / C logout 后重弹三场景，用 `document.elementsFromPoint` 取完整层栈）——修复前 B/C 命中栈顶层为 `div#br-vip-modal [z=99999]`，修复后三场景顶层均为 `button.auth-skip-btn`、报告中 `br-vip-modal` 归零；`scripts/probe_auth_click.mjs` 三视口（466×678 / 951×669 / 390×844）命中与 handler 全绿。**真实 WKWebView（Philip Duo 外屏 466×678）实测**：overlay 唯一、`rect=[0,0,466,678]`、opacity 1、z 30000、卡片 `[16,83,434,513]` 无裁切、`elementsFromPoint` 落在按钮、`skip.click()` 生效（`brLoginSkipped=1`）、visualViewport scale=1 无偏移——冷启动路径本身健康，故障需先出现高层弹窗才会触发。`node --check` 与 `vitest` 6 文件 69 项全通过 |
| 1527 | 7.1.74 | 2026-11-13 | patch | **修复左右分栏在横屏不生效**（用户反馈「内屏横屏下左右分屏还是重叠」）：`vsplitOn()` 仍按**竖屏**判定（`matchMedia('(orientation: portrait)')`），而 1525 已把 `pl-fold-vsplit` 的 CSS 改成**横屏**生效——JS 与 CSS 口径不一致，导致横屏下 JS 不管理分栏面板（右屏信息页不显示 / 封面被当整屏翻页错位），视觉上即「重叠」。改为按横屏判定，与 CSS `@media (orientation: landscape)` 对齐。**外屏横屏仍不分屏**（678×466，短边 466 < 600 护栏否决， env 默认不挂 class）。验证：`scripts/probe_fold_vsplit.mjs` 用例改为横屏（844×780 / 900×720 / 951×669 / 844×390 / 780×844），951×669 实测 `on=[0,1]`（封面+信息同显）、封面 0..464 / 信息 488..951 **不重叠**、播放键 ok、页脚重叠 0；`scripts/probe_duo_orientation_1525.mjs` 11 组 / 失败 0；`probe_fold_split.mjs` 竖屏 669×951 上下分栏 hero 在上半屏、信息卡下半屏、页脚重叠 0。**沙箱已部署 1527/7.1.74**（2026-11-13 17:3x，`web-1527-sandbox.zip`，1598001 bytes，zipMd5 `a3996a3165c475b17d08f17cc3cb8aee`；线上复核 `app-version.json` v7.1.74/1527、热更包可下载且 md5 一致、`index.html` meta 7.1.74/1527、压缩版 CSS `pl-fold-split` 在 `@media(orientation:portrait)` / `pl-fold-vsplit` 在 `@media(orientation:landscape)`、`safe-area-inset-right` 12 处、`clamp(54px,11dvh,74px)` 2 处、JS 分栏字符串均在）。**数据边界**：内屏横屏的真机实测仍受折叠态无法 CLI 触发所限，目前为 Playwright 几何证据；生产 / 发放未做 |
| 1526 | 7.1.73 | 2026-11-13 | patch | 我的页栏目翻译修正：英文栏目标题/副标重写（Interface & news languages / Mode · playback · history / Theme · colour · text size / Data & Support / Sync · station submissions · help）、版本更新 Update→Updates、收听模式选项 标准/极简 补 i18n（Standard/Minimal）、语种摘要分隔符随语言；并修复栏目标题在切语言时不刷新（原监听 DOM 事件，实际广播走 eventBus） |
| 1525 | 7.1.72 | 2026-11-13 | patch | **分栏方向对调**（用户拍板：横屏展开→左右分两屏，竖屏半开→上下分两屏）：环境默认改为横屏挂 1510 左右分栏 `pl-fold-vsplit`、竖屏挂 1509 上下分栏 `pl-fold-split`（两类互斥），外屏短边 <600（466×678）仍单栏；`www/styles.css` 两个分栏块的 `@media orientation` 同步对调，并在文件末尾补一条 `@media (orientation: landscape) and (max-height: 500px)` 的左右分栏矮屏压缩规则（844×390 实测播放键被裁→已修）。**外屏「我的收藏」右端『编辑』按钮被摄孔遮挡**：Philip Duo 外屏安全区实测 `right=84px`（内屏为 0），`.category-content` 原 `padding:16px` 未计入，按钮 right=450 伸进不安全区（安全右沿 382）；补 `padding-left/right: calc(16px + env(safe-area-inset-*))` 后按钮 right→366（收进安全区）。验证：`scripts/probe_duo_orientation_1525.mjs` **11 组 / 失败 0**（横屏→vsplit、竖屏→split、外屏单栏、显式参数、护栏、横↔竖重算）；`probe_fold_vsplit.mjs` 新增 951×669 实测 case（封面 0..464 左屏 / 信息 488..951 右屏，播放键 ok）；`probe_fold_split.mjs` 新增 669×951 实测 case（hero 在上半屏 y=8..164、信息卡在上半屏下方、页脚重叠 0）；`probe_duo_home_edit_btn.mjs` mock inset=84 时按钮 right 450→366。**数据边界**：外屏安全区在多次冷启动/安装间出现 `right=84` 与 `right=0` 两种读数（同一 466×678 视口），疑与设备折叠/显示状态或 WebView 上报时机有关，P1 真机探针待做；`www/` 源码干净，诊断脚本仅存在于 `/tmp` 构建产物 |
| 1524 | 7.1.71 | 2026-11-13 | patch | 通知栏换台失效修复：撞死站自动跳过置位的换台并发锁 _skipInProgress 只靠 <audio> play/playing 清除，安卓原生 ExoPlayer 路径永不清 → 残留后每次通知栏/耳机换台在入口静默 return（按了完全没反应、标题不变，只能重启 App）。加 8s 超时自愈 + 原生播放回包/原生换台回调显式解锁 |
| 1523 | 7.1.70 | 2026-11-13 | patch | 口径纠正（用户拍板：**横屏才是分两屏，竖屏只有一屏**）：分栏默认开关由「按环境一刀切、同时挂两套 class」改为仅横屏默认启用 1509 上下分栏 `pl-fold-split`，竖屏一律单栏；1510 竖屏左右分栏 `pl-fold-vsplit` 不再由环境默认打开，仍保留 `?plvfold=` 显式实验入口。修复只在 `buildDOM()` 启动时算一次导致的方向切换残留：`resize` / `orientationchange` 防抖 120ms 重算。Philip Duo 模拟器实测视口：折叠外屏 `466×678`（短边 466 → 单栏）、展开内屏 `951×669`（短边 669 → 分栏），600px 尺寸护栏仍**只作否决条件**。另修横屏 951×669 下 `.pl-ctrls` 与 `.pl-dots` 重叠 12px：页脚预留由固定 54px 改 `clamp(54px, 11dvh, 74px)`，矮横屏 844×390 不退化。验证：新增 `scripts/probe_duo_orientation_1523.mjs` 本地 **10 组 / 失败 0**（含横→竖→横重算）；`scripts/probe_fold_split.mjs` **7 组全绿**（新增 951×669 实测 case），页脚重叠 0；模拟器竖屏 466×678 截图确认单栏。**横屏验证已闭环**：把 `/tmp` 构建产物 `Info.plist` 临时改为仅横屏，系统即把 App 迁到内屏 `display3`（设备类型 `nativeOrientation: 270`），在真实 WKWebView 951×669 下三页验证通过——封面 `hero`/`name` 在上半屏、`src`/`ctrls`/`dots` 在下半屏；信息页 `.pl-info-card` 与相似页 `.pl-sim-grid` 均落下半屏且 `overflowY=auto`；三页 `cls` 只挂 `pl-fold-split`（无 `pl-fold-vsplit`）。证据见 `docs/PROBE-duo-1523-wkwebview-landscape-cover.png`、`...-similar.png`、`...-portrait-cover.png`。**折叠↔展开姿态切换本身**仍无法用 CLI 触发（无 Simulator.app、host 框架无 fold API），但 `resize` 重算已保证切换后自动挂/摘 class；P1 真机探针仍未做；**沙箱已部署 1523/7.1.70**（2026-11-13 15:4x，`web-1523-sandbox.zip`，zipMd5 `07c5da3796e3549a9b9816682347ea7a`，线上复核 `clamp(54px,11dvh,74px)` / `pl-fold-split` / `pldevfold` 均在）；生产发布 / 发放未做（改动已由 2026-11-13 05:00 auto-sync 提交并推送，commit `45591a63`，非本会话手动 commit） |
| 1522 | 7.1.69 | 2026-11-13 | patch | 收藏页系统返回：安卓返回键此前在收藏/历史子视图直接落到「再按一次退出」，改为先退回推荐视图；新增 History 记录桥接，浏览器后退/WebView 侧滑同样回主页（进入子视图 push，回推荐视图消费） |
| 1521 | 7.1.68 | 2026-11-13 | patch | 收藏页返回主页：底部「主页」导航此前对收藏/历史等首页子视图无效（只激活页面不切分类，页面停在原子视图）；新增 window.goHome 统一入口，子视图下退回推荐视图，推荐视图下保留滚动不重渲染 |
| 1520 | 7.1.67 | 2026-11-13 | patch | 收藏星与延迟星合并：删除卡片 .favorited::after 的独立金色收藏星（原与左下角延迟星重叠成两颗），收藏态统一由延迟星 ★ 表达（颜色=延迟档位）；收藏页行卡拉回 dot 内 ★ 字形（font-size 0 → --font-12），不再用 before/after 代理 |
| 1519 | 7.1.66 | 2026-11-12 | patch | 例行 patch 升版（用户指令：升版后部署沙箱）；本版无新增代码改动，仅版本号递增并携带工作树既有的 1518 延迟标识等前端改动上沙箱 |
| 1518 | 7.1.65 | 2026-11-12 | patch | 延迟标识二选一：普通电台卡片显示彩色圆点（●），收藏电台卡片显示彩色星星（★），二者互斥不重叠；星星/圆点颜色均继承 delay-good/warn/bad/unknown（全站延迟分位），未测延迟落灰。覆盖首页推荐、分类网格、探索搜索、歌单卡、分类磁贴五套卡片模板 |
| 1517 | 7.1.64 | 2026-11-12 | patch | 探索/搜索结果卡（station-categories-2.js 的 category-card 模板）补延迟圆点：此前只在有音质标时才渲染 meta 行且不含圆点，现恒定渲染 .category-card-meta（圆点 + 可选 q-tag），与首页方卡同一套绝对定位规则 |
| 1516 | 7.1.63 | 2026-11-12 | patch | 卡片延迟圆点可见性修复：方卡 meta 行在 1459b 被归零（仅作 q-tag 挂载点），圆点留在流内会被卡片高度裁掉——现把 .recommend-card-dot/.station-card-dot/.category-card-dot 绝对定位到卡片左下角（left:7px bottom:5px），与右下角 q-tag 成对角；颜色仍走 delay-good/warn/bad/unknown 全站分位 |
| 1515 | 7.1.62 | 2026-11-12 | patch | 开发期/沙箱默认开关（G3 实验辅助，非设备识别）：Capacitor 本地 bundle（capacitor:// / capacitor-file:// / file://）与沙箱 dev 域默认启用两套实验分栏，生产 PWA、本地 http 探针默认关闭。尺寸护栏**仅作否决条件**——视口短边 <600px 时不默认打开，避免把放不下两半内容的小视口劈开；视口够大**不**认定为折叠屏（按用户口径 180° 全展开是大屏态，不该分栏），默认打开仍只由环境决定。?plfoldmin=<px> 覆盖阈值（0=不设门槛），只作用于默认值、不限制显式 ?plvfold/?plfold；默认值不写 localStorage 避免跨环境污染。优先级 URL 参数 > localStorage > 环境默认；?pldevfold=off 持久关闭、?pldevfold=on 恢复。验证：scripts/probe_dev_fold_default.mjs 本地 14 组 + 线上沙箱 2 组全绿，1509/1510 既有探针回归零差异；ios/App/app/public 已 cap copy 同步。**数据边界**：iOS WKWebView 无姿势/分段 API，P1 真机探针未执行，600px 阈值来自 Playwright 假设视口属估算；实测横屏 844×390（短边 390）默认被否决，需 ?plfoldmin=0 或显式 ?plfold=0.5 才打开 |
| 1514 | 7.1.61 | 2026-11-12 | patch | 卡片延迟圆点补齐：首页推荐卡（_buildRecommendCard）此前完全没有圆点元素，分类/分组网格卡（_buildStationCard）只在收藏页渲染——现统一渲染 .recommend-card-dot/.station-card-dot，颜色沿用全站延迟分位（绿< p33 / 橙 p33~p66 / 红≥p66），未测延迟（delay_ms=0）落灰；卡片上仍无任何延迟文字，仅 hover title |
| 1513 | 7.1.60 | 2026-11-12 | patch | 探索页「加载更多」分段步长 12→24（_exploreResultsData.pageSize，AI/普通搜索两处；AI 请求 limit=12 不变） |
| 1512 | 7.1.59 | 2026-11-12 | patch | **方案占位（本版无 www/ 代码改动）**：当时拟做「仅本地 bundle 默认开启、沙箱默认关闭」的开发期开关，代码未落地；用户随后改口径为「沙箱也默认打开 + 尺寸护栏只作否决条件」，最终实现与验证见 1515/7.1.62 及 PLAN §11。本条保留以免版本链缺口，不作为已交付功能 |
| 1511 | 7.1.58 | 2026-11-12 | patch | 电台延迟标注：卡片/播放页圆点按全站延迟分位着色（绿=前33%、橙=中段、红=后33%），未测到延迟（delay_ms=0）落灰不冒充很慢；quality_score 增加绝对阈值降权（>3000ms 扣 9 分，1500~3000ms 扣 4 分），慢台在推荐排序中自然下沉 |
| 1510 | 7.1.57 | 2026-11-12 | patch | 实验：折叠屏半开竖屏极简页左右分栏（G3 探索，详见 PLAN §10）。?plvfold=<0..1> 开关（localStorage 持久化，?plvfold=off 关闭）注入 --pl-fold-x 折痕比例，配合 --pl-hinge-x 死区推导左右分栏边界，不写死 50%。左屏固定完整极简封面（图标+台名+切台源+播放键，可交互）；右屏默认电台简介并可横滑切换到相似电台；两屏内容超长可滚动不裁切。需同步改 setPane() 的 inert/a11y 与翻页循环，否则左屏被锁死。仅 `@media (orientation: portrait)` 命中，横屏与常规布局零回归；折痕位置为估算，正式版待 P1 真机探针回填几何 |
| 1509 | 7.1.56 | 2026-11-12 | patch | 实验：折叠屏半开横屏极简页上下分栏（G3 探索，详见 PLAN §8）。`?plfold=<0..1>` 开关（localStorage 持久化，`?plfold=off` 关闭）注入 `--pl-fold-y` 折痕比例，配合 `--pl-hinge` 死区推导分栏边界，不写死 50%。封面页图标+台名置顶/控制沉底；信息页 AI 简介+信息卡、相似页电台卡片从折痕下方起排，全部落下半屏且可滚动不裁切。仅 CSS+URL 开关，限横屏，常规/竖屏布局零回归；折痕位置为估算，正式版待 P1 真机探针回填几何 |
| 1508 | 7.1.55 | 2026-11-12 | patch | 首页推荐页「显示更多」每次追加条数 12→24（首屏仍 12，仅改 RECOMMEND_LIST_STEP） |
| 1507 | 7.1.54 | 2026-11-12 | patch | iPhone Duo 显示修复（纯 www/ CSS）：补齐左右 safe-area；横屏矮屏顶栏 44px 兜底；极简页 .pl-src 回文档流并压缩纵向体积，消除「我的收藏」横条浮起遮挡台标与播放键被裁出视口 |
| 1506 | 7.1.53 | 2026-11-12 | patch | 极简播放页系统返回键关闭回主页 |
| 1505 | 7.1.52 | 2026-11-12 | patch | 预热脚本 SQL 类型修正（station_schedules.station_uuid 为 text：JOIN 两侧统一 ::text 比较） |
| 1504 | 7.1.51 | 2026-11-12 | patch | 生产验收修复：AI 简介空结果重试 + 元数据兜底（OUI FM/a HABER/Inforadio 类空响应不再无简介）；相似页启动预热 + 特征级缓存收敛重复冷查询；新增热门台简介预热脚本 |
| 1503 | 7.1.50 | 2026-11-12 | patch | P0.1 启动图通用兜底（iPhone Duo P0 基线：未列设备落 428x926@3x，精确设备不受影响） |
| 1502 | 7.1.49 | 2026-11-11 | patch | 修复登录成功路径漏释放 inert：注册用户登录后主界面（.app-container 等）仍整屏点击失效，须重启才恢复 |
| 1501 | 7.1.48 | 2026-11-11 | patch | 探索页内容组6枚磁贴（财经/科技/文化/儿童/戏韵/综合）补齐台数徽标，与场景组统一走 /explore?category= 兜底口径 |
| 1500 | 7.1.47 | 2026-11-11 | patch | 修复探索页场景磁贴台数徽标：徽标补齐 fetch 移到 DOM 就位后（30min 缓存命中同步渲染导致再次进入探索页徽标被清） |
| 1499 | 7.1.46 | 2026-11-11 | patch | 我的页箭头精简 + 探索页磁贴数量统一标注 |
| 1498 | 7.1.45 | 2026-11-11 | patch | 极简页：淡色方案切台源选中对比度修复 + 页脚指示点左右加箭头换页 |
| 1497 | 7.1.44 | 2026-11-11 | patch | 修复收藏页分组栏点击失效 |
| 1496 | 7.1.43 | 2026-11-11 | patch | 本地工作目录切回内置盘并启用加密版本化单向备份 |
| 1495 | 7.1.42 | 2026-11-11 | patch | 收藏卡音质标移到整卡右上角规格章 |
| 1494 | 7.1.41 | 2026-11-11 | patch | 修复极简页上下滑换台后音质标消失 |
| 1493 | 7.1.40 | 2026-11-11 | patch | 恢复极简页圆环6点位音质标并补元数据回查 |
| 1492 | 7.1.39 | 2026-11-11 | patch | 收藏卡片音质标改台标角标、电台名左对齐 |
| 1491 | 7.1.38 | 2026-11-11 | patch | 运行状态电台信息改为连贯单段文案 |
| 1490 | 7.1.37 | 2026-11-10 | patch | 极简页栏目名称两行折叠完整显示 |
| 1489 | 7.1.36 | 2026-11-10 | patch | 合并1488暗色极简页样式；保持24语种与运行状态一级栏目 |
| 1486 | 7.1.33 | 2026-11-10 | patch | 我的页运行状态提升为一级栏目并默认直显 |
| 1483 | 7.1.30 | 2026-11-10 | patch | 探索页语种磁贴增至 24 个（含日韩俄阿与非洲前二） |
| 1482 | 7.1.29 | 2026-11-10 | patch | 猜你喜欢首卡恢复同规格 + 迷你条收藏钮恢复 |
| 1481 | 7.1.28 | 2026-11-10 | patch | 旋转动效恢复：迷你条台标 + 极简页封面台标 |
| 1480 | 7.1.27 | 2026-11-10 | patch | 分段控件底托加强对比、收紧与搜索卡间距 |
| 1479 | 7.1.26 | 2026-11-10 | patch | 相似电台恢复固定 12 个 |
| 1478 | 7.1.25 | 2026-11-10 | patch | 探索页入口改分段控件（类型/地区/语种）+ 附近电台副标题说明仅可播 |
| 1477 | 7.1.24 | 2026-11-10 | patch | 附近电台：走 /stations/nearby 全量（不设VIP门控、含离线），首屏12个「显示更多」分段放出 |
| 1476 | 7.1.23 | 2026-11-10 | patch | 修阿拉伯语问候语（ب 误写成韩文 바） |
| 1475 | 7.1.22 | 2026-11-10 | patch | 探索页去掉快速筛选行；修语种磁贴渲染（_t 作用域） |
| 1474 | 7.1.21 | 2026-11-10 | patch | 探索页语种磁贴：图标改为本语种「你好」问候语 |
| 1473 | 7.1.20 | 2026-11-10 | patch | 探索页：语种改为磁贴组（与类型/地区一致，Top12 按台数），去掉下拉行 |
| 1472 | 7.1.19 | 2026-11-10 | patch | 探索页：大白话→AI接入；快速筛选行改折行（不再横滑） |
| 1471 | 7.1.18 | 2026-11-10 | patch | 相似电台：取消 12 条上限，全部显示 |
| 1470 | 7.1.17 | 2026-11-10 | patch | 相似电台页：去掉「再看 6 个」，一次显示全部（limit 30） |
| 1469 | 7.1.16 | 2026-11-10 | patch | 极简页：去掉定时关闭/收藏的文字说明（仅定时生效时显示剩余时间） |
| 1468 | 7.1.15 | 2026-11-10 | patch | 极简页：台名与播放控件间距 24→40；翻页点常驻三页并降到页脚 |
| 1467 | 7.1.14 | 2026-11-10 | patch | 信息页 AI 简介一次显示完整，去掉展开/收起 |
| 1466 | 7.1.13 | 2026-11-10 | patch | 极简页：当前节目/曲目从封面页移到电台信息页（封面只留封面+台名+控制） |
| 1465 | 7.1.12 | 2026-11-10 | patch | 圆环音质标 6 点位微调 |
| 1464 | 7.1.11 | 2026-11-10 | patch | 极简页圆环音质标移到环内 6 点位 |
| 1463 | 7.1.10 | 2026-11-10 | patch | 卡片音质标右下角边距微调 |
| 1462 | 7.1.9 | 2026-11-10 | patch | 卡片音质标移到卡片右下角 |
| 1461 | 7.1.8 | 2026-11-10 | patch | 圆环音质标位置内收至环内侧 |
| 1460 | 7.1.7 | 2026-11-10 | patch | 极简页封面圆环右上角加音质标 HQ/LL |
| 1459 | 7.1.6 | 2026-11-10 | patch | 卡片音质标改为档位结论 HQ / LL（蓝/金），不再显示编码与码率数字 |
| 1458 | 7.1.5 | 2026-11-10 | patch | 音质标识：Ogg 容器无损流标 FLAC |
| 1457 | 7.1.4 | 2026-11-10 | patch | 音质标识：OGG 容器的无损流（1400+kbps）同样按无损着色，文案仍写真实编码+码率 |
| 1456 | 7.1.3 | 2026-11-10 | patch | 界面审计最终收口：剩余 transition 清理/主题色收起 |
| 1455 | 7.1.2 | 2026-11-10 | patch | 界面审计收口：音质标保留、搜索结果优先、栏目键盘细节 |
| 1454 | 7.1.1 | 2026-11-10 | patch | 音质标识方案A：首页/探索/收藏/搜索卡显示真实编码+码率（无损金标），极简页信息页台名下加音质行 |
| 1453 | 7.1.0 | 2026-11-10 | minor | UI audit A+B+C：主题/排版/探索/我的/极简收敛 |
| 1452 | 7.0.60 | 2026-11-10 | patch | 音质标识方案A：卡片 meta 行显示真实编码+码率（无损编码金标 FLAC），极简页信息页台名下加「编码 · 码率 · 档位」一行；无数据不显示 |
| 1451 | 7.0.59 | 2026-11-10 | patch | 直连台 AI 简介加进程内缓存（避免每次播放重算） |
| 1450 | 7.0.58 | 2026-11-10 | patch | 直连电台也要 AI 简介与相似推荐：服务端 /ai/describe、/stations/similar 支持按 URL 反查库内电台 + 用前端元数据现场生成/构造特征；极简页直连台自动带上 URL/台名/标签 |
| 1449 | 7.0.57 | 2026-11-10 | patch | 信息页分享按钮改到 AI 简介文字正下方（台名下方→简介下方） |
| 1448 | 7.0.56 | 2026-11-10 | patch | 极简播放页电台信息页加分享按钮（复刻原浮动播放页 spp-action 形态：图标+文字，复用分享链路生成短链+AI简介） |
| 1447 | 7.0.55 | 2026-11-10 | patch | 卡片规范修正：台名 var(--font-12)、meta var(--font-8)（避免根字号 24px 下字体翻倍） |
| 1446 | 7.0.54 | 2026-11-10 | patch | 电台卡片统一规范 v1：卡/台标/台名/meta 一套规格覆盖首页·探索·相似点台（收藏页行卡与列表行除外） |
| 1445 | 7.0.53 | 2026-11-10 | patch | 探索页/相似点台卡尺寸对齐主页（台标 76%、内距 6/5、圆角 12、格距 20） |
| 1444 | 7.0.52 | 2026-11-10 | patch | 图标修复续：CNR-2 DB 补图 + 快照台标回填下沉 setStations |
| 1443 | 7.0.51 | 2026-11-10 | patch | 图标解析回退内置快照台标：API favicon 缺失时不再降级 APP 图标（凤凰卫视中文台） |
| 1442 | 7.0.50 | 2026-11-10 | patch | 首页方卡台标缩小一档（84%→76%） |
| 1441 | 7.0.49 | 2026-11-10 | patch | 上下滑换台动画方向对调：上滑新台从下方升起、下滑新台从顶部落下（自然滚动感） |
| 1440 | 7.0.48 | 2026-11-09 | patch | 沙箱频道兜底图标换绿色版（app-icon-sandbox.png），生产图标不动 |
| 1439 | 7.0.47 | 2026-11-09 | patch | 换台幅度三档 260px/820ms；收藏星加大+金色选中态 |
| 1438 | 7.0.46 | 2026-11-09 | patch | 收藏页分组行卡：收藏星移到卡片右端垂直居中（方卡仍左下角） |
| 1437 | 7.0.45 | 2026-11-09 | patch | 上下滑换台幅度再加一档（220px/780ms 视差） |
| 1436 | 7.0.44 | 2026-11-09 | patch | 定时 30/60/90、换台幅度再加、收藏/定时常显更明显 |
| 1435 | 7.0.43 | 2026-11-09 | patch | 极简页去节目单：节目区只保留现在播放（ICY） |
| 1434 | 7.0.42 | 2026-11-09 | patch | 极简播放页纳入 VIP 权益：非会员选极简弹开通引导，VIP 到期/退出登录静默回落标准（体验期 trial 享有） |
| 1433 | 7.0.41 | 2026-11-09 | patch | 极简页下一台/上一台切换修复：URL 兜底匹配 + 越界定位到不同的台 |
| 1432 | 7.0.40 | 2026-11-09 | patch | 收藏标识改为卡片左下角小星星（去掉 1px 左条） |
| 1431 | 7.0.39 | 2026-11-09 | patch | 收藏细条左偏移调整：贴卡边内侧，避免被 overflow 裁掉与亚像素发虚 |
| 1430 | 7.0.38 | 2026-11-09 | patch | 收藏细条覆盖 recommend-card-label（收藏网格卡片用 -label 而非 -name） |
| 1429 | 7.0.37 | 2026-11-09 | patch | 收藏标识改台名左侧 1px 细条（高度仅到台名，多行自动跟随） |
| 1428 | 7.0.36 | 2026-11-09 | patch | 长按收藏后即时同步 .favorited 类名，左边缘竖条立刻出现（无需重渲染） |
| 1427 | 7.0.35 | 2026-11-09 | patch | 收藏标识：卡片左边缘 3px 琥珀竖条（亮 #f59e0b / 暗 #fbbf24），延迟点恢复 ●（颜色=延迟，左条=收藏） |
| 1426 | 7.0.34 | 2026-11-09 | patch | 长按收藏吞点击：全局时间戳+DOM 标记双保险（收藏切换重渲染会换卡片节点） |
| 1425 | 7.0.33 | 2026-11-09 | patch | 极简页去国家文字/相似卡去国旗行、栏目全量读取、控制排侧列对齐播放键高度 |
| 1424 | 7.0.32 | 2026-11-09 | patch | 长按收藏点击抑制改 DOM 标记（data-lpf-suppress），修复长按后仍触发播放 |
| 1423 | 7.0.31 | 2026-11-09 | patch | 长按收藏触觉反馈改用 brHaptic（iOS 走 Capacitor Haptics，navigator.vibrate 在 iPhone 无效） |
| 1422 | 7.0.30 | 2026-11-09 | patch | 全局动作：电台卡片长按 550ms → 收藏/取消收藏（全部卡片面委托，复用 station-favorites 切换链，轻震动+toast，吞后续 click 防误播放） |
| 1421 | 7.0.29 | 2026-11-09 | patch | 极简页动效升级（①视差换台②卡片翻页③放慢）+ 收藏星（下一台下方）/定时关闭（上一台下方 15/30/60/90） |
| 1420 | 7.0.28 | 2026-11-09 | patch | 我的页「新台登记」一行卡标题左对齐（箭头 margin-left:auto 贴右，修复 space-between 居中） |
| 1419 | 7.0.27 | 2026-11-09 | patch | 我的页 4 个栏目标题（文字大小/收听历史/新台登记/版本更新）图标统一：emoji 改 .mine-card-ico 线性 SVG，与其余 7 个栏目一致；同步清理 i18n 残留 emoji |
| 1418 | 7.0.26 | 2026-11-09 | patch | 1418/7.0.26 主页栏目发起播放同步极简页栏目高亮与切台序列 |
| 1417 | 7.0.25 | 2026-11-09 | patch | 1417/7.0.25 极简页 chips 去横滚改自动折行全显 |
| 1416 | 7.0.24 | 2026-11-09 | patch | 1416: 探索页关键词输入框提示词字号缩小一档（11px→10px 受窄屏16px防缩放规则影响；id特异性重载） |
| 1415 | 7.0.23 | 2026-11-09 | patch | 探索页关键词输入框提示词字号缩小一档（亮 10px / 暗 12px），与输入文字形成清晰层次｜用户 2026-11-09 |
| 1414 | 7.0.22 | 2026-11-09 | patch | 极简页切台序列 chips：并上静态标准栏目（主页异步加载不丢项）+ 开页后每 2s 重收集（变化才重绘） |
| 1413 | 7.0.21 | 2026-11-09 | patch | 相似卡片图标兜底：加载失败（代理 404 等）改用 APP 图标，修复个别台空白 |
| 1412 | 7.0.20 | 2026-11-09 | patch | 探索页：搜索结果显示后持续保持——离开/切页再进入时不重建清空（筛选状态、关键词、结果卡与「加载更多」、语种按钮文案一并恢复），仅点「重置」或新搜索才更新 |
| 1411 | 7.0.19 | 2026-11-09 | patch | 相似页：近重复台合并、长国名改 2 位代码、台名固定两行对齐（基于截图 OCR 复盘） |
| 1410 | 7.0.18 | 2026-11-09 | patch | 图标统一源头（极简页大图标进入页面卡片落定同步链）；直连台相似/AI 无数据可见说明；修 1409 信息页残留引用 |
| 1409 | 7.0.17 | 2026-11-09 | patch | 信息页去掉数据表格（国家/省州/语言/标签/延迟/语速/类型/点击数），只留台名+AI 简介且字号放大；相似页网格已改 auto-fill 自适应（1408 批次并入） |
| 1408 | 7.0.16 | 2026-11-09 | patch | 相似电台页网格改 auto-fill minmax(70px,1fr)：列数随手机宽度自适应折行（与主页电台网格同规格），修复 92vw 定宽超出面板左右溢出 |
| 1407 | 7.0.15 | 2026-11-09 | patch | 极简页播放按钮状态修复：ExoPlayer（APK 原生播放）下改读 #playIcon 权威类状态，此前读 DOM audio.paused 恒为暂停，导致播放中按钮错显播放图标 |
| 1406 | 7.0.14 | 2026-11-09 | patch | 极简页顶部下滑退出（用户拍板方向②）：顶区 96px 起手下滑跟手拉出+淡出，过 64px 松手退出，未过弹性回位；与封面页换台/翻页互不冲突；× 按钮保留 |
| 1405 | 7.0.13 | 2026-11-09 | patch | 极简页手势重构：上下滑换台仅封面页（信息/相似页竖滑不切台，信息卡原生滚动）；左右滑改三页双向轮换（右滑=回翻）；右上角 × 退出（过渡，最终方式待用户拍板） |
| 1404 | 7.0.12 | 2026-11-09 | patch | 相似电台页台标按主页图标规格（卡内 84%、圆角 12、满幅 cover、灰底），卡片再收紧一档，内滚区放宽 70vh（真机仍溢出反馈） |
| 1403 | 7.0.11 | 2026-11-09 | patch | 极简页节目区第三层兜底：无 EPG/节目单数据的台用 /stream-now（ICY 流元数据，与 mini 播放条同源）显示「现在播放」，30s 刷新；有 EPG/节目单时不用 |
| 1402 | 7.0.10 | 2026-11-09 | patch | 节目单补全：epg-now 只有当前节目无后续时（蜻蜓 FM 常见），自动用 /schedule 完整节目单补齐；多日循环按时刻去重；失败保留当前条 |
| 1401 | 7.0.9 | 2026-11-09 | patch | 真机验收修复：① 极简页节目单加 /schedule 兜底（epg-now 无数据时走 AzuraCast/SR 按需抓取→官网 AI 提取，覆盖面扩大；时间 HH:MM:SS 归一）；② 相似电台卡片收小一档并 4×3 折行，修复溢出 |
| 1400 | 7.0.8 | 2026-11-09 | patch | 极简页表盘→旋钮（用户拍板方向③）：去 60 格刻度环，外圈细环保留；旋钮（12 条滚花+12 点位指针）整组按台在切台列表中的位置旋转，切台时 440ms 随转，与粘性换台动画同步 |
| 1399 | 7.0.7 | 2026-11-09 | patch | 极简页：取消整页轻点播控、播放暂停图标状态兜底、封面加节目单（EPG当前+后续3条）、切台跟手阻尼+松手弹性回滑、信息页AI简介置顶、相似卡片学主页电台卡、主页收藏栏目排序跟随收藏页排序设置 |
| 1398 | 7.0.6 | 2026-11-09 | patch | 推荐页/探索页方卡台名 11px→12px（用户视角评审 P1：主信息字号过小） |
| 1397 | 7.0.5 | 2026-11-09 | patch | 修复极简播放页三条验收问题：关闭后全屏面板残留 pointer-events 挡住整页点击；el.infoAILabel 未赋值致 renderStation 抛错（切台不刷新/信息页与相似页空白） |
| 1396 | 7.0.4 | 2026-11-09 | patch | 探索页『语种』『关键词』字体/字号对齐栏目标题『地区』(无衬线+--font-13) |
| 1395 | 7.0.3 | 2026-11-09 | patch | pure-listen.js 补全为最终完整结构（1393/1394 批因补丁脚本漏写盘只落了内容层：补 3D翻面循环/粘性换台/chips按主页DOM动态收集/VIP助手等交互层；修复极简播放页拉不起来的根因） |
| 1394 | 7.0.2 | 2026-11-09 | patch | 修复极简播放页拉不起来（pure-listen.js 恢复主会话最终结构：06252bf7 混合版缺 isVipNow 等定义致 open() 抛 ReferenceError）+ 去掉浮动播放页（呼出动作由极简播放页接管：openStationPlayerPage→PureListen.open，迷你条双击/展开箭头/分类卡片等原入口一律开极简页；#stationPlayerPage DOM 移除；VIP 门控移到极简页内容层） |
| 1393 | 7.0.1 | 2026-11-09 | patch | 极简播放页方案A收尾+三条VIP/栏目插入：三页左滑翻面循环不回弹(3D翻面)；上下滑粘性换台动画；信息页9字段+AI简介(/ai/describe,拒模板兜底)；节目名EPG(60s缓存)；相似页方卡×12+筛选理由；迷你栏点台标呼出极简页；CSS表盘刻度环+台标播放中旋转+单色朴素(去玻璃拟态)。插入：AI简介+相似推荐=VIP权益(非VIP权益锁+showVipPrompt)；相似卡片点击回封面页并播放(读__BR._currentPlayingStation)；chips按主页推荐区DOM动态收集(主页所有栏目均可切)；pure-listen.js结构以本会话为最终基准 |
| 1392 | 7.0.0 | 2026-11-09 | major | major 版本升至 7.0（用户拍板） |
| 1391 | 6.19.105 | 2026-11-09 | patch | 我的页收听模式选项『纯收听』改『极简』 |
| 1390 | 6.19.104 | 2026-11-08 | patch | 暗色模式「我的收藏」栏目右侧『编辑』按钮提高对比度（#b8b2ac） |
| 1389 | 6.19.103 | 2026-11-08 | patch | 收藏页右滑手势返回主页（推荐） |
| 1388 | 6.19.102 | 2026-11-08 | patch | 收藏页返回钮文案「← 推荐」改为「← 主页」 |
| 1387 | 6.19.101 | 2026-11-08 | patch | 推荐页恢复顶部时段问候；取消「推荐」页标题行（收藏页保留「← 推荐」返回钮） |
| 1386 | 6.19.100 | 2026-11-08 | patch | 极简播放页方案A（阀式收音机·暗色单色）：迷你栏点台标呼出；表盘刻度环+图标播放中旋转；节目名(EPG)；播放/暂停图标随态+左右换台键；列表行上移离说明；三页左滑翻面循环（信息页=基本信息9字段+AI简介，相似页=方卡×12+筛选理由）；上下滑粘性换台动画；换台列表循环无尽头。同批：推荐页顶部去掉时段问候（页标题）只留品牌名；探索页「大白话」改名「AI接入」；收听模式=极简时点击任意电台自动弹出极简播放页；主页/探索/我的三页左右滑动切换（边缘不越界）；探索页字体层级规范化（主标题 17px、提示 12px、磁贴名 11px、角标 9px、搜索/重置/AI 按钮改用语义字号随「文字大小」档缩放） |
| 1385 | 6.19.99 | 2026-11-08 | patch | 播放链路优化：预取 4KB 连接预热 / RadioPlayer 短路 / getPlaybackUrl 去 async |
| 1384 | 6.19.98 | 2026-11-08 | patch | BACKLOG①：推荐页「我的收藏」栏目标题行最右侧加『编辑』按钮（点开收藏页）；收藏页退出顶部 tab 显化（平时隐藏），进入收藏页时顶栏改显示『← 推荐』返回，手势滑动不再进入隐藏收藏页 |
| 1383 | 6.19.97 | 2026-11-08 | patch | 修复收藏页全空显示（排序改造误删 _favRendered 计数，分组台数恒 0 + 空态误显）——并行会话 commit 74ea6c2d |
| 1382 | 6.19.96 | 2026-11-08 | patch | 探索页「语种」筛选项（🔴插入：不恢复语种磁贴栏目）——磁贴墙加语种行(下拉)，语种选择器加搜索框支持输入英文名搜索，选中语种直达电台列表 |
| 1381 | 6.19.95 | 2026-11-08 | patch | 无独立改动（并行会话已 bump 占号，代码并入 1380 收藏排序批） |
| 1380 | 6.19.94 | 2026-11-08 | patch | 收藏页「全部电台」手动排序（原任务断点补齐）：分组标题行『排序』按钮进入排序模式（拖 ≡ 手柄重排，pointer 事件移动端兼容），手动序存 localStorage(radioFavAllOrder)，其它分组展示/播放自动跟随全部序，『还原自动排序』清空；i18n fgSort* 5 键 / .fg-sort-* CSS / 网格排序格为前批已提交壳，本批落核心逻辑 |
| 1379 | 6.19.93 | 2026-11-08 | patch | 无独立改动（与 1380 同批 bump，摘要并入 1380） |
| 1378 | 6.19.92 | 2026-11-08 | patch | 极简页/推荐页一批：顶部tab去历史(留推荐/收藏)；极简页切台源=推荐全栏目(底部横向chips,默认收藏)、左右滑对调(右滑退出/左滑轮播循环)、播放乐观翻转+audio事件回正、换台hero交叉淡入动画；推荐页收藏栏改列表型全量逐步展开；新增_recommendSectionList统一取数；无图标/图标失败落APP图标·图标无背景无边框·contain不裁切；收听模式改名 极简 |
| 1377 | 6.19.91 | 2026-11-08 | patch | 补 1375：推荐页收藏首栏目 station-categories.js 实装（上一批漏提交） |
| 1376 | 6.19.90 | 2026-11-08 | patch | TODO: 填写改动摘要 |
| 1375 | 6.19.89 | 2026-11-08 | patch | TODO: 填写改动摘要 |
| 1374 | 6.19.88 | 2026-11-08 | patch | P3 极简收音机「纯收听模式」+ 两条用户插入（收藏/推荐切台序列、推荐页收藏首栏目） |
| 1373 | 6.19.87 | 2026-11-08 | patch | TODO: 填写改动摘要 |
| 1372 | 6.19.86 | 2026-11-08 | patch | TODO: 填写改动摘要 |
| 1371 | 6.19.85 | 2026-11-08 | patch | TODO: 填写改动摘要 |
| 1370 | 6.19.84 | 2026-11-08 | patch | 推荐页/首页分类面板方卡台标恢复 1:1 方形框（与探索页同规格）；台名 11px 两行折叠居中。本轮生产热更已按用户指定剔除「收藏电台栏目」功能（5e4d001c，留待下一版） |
| 1369 | 6.19.83 | 2026-11-08 | patch | 探索页方卡台标恢复 1:1 方形框（覆盖 1284 的 84%宽×40px 扁框），名称在框下方 |
| 1368 | 6.19.82 | 2026-11-08 | patch | 浮动播放页相似电台小方卡台标：圆形 → 独立圆角方形框（contain 完整显示），名称在框下方 |
| 1367 | 6.19.81 | 2026-11-08 | patch | 探索页方形卡实为 category-card，补 11px 两行折叠居中（上轮遗漏）；纯收听模式主模块基线（未挂接，812ed6d8） |
| 1366 | 6.19.80 | 2026-11-08 | patch | 三页方形卡台名两行折叠落实 + 文字居中对齐（推荐/探索/浮动播放） |
| 1365 | 6.19.79 | 2026-11-08 | patch | 推荐/探索页方卡台名统一为 11px（用户指定） |
| 1364 | 6.19.78 | 2026-11-08 | patch | 推荐页方卡台名与台标间加 4px 呼吸距离 |
| 1363 | 6.19.77 | 2026-11-08 | patch | 推荐/探索/浮动播放三页方形电台卡台名放大一档、两行折叠、与图标留白 |
| 1362 | 6.19.76 | 2026-11-08 | patch | 无图标电台统一回落 APP 图标——字母/monogram 图标下线（页面卡片首帧/全败终态、迷你栏/SPP 重绑、三处统一解析 _stationIconResolve 终态、原生通知栏终态改推 APP 图标位图、MediaSession artwork 兜底条目改 icon-512.png）；有真图标台不受影响，后台探测/升级链路保留 |
| 1361 | 6.19.75 | 2026-11-08 | patch | 长按功能收尾3：station-media.js 里 P2 遗留的第二处 contextmenu 气泡处理器（无门槛）改为共用触摸活跃门槛（_cardTouchActive 由 station-categories-3.js 维护并挂 window）——至此触屏长按派发的任何 contextmenu 都不再弹气泡，桌面右键详情气泡不受影响 |
| 1360 | 6.19.74 | 2026-11-07 | patch | 长按功能收尾2：touchcancel 早于长按 contextmenu 派发（iOS 实测时序），原实现立即清触摸标志致长按仍弹气泡——改为 cancel 后标志存活 1s，长按触发的 contextmenu 一律不弹气泡（桌面右键不受影响） |
| 1359 | 6.19.73 | 2026-11-07 | patch | 长按功能收尾：触屏长按期间派发的 contextmenu 不再弹详情气泡（1358 遗漏），详情气泡仅保留桌面右键入口；实现=触摸活跃标志门槛（touchstart/end/cancel capture） |
| 1358 | 6.19.72 | 2026-11-07 | patch | 移除电台卡片长按动作及其功能（长按收藏/取消收藏整体下线，-195 行手势判定/双路径触发/点击拦截；详情信息保留桌面右键玻璃气泡入口；触屏长按不再执行任何应用动作） |
| 1357 | 6.19.71 | 2026-11-07 | patch | 修复长按收藏/取消收藏失效（iOS contextmenu 兜底触发+双路径防双触发+收藏页重绘后重解析节点）；探索页搜索按钮『模糊搜索』改『搜索』、AI 选项『智能搜索』改『大白话』；类型/地区磁贴组默认折叠（本包同时携带并行会话 1354 备用源切换） |
| 1356 | 6.19.70 | 2026-11-07 | patch | 修复热更死循环：meta>=server 分支 needHot 恒 false，杜绝同版 zip 反复重下+循环弹'重启更新'（沙箱 1337 设备实锤，6.19.70） |
| 1355 | 6.19.69 | 2026-11-07 | patch | 后台仪表盘「24小时每小时收听」图表汇总时长改为「小时」单位；已部署生产 |
| 1354 | 6.19.68 | 2026-11-07 | patch | 备用源级容灾：同名不同源(130)灌入 alt_urls + 看门狗出口耗尽后切备用源（A+B） |
| 1353 | 6.19.67 | 2026-11-07 | patch | 推荐页移除新增电台栏目；长按卡片同步弹出详情气泡（保留收藏切换）；探索页移除语言磁贴组，场景并入类型组；卡片三柱播放标识下线（保留台名变色） |
| 1352 | 6.19.66 | 2026-11-07 | patch | P1+P2 UI 高级感与简化：token 暖灰/字体默认1.0/卡片减法（四段条·延迟点·国旗仅收藏页）/探索搜索收敛（两键+AI 选项仅 VIP）/运营页脚迁「我的」/长按详情气泡（详见 docs/PLAN-ui-premium-simplify.md） |
| 1351 | 6.19.65 | 2026-11-07 | patch | 安全源口径修正：`_COMMERCIAL_RE` 反斜杠叠加导致只过滤 187 台 → 改纯主机名（现在正确剔除 1,263 台）；停用 `X-BR-Safe` 请求头（CF 缓存 key 只认 URL，头请求会把过滤结果写进普通 URL 缓存）；阿基米德 `ajmide` 纳入商业源黑名单（前后端同步，约 70 台主源受影响）；新增 `scripts/promote_rb_alternatives.py` | 全量 58,878 / safe=1 57,615（差值 1,263）；`purge_everything` 后外部无 cache-buster 复核通过 |
| 1350 | 6.19.64 | 2026-11-07 | 前端 / API | 源版本开关（iOS）：`safe-sources.js` + `/api/v1/?safe=1` 过滤蜻蜓/喜马拉雅/荔枝 1,263 台；安装引导 iOS 三步浮层 + `/install` 落地页；图标/启动图 12 张 | API 全量 58,880 → 57,617；在线 53,570 → 52,433；`node --check` 通过；`/install` 200 / `apple-touch-icon` 200 / 启动图 200 |
| 1349 | 6.19.63 | 2026-11-07 | patch | iOS 原生播放出口对齐 HLS 分流：非国内 host 的代理改走 CF 边缘（proxy.breezeradio.com.cn，晚高峰不堵腾讯机国际段），代理出口失败自动换 CF↔腾讯 基址重试一次；国内直连与 tencent:// 强制出口不变（Web 侧分流 1332 已上线，本次补齐 iOS 原生缺口） |
| 1348 | 6.19.62 | 2026-11-07 | patch | fix(player): 修原生推图终态不可达——__advance 带 _idx 条件致「末位候选失败」永不进终态，无图标台候选全败时通知栏推不出 monogram/清图信号（用户实测通知栏仍显 APP 图标的实锤路径） |
| 1347 | 6.19.61 | 2026-11-07 | patch | fix(share): 通知栏 artwork 追加服务端 monogram 兜底条目——主源为本地固化 hash 猜测 404 或源站不可达时系统仍取到同款字母封面，三处终态一致 |
| 1346 | 6.19.60 | 2026-11-07 | patch | feat(favicon): 三处图标严格一致——/proxy/monogram 服务端同款 monogram（同字母同 hue 渐变同圆角，512 落盘 /icons/mono/）+ Web mediaSession 与安卓/iOS 原生「无真图标」终态显字母图标（与页面/迷你栏同源，不再落 App 图标）+ 图标落定追推原生（播放中变好也同步） |
| 1345 | 6.19.59 | 2026-11-07 | patch | 实时收听口径一致性：心跳带上 station_uuid（从播放中卡片 data-station 取，退回 PlayerCore/自增 id），blob: 地址不再当电台地址；source=web 会话键固定 `web\|ip`（切台只更新当前台，不再堆会话）；api_server 的 UPSERT 冲突时同步更新 url/host/uuid；后台「台数」优先按 station_uuid 去重、无 uuid 才退回 host，修掉 BBC HLS 一个台被算成 3 台 |
| 1344 | 6.19.58 | 2026-11-07 | patch | fix(favicon): 堵 monogram dataURL 误写 30 天记忆——_faviconLoadOk 只写真 http(s) 源、卡片/迷你栏读侧清除 dataURL 污染记忆、终级兜底清 onload 防二次触发（1343 插入修复续补） |
| 1343 | 6.19.57 | 2026-11-07 | patch | fix(favicon): 字母图标不再覆盖真实台标——真实图标台免写 'mono' 锁 + 三处读侧陈旧锁失效自愈（1343 插入修复；图标治理主体 1344 另行） |
| 1342 | 6.19.56 | 2026-11-07 | patch | 实时收听心跳：新增 www/listen-heartbeat.js，播放中每 30s 上报 /api/telemetry/active（source=web），补上 CF 只在请求开始报一次导致「听超 90 秒仪表盘归零」的缺口，并覆盖直连第三方源的台；后台仪表盘实时窗口 90s→300s、卡片文案改为「近 5 分钟」 |
| 1341 | 6.19.55 | 2026-11-07 | patch | 播放标识收敛为卡片底行居中均衡器——移除播放态主题色边框/内环/外发光与旧列表左色条（收藏页星星闪烁保留）；1339 收尾：清抽屉死 CSS（brd-* 块） |
| 1340 | 6.19.54 | 2026-11-07 | patch | 探索省州下钻磁贴去掉显示上限 20——全部省份展示（中国 30 省此前被截 10 个；搜索框过滤保留） |
| 1339 | 6.19.53 | 2026-11-07 | patch | 电台详情抽屉（station-drawer）整体移除：点圆点/胶囊不再弹抽屉，圆点回归纯展示（点击=播放卡片）；删模块文件/script 标签/SW 预缓存/brd-* CSS/热区 CSS/4 个 i18n 键 |
| 1338 | 6.19.52 | 2026-11-07 | patch | 卡片均衡器位置收尾：三卡模板把 card-eq 移入 meta 行居中（国旗居左/延迟点星星居右），去掉卡片播放态圆点脉冲（列表行保留）；收藏页列表行按用户要求改为 国旗→四段线→星星、不生成均衡器、星星恢复闪烁（meta 用 display:contents 解开以便四段线插到国旗与星星之间） |
| 1337 | 6.19.51 | 2026-11-07 | patch | 抽屉去掉「连接质量」（延迟/上次实测）栏——用户反馈信息栏未去干净；含 .brd-q CSS 与 11 个 i18n 键、5 个死函数清理 |
| 1336 | 6.19.50 | 2026-11-06 | patch | 收藏页列表行：底行顺序改为 国旗→四段线→星星；列表行不再生成均衡器（prefix==='fav' 跳过），播放态由星星闪烁表达（dot-pulse 仅限收藏页列表行）；meta 用 display:contents 解开以便把四段线插到国旗与星星之间 |
| 1335 | 6.19.49 | 2026-11-06 | patch | 去掉卡片播放态圆点/星星闪烁：三根条均衡器（card-eq）已承担播放语义，recommend-card/station-card/category-card 的延迟圆点与收藏星星不再脉冲；列表行（station-item 与适老化 card-view，无均衡器）保留脉冲 |
| 1334 | 6.19.48 | 2026-11-06 | patch | 收藏页旧版收藏自愈（按 uuid 后端补全缺失 countrycode/country/url，修 Wolf Radio 类收藏缺国家图标）；抽屉去「电台信息」栏；弹出式 toast 通知停用 |
| 1333 | 6.19.47 | 2026-11-06 | patch | 播放标识（均衡器 card-eq）从台标右上角深色胶囊挪到卡片底行 meta 中央：国旗居左、延迟点/星星居右、播放标识居中（用户 11-06 指定）。去掉深底胶囊改纯主题色细条，left:50%+translateX(-50%) 绝对居中；三种卡片模板同步（首页推荐 recommend-card、分类 station-card、探索 category-card 均把 card-eq 移入 meta 行） |
| 1332 | 6.19.46 | 2026-11-06 | patch | 国外 HLS 台代理分流：国外/未知 host 走 CF 边缘 proxy.breezeradio.com.cn（实测同 4 分片耗时 16.9s→6.0s、9.6s→4.7s；分片 TTFB 抖动 1.0–6.1s→0.85–1.15s），国内 host 仍走腾讯主代理；代理出口致命失败自动换另一侧重试一次（CF↔腾讯），两侧都失败才判不可播。改动：proxy-config.js 新增 brHlsProxyBase/brHlsProxyBaseAlt，station-hls.js 代理加载按 host 选基址 + 换出口重试，stream-router.js 老 APK 原生 HLS 与 DEAD_HLS_HOSTS 两条路径同步分流 |
| 1331 | 6.19.45 | 2026-11-06 | patch | 电台图标三处来源统一：新增 _stationIconResolve（记忆→本地固化→代理/SVG 原始源），通知栏 artwork 与列表/迷你栏同决策；图标落定时迷你栏与通知栏跟随同步（_brRefreshNowPlayingIcon）；沙箱 artwork 走 __brSbURL 补 token；BACKLOG 记卡片播放状态标识移位 |
| 1330 | 6.19.44 | 2026-11-06 | patch | 探索磁贴墙提速：客户端内存缓存（TTL 30min，stale-while-revalidate）+ 启动 3s 后台预热三接口——再次进入探索页类型/地区/语言三组即时渲染 |
| 1329 | 6.19.43 | 2026-11-06 | patch | BACKLOG 两项落地：推荐页去掉继续收听快捷条（函数+容器+调用+i18n 双键+CSS 全清）；探索省州下钻磁贴去掉 🌐/🏙 图标 |
| 1328 | 6.19.42 | 2026-11-06 | patch | 探索磁贴墙恢复手风琴（默认场景组）；语言磁贴问候语上磁贴（变宽胶囊+按字数字号）、语言名下移磁贴下方；BACKLOG 记两项（推荐页去掉继续收听条、省州磁贴去图标） |
| 1327 | 6.19.41 | 2026-11-06 | patch | 探索磁贴墙默认全部展开+各组独立折叠（修复默认仅场景组展开、其余栏目看似无内容的观感问题） |
| 1326 | 6.19.40 | 2026-11-06 | patch | 语言磁贴图标重做：恢复特色字符表（修复全灰🗣回归）、副标题改本语种你好问候语、Top15→30 日韩可见且同语去重；countryToFlag 返回真实旗帜 emoji |
| 1325 | 6.19.39 | 2026-11-06 | patch | i18n 补齐：SPP 浮动播放页/迷你条 9 处硬编码中文 title/aria/接下来（中英双键，英文界面不再残留中文） |
| 1324 | 6.19.38 | 2026-11-06 | patch | 探索页组序调整（类型提前于地区）+ 组名字号升一档 font-13 |
| 1323 | 6.19.37 | 2026-11-06 | patch | 探索页磁贴墙迭代：内容并入类型(12枚)、大洲→地区、四组手风琴折叠、场景置顶 |
| 1322 | 6.19.36 | 2026-11-06 | patch | 导航重构：探索+分类合并（底部原位）、历史上移顶部第三 tab、继续收听快捷条 |
| 1321 | 6.19.35 | 2026-11-06 | patch | helpA8 文案纠偏：主题色内环已移除，改述为左色条+圆点闪烁+底栏 |
| 1320 | 6.19.34 | 2026-11-06 | patch | admin 仪表盘：实时收听数 + 全天每小时收听时长热力条（范围 B：Node proxy/CF Worker 上报 → br-api /api/telemetry/active → listening_active；admin 读 90s 窗口 + 按小时聚合 user_history/listening_anon_log） |
| 1319 | 6.19.33 | 2026-11-06 | patch | 探索页音乐磁贴二级下钻：音乐类型层（8 流派+台数） |
| 1318 | 6.19.32 | 2026-11-06 | patch | 探索页按钮顺序：重置→模糊搜索（原简单搜索）→智能搜索 |
| 1317 | 6.19.31 | 2026-11-06 | patch | 探索截断文案精简：热播前 X / 共 N |
| 1316 | 6.19.30 | 2026-11-06 | patch | 探索页200截断文案加定语：按收听热度排列（说明非随机截取） |
| 1315 | 6.19.29 | 2026-11-06 | patch | 探索页亚洲映射补 HK/MO（中国香港/澳门入国家层级） |
| 1314 | 6.19.28 | 2026-11-06 | patch | 分类页顶部增加分类说明（页头：分类/按场景、音乐、内容、语言或地区找台，中英 i18n） |
| 1313 | 6.19.27 | 2026-11-06 | patch | 登录页文案：4万多个→5万多个电台；「研究收听习惯」改「学习收听习惯」（中英同步） |
| 1312 | 6.19.26 | 2026-11-06 | patch | 底部 tab「搜索」统一改「探索/Explore」；历史页头「常听电台」改「近期收听/Recent Listening」（含帮助文案跟随） |
| 1311 | 6.19.25 | 2026-11-06 | patch | 历史页标题/副标题接入 i18n（英文补漏：Frequently Played）；搜索页页标题改「探索 / Explore」 |
| 1310 | 6.19.24 | 2026-11-06 | patch | favicon 兜底率：修复本地 /icons/ 404 误拉黑本站 origin——本站域永不入 24h 黑名单，避免废掉全站其他台的服务端按需代理 |
| 1309 | 6.19.23 | 2026-11-06 | patch | favicon 兜底率：记忆命中 mono 短路——记忆判定为 monogram 的台不再重探死源（重载 404 归零） |
| 1308 | 6.19.22 | 2026-11-06 | patch | favicon 兜底率：候选扩充+单字 monogram 终级兜底+localStorage 记忆（不再逐台反复 404） |
| 1307 | 6.19.21 | 2026-11-06 | patch | 轮询治理：/stats 5→1、heartbeat 4→1、迷你条副标题 ICY/EPG 双写收口 |
| 1306 | 6.19.20 | 2026-11-06 | patch | a11y 补漏：探索/分类播放中卡片台名亮色模式加深（Lighthouse 复测发现第 4 处 4.49 不达标） |
| 1305 | 6.19.19 | 2026-11-06 | patch | a11y：<main> landmark + 对比度修复 + 结果行键盘可达（Lighthouse 92→目标 95+） |
| 1304 | 6.19.18 | 2026-11-06 | patch | robots.txt 标准行（Lighthouse SEO 判无效修复） |
| 1303 | 6.19.17 | 2026-11-06 | patch | 构建产物 minify（esbuild，JS+CSS，传输体积降 30%+）；CF 缓存策略方案文档 |
| 1302 | 6.19.16 | 2026-11-06 | patch | 重名归一补漏：/api/v1/stations 通用列表端点接入 display_name（preference_match + 默认排序两路径） |
| 1301 | 6.19.15 | 2026-11-06 | patch | 重名归一：跨国重名加国家后缀、同国同名列表合并（读路径，不碰数据） |
| 1300 | 6.19.14 | 2026-11-06 | patch | 推荐池按用户所在国+低延迟加权 |
| 1299 | 6.19.13 | 2026-11-05 | patch | P1-③ 播放器栏台名只收 DB 台名：剔除流 title/stationName 回退路径（防 Icecast title 覆盖台名） |
| 1298 | 6.19.12 | 2026-11-05 | patch | 搜索页空关键词拦截（无筛选时不发全量请求，聚焦输入框+内联温和提示）；结果头部改「显示 X / 共 N」（/explore 已回传 total），删 exploreTruncatedHint 死键 |
| 1297 | 6.19.11 | 2026-11-05 | patch | 历史页移出滑动切换列表（最后一个分类后不再滑入历史；历史页也不再左滑回主页，仅底部 tab 进出） |
| 1296 | 6.19.10 | 2026-11-05 | patch | 安卓全链失败后低频自愈（60s→600s 回退重放容灾链）；音频焦点丢失自动暂停同步通知/JS |
| 1295 | 6.19.9 | 2026-11-05 | patch | 搜索页语言磁贴/筛选 chip/语言下拉接入分类页语种特色图标（字符+渐变，30 语种）；ISO-2 码归一化（服务端 /languages 返回 en/es/zh 与分类页英文键不匹配致全退回 🗣 的修复）；希腊/荷兰/波兰/罗马尼亚/塞尔维亚显示名补齐（原 El/Nl/Pl/Ro/Sr） |
| 1294 | 6.19.8 | 2026-11-05 | patch | 同 1293 功能再部署：强制刷新 6.19.7 缓存（URL 版本号不变时浏览器不重取） |
| 1293 | 6.19.7 | 2026-11-05 | patch | 搜索页语言磁贴/筛选 chip：接入分类页语种特色图标（字符+渐变，category-tiles.js 导出 _CAT_LANG_TILES 复用） |
| 1292 | 6.19.6 | 2026-11-05 | patch | 迷你播放栏图标卡旧修复（bgkey 残留+监听器累积）；安卓音频焦点丢失自动暂停时同步通知/JS 暂停态（后台突然没声排查） |
| 1291 | 6.19.5 | 2026-11-05 | patch | 我的页「新台登记/版本更新」卡英文翻译补漏（applyTranslations 补 8 个静态元素 + 2 个新 key） |
| 1290 | 6.19.4 | 2026-11-05 | patch | 播放抗部署空窗：ExoPlayer/iOS 重试 5s/15s/30s + CF Worker 独立出口入容灾链（原生，需新包）；品牌暗色主题新色板（web 热更） |
| 1289 | 6.19.3 | 2026-11-05 | patch | 电台卡片底行：国家靠左端、延迟圆点靠右端 |
| 1288 | 6.19.2 | 2026-11-05 | patch | 电台卡片去语速标识（详情抽屉语速档位改数据推导，展示不变） |
| 1287 | 6.19.1 | 2026-11-05 | patch | 「我的」页界面语言切换去掉 toast 提示（直接生效不弹窗） |
| 1286 | 6.19.0 | 2026-11-05 | minor | 搜索页放宽至 200 台 + 截断提示（搜索到 N 个电台，本次显示 M 个） |
| 1285 | 6.18.8 | 2026-11-05 | patch | App Store 审核 5.2.3 合规：彻底移除第三方音频下载/缓存/离线功能（cache-system.js / recording-manager.js / export-data.js）；用户协议同步更新；登录页 VIP 特性列表移除离线下载条目；修复误删导致的播放失效（getPlaybackUrl 移回 stream-router.js）+ 起播失败自动重试（Exo 25s/40s 各一次、Web 解析失败 1.5s 一次，失败才弹提示） |
| 1284 | 6.18.7 | 2026-11-04 | patch | 1284 精致规格：首页/搜索页电台卡对齐分类面板观感（台标 84%×40px contain 留白、卡片 12px 圆角） |
| 1283 | 6.18.6 | 2026-11-04 | patch | APK 重建留档（构建脚本自动 bump）：web 含 1282 暗色 --card-surface 根因修复 + 004 Java 去锁 |
| 1282 | 6.18.5 | 2026-11-04 | patch | 暗色 card-surface 根因修复（探索页电台卡等白底根治） |
| 1281 | 6.18.4 | 2026-11-04 | patch | APK 重建：004 GainAudioProcessor 渲染线程去锁+日志降频首版上线（web 与 1280 同内容，纯原生包升级） |
| 1280 | 6.18.3 | 2026-11-04 | patch | 分类页层级字号+一级图标+暗色修复；探索页省州第三级下钻+逐级回退+去下拉；004 播放停顿 4 项修复收编 |
| 1279 | 6.18.2 | 2026-11-04 | patch | 搜索页布局：顶部操作提示 + 关键词输入框移至按钮行之上 |
| 1278 | 6.18.1 | 2026-11-04 | patch | 各页多行电台卡统一 4 列 + 间距 20px + 卡片缩小（参照用户截图） |
| 1277 | 6.18.0 | 2026-11-04 | minor | 003 探索页磁贴墙（大洲/类型/语言磁贴 + 大洲→国家下钻 + 组合筛选条）；服务端 4 统计端点；1277 字号批次（分类页台名 8px、搜索页除标题缩一档、5 列卡间距 22px + 台标 84%）；SW 指纹统一 |
| 1276 | 6.17.36 | 2026-11-04 | patch | 分类页卡片字号缩一档（台名10px/meta 8px，台标为主视觉）；spp 浮动播放页台标 96px 圆角方框（借鉴推荐卡语言）；SW 注册指纹随版本统一 |
| 1275 | 6.17.35 | 2026-11-04 | patch | ai_service chat() 成功 INFO 日志补 scene 字段（provider/model/scene），便于按模型统计调用量（spec 002，纯可观测性增强，www 零改动） |
| 1250 | 6.17.10 | 2026-11-03 | patch | 后台DB浏览页拆列头标签简化：时间·日期/时间·时间 → 日期/时间 |
| 1249 | 6.17.9 | 2026-11-03 | patch | 后台DB浏览页时间列拆分为日期/时间两列（admin_server.py + db_table.html，br-admin 单实例发放） |
| 1247 | 6.17.7 | 2026-11-03 | patch | 付款凭证增加「提交时登录账号快照」：登录提交按 uid 查 users 存 owner_name/owner_email 进 vip_payment_proofs（服务端查库不信任客户端自报）；后台凭证列表匿名行显示设备ID+「匿名（未登录）」，搜索支持 owner/设备/联系邮箱；前端 VIP 弹窗未登录时提示「仅本设备有效·先登录」并可一键跳登录，已登录显示「将开通到账号 <email>」并自动回填账号邮箱（zh/en 双语） |
| 1246 | 6.17.6 | 2026-11-03 | patch | 边缘缓存：只读参考 API（states/countries/stations top·builtin·new、匿名 stations）响应带 Cache-Control: public, max-age=60，供 Cloudflare 边缘缓存（server/api_server.py 中间件）；跳过已占用 ASC 构建号 1245 |
| 1244 | 6.17.5 | 2026-11-02 | patch | 国家下拉归并重复国家码（US/us等）：台数累加、显示名取主行 |
| 1243 | 6.17.4 | 2026-11-02 | patch | 移除语音搜索功能（录音按钮+ASR上传链路+相关文案/样式） |
| 1242 | 6.17.3 | 2026-11-02 | patch | 后台编辑电台报 invalid input syntax for type json：JSONB 列表单回填与写入规范化 |
| 1241 | 6.17.2 | 2026-11-02 | patch | 中文电台省市名归一：修正 LOVE Radio(328965) 的 state 与 geo_regions 别名表 |
| 1240 | 6.17.1 | 2026-11-02 | patch | 地区下拉：Top200国家/省州译名全覆盖，按电台数量排序，去掉??/其它兜底项 |
| 1239 | 6.17.0 | 2026-11-02 | minor | 搜索页地区按界面语言显示；中文搜索词本地译英文补充搜索（不出网、补充排名、可开关） |
| 1238 | 6.16.1 | 2026-11-02 | patch | 构建号/热更推进：热更包 web-1238.zip（本号无独立功能性代码改动，承接 1233–1237 前端/后台全量：我的页一行化、新台登记入口修复与人工审核链路、登记页版本一行化）；生产 minApkCode 保持 1232（1232 后无原生改动，不逼装新 APK），sw CACHE_VERSION 401→402 |
| 1237 | 6.16.0 | 2026-11-01 | minor | 新台登记审核后台设置：审核页「登记开关」（admin_settings 单库共享，API 30s 缓存，关闭后登记 503）+ 通过入库携带时区/播出时间字段 + 审核详情展示；管理后台收敛为单一 br-admin(:8300)：br-admin-dev 停用、dev 域 /admin/ 改指 8300，发放走 scripts/deploy_admin.py（自动备份/MD5 校验/健康自检回滚） |
| 1236 | 6.15.3 | 2026-11-01 | patch | 网页访客「版本更新」一行化：APK 下载入口并入标题行右侧动作（原独立下载行收起），与 App 内口径一致 |
| 1235 | 6.15.2 | 2026-11-01 | patch | fix(register): StationSubmission 补 timezone/broadcast_start/broadcast_end 缺失字段（登记接口 500 根因） |
| 1234 | 6.15.1 | 2026-11-01 | patch | 「我的」页一行化：新台登记/版本更新卡片默认单行；版本更新正文仅在有真实更新内容时撑开（sc3 MutationObserver 按子元素 display 态切 .mine-body-on；settings.js 热更进度/完成文案联动显隐） |
| 1233 | 6.15.0 | 2026-11-01 | minor | 修复『新台登记』点击无响应：IIFE 加载期立即调用 getUpdateHost(settings.js 后加载)抛错阻断 handler 注册，改为点击期懒解析；登记页 API 域名按构建/PWA 动态解析 |
| 1232 | 6.14.23 | 2026-11-01 | patch | 安卓生产 APK 完整发版（minApkCode=1232）：含 1226-1230 锁屏/通知栏电台图标切换全量修复（原生清图通道）+ 页面空 favicon 同源兜底；sw CACHE_VERSION 401 |
| 1230 | 6.14.21 | 2026-11-01 | patch | 页面空 favicon 台同源兜底候选（_faviconImgTag+station）；含 1226-1229 锁屏/通知栏图标切换全量修复 |
| 1229 | 6.14.20 | 2026-11-01 | patch | 锁屏/通知栏图标残留兜底加固：JS 图标候选级 8s 超时（代理挂起不再无限卡住清图信号；修复末位候选解码失败不清图）；原生 URL 通道取图全败有界(~20s)自动清旧台过渡图回落 App 图标 |
| 1228 | 6.14.19 | 2026-11-01 | patch | 锁屏/通知栏图标切换确定性修复：切台前 JS 预写本台图标归属（''=无图标线索），原生在 play() 内同步清旧台过渡图回落 App 图标（消除 6.14.17 事后清图通道的意图竞态与 stale 归属窗口） |
| 1227 | 6.14.18 | 2026-11-01 | patch | fix(card): 收藏星星继承圆点延迟色 |
| 1226 | 6.14.17 | 2026-11-01 | patch | 锁屏/通知栏电台图标切换修复：JS 候选全败通知原生清旧台过渡图回落 App 图标（双守卫）；URL 通道过期判定改 URL 匹配（代际快照在预加载先于播放的意图序下会误杀当前台任务） |
| 1225 | 6.14.16 | 2026-11-01 | patch | fix: 推荐页栏目标题细线对准主标题行 |
| 1224 | 6.14.15 | 2026-11-01 | patch | 主页 banner 与分类标签行之间加主题自适应发丝分割线(--on-primary-soft) |
| 1223 | 6.14.14 | 2026-11-01 | patch | 浅色模式顶栏背景跟随主题色(--primary)+自动对比文字色(--on-primary，按亮度深/浅)；暗色保持主题色 |
| 1222 | 6.14.13 | 2026-11-01 | patch | 搜索页 AI/语音按钮+新闻语种chips+首启CTA 改主题色(--primary)；配色方案卡补图标；暗色 card-view 电台卡白底改深面 |
| 1221 | 6.14.12 | 2026-11-01 | patch | 我的页新闻语种 chips 配色美化：蓝 #4f8cff 改卡片语言+暖橙 accent 选中态（含系统暗色/强制暗色适配） |
| 1220 | 6.14.11 | 2026-11-01 | patch | 搜索页按钮配色美化：智能搜索/语音胶囊蓝紫改暖橙 accent，按钮行/筛选 chips 对齐卡片语言（含暗色适配） |
| 1219 | 6.14.10 | 2026-11-01 | patch | iOS About 卡判定：iOS 端显示「App Store 更新」提示行；_checkUpdate 更新域名改走 getUpdateHost 桥（修 1206 遗留写死 dev 域） |
| 1218 | 6.14.9 | 2026-11-01 | patch | P2 质感收尾：我的页/播放条图标体系（accent 底片 SVG，去 emoji）+ 列表卡片 surface 对齐 + 底部导航 accent active + 暗色适配 |
| 1217 | 6.14.8 | 2026-11-01 | patch | P1 质感：切页过渡 + 底部播放条/播放键 accent 化 + 空状态线框图标 + 列表卡片骨架屏 |
| 1216 | 6.14.7 | 2026-11-01 | patch | fix(vip): 7天试用仅限Android原生，web/桌面/IOS一律不发，登录页非Android隐藏+7天VIP文案 |
| 1215 | 6.14.6 | 2026-11-01 | patch | 高级质感扩展到全页面：栏目标题统一 17px/700、accent 图标底片/发丝线/SVG 折叠箭头全通用、我的页卡片 surface 升级、独立标题 accent 竖条（暗色适配） |
| 1214 | 6.14.5 | 2026-11-01 | patch | feat(admin): 按登录邮箱延期 VIP + 邀请码入口下线 |
| 1213 | 6.14.4 | 2026-11-01 | patch | 首页推荐网格自动扩列（auto-fill 118px）+ 栏目标题质感升级（accent 图标底片/17px 标题/发丝线，暗色适配） |
| 1212 | 6.14.3 | 2026-11-01 | patch | 登录页第 3 步 iOS 端隐藏「+ 7天VIP」（3.1.1，iOS 走 IAP trial）；首页/推荐高级质感改造（磨砂玻璃顶栏+卡片质感+SVG 图标替换 emoji，仅 #pageHome 作用域） |
| 1211 | 6.14.2 | 2026-11-01 | patch | 登录页第 3 步「7天VIP」金色加粗高亮突出 |
| 1210 | 6.14.1 | 2026-11-01 | patch | 登录页第 3 步文案改为「畅听 + 7天VIP」，移除第 4 步 |
| 1209 | 6.14.0 | 2026-11-01 | minor | 登录页 1/2/3 步骤后新增第 4 步「试用 7 天 VIP」 |
| 1208 | 6.13.27 | 2026-10-31 | patch | 英文 CTA「Redeem」改「Claim」（i18n en：mineInviteRedeem/vipInviteLink/vipRedeeming，中文本就是「领取」） |
| 1207 | 6.13.26 | 2026-10-31 | patch | 补环：RUM 回传 /api/v1/rum/audio + 服务端最快出口写库 + 前端 seed 出口起点（audio_rum 建表迁移） |
| 1206 | 6.13.25 | 2026-10-31 | patch | fix(update/host): 修复跨端更新域名泄漏——生产侧误比沙箱清单，修复原生侧 getUpdateHost 桥与 web 侧 30+ 个更新 URL 全量切到本端域名。**发布状态**：沙箱 web+APK ✅、生产 web+APK ✅（`minApkCode=1206`，清单无 zip）；**iOS 未跟随**（待补：`ios/App/build_ipa.sh --upload` 推 ASC，另需补 About 卡 iOS 判定） |
| 1205 | 6.13.24 | 2026-10-31 | patch | 情景歌单副标题与主标题左端对齐、暗色模式衬线标题可读性修复（styles.css / station-categories.js / index.html / sw.js 缓存）；热更包 web-1205.zip。另：iOS 导出切 automatic 签名、build_ipa.sh 加 -allowProvisioningUpdates（构建基建，不占版本号） |
| 1204 | 6.13.23 | 2026-10-31 | patch | 构建号/热更推进：热更包 web-1204.zip（承接 1201 视觉改版后的缓存/指纹同步），无独立功能性代码改动 |
| 1203 | 6.13.22 | 2026-10-31 | patch | 构建号/热更推进：热更包 web-1203.zip（承接 1201 视觉改版后的缓存/指纹同步），无独立功能性代码改动 |
| 1202 | 6.13.21 | 2026-10-31 | patch | 构建号/热更推进（承接 1201 视觉改版；本号未单独出热更包 releases/），无独立功能性代码改动 |
| 1201 | 6.13.20 | 2026-10-31 | patch | 全局栏目标题统一衬线栈（探索/搜索/歌单/分类磁贴/我的页）；推荐页栏目副标题+我的页分组副标题（i18n 双语）；SW 缓存 393→394 |
| 1200 | 6.13.19 | 2026-10-31 | patch | 分类页第二层栏目标题(.cat-tile-panel-title)套上衬线栈，与第一层分组标题风格统一 |
| 1199 | 6.13.18 | 2026-10-31 | patch | 搜索/发现等栏目标题加衬线栈（设计统一） |
| 1198 | 6.13.17 | 2026-10-31 | patch | 宽屏(≥801px)铺满全屏：媒体查询移到文件末尾修级联顺序 |
| 1197 | 6.13.16 | 2026-10-31 | patch | 宽屏(平板/桌面≥801px)放开 800px 限宽：主内容柱/顶栏/底部播放条/导航条铺满全屏，手机端不变 |
| 1196 | 6.13.15 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1195 | 6.13.14 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1194 | 6.13.13 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1193 | 6.13.12 | 2026-10-31 | patch | 修复 apkCode 差异阻断热更：meta>=server 时直接走热更 |
| 1192 | 6.13.11 | 2026-10-31 | patch | 修复更新检测：needHot 独立于 needApk |
| 1191 | 6.13.10 | 2026-10-31 | patch | 恢复sticky-header渐变背景，修复banner显示白色问题 |
| 1190 | 6.13.9 | 2026-10-31 | patch | 修复暗色模式顶部banner使用主题色纯色背景，去掉不支持的color-mix |
| 1189 | 6.13.8 | 2026-10-31 | patch | 修复探索页搜索/重置按钮在浅色和深色模式下文字不可见问题 |
| 1188 | 6.13.7 | 2026-10-31 | patch | 修复顶部APP名称文字在浅色/深色模式下不可见问题 |
| 1187 | 6.13.6 | 2026-10-31 | patch | 修复搜索页简单搜索/重置按钮在暗色模式下文字不可见问题 |
| 1186 | 6.13.5 | 2026-10-31 | patch | 启用 Android WebView 自动暗化，修复系统深色模式下 App 仍显示浅色主题的问题 |
| 1185 | 6.13.4 | 2026-10-31 | patch | 修复 --brand-red 变量缺失导致语音按钮变紫、芯片无红色高亮 |
| 1184 | 6.13.3 | 2026-10-31 | patch | 暗色模式触屏适配：卡片:active态增强（translateY+shadow） |
| 1183 | 6.13.2 | 2026-10-31 | patch | 暗色模式增强：卡片悬浮动效、筛选芯片胶囊形、语音按钮纯红 |
| 1182 | 6.13.1 | 2026-10-31 | patch | 视觉改版第一期+暗色主题增强（搜索页/推荐页卡片圆角、悬浮动效、筛选芯片胶囊形、语音按钮纯红、探索选择器深阴影） |
| 1181 | 6.13.0 | 2026-10-31 | minor | 视觉改版第一期：头部扁平化、卡片表面体系、分层暖影、衬线栏目标题+副语、细线箭头 |
| 1180 | 6.12.48 | 2026-10-31 | patch | 修正『已是最新』分支的误导文案：mineInstallClick 由『点击安装最新版本』改为『点击检查新版本』（zh）/『Tap to check for updates』（en），避免已是最新时仍显示『安装』；并在已是最新时于状态行展示当前版本号（v6.12.48），点卡片重新检查有明确反馈，消除『点了没反应』的观感。真·下载动作仍为下方『重新下载安装包』。 |
| 1179 | 6.12.47 | 2026-10-31 | patch | VIP成功页权益文案整改：vipB5 由「高音质·320kbps 无损流」改为「高品质·高码率流」（删除技术不成立的「无损」量化表述，规避 1.4/5.5 夸大宣传风险）；en 同步为 high-bitrate |
| 1178 | 6.12.46 | 2026-10-30 | patch | VIP成功页显示全部6条权益，新增高音质权益 |
| 1177 | 6.12.45 | 2026-10-30 | patch | 统一按钮样式，去掉语音按钮边框和亮斑 |
| 1176 | 6.12.44 | 2026-10-30 | patch | 三按钮并排布局 |
| 1175 | 6.12.43 | 2026-10-30 | patch | 修复重复AI按钮内容 |
| 1174 | 6.12.42 | 2026-10-30 | patch | 三按钮并排布局：搜索|智能搜索|重置，语音搜索独立一行 |
| 1173 | 6.12.41 | 2026-10-30 | patch | 修复缺失的exploreResults元素 |
| 1172 | 6.12.40 | 2026-10-30 | patch | 添加SEARCH CLICKED测试日志 |
| 1171 | 6.12.39 | 2026-10-30 | patch | 添加测试onclick验证按钮是否响应 |
| 1170 | 6.12.38 | 2026-10-30 | patch | 添加搜索按钮调试日志 |
| 1169 | 6.12.37 | 2026-10-30 | patch | 恢复原始按钮布局，排查点击问题 |
| 1168 | 6.12.36 | 2026-10-30 | patch | 添加调试日志排查智能搜索点击问题 |
| 1167 | 6.12.35 | 2026-10-30 | patch | 修复按钮touch-action和pointer-events |
| 1166 | 6.12.34 | 2026-10-30 | patch | 修复智能搜索按钮样式和点击问题 |
| 1165 | 6.12.33 | 2026-10-30 | patch | 统一探索页按钮样式，智能搜索功能修复 |
| 1164 | 6.12.32 | 2026-10-30 | patch | 预取+备用路径(audio-prefetch)正式版化：音频流预取+出口失败记驱动备用路径；同步www指纹 |
| 1163 | 6.12.31 | 2026-10-30 | patch | 三按钮并排：简单搜索|智能搜索|重置，语音单独一行 |
| 1162 | 6.12.30 | 2026-10-30 | patch | 语音按钮移至AI按钮下方，改为块级胶囊形 |
| 1161 | 6.12.29 | 2026-10-30 | patch | 预取+备用路径：新增 audio-prefetch.js（列表预取流地址 + TTFB 超阈记出口失败驱动备用路径），接入 playStation 与 displayStations |
| 1160 | 6.12.28 | 2026-10-30 | patch | 胶囊按钮加宽至260px，修复i18n缺逗号，去重复麦克风emoji |
| 1159 | 6.12.27 | 2026-10-30 | patch | 语音搜索按钮改为胶囊长条（图标+文字） |
| 1158 | 6.12.26 | 2026-10-30 | patch | 锁屏播放/暂停直控原生桥（修复按压两次才生效） |
| 1157 | 6.12.25 | 2026-10-30 | patch | 锁屏按钮直控原生桥（修复按压两次才生效） |
| 1156 | 6.12.24 | 2026-10-30 | patch | 锁屏按钮直控原生桥（修复按压两次才生效） |
| 1155 | 6.12.23 | 2026-10-30 | patch | 锁屏按钮改为直控原生桥（修复按压两次才生效） |
| 1154 | 6.12.22 | 2026-10-30 | patch | iOS 与 Android 版本对齐 6.12.20 / 1152 |
| 1153 | 6.12.21 | 2026-10-30 | patch | App Store 审查准备：P0 移除录音/MP3 导出；P1 邀请码改为官方赠送；P3 补位置 purpose；P4 购买页补隐私披露 |
| 1152 | 6.12.20 | 2026-10-30 | patch | 安卓通知栏图标切台不闪App图标（保留旧位图过渡） |
| 1151 | 6.12.19 | 2026-10-30 | patch | 服务器：推荐/收藏列表补充实测字段（lastchecktime/lastcheckok），修复卡片「上次实测：未测过」误显 |
| 1150 | 6.12.18 | 2026-10-30 | patch | 正式发版：锁屏 Now Playing 控制/封面链路修复 |
| 1149 | 6.12.17 | 2026-10-30 | patch | 修复无图标电台沿用上一台封面（favicon 与电台名绑定） |
| 1148 | 6.12.16 | 2026-10-30 | patch | 锁屏封面：缓存优先+1.5s宽限占位+启动预取，换台一次切换不闪 |
| 1147 | 6.12.15 | 2026-10-29 | patch | 锁屏封面：磁盘缓存+写入去重+NP 日志并入 rp.log |
| 1146 | 6.12.14 | 2026-10-29 | patch | 锁屏封面：换台即换图（App 图标占位 + 多出口取图 + 丢弃过期封面） |
| 1145 | 6.12.13 | 2026-10-29 | patch | 修复首播迷你条不亮（tcs→playing 未推状态）+ 换台锁屏封面不换（旧 artwork 未移除） |
| 1144 | 6.12.12 | 2026-10-29 | patch | 切台清除锁屏旧节目名；UI 状态链取证日志 |
| 1143 | 6.12.11 | 2026-10-29 | patch | NowPlaying 推送增加落盘取证 |
| 1142 | 6.12.10 | 2026-10-29 | patch | 锁屏控制：去掉 mixWithOthers；原生播放直供 Now Playing 元数据 |
| 1141 | 6.12.9 | 2026-10-29 | patch | 修复 JS→原生消息体为 JSON 字符串时被丢弃 |
| 1140 | 6.12.8 | 2026-10-29 | patch | 修复 jsShim 字符串混入 Swift 代码导致注入必失败 |
| 1139 | 6.12.7 | 2026-10-29 | patch | 加桥注入自检探针 |
| 1138 | 6.12.6 | 2026-10-29 | patch | 原生容器首播先等桥注入，避免解析成 Web 地址 |
| 1137 | 6.12.5 | 2026-10-29 | patch | 桥就绪时把已在 WebAudio 播放的电台迁到原生 AVPlayer |
| 1136 | 6.12.4 | 2026-10-29 | patch | 修复 UIScene 下 appDelegate.window=nil 导致 iOS 原生桥/锁屏控制全部失效 |
| 1135 | 6.12.3 | 2026-10-29 | patch | iOS 桥加落盘取证日志 + 生命周期/音频会话观测；前端打印原生接管日志 |
| 1134 | 6.12.2 | 2026-10-29 | patch | iOS 原生 AVPlayer 播放器桥（治本息屏后台暂停），真机验证中 |
| 1133 | 6.12.1 | 2026-10-27 | patch | 修复浮动播放页 AI 简介被静默丢弃（迷你条同步重写 _sppState.station 致 uuid 校验误判）；getLanguage 归一化遗留语言值；详情抽屉支持左右边缘滑动关闭 |
| 1132 | 6.12.0 | 2026-10-27 | minor | 修复 App Store 5.1.1(v)：购买会员不再强制注册（新增设备级权益 device_entitlements，未登录可直接购买，登录后可绑定到账号跨设备同步）；补充 5.2.3 内容来源与权利保护条款 |
| 1131 | 6.11.25 | 2026-10-26 | patch | feat(抽屉): 简介截断规则改为从第一个句号处截断（只展示第一句），无句号或首句超宽时兜底按宽度硬截（100 字符宽上限不变） |
| 1130 | 6.11.24 | 2026-10-26 | patch | feat(抽屉): 简介展示上限由 40 提升至 100 字符宽（≈50 个汉字），超长时优先从标点符号处截断再补省略号 |
| 1129 | 6.11.23 | 2026-10-26 | patch | feat(界面): 电台详情抽屉新增「简介」段——优先复用 ai_description，缺失时实时调 AI 生成（仅收 AI 源、语言校验、35s 超时），展示上限 40 字符宽（约 20 个汉字） |
| 1128 | 6.11.22 | 2026-10-26 | patch | 我的页：「数据与账号」栏目更名「收藏与下载」，「版本更新」移至「关于与支持」顶部；分类页磁贴网格自适应列数（auto-fill minmax(min(84px,100%),1fr)，修 box-sizing 缺失致 12px 横向溢出、卡片信息行可换行）
| 1125 | 6.11.19 | 2026-10-26 | patch | 品牌横幅修复：applyBrandTod 初始化笔误修正、brandLeft/brandRight 死代码清理、SW 预缓存补 station-drawer.js |
| 1124 | 6.11.18 | 2026-10-26 | patch | P2 电台详情抽屉：卡片延迟圆点/语速胶囊可点开 bottom-sheet，展示精确延迟+档位+上次实测、语速数值/语言/国家/热度；AI 推荐理由段仅当 ai_reason 存在（AI 大白话搜索结果）时出现；列表页 station-meta 由 5 个信号收敛为 3（圆点>国旗>AI荐>已缓存>语言，详情进抽屉）；新增 station-drawer.js 与双语键，入口与「点卡片播放/长按收藏」行为正交 |
| 1123 | 6.11.17 | 2026-10-25 | patch | 「我的」页改版（16 张卡 → 8 项）：账号改为头像头部；「常用」5 行（新闻语种/界面语言/配色方案/文字大小/收听历史，右侧显示当前值）；「更多」按播放设置/数据与账号/关于与支持分 3 组，默认收起；定时关闭移到迷你播放栏（按钮显示倒计时）；新闻类语言更名「新闻语种」 |
| 1122 | 6.11.16 | 2026-10-25 | patch | 主题色换为雕漆红（图片取色）：primary #b0472f / dark #8f3722 / light #d9806d / lightest #f3d8d1 / soft #e69a83 / warm #d9755c，白字对比 4.49→5.54 达标 AA |
| 1121 | 6.11.15 | 2026-10-25 | patch | 新增「我的→文字大小」：五档预设（极小/标准/大/更大/特大）全站缩放，点击即时生效（免费无门控） |
| 1120 | 6.11.14 | 2026-10-24 | patch | 播报类判定改为 tags 打分（播报词>音乐词才过滤）：修复 news+music 型新闻台漏滤、talk+音乐型音乐台误伤；扩充音乐词表 |
| 1119 | 6.11.13 | 2026-10-24 | patch | 分类页内容磁贴（新闻/谈话等播报类）接入新闻类语言过滤；语言磁贴显式浏览不过滤 |
| 1118 | 6.11.12 | 2026-10-24 | patch | 新闻类语言语种标签等宽网格：修正 chip 盒模型，长语种名省略不撑破格子 |
| 1117 | 6.11.11 | 2026-10-24 | patch | 新闻类语言语种标签改为等宽网格布局（我的卡片与首启引导均一致），长语种名自动省略 |
| 1116 | 6.11.10 | 2026-10-24 | patch | 修复新闻类语言选择后首页无变化：推荐页（全球热播/歌单/附近/猜你喜欢）与新闻页按偏好过滤（新增 filterListStrict）；偏好变更后重渲染分类页，非首页时回首页再刷新 |
| 1115 | 6.11.9 | 2026-10-24 | patch | 新闻类语言：语种仅显示原语种名（去掉中文翻译副标）；选中态改实心高亮+✓；新增「已选 N 个语种/未选择=不限」状态行；补 language-prefs 单元测试（30 语种独立乒乓） |
| 1114 | 6.11.8 | 2026-10-24 | patch | 新闻类语言：移除语种中文翻译副标（只显示原语种名称），确认「我的」卡片每语种独立乒乓选择 |
| 1113 | 6.11.7 | 2026-10-24 | patch | 自动播放：自定义模式未选台即关闭弹层时回退默认并提示；新闻类语言：「我的」卡片点选即时乒乓高亮（中文/英语等全部语种）；lpFewRelax 英文文案改 Show all stations |
| 1112 | 6.11.6 | 2026-10-24 | patch | 自动播放：修正自定义开机电台行文案重复（开机电台：xxx + 更换） |
| 1111 | 6.11.5 | 2026-10-24 | patch | 自动播放支持三种模式：默认/上次播放/自定义开机电台（收藏中选）；新增选台弹层与localStorage持久化 |
| 1110 | 6.11.4 | 2026-10-24 | patch | 新增「放宽限制」提示条：语言过滤后不足 3 台（含 0 台）时在主列表上方提示并可一键放宽本次会话；重新选择语言自动恢复过滤 |
| 1109 | 6.11.3 | 2026-10-24 | patch | 新闻类语言卡片 UI 重做：搜索框过滤、双语 chip（原生名+中文副标）、选中态高亮；引导页选中态改用 _pending 保持；偏好变更即时重滤主列表（保留原始镜像，可恢复被滤电台） |
| 1108 | 6.11.2 | 2026-10-24 | patch | 新闻类语言卡片 UI 重做：搜索框过滤、双行显示（原生名+副标）、选中态高亮描边；修复 chip 切换重复写入偏好 |
| 1107 | 6.11.1 | 2026-10-24 | patch | 改名「能听懂的语言」→「新闻类语言」（zh/en 文案、我的页卡片、首启引导）；补齐 60 秒内置电台服务器替换的偏好过滤缺口（station-data.js） |
| 1106 | 6.11.0 | 2026-10-24 | minor | 新增播听语言偏好功能：新建 language-prefs.js 模块（偏好读写、isSpeech/langMatch 判定、首启引导、「我的」页卡片 chips、br:audible-langs-changed 事件）；主列表内置电台/服务器更新/每日新台三处挂接过滤；新增「我的」页音频语言卡；sw.js 缓存清单加入新文件 |
| 1105 | 6.10.6 | 2026-10-24 | patch | 修复收藏页 AI 推荐理由小字块:渲染侧移除+入库剥离+历史数据清洗 |
| 1104 | 6.10.5 | 2026-10-23 | patch | 录音按钮与迷你播放条间距改为 10px |
| 1103 | 6.10.4 | 2026-10-23 | patch | 录音暂停播放兼容原生与网页两条链路 |
| 1102 | 6.10.3 | 2026-10-23 | patch | 语音按钮改实心不透明，光晕收紧 |
| 1101 | 6.10.2 | 2026-10-23 | patch | 语音录音时自动暂停电台播放，减少噪音 |
| 1100 | 6.10.1 | 2026-10-23 | patch | 语音搜索改为按住说话、松开发送 |
| 1099 | 6.10.0 | 2026-10-23 | minor | 安卓/iOS 补齐麦克风权限，App 内语音搜索可用 |
| 1098 | 6.9.23 | 2026-10-23 | patch | 语音按钮高光减弱、隆起收敛 |
| 1097 | 6.9.22 | 2026-10-23 | patch | 语音按钮改为凸起 3D 球冠面（顶面高光+均匀侧壁+光晕） |
| 1096 | 6.9.21 | 2026-10-23 | patch | 语音按钮增加多层光晕 |
| 1095 | 6.9.20 | 2026-10-23 | patch | 语音按钮改为垂直凸出（均匀侧壁，无倾斜） |
| 1094 | 6.9.19 | 2026-10-23 | patch | 3D 实体按钮并修复 styles.css 括号与误删样式 |
| 1093 | 6.9.18 | 2026-10-23 | patch | 修复 6.9.17 误删 explore 暗色样式导致的 CSS 结构损坏 |
| 1092 | 6.9.17 | 2026-10-23 | patch | 语音按钮改为 3D 实体按钮（非球体） |
| 1091 | 6.9.16 | 2026-10-23 | patch | 语音按钮改为 3D 球体并放大 |
| 1090 | 6.9.15 | 2026-10-23 | patch | 简单搜索按钮与重置按钮同色 |
| 1089 | 6.9.14 | 2026-10-23 | patch | 语音按钮避让底部播放条 |
| 1088 | 6.9.13 | 2026-10-23 | patch | 语音搜索按钮改为底部浮动大圆钮 |
| 1087 | 6.9.12 | 2026-10-23 | patch | 语音搜索 P2：前端录音上传（纯 Web，权限待 P3） |
| 1086 | 6.9.11 | 2026-10-23 | patch | AI 搜索增加意图回显与改词重搜 |
| 1085 | 6.9.10 | 2026-10-23 | patch | chore(backup): 异地备份体系上线——服务器每日 pg_dump 全库 + Mac 外接盘每日 03:00 拉取（db/www/代码），服务器同盘仅留 2 天兜底 |
| 1084 | 6.9.9 | 2026-10-23 | patch | chore(data): 统一 stations 国家名（2867 行按 countrycode 多数派归一，28 组写法合并）；同步脚本加 normalize_country 防复发 |
| 1083 | 6.9.8 | 2026-10-23 | patch | 搜索页按钮文案：简单搜索 |
| 1082 | 6.9.7 | 2026-10-23 | patch | 搜索页拆分简单搜索与 AI 大按钮；简单搜索 12 条/页、100 条上限 |
| 1081 | 6.9.6 | 2026-10-23 | patch | chore: 原生后台上报 source 统一为 Android（与 JS 端一致） |
| 1080 | 6.9.5 | 2026-10-23 | patch | 大白话搜索切新内核：探索页 _exploreAISearch 改走 /ai/semantic-search（向量召回+LLM精排），彻底移除老 /ai/search 端点（服务端删除，404）；清理 i18n 死键 aiSearchNoCredits/aiSearchin、顶栏 AI 搜索残留注释；保留 aiSearching 加载文案 |
| 1079 | 6.9.4 | 2026-10-23 | patch | fix(android): 原生后台上报补 client_version（此前安卓用户后台永远看不到版本） |
| 1078 | 6.9.3 | 2026-10-23 | patch | 清理顶栏搜索死代码:删除station-search.js模块及其script引用/sw.js预缓存项/updateAISearchButtonState初始化/topSearchInput本地化;清理station-media.js死分支与currentSearchQuery/searchOffset/_isAISearchMode死变量、station-data.js:688赋值点、station-renderer.js死过滤分支、station-share.js桥接getter(避免删声明后ReferenceError) |
| 1077 | 6.9.2 | 2026-10-23 | patch | fix(history): 修复服务端容错解析漏掉 client_version，导致登录用户收听记录永远不带客户端版本 |
| 1076 | 6.9.1 | 2026-10-23 | patch | 大白话搜索推荐理由升级:服务端/ai/search与/ai/semantic-search的LLM理由从10~12字放宽为14~28字一句话解释(说清电台为何契合用户预期,结合内容/语言/地区/氛围),max_tokens上调;前端探索页AI结果卡片渲染ai_reason理由行(💡,仅AI搜索数据带该字段),新增.station-ai-reason样式;沙箱后端(ai_service/semantic_search)已同步 |
| 1075 | 6.9.0 | 2026-10-23 | minor | IA合并：删除老搜索页（pageSearch），发现频道跳转改去探索页并预填关键词自动触发大白话搜索；修复VIP用户点击搜索按钮误弹购买引导的bug（/ai/search请求未携带Authorization token）；新增api-manager.js authApiFetch统一带登录态的AI接口请求封装 |
| 1074 | 6.8.13 | 2026-10-23 | patch | 探索页搜索按钮接入大白话搜索:_doExploreSearch 有关键词且AI开启时优先走/ai/search语义搜索(limit=24),关闭/402引导/失败/空结果降级原/explore关键词+筛选搜索;携探索页AI搜索+搜索页按钮接入 |
| 1073 | 6.8.12 | 2026-10-22 | patch | chore(ai): 清理 NVIDIA EOL 旧配置（健康检查 Provider、场景模型文档、调试脚本） |
| 1072 | 6.8.11 | 2026-10-22 | patch | 搜索页按钮接入大白话搜索:点「全库搜索」/空结果「搜索」按钮优先走 AI 语义搜索(/ai/search,limit=24,AI命中排前/本地模糊贴后),关闭/402引导/失败/空结果降级服务器关键词搜索 |
| 1071 | 6.8.10 | 2026-10-22 | minor | 语义搜索内核上线（pgvector 召回 + LLM 精排）；同时接入硅基流动 SiliconFlow 作为调度链第三层兜底（agnes→glm→siliconflow），并按需移除 DeepSeek Provider——搜索链路 LLM 改走 Qwen2.5-14B |
| 1070 | 6.8.9 | 2026-10-22 | patch | 存量电台去重清理:按 url_resolved 清除 136 组同流重复记录(每组保留点击量最高/最完整一条,其余置 is_active=FALSE);新增 server/dedupe_stations_by_url.py 清理脚本 |
| 1069 | 6.8.8 | 2026-10-22 | patch | 修复同流双卡片高亮：卡片播放态只按归一化流地址(url_resolved)精确匹配,移除原始url的跨记录误匹配比对；入库新增 url_resolved 去重,堵住 WHYU 89.1 这类同名不同UUID同流地址双记录的重复导入 |
| 1068 | 6.8.7 | 2026-10-22 | patch | feat(ai): 调度链重新加入免费 GLM-4-Flash 兜底(Agnes→Gemini→GLM→DeepSeek) |
| 1067 | 6.8.6 | 2026-10-22 | patch | 修复响度众包遥测上报 URL 双前缀 404（/api/v1 + /api/v2 叠加），改用 entitlement._v2Base 同规则拼 v2 端点；沙箱 br-api-dev 同步生产代码补 v2 路由 |
| 1066 | 6.8.5 | 2026-10-22 | patch | feat(ai): 电台简介闲时预热（每日03:30增量预热常听电台）+ 缓存TTL放宽至30天 + 修复分隔符残留泄漏 |
| 1065 | 6.8.4 | 2026-10-22 | patch | App预览封面英文版标题重叠Bug修复，品牌名统一 GlobalBreezeRadio、口号 Healthy Streams, Happier Ears；登录页英文副标题逗号改半角 |
| 1064 | 6.8.3 | 2026-10-22 | patch | feat(ai): 增加 deepseek provider 与自定义 provider 顺序支持 |
| 1063 | 6.8.2 | 2026-10-22 | patch | 导航结构优化：「历史」从顶部伪tab转正为底部一级tab(顶替下载)，下载管理入口移入「我的」页；顶部分类栏收窄为推荐/收藏/分类并补选中态下划线指示条(暗色模式孤儿规则一并对齐) |
| 1062 | 6.8.1 | 2026-10-22 | patch | 修复 iOS 冷启动自动播放时底部迷你播放条未同步更新 |
| 1061 | 6.8.0 | 2026-10-21 | minor | 收听过程响度遥测与众包自动校准飞轮 |
| 1060 | 6.7.26 | 2026-10-21 | patch | 音量稳定补齐：增益上限 4x→8x（+18dB）—— 全库 2790 个在播台的 gain_db 落在 12~18dB 被旧上限截断，导致这些台仍偏小；同时清洗响度数据（< -40dB 的死流/静音测量清空 gain_db，其余截到 +18dB） |
| 1059 | 6.7.25 | 2026-10-21 | patch | 断流自动续播：去掉看门狗「8次无进展就停止重连」的放弃逻辑，改为指数退避(5→30s)无限重试；离线时不空转，联网/回前台立即续播；HLS 多次恢复失败后整条 loadSource 重载 |
| 1058 | 6.7.24 | 2026-10-21 | patch | 音量稳定修复：①压缩器从 -50dB/20:1 砖墙改为 -3dB/12:1 安全限幅（这是'声音忽大忽小'的主因）②默认改为固定增益（按服务端 gain_db 一次定好），关闭实时 RMS 闭环（每100ms 拉增益会'呼吸'）③onplaying 不再把已算好的增益重置为 1.0（切台竞态导致有的台响有的台轻）④开关打开/刚开通 VIP 时立即生效（原先要等切台） |
| 1057 | 6.7.23 | 2026-10-21 | patch | 界面语言切换即时生效修复：「我的」页卡片文案(账号/音量稳定/同步等,innerHTML烘培的动态内容)此前要重新进页才更新,现在切语言立即重渲染 |
| 1056 | 6.7.22 | 2026-10-21 | patch | 订阅按钮试用枚举大小写修正(FreeTrial驼峰),试用价格说明可正确显示 |
| 1055 | 6.7.21 | 2026-10-21 | patch | iOS订阅按钮价格显示¥0修复:价格只从非免费阶段取;弹窗商品结构诊断上报 |
| 1054 | 6.7.20 | 2026-10-21 | patch | 收听记录新增客户端版本号 client_version（前端上报「版本名/versionCode」，user_history 与 listening_anon_log 落库，匿名记录并入账号时同步携带；老客户端不传为空，完全兼容） |
| 1053 | 6.7.19 | 2026-10-21 | patch | 长按收藏加触感反馈：接入 @capacitor/haptics（iOS 走原生 UIImpactFeedbackGenerator，安卓/浏览器回退 vibrate），长按识别即中震、收藏页长按删除中震、正在播放禁止删除轻震 |
| 1052 | 6.7.18 | 2026-10-21 | patch | 我的页·账号信息栏目标题补emoji图标(与其他卡片一致) |
| 1051 | 6.7.17 | 2026-10-21 | patch | 恢复 iOS 长按电台卡片切换收藏：①禁止 iOS 台标图片菜单/文字选择抢手势（touch-callout/user-select/pointer-events）②触摸抖动容差 10px（旧实现一有 touchmove 就取消，真机 500ms 走不完）③拦 contextmenu、touchcancel 复位 |
| 1050 | 6.7.16 | 2026-10-20 | patch | busy卡死保护上限(自动续购一次后如实提示)+apple ID已有订阅引导恢复已购 |
| 1049 | 6.7.15 | 2026-10-20 | patch | toast层级盖过购买弹窗;服务端拒绝原因直达用户;被拒交易不再无限重试;busy保护改为等待续购 |
| 1048 | 6.7.14 | 2026-10-20 | patch | 恢复已购全程状态反馈(恢复中/成功页/无可恢复/错误) |
| 1047 | 6.7.13 | 2026-10-20 | patch | iOS购买链路健壮化: purchasing 卡住14秒自动释放+越界提示 |
| 1046 | 6.7.12 | 2026-10-20 | patch | 修复购买入口: order 需传 Offer(非 Product), 否则报 discount 缺失 |
| 1045 | 6.7.11 | 2026-10-20 | patch | iOS 订阅: 价格按钮识别7天免费试用阶段并正确展示; 披露文案补试用说明(3.1.2) |
| 1044 | 6.7.10 | 2026-10-19 | patch | iOS 订阅合规：3.1.2 披露/管理订阅入口/pending 与取消处理/服务端对账兜底；产品 ID 更正为 BreezeRadio_VIP_Yearly |
| 1043 | 6.7.9 | 2026-10-19 | patch | Play 版 VIP 弹窗不再落到 Apple IAP 出口（改为提示不支持应用内购买） |
| 1042 | 6.7.8 | 2026-10-19 | patch | Play 合规构建：新增 build_play_aab.py（去 REQUEST_INSTALL_PACKAGES、隐藏微信充值/自更新入口），gating 由 BR_PLAY_BUILD 开关控制 |
| 1041 | 6.7.7 | 2026-10-19 | patch | TODO: 填写改动摘要 |
| 1040 | 6.7.6 | 2026-10-19 | patch | 收听历史来源统一为 iOS/Android/Web 三分（管理后台显示 iOS/安卓/网页） |
| 1039 | 6.7.5 | 2026-10-19 | patch | 修复 iOS 订阅产品 ID 与 App Store Connect 不一致（代码 BreezeRadio_Yearly → ASC 实际 BreezeRadio_VIP_Yearly），否则 StoreKit 拉不到订阅商品 |
| 1038 | 6.7.4 | 2026-10-18 | patch | 登录页英文邮箱占位符过长被输入框裁切，缩短为 Sync favorites & personalized picks |
| 1037 | 6.7.3 | 2026-10-18 | patch | 微信付款凭证页新增必填联系邮箱（带格式校验并记住上次填写），提交成功后自动发送开通确认邮件（自动开通/转人工两种文案）；凭证表新增 contact_email 列 |
| 1036 | 6.7.2 | 2026-10-18 | patch | 网页版「我的 → 版本更新」新增安卓 APK 下载入口（新用户直接下载安装包，iOS 浏览器不显示，原生 App 内仍走检查更新）；帮助第 33 问同步补充 |
| 1035 | 6.7.1 | 2026-10-18 | patch | 修复我的页「法律条款」栏目英文翻译缺失（用户协议/隐私政策两行硬编码中文改为 i18n 键 mineEula/mineEulaDesc/minePrivacy/minePrivacyDesc，中英双语补齐） |
| 1034 | 6.7.0 | 2026-10-18 | minor | iOS 锁屏/耳机支持上一台/下一台（原生注册远程命令并转发 JS，含同方向去重）；帮助内容对齐现状（分组 ＋/－/⋯、关于页检查更新、推荐栏目 CN/HK/MO 口径）；用户协议/隐私政策更新（品牌名 GlobalBreezeRadio、注销账号自助入口） |
| 1033 | 6.6.29 | 2026-10-18 | patch | 安卓不再向 WebView mediaSession 写元数据：避免与原生 MediaSession 形成双会话，ColorOS 锁屏/通知媒体分页出现同图标多份 |
| 1032 | 6.6.28 | 2026-10-18 | patch | SVG 台标（如 NPO Radio 1）：页面/迷你栏改走 /proxy/audio 栅格化通道（返回PNG），修复页面兜底图而通知栏正常的通道不一致 |
| 1031 | 6.6.27 | 2026-10-18 | patch | 修复点台不出声/声音留在旧台：6.6.15 图标重构误删安卓 ExoPlayer 分支的 RadioPlayer.play() 与 pushPlaylistToNative() 调用，已恢复 |
| 1030 | 6.6.26 | 2026-10-18 | patch | 「版本更新」恢复为独立栏目（关于卡片上方），检查更新/App Store 入口从关于卡片移出；关于卡仅保留版本号与联系方式 |
| 1029 | 6.6.25 | 2026-10-18 | patch | 大窗封面内容占比 90%→95%（用户观感微调，等比不变形） |
| 1028 | 6.6.24 | 2026-10-18 | patch | 大窗封面口径改为等比拉伸到画布90%（允许放大，宽高比不变不拉伸变形）：小源图标此前只占画布20%导致大窗显示成小窗大小 |
| 1027 | 6.6.23 | 2026-10-18 | patch | 通知栏大窗封面口径 256→384（部分机型按位图固有尺寸渲染，256 显得和小窗一样大；384=576KB 仍在 Binder 安全线内） |
| 1026 | 6.6.22 | 2026-10-18 | patch | 修复通知栏图标全部退回兜底APP图标：媒体封面上限512→256（512×512 ARGB恰好1MB撞Binder事务上限导致parcel失败），fitSquareCenter画布=内容方边并统一90%留边 |
| 1025 | 6.6.21 | 2026-10-18 | patch | 通知栏大窗图标内容缩至90%留边（SystemUI整张渲染贴边太满），JS canvas与原生fitSquareCenter同步 |
| 1024 | 6.6.20 | 2026-10-18 | patch | iOS 原生接管锁屏/耳机远程命令：AppDelegate 启动时调用 NowPlayingManager.activate()（此前从未被调用=死代码）——原生命令转发 JS + 系统「正在播放」信息；并把 nowPlayingInfo 改为合并写入、取不到电台信息时不再清零，避免与 WebKit mediaSession 双写互相抹掉卡片 |
| 1023 | 6.6.19 | 2026-10-18 | patch | 通知栏图标：favicon 为空的台按 homepage/流域名猜测 /favicon.ico 兜底（全库 38% 台无 favicon，此前通知栏永远只剩默认图） |
| 1022 | 6.6.18 | 2026-10-18 | patch | fix(iOS): 锁屏/控制中心封面根因修复——封面改走服务端 /proxy/icon 通道（原用原始 favicon，NBC 的 iscale.iheart.com 手机端不可达故无图）；另查明 iOS 锁屏卡片由 WebKit 内建 MediaSession 渲染，原生 NowPlayingManager 全仓库无人调用（死代码），此前几版改它无效 |
| 1021 | 6.6.17 | 2026-10-18 | patch | 通知栏封面链路全链 512px：JS canvas 图标产物 128→512（小图不放大防糊），原生接收端不再强制压回 128 |
| 1020 | 6.6.16 | 2026-10-18 | patch | 临时诊断版：iOS 锁屏封面链路留痕（localStorage br_diag_push/np/msg），用于定位 NBC 无封面；诊断留痕已于 6.6.18/1022 删除 |
| 1019 | 6.6.15 | 2026-10-18 | patch | fix(iOS): 锁屏/控制中心封面改为复用安卓同源 canvas dataURL 通道（playStation 经 nowPlayingBridge 下发给原生解码；同台刷新不再抹掉封面）——此前 iOS 自己直连原始 favicon，客户端不可达的台（如 NBC News Radio）一直无封面；⚠️ 实际未生效（改的是未被调用的原生代码），真正修复见 1022 |
| 1018 | 6.6.14 | 2026-10-18 | patch | 安卓通知大窗/媒体卡封面 128px→512px 高清正方形，修复 SystemUI 放大导致的拉伸失控 |
| 1017 | 6.6.13 | 2026-10-18 | patch | fix(iOS): 锁屏/通知栏封面改走服务端 /proxy/icon 栅格化——此前直连原始 favicon，客户端不可达/无扩展名/.ico/.svg 的台拿不到图标（如 NBC News Radio）；⚠️ 实际未生效（改的是未被调用的原生代码），真正修复见 1022 |
| 1016 | 6.6.12 | 2026-10-18 | patch | fix(通知栏): 台标等比补方——JS canvas 不再把非正方形台标硬拉成正方形；原生大图标/锁屏封面统一 fitSquareCenter，修复小窗正常、展开大窗拉伸/看不完整 |
| 1015 | 6.6.11 | 2026-10-18 | patch | fix(安卓): 通知栏图标兜底根因修复——setStationIconBitmap 缩放到 128x128 时若与原图同实例则误 recycle，导致 Can't parcel a recycled bitmap、图标永远落兜底 |
| 1014 | 6.6.10 | 2026-10-18 | patch | 换台遍历位置记忆：换台失败回滚置-1后从上次尝试位置继续环绕，不再从头重扫；未播放过的台可被轮到 |
| 1013 | 6.6.9 | 2026-10-18 | patch | fix(安卓): 修复通知栏图标永远兜底——setStationIconBitmap 误回收同实例 Bitmap（Can't parcel a recycled bitmap） |
| 1012 | 6.6.8 | 2026-10-18 | patch | 沙箱 6.6.8：重建 APK（含通知栏图标 /proxy/icon 原生修复）+ 同步当前前端热更 |
| 1011 | 6.6.7 | 2026-10-18 | patch | VIP 用户配色方案默认值改为秋香（仅未显式选择过时生效；过期自动回落品牌红，显式选择不被覆盖） |
| 1010 | 6.6.6 | 2026-10-18 | patch | iOS 原生接管锁屏/耳机上一台/下一台；JS 双通道换台去重兜底；⚠️ 实际未生效（NowPlayingManager 的 activate() 从未被调用），真正接上见 1024 |
| 1009 | 6.6.5 | 2026-10-18 | patch | 修边缘滑动关帮助层无反应：closeTopmostOverlay 不再盲调 closeAboutPanel（空操作吞掉关闭），改为直接关闭命中的弹窗元素；settings.js about 弹窗加 isConnected 自愈 |
| 1008 | 6.6.4 | 2026-10-18 | patch | 我的页使用帮助全面更新：分组 ＋/－/⋯ 菜单口径、推荐栏目中文地区口径说明、关于/同步/更新入口路径与现状对齐（zh/en 同步） |
| 1007 | 6.6.3 | 2026-10-18 | feat | 音量稳定标题+VIP🔒、去举报卡当前播放名、浮动播放页去举报入口；品牌名统一寰宇听风/GlobalBreezeRadio（用户协议/隐私政策/手册/商店文案） |
| 1006 | 6.6.2 | 2026-10-18 | patch | 修复通知栏图标降级：原生代码改用 /proxy/icon 专用端点 |
| 1005 | 6.6.1 | 2026-10-18 | feat | 关于卡检查更新丰富反馈（最新版/新 APK/新热更三态提示+即时下载）；法律条款/关于并入手风琴折叠；修安卓原生误隐检查更新 |
| 1004 | 6.6.0 | 2026-10-18 | minor | 我的页手风琴+隐私政策可单独打开+iOS App Store 更新入口 |
| 1003 | 6.5.3 | 2026-10-18 | feat | 举报闭环：联系邮箱必填、英文标题 Report Violation；admin 举报页六态流转+彩色徽标+状态筛选+反馈自动发邮件；DB 加 contact_email 列（服务端 br-api 强制校验本次暂缓部署） |
| 1002 | 6.5.2 | 2026-10-18 | patch | 我的页卡片顺序重构 + 举报UUID修复 + admin UUID JOIN修复 |
| 1001 | 6.5.1 | 2026-10-18 | patch | 短链前缀按Host区分沙箱/生产，修复分享链接死链 |
| 1000 | 6.5.0 | 2026-10-18 | minor | App Store 审核修补：自助注销账号(/me/delete-account)、电台举报渠道(/stations/report)、儿童分类成人词硬过滤、iOS 隐私清单、应用内用户协议 |
| 999 | 6.4.11 | 2026-10-18 | patch | 场景歌单也过中文台地区闸门（大陆+港澳，海外中文台不上榜） |
| 998 | 6.4.10 | 2026-10-18 | patch | 音量稳定英文统一为 Stable Volume（我的页/引导页/VIP 文案） |
| 997 | 6.4.9 | 2026-10-18 | patch | 附近电台占位文案改用 loadingFilter（避免 loading 自带省略号叠成 6 个点） |
| 996 | 6.4.8 | 2026-10-18 | patch | 本地兜底的附近电台补足 12 条（线上失败时才用） |
| 995 | 6.4.7 | 2026-10-18 | patch | 附近电台：不再用本地兜底铺首屏（先出占位，数据到货就地补齐）+ localStorage 冷启动缓存 |
| 994 | 6.4.6 | 2026-10-18 | patch | 推荐页场景歌单一栏总数上限 12（不再出现「显示更多」） |
| 993 | 6.4.5 | 2026-10-18 | patch | 探索/搜索页移除「使用说明」引导块（含样式与文案） |
| 992 | 6.4.4 | 2026-10-18 | patch | 分组选择面板勾选圈垂直居中（卡片两行标题时不偏移） |
| 991 | 6.4.3 | 2026-10-18 | patch | 分组选择面板改为单列一行列表（与收藏页卡片一致） |
| 990 | 6.4.2 | 2026-10-18 | patch | 分组头部改紧凑布局（＋/－/⋯），修复小屏组名被挤成两字 |
| 989 | 6.4.1 | 2026-10-18 | patch | 分组支持批量添加/移出电台（＋/－ 多选面板） |
| 988 | 6.4.0 | 2026-10-17 | minor | 收藏分组跨设备同步（多设备 token + 分组云同步 + 分组拖拽排序）；推荐页场景歌单/附近电台/新增电台改为列表网格（首屏 12 + 显示更多），删除 PeekCarousel 跑马灯 |
| 987 | 6.3.5 | 2026-10-17 | patch | 推荐页中文台按地区过滤（仅保留大陆/港澳）；修复页面顶部 76px 空白（headerPlaceholder 占位过高） |
| 986 | 6.3.4 | 2026-10-17 | patch | 标题层级统一(下载页 16px)；修复 SW 缓存导致部署不生效 |
| 984 | 6.3.2 | 2026-10-17 | patch | 补全主题色 VIP 🔒 锁标兜底路径（6.3.1 未生效）：上版 _onDomReady 误用 readyState==='loading' 判定，而 defer 脚本执行时解析已完成、readyState 已是 'interactive'（DOMContentLoaded 尚未触发），被误判为已就绪而提前执行，此刻 entitlement.js 还没跑，兜底形同虚设；改为仅 'complete' 时立即执行、否则挂 DOMContentLoaded。并补兜底广播：api.refresh() settle 后无条件调用 _notifyChanged()，覆盖「无缓存 + /me/entitlement 不可用」时 _apply() 不执行、无人通知的场景。A/B 实测（API 不可达、无缓存、loaded=false）：修复版 8 个锁标、基线版 0 个 |
| 983 | 6.3.1 | 2026-10-17 | patch | 修复「我的」页主题色 VIP 🔒 锁标不出现/迟到：station-categories-3.js（defer）先于 entitlement.js 执行，初始化时 window.Entitlement 未定义、_canUseTheme() 兜底判付费色为可用，锁标全部缺失；唯一补救的 br:entitlement-changed 事件又只在 vip 翻转时派发，/me/entitlement 请求失败时 _apply() 不执行则永不触发。改为 DOMContentLoaded 兜底刷新锁标（defer 按序执行完才触发，Entitlement 必然就绪，不依赖事件与加载顺序）；entitlement.js 通知改用 vip|enforced|loggedIn 组合键（门控强度变化也能触发）并移到全部 state 赋值之后（原在 state.enforced 赋值前调用，处理器读到过期门控值） |
| 982 | 6.3.0 | 2026-10-17 | minor | 主题颜色改为 VIP 门控：品牌红免费、其余古典/蓝系 9 色为会员专属（设置页加 VIP 🔒 锁标、点击弹升级引导、会员状态变化实时刷新，www/station-categories-3.js + styles.css + entitlement.js + i18n-manager.js）；非会员「加载更多」按钮直接显示 VIP 🔒 锁定态（category-tiles.js、station-categories-1/2/3.js）；VIP 价值页新增「登录 / 注册」出口并按登录态切换文案（entitlement.js）；后端新增 /proxy/icon 图标按需代理端点，含 SSRF 校验、未命中抓取转 PNG 落盘复用与防缓存击穿（server/api_server.py）；前端图标加载改走该代理（station-renderer.js：未命中本地缓存统一经 /proxy/icon 抓取+落盘，级联移除源站直连与 http 回退，proxy 态挂起阈值放宽至 15s）；帮助文案同步主题色会员说明 |
| 981 | 6.2.18 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 979 | 6.2.17 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 978 | 6.2.16 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 977 | 6.2.15 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 976 | 6.2.14 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 975 | 6.2.13 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 974 | 6.2.12 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 973 | 6.2.11 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 972 | 6.2.10 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 971 | 6.2.9 | 2026-10-17 | patch | 我的页新增隐私栏目（位于「关于」之上），点击打开隐私政策 breezeradio.com.cn/privacy/；新增 window.openPrivacyPolicy 按平台分支打开外链（www/index.html、i18n-manager.js、settings.js） |
| 969 | 6.2.7 | 2026-10-16 | patch | VIP 引导弹窗改造：价值页→登录前置→微信付费→开通祝贺（www/entitlement.js、vip-wechat.js、iap-apple.js、i18n-manager.js） |
| 968 | 6.2.6 | 2026-10-16 | patch | TODO: 填写改动摘要 |
| 944 | 5.46.28 | 2026-10-08 | patch | 设置面板开关与昵称输入无障碍修复（aria-label、autocomplete、焦点环） |
| 943 | 5.46.27 | 2026-10-08 | patch | 播放环覆盖层 z-index 由 2147483646 降为 90（高于卡片、低于所有浮层），修复环显示到浮动播放页 |
| 942 | 5.46.26 | 2026-10-08 | patch | 播放环加常驻 rAF 逐帧跟随，修复页面回弹期间环与卡片错位 |
| 941 | 5.46.25 | 2026-10-08 | patch | 播放环覆盖层改绝对定位文档坐标随内容原生滚动消除漂移，并停用卡片自带旧 card-ring 消除双环 |
| 940 | 5.46.24 | 2026-10-08 | patch | 播放环覆盖层收敛到当前活动页并监听切页重渲染，修复环跨页残留 |
| 939 | 5.46.23 | 2026-10-08 | patch | 播放环改用 body 级 fixed 覆盖层，彻底规避 WebView 相邻 button 批处理导致的右边框缺失 |
| 938 | 5.46.22 | 2026-10-08 | patch | 分类页/推荐页播放环改用 card-ring 子元素绘制，配合 will-change 独立合成层，修复 Android WebView 相邻按钮共享边优化导致的播放卡右边框缺失 |
| 937 | 5.46.21 | 2026-10-08 | patch | TODO: 填写改动摘要 |
| 936 | 5.46.20 | 2026-10-07 | patch | 分类页网格电台卡主题色环(右边框)被相邻播放卡遮挡：.recommend-card 补 box-sizing:border-box，边框收进单元格，四边环完整 |
| 935 | 5.46.19 | 2026-10-07 | patch | 分类页网格卡播放主题色环改用元素自身 border 绘制(.recommend-card 是 button，::after 伪元素易受按钮内部盒裁剪/相邻卡片遮挡导致右侧环缺失)，作用域 .category-content .recommend-grid，加 z-index 防御 |
| 934 | 5.46.18 | 2026-10-07 | patch | 分类页网格卡片缩小(minmax 85->76px, 图标 40->36px, padding 收紧) + 间距 gap 10->14px，作用域仅 .category-content .recommend-grid |
| 933 | 5.46.17 | 2026-10-07 | patch | Tier2-① 流事件驱动即时重连：为 audioPlayer 绑定 error/ended/waiting/playing 响应式监听器，audio 出错/直播断连(ended)即调用 _reconnectStream 立即重连(优先 BR_FAILOVER.trySwitch 旋转出口，无出口则复位容灾集重解析主出口)，把掉线恢复延迟从看门狗的 15-30s 降到近秒级；含 2.5s 防抖与切换锁/暂停护栏。 |
| 932 | 5.46.16 | 2026-10-07 | patch | P4 精确收尾：stations 镜像改为只读（getter-only），BRState.setStations 直接写全局词法 stations（station-media.js 顶层 let），灭 window.stations= 直写，三共享态（stations/favorites/_currentDisplayList）统一为只读镜像。新增 tests/brstate.test.js（9 项 vitest，锁死引用不断裂不变量，对应记忆 37265186/49952152/74676084）。 |
| 931 | 5.46.15 | 2026-10-07 | patch | 修复分类页网格卡播放主题色环右侧被遮挡：inset 阴影改 ::after 覆盖层 + 按钮卡加 appearance:none |
| 930 | 5.46.14 | 2026-10-07 | patch | 清理 _playlistLockedByClick 死标志（10 处 =true 写 + 1 处 =false 初始化，跨 6 文件全删；关联注释改写为'不卡旧栏目'设计意图）。该标志全仓零读取，纯去代码异味，无行为变化。 |
| 929 | 5.46.13 | 2026-10-07 | patch | P4 去 shim：favorites / _currentDisplayList 的 window 镜像改为只读 getter（剥除已死 setter，_currentDisplayList 的 pushDisplayListToNative 副作用已于 P3 迁至订阅）；stations 保留 setter（setStations 依赖其重赋值词法变量）。window.favorites=/window._currentDisplayList= 直写归零。 |
| 928 | 5.46.12 | 2026-10-07 | patch | P3 去隐式副作用：setDisplayList 内的 pushDisplayListToNative 硬编码副作用改为订阅 displaylist 事件（window.BRState.subscribe('displaylist', pushDisplayListToNative)），写操作与副作用解耦。 |
| 927 | 5.46.11 | 2026-10-07 | patch | P2 灭引用断裂：setFavorites/setDisplayList 改为原地调和（保留数组引用、就地改内容，v===cur 防自引用）；user-auth.js 两处裸 favorites.length=0+push.apply 手动变异收口到 BRState.setFavorites。灭记忆 37265186/49952152/74676084 类引用孤儿。 |
| 926 | 5.46.10 | 2026-10-07 | patch | 统一分类卡与推荐卡尺寸；移除 content_type 死面板(服务端) |
| 925 | 5.46.9 | 2026-10-07 | patch | 共享状态逻辑收权：BRState 升格为 stations/favorites/_currentDisplayList 唯一写入口+通知中枢（subscribe/_emit）；station-data.js 补 stations setter；12+2+9 处裸重赋值收口到 BRState.setX。零行为变化，为 P2 原地调和灭引用断裂打底。 |
| 924 | 5.46.8 | 2026-10-07 | patch | 架构深化 B/C：station-manager.js(8891行) 拆为 8 个 module（station-media/player-page/data/share/categories*），15 个 PlayerCore 透传薄层集中到 station-media.js |
| 923 | 5.46.7 | 2026-10-07 | patch | 前端架构深化 D/A/E-core：抽 isFavorite/resolveStreamUrl 灭~90处复制；显式 store(BRState) 取代 window.__BR eval 桥；_currentDisplayList 副作用经 pushDisplayListToNative 显式化 |
| 922 | 5.46.6 | 2026-10-07 | patch | 修复本地/全球热播排序：本地热播统一为本国口径（不再退化为他国语言台）；热播覆盖层异步刷新死分支改为检测打开的覆盖层实时重渲染 |
| 921 | 5.46.5 | 2026-10-07 | patch | 「我的-使用帮助」重写为 8 章 33 条，覆盖收藏分组/耳机换台/定时关闭/播放态标识/收听历史等升级，并补充 Google Play 下载方式 |
| 920 | 5.46.4 | 2026-10-07 | patch | fix(theme): 分类/推荐等卡片播放中主题色环被 connecting 呼吸动画覆盖导致不完整，将连接中/暂停态阴影限制在非播放态，确保 playing 始终显示完整实心环 |
| 919 | 5.46.3 | 2026-10-07 | patch | fix(theme): 分类/发现页卡片对齐推荐页基线（国旗 emoji 取代国家代码、延迟圆点改用 delay-* + ●、统一 station_name 兜底） |
| 918 | 5.46.2 | 2026-10-07 | patch | fix(theme): 收藏页全部电台播放中主题色环被 #favGrid 基础 box-shadow 优先级覆盖，提升环规则特异度修复 |
| 917 | 5.46.1 | 2026-10-06 | patch | fix(theme): 修复收藏页正在播放的电台无主题色内环——_buildStationCard 的播放态判定改用权威 playingStationRef()(原仅比对 window.stations[currentStationIndex]，导致从分类/API 收藏、经 playStationByUrl 播放的台在收藏页整页重绘后丢失 .playing)；同步惠及所有 .station-card 页面 |
| 916 | 5.46.0 | 2026-10-06 | minor | feat(theme): 分类/探索网格卡与搜索结果卡的播放中状态复用与推荐卡一致的主题色内环（box-shadow inset 0 0 0 2px var(--primary)），使各页面正在播放的电台卡片均以主题色清晰标识 |
| 915 | 5.45.2 | 2026-10-06 | patch | 修正累计收听时长排序：我的页收听历史Top10/我的收听Top5改按全时段累计时长降序（后端 top-stations 新增 mode=total），管理后台用户表累计时长列改按原始秒数排序且计数列首次点击默认降序 |
| 914 | 5.45.1 | 2026-10-06 | patch | 收藏页「全部电台」分组更名为「全部收藏」（英文 All Favorites），同步更新相关提示文案 |
| 913 | 5.45.0 | 2026-10-06 | minor | 收藏页分组按组切换：点分组内电台→耳机/通知栏换台范围变为该分组 |
| 912 | 5.44.13 | 2026-10-06 | patch | 修复推荐页各栏目里未点播过的电台耳机/蓝牙换台切过去没声音：URL 路由前缀只剥一层，getAudioUrl 的 exoplayer://tencent://https://… 被 playDirectUrl 原样存成 station.url，下次再拼前缀 → exoplayer://tencent://tencent://…，原生 AudioInterface.buildUrl 的 tencent:// 分支把 'tencent://https://…' 当真实地址拼代理 → 必然失败 → 静默无声（本地热播的台都在 window.stations 里故正常）。修复：统一剥净 exoplayer:// + direct:// / tencent:// —— player-core 的 _playDisplayEntryByUrl/_resolveStationUrlById/新增 _normalizeRoutePrefix（播放列表归一化），station-manager 的 playStationByUrl/playDirectUrl/getAudioUrl 入口治理（含已持久化脏 url 兜底） |
| 911 | 5.44.12 | 2026-10-06 | patch | 修复推荐页所有栏目耳机/蓝牙换台失效：displayStations 三处守卫误用 currentLanguage（恒为语言名）导致判定失效，推荐页点栏目电台后被全量列表覆盖换台范围；改为 _currentPage 判定，并将 _currentPage 初值置空以免冷启动首个 displayStations 被误跳过 |
| 910 | 5.44.11 | 2026-10-06 | patch | 修复未播放收藏经耳机/蓝牙换台切不到：_isActualFavorite 增加 url/uuid/name 语义兜底（云同步换对象致引用失配）；pushPlaylistToNative 不再强制「必须是收藏」才补解析；favorites-synced 后按最新 favorites 重建 _currentDisplayList |
| 909 | 5.44.10 | 2026-10-06 | patch | debug: 增强 [pl-debug] 诊断——逐条打印服务器解析的请求URL/HTTP状态/是否拿到url，以及 pending 命中数与 uuid |
| 908 | 5.44.9 | 2026-10-06 | patch | fix: 播放列表/点击/批量补解析均改走服务器数据库端点 /api/v1/stations/{uuid}，不再连 radio-browser |
| 907 | 5.44.8 | 2026-10-06 | patch | fix: pushPlaylistToNative 推前对 url-less 收藏异步补解析再 setPlaylist (方向B) + buildFavoritesDisplayList 纳入空壳 |
| 906 | 5.44.7 | 2026-10-06 | patch | debug: instrument pushPlaylistToNative/buildFavoritesDisplayList with [pl-debug] logs (temporary) |
| 905 | 5.44.6 | 2026-10-06 | patch | 收藏页点击分组内电台时，耳机/通知栏换台列表以该分组为单位在组内环绕 |
| 904 | 5.44.5 | 2026-10-06 | patch | 收藏页单行卡片左侧拖拽按钮预留 40px 内边距，避免与电台图标重叠 |
| 903 | 5.44.4 | 2026-10-06 | patch | 修复收藏分组卡片布局：与全部电台统一横向 flex 及信息顺序 |
| 902 | 5.44.3 | 2026-10-06 | patch | 分组数量徽标移至头部最右端，与全部电台对齐 |
| 901 | 5.44.2 | 2026-10-06 | patch | 移除收藏页电台筛选功能 |
| 900 | 5.44.1 | 2026-10-06 | patch | 自定义分组卡片布局与全部电台一致（单列flex） |
| 899 | 5.44.0 | 2026-10-06 | minor | 收藏分组：卡片改为行式+左侧拖拽钮；拖到全部电台移出本组、拖到其它组加入；去掉管理模式，保留重命名/解散；长按取消收藏并从所有分组消失 |
| 898 | 5.43.4 | 2026-10-06 | patch | 收藏页三项优化：1)筛选栏移入「全部电台」分组下(网格之后)；2)全部电台长按切换电台收藏状态(toggle)；3)拖拽电台到视口顶/底边缘时自动滚动容器以露出被遮挡的分组 |
| 897 | 5.43.3 | 2026-10-06 | patch | user-auth.js 跳过登录标记读取逻辑与 index.html 对齐（'1' 升级为时间戳+3天TTL），修复访客每次启动重复弹登录卡 |
| 896 | 5.43.2 | 2026-10-06 | patch | 收藏页筛选栏仅在「全部电台」展开时显示：筛选针对的是收藏全集、结果也只被「全部电台」网格消费，展开自定义分组时该网格已折叠，筛选栏点了没有任何可见变化（死控件），故不再渲染；筛选状态本身保留，回到「全部电台」时选中态与结果照旧 |
| 895 | 5.43.1 | 2026-10-06 | patch | 分组内移出电台改为「管理模式」：去掉卡片右上常驻的黑色 × 圆钮（4 列小方块网格里最扎眼且易误触），改为点分组头部「编辑」进入管理模式后整块方块即移出热点；重命名/解散同步收进管理模式，平时头部更简洁 |
| 894 | 5.43.0 | 2026-10-06 | minor | 收藏页分组重构：「全部电台」纳入同一手风琴可折叠；分组列表上移至「全部电台」之上（＋新建分组同处区块头），便于拖拽入组；修复点击分组名称无法展开（头部缺 data-group-id，委托取到 null）；拖拽入组后保持「全部电台」展开便于连续操作 |
| 893 | 5.42.1 | 2026-10-06 | patch | 修复收藏页滚动被拖拽抢占：改为长按350ms才进入拖拽，普通滑动完全放行；「＋ 新建分组」按钮常驻并右端显示 |
| 892 | 5.42.0 | 2026-10-06 | minor | 新增收藏页电台分组功能（本地 localStorage，支持新建/重命名/解散/触摸拖拽入组，可多组归属） |
| 891 | 5.41.18 | 2026-10-06 | patch | 定时关闭倒计时框移至播放栏上方屏幕左侧(纯前端热更,APK仍890) |
| 890 | 5.41.17 | 2026-10-06 | patch | 定时关闭失效修复:原生侧增加setSleepTimer兜底,熄屏后由前台音频服务真正停止播放 |
| 889 | 5.41.16 | 2026-10-05 | patch | 收藏页未播放的云收藏耳机:通知栏切不到:改用App自有后端/me/favorites回填url-less收藏的播放地址 |
| 888 | 5.41.15 | 2026-10-05 | patch | TODO: 填写改动摘要 |
| 887 | 5.41.14 | 2026-10-05 | patch | fix: 收藏页耳机/蓝牙换台不全——upload 自动同步上传后回拉云端完整(s.* 含url)并合并回填本地 url-less 收藏；收藏同步后若在收藏页立即重推完整列表给原生(原生 skip 跳过 url 空台) |
| 886 | 5.41.13 | 2026-10-05 | patch | fix: 修复收藏页播放列表只含部分台——云端收藏同步时按 id/name/station_uuid 回填服务端完整数据(含url)；byuuid 解析优先用 station_uuid 并改用UUID格式校验；next/prev 落到无url条目时按 station_uuid 现解析再播放 |
| 885 | 5.41.12 | 2026-10-05 | patch | fix: 云同步收藏(仅id无url)按radio-browser byuuid解析播放地址，补全后纳入播放队列/可耳机换台 |
| 884 | 5.41.11 | 2026-10-05 | patch | 修复云端收藏(id 形态, 无 url)未进入耳机换台播放列表: enrichFavorites/buildFavoritesDisplayList/_findBuiltinFavMatch 原按 station_uuid/id 精确匹配，但云端收藏用 id、内置台用 station_uuid 字段名不一致，导致反查全落空。新增 _uuidMatch 把 id/station_uuid/stationuuid/station_id 视为同一标识双向匹配，并让 _getBuiltinFavIndex 双向建索引，使云收藏 id=X 与内置台 station_uuid=X 也能命中补全 url |
| 883 | 5.41.10 | 2026-10-05 | patch | 修复云端同步收藏(仅 station_uuid、无 url)不进入耳机换台播放列表：enrichFavorites 不再跳过无 url 收藏并按 station_uuid/id 反查 window.stations 补全地址；buildFavoritesDisplayList 对无 url 收藏按 station_uuid/id 反查补全，使收藏页所有可播放电台均进入播放列表 |
| 882 | 5.41.9 | 2026-10-04 | patch | 收藏页真正入口修复：switchCategory 在 category==='favorites' 时无条件把播放列表锁为整份收藏，覆盖分类标签点击/手势/自动跳转(此前只改了 showFavorites 与点击 handler，漏掉最常用的标签入口) |
| 881 | 5.41.8 | 2026-10-04 | patch | 收藏卡片点击：重排收藏后再刷新播放列表，使正在播放的台排第0位、播放列表顺序与视觉一致(cur=0) |
| 880 | 5.41.7 | 2026-10-04 | patch | 收藏页加固：showFavorites 进入收藏页无条件锁定播放列表为整份收藏(不受粘性锁影响)；收藏卡片点击在早退前先设好列表，杜绝边角 case 漏设 |
| 879 | 5.41.6 | 2026-10-04 | patch | 收藏页修复：buildFavoritesDisplayList 不再按内置 stations 成员资格过滤，全部可播放收藏均进入播放列表/耳机换台 |
| 878 | 5.41.5 | 2026-10-04 | patch | 耳机/蓝牙换台健壮性：播放开始即再同步原生播放列表；playNext/Prev 的 displayIdx<0 兜底分支补 _playDisplayEntryByUrl 覆盖非内置台 |
| 877 | 5.41.4 | 2026-10-04 | patch | 修复各栏目播放后未写入播放队列导致耳机/蓝牙换台失效：收藏页移除锁定守卫，新增栏目注册表优先写入全量列表 |
| 876 | 5.41.3 | 2026-10-04 | patch | 合并收藏页重复实现：旧 showFavorites/displayFavoritesList/playFavorite 委托到活跃 _renderFavoritesPage |
| 875 | 5.41.2 | 2026-10-04 | patch | 修复收藏页播放未写入播放列表导致切换/换台无效 |
| 874 | 5.41.1 | 2026-10-04 | patch | 收藏筛选栏暗色柔和配色 + 语言归一到 ISO 639-1 标准名 |
| 873 | 5.41.0 | 2026-10-04 | minor | 收藏页分类筛选：音频类型(综合/音乐/新闻访谈)+动态前5语种 |
| 872 | 5.40.25 | 2026-10-03 | patch | 修复浮动播放页(SPP)下滑收起失效：v5.40.3 引入的 grabber 手势 clamp(if dy>0 dy=0) 把下滑位移强制归零，而 SPP 是底部抽屉、下滑才是自然收起方向，导致下滑收起失效。现移除 clamp 恢复 grabber 下滑/上滑收起；body 区域扩展为 顶部下滑 或 底部上滑 皆可收起，并记录激活方向避免内容一屏时 atTop/atBottom 同时成立误退出 |
| 871 | 5.40.24 | 2026-10-03 | patch | 修复推荐栏目(全球热播/猜你喜欢等)耳机换台跳过外语台：播放列表自包含——推原生时外语台直接采用自身电台对象(url/name/favicon)而非依赖 window.stations(仅含当前语言全部电台)，避免变空壳被跳过；web/原生换台对外语台回退 playStationByUrl 按对象播放 |
| 870 | 5.40.23 | 2026-10-03 | patch | 换台列表改称播放列表：播放列表=栏目完整列表（仅剔不可用，不做语言/搜索/收藏筛选）；列表视图点击取该栏目完整源而非渲染筛选子集；收藏页整体一个列表(点击收藏→全量收藏)；推荐板块仍用完整_peekStations；保留仅点击更新机制 |
| 869 | 5.40.22 | 2026-10-03 | patch | 新增点击锁定：换台列表仅在用户主动点击栏目电台后写入，浏览/数据刷新(列表渲染、收藏页)不再覆盖已锁定列表；列表/搜索/收藏等扁平列表点击兜底为当前可见列表 |
| 868 | 5.40.21 | 2026-10-03 | patch | 换台列表不再做语言筛选：移除 station-renderer 中写入 _currentDisplayList 前的语言过滤，直接复制当前栏目(显示列表)电台 |
| 867 | 5.40.20 | 2026-10-03 | patch | 修复推荐网格板块(如猜你喜欢)点击不更新换台列表：该板块不经_mountPeek挂载、无_peekStations，现回退取板块内卡片 |
| 866 | 5.40.19 | 2026-10-03 | patch | 换台列表改为仅点击栏目内电台才更新：移除浏览时自动聚合各栏目并集，仅点击某栏目电台才把换台列表替换为该栏目 |
| 865 | 5.40.18 | 2026-10-03 | patch | 换台列表按栏目聚合：点栏目内电台即替换换台列表为该栏目；推荐页浏览态聚合各栏目并集 |
| 864 | 5.40.17 | 2026-10-03 | patch | 登录用户开机自动播放恢复 + 冷启动等待事件驱动优化 |
| 863 | 5.40.16 | 2026-10-03 | patch | 修复冷启动自动播放后播放栏与浮动播放页不联动：移除 playStation 中 exoplayer 图标分支误加的 return（它跳过了 _startExoPlaybackCheck，导致迷你条/SPP 不更新） |
| 862 | 5.40.15 | 2026-10-03 | patch | 修复冷启动自动播放：playStation 对 exoplayer:// 目标耐心等待 RadioPlayer bridge 注入(超时5s->15s)，超时不降级 Web Audio 分支(原生 WebView 无法播网络电台致静默失败) |
| 861 | 5.40.14 | 2026-10-03 | patch | 彻底移除 RadioService.play 的同URL幂等 return（恢复5.39.0行为），确定性修复冷启动自动播放被静默吞掉；废弃脆弱的静态标记换台窗口守卫方案 |
| 860 | 5.40.13 | 2026-10-03 | patch | 修复5.40.x原生play()同URL幂等短路吞掉自动播放：play()幂等加换台短窗口守卫，仅换台二次play跳过重建，自动播放/点击同URL正常播放 |
| 859 | 5.40.12 | 2026-10-03 | patch | TODO: 填写改动摘要 |
| 858 | 5.40.11 | 2026-10-03 | patch | TODO: 填写改动摘要 |
| 853 | 5.40.6 | 2026-10-02 | patch | 修复换台列表不跟随当前列表：window 与 BR(window.__BR) 两套 _currentDisplayList 从未打通，导致原生蓝牙/通知栏换台及 WebView 上下首始终停在首播旧列表 |
| 852 | 5.40.5 | 2026-10-02 | patch | TODO: 填写改动摘要 |
| 851 | 5.40.4 | 2026-10-02 | patch | TODO: 填写改动摘要 |
| 850 | 5.40.3 | 2026-10-02 | patch | 原生换台回调走完整playStation流程(修复断链);换台列表1:1对齐;RadioService同URL幂等防双播;清理工作树未提交改动一并部署 |
| 848 | 5.40.1 | 2026-10-02 | patch | 原生换台: 黑屏蓝牙 next/prev 即时生效（持有视图列表直控 ExoPlayer） |
| 847 | 5.40.0 | 2026-10-01 | minor | feat(theme): 暗色模式下顶栏/底栏随主题色变化（color-mix 派生主色混入深色基底），其他主题也能像国庆红金一样染色顶栏；底栏顶部高光改用主题色 |
| 846 | 5.39.0 | 2026-10-01 | minor | feat(theme): 新增国庆红金主题(guoqing) + 10/1-10/7 自动启用（节后还原、可手动覆盖）；头部红→金渐变、灯笼点缀、金边播放态 |
| 845 | 5.38.19 | 2026-09-29 | patch | fix(auth): 修复已登录老用户打开 App 时自动播放不触发（认证成功/超时/网络异常三分支遗漏 _autoFilterByLocale 调用） |
| 844 | 5.38.18 | 2026-09-29 | patch | fix(fetch): 修复新增判定查询 uuid=text 类型错误导致事务中止、新电台写入全失败；upsert 用 savepoint 隔离单行失败并不再误计为新增 |
| 843 | 5.38.17 | 2026-09-28 | patch | minSdkVersion 22->24 以满足 Google Play 自动保护功能要求 |
| 842 | 5.38.16 | 2026-09-28 | patch | 主页与浮动页淡底纹统一改为跟随主题变量 --primary-rgb |
| 841 | 5.38.15 | 2026-09-28 | patch | 浮动页即将播放小标题橙色改品牌红(含暗色) |
| 840 | 5.38.14 | 2026-09-28 | patch | 浮动页即将播放时间标签橙色改品牌红(含暗色) |
| 839 | 5.38.13 | 2026-09-28 | patch | 修正浮动页动作按钮浅色基样式(去背景+品牌红) |
| 838 | 5.38.12 | 2026-09-28 | patch | 底部播放条右端箭头对齐收起按钮品牌红样式 |
| 837 | 5.38.11 | 2026-09-28 | patch | 浮动播放页主题色对齐主页品牌红+去5按钮背景 |
| 836 | 5.38.10 | 2026-09-28 | patch | 播放条宽度不超页面(box-sizing)+播放按钮去圆形背景 |
| 835 | 5.38.9 | 2026-09-28 | patch | 播放条边缘改为模糊光晕(去除硬描边) |
| 834 | 5.38.8 | 2026-09-28 | patch | 播放条背景改为浅灰绿(亮)/深灰绿(暗) |
| 833 | 5.38.7 | 2026-09-28 | patch | 播放条图标左间距+展开箭头向上+通知栏图标对齐本地固化 |
| 832 | 5.38.6 | 2026-09-28 | patch | 移除克莱因蓝主题选项 |
| 831 | 5.38.5 | 2026-09-28 | patch | 底部播放条+SPP从底滑入 |
| 830 | 5.38.4 | 2026-09-27 | patch | SKIP_KEY 3天冷却：跳过后3天内不弹登录卡，到期重新引导；旧 brLoginSkipped='1' 标记永久有效 |
| 829 | 5.38.3 | 2026-09-27 | patch | 猜你喜欢历史电台口径改为近7天累计时长Top6（单次封顶2h），前端匿名兜底同步 |
| 828 | 5.38.2 | 2026-09-27 | patch | 修复热更半残态：新增minApkCode门禁；含原生发版不发zip且禁用热更；apkCode显式字段同源 |
| 827 | 5.38.1 | 2026-09-27 | patch | merge-device: 过滤孤儿电台行避免外键冲突导致并入整笔失败; 设备兜底常听排除无主电台 |
| 826 | 5.38.0 | 2026-09-27 | minor | 常听口径对齐 recommendation.py（近一年+时长对数+30天半衰期衰减），并新增 /me/history/merge-device 把设备匿名收听历史幂等并入账号，修复老用户「常听」不匹配 |
| 825 | 5.37.13 | 2026-09-27 | patch | Web 出口链改为 CF 优先（CF Worker → 主代理 → 直连 → 明文），可用 BR_EXIT_PRIORITY 一键回滚 |
| 824 | 5.37.12 | 2026-09-27 | patch | fix(native): RadioService 的 MIME 声明改为在 play() 之前赋值——原先 play() 内部读到的是上一个台的 MIME，media3 在 MIME 非空时只按 MIME 判定（不看 URL 后缀），导致 HLS 台→非HLS 台切台时把 mp3 字节当 playlist 解析而失败（实测凤凰卫视→德云社标红） |
| 823 | 5.37.11 | 2026-09-27 | patch | Web端国内直连白名单统一走 stream-router 单一真源(window.isDomesticDirectUrl)，消除 station-manager/proxy-config 残留内联正则；补齐 http 音频直连失败学习表盲区(brShouldProxyDirect) |
| 822 | 5.37.10 | 2026-09-27 | patch | 修复 CF Worker 出口地址：code821 包内仍为未绑定的 cfproxy.breezeradio.com.cn（实测必然失败），改为已绑定并实测可用的 proxy.breezeradio.com.cn（200 台真实电台实测 96.0% 可达） |
| 821 | 5.37.9 | 2026-09-27 | patch | 国内电台直连白名单收敛为单一真源：Java 端新增 AudioInterface.DOMESTIC_DIRECT_HOSTS，JS 端新增 stream-router.js 的 DOMESTIC_DIRECT_HOSTS/window.isDomesticDirectUrl，RadioService 与 station-manager.js 改为直接委托，消除四处副本漂移（814/816/819 三次同源事故的根因）；并重建 APK，首次把 815~820 全部改动打进安装包（此前线上 APK 仍是 817/5.37.5，原生改动从未进包）。 |
| 820 | 5.37.8 | 2026-09-27 | patch | 代理 /proxy/audio 实时透传：去掉 httpx chunk_size=65536 的 64KB 累积（64kbps 无限流实测每 8.1s 才转发一坨 64KB），修复卡顿/无声/读超时 |
| 819 | 5.37.7 | 2026-09-26 | patch | 修复APP端国内非HLS电台被默认强制走主代理导致无声：https+国内白名单源改走直连（与网页端一致） |
| 818 | 5.37.6 | 2026-09-26 | patch | 备用电台换源：RTL2 / RTL France / 100% NL / Amor CDMX 四台失效源站地址正式换源（数据库+builtin_stations.json+stations_data.js 三处同步，URL_FIXES 保留作老客户端兜底） |
| 817 | 5.37.5 | 2026-09-26 | patch | 原生容灾链重构：直连优先必带主代理兜底（放宽兜底构建条件，国内台直连失败不再静默死）+ 新增直连失败主机表 DirectFailHosts（对齐 Web br_direct_fail_hosts，被墙 host 下次直接走主代理）+ CF Worker 从 App 降级链摘除 |
| 816 | 5.37.4 | 2026-09-26 | patch | 修复APP端蜻蜓FM系(qingting.fm)电台无法播放：移除814加入 needProxy/isDomesticStreamUrl 的 qingting.fm 直连白名单，恢复走代理（Web端因CORS受限本就强制走代理，两端策略统一；qtfm.cn 保留直连） |
| 815 | 5.37.3 | 2026-09-26 | patch | BBC World Service 直连白名单：stream.live.vc.bbcmedia.co.uk 加入 FOREIGN_HLS_HOSTS（AudioInterface.java / RadioService.java / www/stream-router.js 三处同步） |
| 814 | 5.37.2 | 2026-09-26 | patch | 清晨/怀集等 qingting http 电台 Mixed Content 修复：WebView getAudioUrl 白名单http音频走主代理/非白名单升https；原生 AudioInterface buildUrl 与 RadioService 容灾 http→https 升级；两端白名单统一补 qingting.fm |
| 813 | 5.37.1 | 2026-09-26 | patch | 修复CF Worker死出口(降链尾)与HLS出口容灾缺口(全HLS台生效+新增CORS域) |
| 812 | 5.37.0 | 2026-09-25 | minor | 白名单国外 HLS 台出口链由「CF Worker 优先」改为「直连优先→CF Worker→主代理」（腾讯云实测 6 个 host 直连 6/6 可用且多数最快）；HLS(MSE) 新增起播出口容灾（8s 看门狗 + 致命 networkError 逐级换出口）；修复原生 RadioService.play() 清空 fallbackProxyUrl/fallbackCfWorkerUrl 导致容灾链失效的 bug |
| 811 | 5.36.11 | 2026-09-25 | patch | FOREIGN_HLS_HOSTS 国外 HLS 源站白名单 → CF Worker 首选出口 + Web/Native 双端 3 级容灾链（CF Worker→主代理→直连） |
| 810 | 5.36.10 | 2026-09-25 | patch | Web端海外台直连优先(BBC等直连0.8s，省去代理20s+耗时)；新增启动看门狗与卡顿切换容灾出口 |
| 809 | 5.36.9 | 2026-09-25 | patch | 备用CF Worker地址从死链修复为真实workers.dev地址 |
| 808 | 5.36.8 | 2026-09-24 | patch | 修复历史页面无法通过滑动进入的问题 |
| 807 | 5.36.7 | 2026-09-24 | patch | 新增4个蓝色主题：信任蓝/克莱因蓝/电光蓝/皇家蓝 |
| 806 | 5.36.6 | 2026-09-24 | patch | 摘除已停用的 Render 备用代理出口（www/服务端/Android 同步） |
| 805 | 5.36.5 | 2026-09-24 | patch | 猜你喜欢改为「常听 6 个 + AI 推荐 6 个」（原 8+4），并升缓存版本废弃旧缓存 |
| 804 | 5.36.4 | 2026-09-24 | patch | ①补齐 803 半成品热更（站点根目录 station-history.js/sw.js 未同步、清单未写），并以新版本号强制刷新 CDN 缓存键；②上线服务端 api_server.py：旧客户端非法 JSON body 兜底中间件 + played_at 补时区偏移；③构建并发布含 RadioService 原生修复的 APK |
| 803 | 5.36.3 | 2026-09-24 | patch | 修复APP端收听历史上报全部422导致历史记录缺失：原生body引号转义错误；服务端增加旧客户端非法JSON兜底；历史时间补时区偏移 |
| 802 | 5.36.2 | 2026-09-23 | patch | 导航重排：顶部改为 推荐/收藏/分类/历史（历史页复用顶栏并高亮），底部改为 主页/搜索/下载/我的；原顶部"搜索"改为底部独立探索页（新增 #pageExplore 容器，保留语言/地区/分类筛选），分类磁贴"查看更多"同步跳转；修复历史页/探索页与主页内容叠加、下拉刷新与后台刷新误渲染主页等问题 |
| 801 | 5.36.1 | 2026-09-22 | patch | 修复 8ecc881 引入的启动图标损坏：前景层被替换为纯白圆盘/背景变玄色，回退 25 个 mipmap launcher 资源至 5.34.6 基线（品牌红自适应图标） |
| 800 | 5.36.0 | 2026-09-21 | minor | 新增可选配色方案：天水碧/朱砂/竹青/秋香/玄色 |
| 799 | 5.35.0 | 2026-09-21 | minor | 新增可选配色方案：天水碧/朱砂/竹青/秋香/玄色 |
| 798 | 5.34.6 | 2026-09-21 | patch | 修复 APK 已是最新时「下载 APK」入口整卡消失：版本更新卡新增常驻「重新下载安装包」入口 |
| 797 | 5.34.5 | 2026-09-21 | patch | 修复 APP 内点「下载安卓 App / 版本更新」完全无反应：window.open 在 Capacitor WebView 下静默失败，改为优先调用原生下载桥 RadioPlayer.download（DownloadManager，通知栏可见进度），无桥时降级为 <a> 导航触发 Bridge.launchIntent 打开系统浏览器；nginx 为 .apk 补 default_type application/vnd.android.package-archive 与 Content-Disposition；原生 DownloadManager 显式 setMimeType 包 MIME；下载文件名改纯 ASCII（DownloadManager 对非 ASCII subPath 的 percent-encode 行为跨 ROM 不一致且失败静默） |
| 796 | 5.34.4 | 2026-09-21 | patch | 修复APP内下载APK无反应(window.open在Capacitor WebView静默失败):改为原生DownloadManager下载+导航兜底,nginx补APK MIME |
| 795 | 5.34.3 | 2026-09-21 | patch | 修复圆形图标内容被裁切（内容缩到官方安全区33dp，零裁切） |
| 794 | 5.34.2 | 2026-09-20 | patch | 图标抓取：_ascii_url 去掉 ASCII 快路径，路径/查询一律 percent-encode（修 10 条含空格/引号 URL 漏记账）；_http_get 显式捕获 http.client.HTTPException（InvalidURL 既非 OSError 也非 ValueError，此前逃逸致台账少行） |
| 793 | 5.34.1 | 2026-09-20 | patch | 图标抓取判定修复：终态证据跨三出口累积，消除 render 502 掩盖源站 4xx 导致的 2633 条误判可重试；URL 非 ASCII 规范化，修复整条任务崩溃 |
| 792 | 5.34.0 | 2026-09-19 | minor | TODO: 填写改动摘要 |
| 791 | 5.33.3 | 2026-09-19 | patch | 推荐页初访默认展开栏目由「猜你喜欢」改为「本地热播」：_buildRecommendSection 新增 defaultExpand 参数输出 data-default-expand=1，本地热播栏目带上该标记；推荐页折叠状态存储键由 brRecommendCollapsedV2 升为 V3，使已访问过的老用户不再被旧折叠状态遮蔽新默认项；本地热播因无数据未渲染时，_enableAccordion 自动回退到 DOM 首个栏目，不会出现全折叠空屏 |
| 790 | 5.33.2 | 2026-09-19 | patch | 收听时长口径二次收紧与原生侧治本：单会话硬上限由 6h 统一为 2h（Web MAX_LISTEN_SESSION_SEC、server MAX_LISTEN_DURATION_SEC），「还在收听吗」二次确认阈值由 4h 提前到 1h；Android 原生上报彻底改为媒体口径（ExoPlayer onIsPlayingChanged 按播放片段累加 playedMs，取代 System.currentTimeMillis()-playStartTime 挂钟计时），暂停即结算上报、恢复即重开会话、单会话 2h 封顶 |
| 789 | 5.33.1 | 2026-09-19 | patch | 收听时长虚高修复：客户端改按媒体时钟(timeupdate)累加真实播放时长+单会话6h硬上限，ExoPlayer 由原生上报不再双写；新增4h「还在收听吗」二次确认（无响应180s自动停播）与流失效连续重连超限自动停止；服务端 /api/v2/me/history 与 /listen/log 兜底截断 >6h 时长；历史脏数据已按6h截断并重算用户累计 |
| 788 | 5.33.0 | 2026-09-19 | minor | 分类页音乐组新增「高清无损」磁贴并置顶（后端 /explore 支持 category=lossless 音质筛选） |
| 787 | 5.32.12 | 2026-09-19 | patch | 分类页所有栏目默认折叠（含原首组场景组），点击栏目标题按手风琴规则展开，一次只展开一组，再点收起 |
| 786 | 5.32.11 | 2026-09-19 | patch | favicon 兜底修复：currentSrc 在响应头到达前恒为空，改为可见性判定计时基准，修复挂起源（CF 边缘挂起）永不回退 |
| 785 | 5.32.10 | 2026-09-19 | patch | 修复匿名猜你喜欢出现无名无信息幽灵电台：历史补 url/favicon/countrycode、反查失败丢弃、卡片渲染硬校验、兴趣标签字段修正 |
| 784 | 5.32.9 | 2026-09-19 | patch | 推荐页栏目顺序调整：猜你喜欢/本地热播/全球热播/场景歌单/附近电台/新增电台；猜你喜欢、本地热播、全球热播改为卡片网格（每栏 12 个），场景歌单/附近电台/新增电台保持走马灯。**注：783 未单独发布，其 favicon 兜底改动随本版一并热更上线（web-784.zip）** |
| 783 | 5.32.8 | 2026-09-19 | patch | favicon 兜底增强：全站图标统一走 _faviconImgTag，CF 挑战/请求挂起源自动回退 app-icon.png，失败源域名 24h 内不再重复请求 |
| 782 | 5.32.7 | 2026-09-19 | patch | 通知栏图标根治修复：图标代际作废在途任务 + base64 通道归属校验 + 图标获取三级出口（手机直连→腾讯云→Render 美国出口）+ 跟随 http→https 跳转 + 浏览器 UA/Accept + 按尺寸下采样解码（1533px 大图不再 OOM）+ 代理对图片请求补 Referer/Sec-Fetch 头 + 锁屏封面兜底策略（快速连续切台不再显示上一电台图标/图标延迟，海外源 favicon 出图率修复） |
| 781 | 5.32.6 | 2026-09-19 | patch | 浮动播放页相似推荐恢复原电台卡片样式，修复切台后旧重试链覆盖推荐 |
| 780 | 5.32.5 | 2026-09-19 | patch | 修复浮动播放页相似推荐永久停留在“正在加载电台列表”：加载/空态改用独立状态节点，渲染前惰性重建跑马灯骨架 |
| 779 | 5.32.4 | 2026-09-19 | patch | 推荐页跑马灯：点击非焦点电台起播后按最短路径把该卡转到焦点中心 |
| 778 | 5.32.3 | 2026-09-19 | patch | 修复推荐页跑马灯播放态被 updateStationHighlight 抹除；播放态收敛到 setCardPlayState 单一写入点；乐观 connecting 反馈；走马灯 applyActive 降为 O(1)、reflow 去强制布局、拖动手势轴锁定+吸附；轮询 500ms→200ms |
| 777 | 5.32.2 | 2026-09-19 | patch | 修复推荐页「新增电台」栏目偶尔整栏消失（整栏看不见）：重渲染后请求响应写进已卸载的旧 section 节点，新节点一直 display:none；改为响应回调内取当前节点，并复用已加载列表避免请求风暴 |
| 776 | 5.32.1 | 2026-09-19 | patch | 推荐页栏目优化：1) 全站「活动卡」配色统一为 --primary(#4b7fb3)——相似电台卡边框/光晕/播放条、计数器数字（原 #4f8ef7/#a855f7 紫蓝混色）全部收敛到导航/按钮同色系，收藏星保持 #f59e0b；2) 猜你喜欢固定展示 12 个；3) 附近电台/新电台「更多」按钮移到跑马灯下方最右端（胶囊按钮+计数），移除原「查看全部 ▸」跳搜索页入口；4) 附近电台加载上限 90（30 起步、30 步进） |
| 775 | 5.32.0 | 2026-09-19 | minor | 推荐页「猜你喜欢」栏目改造：网格替换为居中聚焦无限循环跑马灯（新组件 peek-carousel.js + ‹/›按钮/滑动/计数器/焦点卡放大），取消分页；重渲染后保持焦点位 |
| 774 | 5.31.26 | 2026-09-19 | patch | notification icon scaleToFit deformed fix |
| 773 | 5.31.25 | 2026-09-19 | patch | Web修复SW裸条目回退导致老用户拿到旧JS(国内电台无法播放)；Android移除通知栏图标旋转 |
| 772 | 5.31.24 | 2026-09-18 | patch | 附近电台定位修复：定位改用高精度卫星定位(enableHighAccuracy=true)，修复国内网络定位不可用导致 App 内约79%定位失败、退化成 IP 兜底被判到外省；IP 兜底增加跨省复核(历史GPS更新鲜时不采纳跨省IP判定)；失败退避5min到1min、APK内拒绝授权退避24h到30min、超时预算8s到12s；位置与附近电台刷新频率10min到60s(位置未变也重新拉取) |
| 771 | 5.31.23 | 2026-09-18 | patch | 附近电台定位实时化：修复 GPS 结果被写入手动区后永久钉死（异地往返不更新）；GPS 缓存取消，每次启动/回前台重新定位、定位请求 maximumAge=0；历史 from=gps 记录自动作废 |
| 770 | 5.31.22 | 2026-09-17 | patch | 修复网页端 CORS 受限 HLS 电台（凤凰卫视/CNR）代理套代理导致分片 404 无法播放 |
| 769 | 5.31.21 | 2026-09-15 | patch | 通知栏图标播放中持续旋转（帧率放宽到 2s/帧、36°/帧），不再出声即停；App 兜底图标改为解码缓存复用 |
| 768 | 5.31.20 | 2026-09-15 | patch | 修复通知栏图标不及时更新：旋转图标改为当前电台图标（原为App图标每秒覆盖）、补 PRELOAD_ICON/play 的图标URL同步、同URL图标下载去重、图标通道改 startForegroundService |
| 767 | 5.31.19 | 2026-09-15 | patch | 分享页 /live/{uuid} 播放修复：直连不可达主机(BBC)改走服务端代理；修正 Proxy Loader 对已重写 m3u8 的二次套娃；修正 hls.js 传 loader:undefined 导致直连 HLS 静默不请求（新增 scripts/test_live_page_playback.py 回归 4/4 通过） |
| 766 | 5.31.18 | 2026-09-15 | patch | 原生播放全链路失败回调补齐提示与标红；等待超时 15s->25s；autoplay 被拒独立提示 |
| 765 | 5.31.17 | 2026-09-15 | patch | 修复 DEAD_HLS_HOSTS 全局重复声明导致 station-manager.js 整份不执行（首页电台为空） |
| 764 | 5.31.16 | 2026-09-15 | patch | BBC Radio 1 等直连不可达的 HLS 源改走服务端代理播放 |
| 763 | 5.31.15 | 2026-09-15 | patch | 备用电台成功率优化：音频代理瞬时失败重试+上游状态分流(不再统一502)+每源站并发额度；新增失效源站地址修正表(RTL2/RTL France/100%NL/talkSPORT/Amor CDMX)；实测脚本首字节读取窗口改为累计20s，消除慢启动电台被误判 empty_stream。已部署并实测：通过率 89.5%→98.0%(196/200) |
| 760 | 5.31.12 | 2026-09-12 | — | 国内电台播放修复：/proxy/audio 增加 HLS m3u8 分片重写；重建 APK 使 myalicdn 白名单生效 |
| 761 | 5.31.13 | 2026-09-14 | — | — |
| 762 | 5.31.14 | 2026-09-14 | — | — |
| — | 5.31.11 | 2026-09-12 | — | 扩展国内电台直连白名单，新增 myalicdn.com（央视/央广 CDN）修复 CNR-1/CCTV-13 无法播放 |
| — | 5.31.3 | 2026-09-11 | — | — |
| — | 5.31.2 | 2026-09-11 | — | — |
| — | 5.31.0 | 2026-09-11 | — | — |
| — | 5.30.12 | 2026-09-09 | — | — |
| — | 5.30.0 | 2026-09-08 | — | — |
| — | 5.26.4 | 2026-09-07 | — | — |
| — | 5.25.0 | 2026-09-06 | — | — |
| — | 5.24.23 | 2026-09-06 | — | nav: History tab left of Downloads; hot update web-711 |
| — | 5.24.22 | 2026-09-06 | — | nav: move History tab left of Downloads; drop test screenshots |
| — | 5.24.21 | 2026-09-06 | — | — |
| — | 5.24.18 | 2026-09-06 | — | — |
| — | 5.24.17 | 2026-09-05 | — | — |
| — | 5.24.6 | 2026-09-03 | — | — |
| — | 5.24.5 | 2026-09-03 | — | — |
| — | 5.24.1 | 2026-09-02 | — | — |
| — | 5.24.0 | 2026-09-02 | — | — |
| — | 5.22.0 | 2026-09-01 | — | — |
| — | 5.13.4 | 2026-08-11 | — | fix: remove workflow file to fix push |
| — | 5.13.3 | 2026-08-11 | — | fix: remove workflow file |
| — | 5.13.2 | 2026-08-11 | — | — |
| — | 5.11.2 | 2026-08-02 | — | — |
| — | 5.6.5 | 2026-07-28 | — | 补丁版本升级（P0/P1 稳定重构 + 性能优化） |
| — | 5.6.4 | 2026-07-27 | — | P0/P1: 稳定重构 + 性能优化 |
| — | 5.4.4 | 2026-07-27 | — | — |
| — | 5.4.3 | 2026-07-27 | — | — |
| — | 5.4.2 | 2026-07-27 | — | — |
| — | 5.3.6 | 2026-07-26 | — | — |
| — | 5.3.5 | 2026-07-26 | — | — |
| — | 5.3.4 | 2026-07-26 | — | — |
| — | 5.3.3 | 2026-07-26 | — | — |
| — | 5.3.2 | 2026-07-26 | — | — |
| — | 5.3.1 | 2026-07-26 | — | fix: /proxy/audio for FOX News Radio download |
| — | 5.3.0 | 2026-07-26 | — | recording, cache, i18n, styles updates |
| — | 5.1.0 | 2026-07-25 | — | — |
| — | 4.6.0 | 2026-07-24 | — | — |
| — | 4.5.26 | 2026-07-23 | — | 401 auto-login, fix downloadFavorites error handling, add console.error for sync |
| — | 4.5.25 | 2026-07-23 | — | Remove long-press, fix _t missing in mineSyncFavorites |
| — | 4.5.24 | 2026-07-23 | — | pointer-events:none on toast overlay, single document touch handlers |
| — | 4.5.23 | 2026-07-23 | — | Decouple favorite toggle from full re-render, single card DOM removal |
| — | 4.5.22 | 2026-07-23 | — | Long-press moved to document-level delegation |
| — | 4.5.21 | 2026-07-23 | — | Defer displayFavoritesList to rAF to prevent WebView touch corruption on long-press |
| — | 4.5.20 | 2026-07-23 | — | Simplify long-press logic - lpFired marker, no global flags |
| — | 4.5.19 | 2026-07-23 | — | Fix long-press click handler variable mismatch and touchend flag race |
| — | 4.5.18 | 2026-07-23 | — | Element-level long-press fix, remove global _clickBlocked flag |
| — | 4.5.17 | 2026-07-23 | — | Fix WebView long-press lock, _currentPage refactor, favorites flat list |
| — | 4.5.16 | 2026-07-23 | — | Refactor _currentPage separate from currentLanguage, fix long-press lock & favorites page regression |
| — | 4.5.15 | 2026-07-23 | — | Long-press fix, EPG updates, server improvements, i18n tweaks |
| — | 4.5.7 | 2026-07-21 | — | Explore page refinements, i18n fixes, syntax fix, local/global hot renaming |
| — | 4.4.39 | 2026-07-21 | — | Explore page - country+state+category filter replaces others/discover tabs |
| — | 4.4.32 | 2026-07-20 | — | help overlay class fix, network test card, music page lang filter, data refresh mechanism |
| — | 3.43.1 | 2026-07-13 | — | 用户延迟上报、AI描述增强、电台加载优化 |
| — | 3.42.0 | 2026-07-12 | — | — |
| — | 3.39.5 | 2026-07-09 | — | — |
| — | 3.39.4 | 2026-07-09 | — | — |
| — | 3.39.3 | 2026-07-09 | — | — |
| — | 3.39.1 | 2026-07-09 | — | — |
| — | 3.39.0 | 2026-07-09 | — | — |
| — | 3.38.1 | 2026-07-09 | — | — |
| — | 3.38.0 | 2026-07-09 | — | — |
| — | 3.37.0 | 2026-07-09 | — | — |
| — | 3.35.4 | 2026-06-22 | — | — |
| — | 3.35.3 | 2026-06-22 | — | — |
| — | 3.33.0 | 2026-06-07 | — | — |
| — | 3.32.8 | 2026-06-07 | — | — |
| — | 3.32.3 | 2026-06-07 | — | — |
| — | 3.25.0 | 2026-06-05 | — | 更新版本号为 3.25.0 |
| — | 3.24.0 | 2026-06-05 | — | 修复 App 内短链接无法调用服务器 API 的问题 |
| — | 3.22.0 | 2026-06-05 | — | 修复短链接在微信/浏览器中点击无法打开 App 的问题 |
| — | 3.21.1 | 2026-06-05 | — | 优化分享功能，添加分享文字前缀 |
| — | 3.20.0 | 2026-06-05 | — | feat: v3.20.0 login acceleration - verify token before showing main UI |
| — | 3.15.1 | 2026-06-03 | — | 底部按钮改版：收藏/推荐/下载/电台登记 + i18n 翻译修复 + 推荐英文 Suggestion |
| — | 3.5.4 | 2026-05-28 | — | 备份 v3.5.4：AGC 自动增益、首页按钮、信息栏精简、无限滚动修复 |
| — | 3.2.57 | 2026-05-27 | — | 备份 v3.2.57：含字幕翻译功能（含 SubtitleBridge、Whisper 转录、设置开关等） |
| — | 3.2.51 | 2026-05-24 | — | 修复播放异常 + 移除诊断面板和语音搜索 |
| — | 3.2.37 | 2026-05-24 | — | 修复字幕翻译切换不及时 |
| — | 3.2.36 | 2026-05-24 | — | 修复'我的'页面播放后列表不刷新：playStation() 末尾统一刷新 displayFavoritesList() |
| — | 3.2.35 | 2026-05-24 | — | 字幕 Now Playing 更换：中文'倾听世界：'，英文'HEAR THE WORLD: ' |
| — | 3.2.34 | 2026-05-24 | — | 降低 HLS 分段超时：fragLoadingTimeOut 20s->5s，manifest/level 20s->10s，弱网快速跳过坏分段 |
| — | 3.2.33 | 2026-05-24 | — | 彻底修复'我的'页面列表缩短：displayStations()入口加全局守卫(currentLanguage===favorites时直接return)，修复setViewMode()在收藏页面调用displayFavoritesList() |
| — | 3.2.32 | 2026-05-24 | — | 修复天籁之音 HLS 卡顿：改进 HLS.js 错误重试逻辑，网络错误时自动刷新电台 URL（获取新 token），增加指数退避重试 |
| — | 3.2.31 | 2026-05-24 | — | 修复'我的'页面收藏列表缩短问题 (v3.2.31) |
| — | 3.2.29 | 2026-05-24 | — | fix(play): 修复播放中断+HLSError恢复+API重试+file协议manifest处理（v3.2.29） |
| — | 3.2.28 | 2026-05-24 | — | i18n: 修复下载弹窗及缓存管理中的硬编码中文（v3.2.28） |
| — | 3.2.27 | 2026-05-24 | — | i18n: 消除所有硬编码中文字符串（v3.2.27） |
| — | 3.2.22 | 2026-05-24 | — | fix(hls-cache): 修复 HLS 直播流下载停不下来的问题 (v3.2.22) |
| — | 3.2.21 | 2026-05-24 | — | 语言栏右侧加「下载管理」按钮，统一管理缓存音频 |
| — | 3.2.20 | 2026-05-24 | — | fix(web): 修复「我的」页面收藏列表计数不一致；loadFavorites 清理无效条目；displayFavorites 加 null 检查；enrichFavorites 放宽补全条件；版本号升 v3.2.20 |
| — | 3.2.19 | 2026-05-24 | — | fix(web): 语言栏「更多」按钮文字改为「更多语言」；版本号升 v3.2.19 |
| — | 3.2.18 | 2026-05-24 | — | fix(web): 列表/卡片按钮改为固定文字「列表/卡片」，不再动态切换；版本号升 v3.2.18 |
| — | 3.2.17 | 2026-05-24 | — | fix(web): 列表/卡片切换按钮改为文字版「列表/卡片」；版本号升 v3.2.17 |
| — | 3.2.16 | 2026-05-24 | — | fix(web): 缓存播放菜单根据播放状态动态显示暂停/恢复按钮；playCacheStation 支持 forceRestart 参数；版本号升 v3.2.16 |
| — | 3.2.15 | 2026-05-24 | — | fix(web): 去掉电台列表连接状态绿点；收藏星星缩小1/3（20px→13px，卡片16px→11px）；版本号升 v3.2.15 |
| — | 3.2.13 | 2026-05-24 | — | chore: 版本号升 v3.2.13 强制刷新缓存 |
| — | 3.2.12 | 2026-05-24 | — | chore: 版本号升 v3.2.12 强制刷新缓存 |
| — | 3.2.11 | 2026-05-24 | — | fix(web): 恢复 index.html UTF-8 编码 + 版本号升 v3.2.11 |
| — | 3.2.10 | 2026-05-24 | — | chore: 版本号升 v3.2.10 强制刷新缓存 |
| — | 3.2.9 | 2026-05-24 | — | chore: 版本号升 v3.2.9 强制刷新缓存 |
| — | 3.2.8 | 2026-05-24 | — | fix(web): 收藏横幅始终显示，版本号升 v3.2.8 强制刷新缓存 |
| — | 3.1.9 | 2026-05-23 | — | feat(web): CORS 受限域名 HLS 代理 + 版本号升级 v3.1.9 |

> 回填说明：2026-09-14 及以前的记录由 git 提交历史尽力回填。当时未记录 `versionCode`、
> 升级类型与发布方式（热更 / APK），故标记为 `—`；提交信息本身无描述或属早期 GBK 乱码
> 无法还原的，也记为 `—`。此后每条记录由 `bump_version.py` 自动插入，请补全"说明"列。


## 基础设施变更（CF / Worker / 域名路由，不计入 App 版本）

| 日期 | 组件 | 变更 | 验证 |
| --- | --- | --- | --- |
| 2026-11-06 | CF Worker `radio-pwa-edge` **cf-v2.6-resolve** | `globalbreezeradio.com/resolve/*` 从「301 → 腾讯机」改为 Worker Route 直连边缘：绑定 KV `STATION_KV`（id `b22349d…`），`/resolve/{uuid}` 实现「KV 命中即返回 + 未命中读穿透回源并 write-back（30 天 TTL，命中记录 >7 天后后台异步刷新）」。家服关机时云收藏仍可从边缘解析播放地址，前端无需改版（`proxy-config.js` 的 `cfResolveBase` 早已指向该地址） | `x-br-resolve: kv` 命中 200；冷 uuid 首次 `origin` 二次 `kv`；非 `/resolve` 路径仍 301；`/health` = cf-v2.6-resolve；gemini/models 路由 200 |
| 2026-11-06 | KV `STATION_KV` | 冷启动预热 895 条（云收藏口径 `user_favorites ⋈ stations`）；脚本 `server/push_catalog_to_kv.py` 重写为 scope=favorites 默认 + wrangler 4 JSON 数组格式 + `--push/--ttl` | `wrangler kv bulk put` Success，`kv key get` 见 `cached_at` 自愈字段 |
| 2026-11-06 | CF Worker 合并 | `proxy.breezeradio.com.cn` 的 Workers 自定义域从 `radio-proxy-cf`（cf-v2.0，2026-09-26 起未更新）改绑到 `radio-pwa-edge`（**cf-v2.7-edge**）。v2.0 与仓库代码逐函数比对：删除 0 / 改写 0，共有 `handleProxy` 仅多收听遥测 5 行 → 客户端行为不变，另获 `/resolve`、`/v1/*` 同域可用 | `/health`=cf-v2.7-edge；`/proxy/audio` 200 `audio/mpeg` 流式；HLS m3u8 分片重写为相对 `/proxy/audio?url=` 且分片 200 `video/MP2T`；`/resolve/<uuid>` 200 `x-br-resolve: kv`；`listening_active source=cf` 有新增行 |
| 2026-11-06 | 回滚保留 | 旧 worker `radio-proxy-cf` 脚本保留不删（已无域名/路由），回滚 = CF API 重新 create domain `proxy.breezeradio.com.cn → radio-proxy-cf`（约 30s） | `GET /accounts/…/workers/domains` 仅 3 条，均指向 radio-pwa-edge |
