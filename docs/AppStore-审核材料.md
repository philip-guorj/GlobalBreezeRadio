# 寰宇听风（GlobalBreezeRadio）App Store 审核材料

> 更新日期：2026-10-18 ｜ 对应版本：iOS 6.4.11（versionCode 与安卓共用版本号纪律）
> 用途：向苹果审核团队说明产品功能、数据来源、AI 使用方式、用户数据处理与儿童管控；同时供开发者自查审核风险项。
> 本文档基于仓库代码事实整理（文末附来源文件），服务器 IP 一律用 `<SERVER_IP>` 占位，真实值仅存于本地 `.env`。

---

## 一、产品概述（供审核员快速了解）

**寰宇听风（GlobalBreezeRadio ）** 是一款全球网络电台收听应用：聚合来自公开电台目录（Radio Browser 等）的全球电台，提供商内用户播放、搜索、收藏、收听历史、节目单（EPG）、AI 语义搜索与个性化推荐。

- **审核名称**：寰宇听风；Bundle ID：`BreezeRadio`（iOS，与 ASC 后台务必一致；Android 侧为 `com.globalbreeze.radio`）
- **最低 iOS 版本**：15.0
- **建议年龄分级**：4+
- **隐私政策 URL**：`https://breezeradio.com.cn/privacy/`（App 内「我的 → 🔒 隐私协议」打开同一地址；在线政策全文含中英双语：`releases/Google Play/privacy_policy.html`）
- **出口合规**：Info.plist 已声明 `ITSAppUsesNonExemptEncryption = false`
- **权限申请**：App **不申请**任何敏感权限（无麦克风、相册、定位、通讯录、通知）；仅使用系统音乐后台播放能力（`UIBackgroundModes: audio`）
- **推送**：当前版本无推送通知（无 APNs 注册代码）
- **数据收集最小化**：不收集密码（无密码账号体系）、不接入任何第三方广告 SDK、无跨 App 追踪
- **为什么要做这个软件：**做为一个重度的收音机爱好者，同时也是英语的使用者，几十年来，我使用了众多收音机，也安装了多种手机收音机APP。我发现这些APP往连接性不好，有的充满了广告，导致用户体验太差。所以我就萌生了自己做APP的想法，做好后与一些朋友分享，得到他们的支持。我想把这个APP分享给更多的全球收音机的爱好者，让他们用简单的方式收听到全球各地高质量的声音。
- ---

## 二、功能总览与页面结构

App 为原生壳（Capacitor）+ 前端单页应用（无框架原生 JS），共 6 个页面 + 2 个全局组件：

| 页面 / 组件 | 功能 |
|---|---|
| **主页（home）** | 电台热榜轮播、场景歌单、AI 推荐「猜你喜欢」（顶部「继续收听」快捷条直达最近收听）；顶部栏目标签：推荐 / 收藏 / 历史（历史为首页内视图） |
| **搜索（explore / search）** | 探索页（2026-11-06 起并入原分类页）：按大洲、国家、省份、语种、场景（助眠/冥想/通勤等）、内容分类（约 30 类：新闻、音乐、摇滚、爵士、儿童、无损等）、音乐流派（音乐磁贴二级下钻）组合筛选；支持普通关键词搜索与 AI 语义搜索 |
| **下载 / 录音（recording）** | 管理下载缓存的电台音频与录音功能 |
| **我的（mine）** | 账号信息、会员订阅、邀请码、界面语言（中/英）、收藏云同步、收听累计时长 Top10、定时关闭、自动播放、音量稳定、配色、隐私协议、版本更新、关于 |
| **历史（history）** | 收听历史（本地 + 云端合并展示） |
| **浮动播放详情页 + 迷你播放条** | 播放控制、电台简介（AI 生成）、当前节目字幕、AI 电台简介、分享（短链）、音质徽章 |
| **电台登记表单（station-register）** | 用户可提交新电台信息，进入服务端审核队列，审核通过才入库展示 |

设置项还有：定时关闭（15/30/45/60 分钟，到点自动停止播放并可退出 App）、自动播放、音量稳定（均衡增益）、省流量模式。

---

## 三、设计与技术实现概要

- **架构**：iOS 原生壳（Capacitor WebView）承载 PWA 前端，后端为自建 API（FastAPI + PostgreSQL，部署于 `<SERVER_IP>`）。
- **音频方案**：标准流用系统 `<audio>` 元素；HLS 流用内嵌 hls.js（MSE）；Android 原生壳另有 ExoPlayer 路径。
- **后台播放与锁屏控制（iOS 重点）**：
  - `UIBackgroundModes: audio`；启动即配置 `AVAudioSession (.playback, .mixWithOthers)`（`AppDelegate.swift`）
  - `NowPlayingManager.swift`：写入 `MPNowPlayingInfoCenter`（锁屏标题/电台图标/实时流标志），注册 `MPRemoteCommandCenter` 播放/暂停/切歌命令 → 转发到前端播放核心
  - Apple Watch 侧有收藏/播放状态同步桥（`WatchConnectivityManager.swift`）
- **稳定性**：内置播放看门狗（起播 6s 无数据自动切换出口；卡顿 15/30s 切换容灾出口；连续失败判定台源失效并明确提示「该电台信号已中断」），断线自动重连与手动暂停后的自动续播。
- **内容加载**：电台流地址直连电台源站；音频图标与部分流量经自建代理出口；无第三方统计/广告 SDK。

---

## 四、电台是如何搜集的

App 内电台内容来自**第三方公开目录 + 用户提交 + 服务端自动巡检**，三层管线：

1. **公开目录拉取（主体来源）**：`server/fetch_stations.py` 定时从 Radio Browser（radio-browser.info，一个开源的全球电台目录项目）官方多台镜像服务器拉取，覆盖：各国全量、全球热门 topclick、按标签主题、24h 增量变更、新增电台。
2. **质量过滤与去重**：自动剔除——探测失败的电台、无名/无 URL、码率低于 48kbps 的条目；以官方 `station_uuid` 为主键 UPSERT 去重；用户重复提交同名/同流地址返回 409。
3. **可达性与真实性验证**：
   - `check_connectivity.py` 异步并发探测流地址延迟（`delay_ms`）
   - `verify_audio.py` 用 **ffmpeg 实际解码 8~15 秒音频，以"能解码出声音"为唯一合格判据**（`lastcheckok`），检测到持续静音（`audio_type='silence'`）即判死——杜绝"假在线"电台
4. **音频内容分析**：`analyze_audio_content.py` 对采样做 FFT 分析，产出内容类型（语音/音乐/混合/静音）、能量、语速（音节/分钟）等特征，用于后续筛选与推荐（见第六节）
5. **图标抓取**：`icon_fetcher.py` 抓取电台 favicon、转存为 PNG 落盘，避免每次请求源站；含"把音频流误当图片"的魔数防护
6. **内置电台**：`generate_builtin_stations.py` 按语种每月从自有库精选（英语 Top40 + 热门语种各 20 + 强制中文），只取 `lastcheckok=true` 且延迟 ≤3s 的台，打包进 App 作离线兜底（`www/stations_data.js`）；每日巡检脚本抽测延迟并邮件报警
7. **用户提交通道（UGC 面披露）**：导航内电台登记表单（`www/station-register.html`）只收集**电台元数据**（名称、流地址、国家、语言、编码、码率、标签、时区），不涉及任何个人内容；提交内容经：
   - 关键词黑名单过滤（赌博/色情/毒品等中英文词，命中即拒绝）
   - 流地址可播性机器验证
   - 人工审核状态（`station_submissions` 表 pending → approved/rejected）
   
   用户之间**互不可见**彼此提交与收听内容，无社交/聊天功能。

---

## 五、电台节目单（EPG）是如何获取的

优先级从高到低的分层来源（`server/epg_fetcher.py` / `epg_adapters.py` / `epg_bbc_update.py`），结果缓存到 `station_schedules` 表：

| 层 | 来源 | 说明 |
|---|---|---|
| ① 结构化源 | AzuraCast 原生 API | 支持 AzuraCast 的电台的官方节目表 |
| ② 结构化源 | 蜻蜓FM API、Sveriges Radio 官方 API、Radio-Browser | 公开节目数据 |
| ③ 官方页面 | BBC Schedules 页面 JSON-LD | 定时回填解析 |
| ④ "正在播"实时 | 流的 ICY 元数据 → 大台专属适配器 | 迷你播放条/锁屏实时显示当前节目与歌名 |
| ⑤ AI 兜底 | 无结构化源时，抓电台**官网节目单页面 HTML**，交给大模型按严格约束提取 JSON | 结果标记 `source='ai_extracted'` 落库（见第八节） |

用户侧入口：电台详情页/迷你播放条的「当前节目」（`/api/v1/station/{uuid}/epg-now`）与 `/schedule` 节目表接口；另支持法定假日的特别节目单切换（`/date-status`）。

---

## 六、各页面 / 各栏目下的电台是如何筛选出来的

所有列表、搜索、探索、推荐接口**一律强制** `is_active=true` 且非静音台（`lastcheckok`），即已被系统验证可播的电台才会出现。

| 栏目 | 数据来源与筛选规则 |
|---|---|
| **推荐（猜你喜欢）** | 个性化推荐引擎（`server/recommendation.py`）：① 用户画像——收听时长（对数加权）+ 收藏加权 + 30 天半衰期衰减，权重摊到电台标签与语言；② 主召回——画像标签匹配候选；③ **协同过滤补全**——参考与你有共同收听/收藏的其他用户的常听台；④ 冷启动兜底——纯热门台。部分结果由 AI 重排并给出推荐理由 |
| **收藏 / 历史** | 用户自选数据，不参与筛选；登录后云端同步（VIP 功能） |
| **分类磁贴 / 探索页** | 标签关键词映射到约 30 个内容分类（新闻/谈话/音乐/摇滚/爵士/古典/运动/**儿童**等）；场景类（如助眠、学习、通勤）用词边界正则匹配并**反向排除激烈流派**；「无损」类仅保留码率 ≥320kbps 或 FLAC/ALAC/WAV 的台；可叠加国家/省份/语种/关键词组合过滤；排序支持热门（clickcount）与优质（热门+低延迟） |
| **热榜轮播** | `generate_ranking.py` 每 6 小时用**近 7 天全平台真实收听时长**（匿名日志 ∪ 用户历史）预计算 Top10，`/api/v2/ranking` 读缓存 |
| **搜索页** | 先查本地索引，未命中再查服务器库（国家/语言/标签 AND 组合，默认按热门排序）；**AI 语义搜索**（VIP）支持自然语言，如"适合开车听的摇滚电台"（见第八节） |
| **离线兜底** | App 打包的内置电台 JSON（精选语种在线台） |

排序用的两个热度信号：Radio Browser 官方点击计数 `clickcount` 与本 App 真实收听时长。无任何商业竞价排序。

---

## 七、电台卡片上的信息含义

**列表行卡片（主列表、搜索结果、历史）自上而下/自左到右：**

| 元素 | 含义 |
|---|---|
| 电台 Logo | 电台 favicon（三级回退：固化图标 → 按需代理 → 通用默认图标） |
| 在线状态圆点 | 绿=低延迟在线；橙=中等延迟；红=高延迟；实心灰=探测离线；空心灰=数据过期（避免"假在线"）。判定基于全库延迟动态分位数+最近探测结果（36h 数据新鲜度窗口） |
| 🔥 火焰 + 数字 | 热度：全库热门度（≥5 万双火、≥1 万单火）+ 收听人次（万缩写） |
| 🇨🇳 国旗 emoji | 电台所在国家/地区 |
| 🌐 语言 | 电台播报语言 |
| 🤖 一句话 | **AI 推荐理由**（仅 AI 推荐结果展示，说明"为什么推荐给你"） |
| 📦 图标 + 区间 | 已下载可离线播放的缓存片段 |
| ★ / ☆ | 收藏/取消收藏按钮 |

**探索页磁贴卡片额外有：**
- **时段染色时间条**：按电台本地时区着色，直观显示当地昼夜时段（一眼判断这是早新闻台还是深夜音乐台）
- **音质徽章**（播放页电台名后）：`LL`=无损（≥320kbps 或 FLAC）；`HQ`=高音质（AAC/OPUS 或 ≥192kbps）
- **语速徽章**：慢 / 中 / 快（按内容分析出的语速音节/分钟分位划定），帮助用户挑选新闻/听力练习台

---

## 八、AI 是如何接入和发挥功能的

**接入方式**：自建 AI 服务层 `server/ai_service.py`，走 **OpenAI 兼容协议**，配置了多家第三方大模型服务商的**自动故障切换链**（agnes → groq → google → togetherai → 智谱 GLM 兜底），任一服务商异常自动降级，**AI 全部不可用时所有功能自动回退到传统规则/搜索逻辑，App 主流程不受影响**。

**AI 在产品中的所有用途（全量披露）**：

| # | 用户可见功能 | 流程与隐私边界 |
|---|---|---|
| 1 | **AI 语义搜索**（搜索页，VIP 功能） | 用户输入自然语言 → 模型提取筛选意图（标签/国家/语言/台名关键词）→ 服务器数据库查询 → 模型对候选排序并给 ≤10 字推荐理由。 限制说明：仅电台元数据参与；非会员有每日次数配额 |
| 2 | **AI 个性化推荐重排** | 候选 ≥3 时，把「用户偏好标签 + 最近收听电台名的画像摘要」交给模型重排并附推荐理由。发给模型的只是**画像摘要，不含原始收听明细、不含可识别个人身份信息** |
| 3 | **AI 电台简介 / 字幕** | 把电台名称/国家/语言/标签等元数据交给模型，生成一句话简介与双语字幕，缓存 24h；有中文内容占比质检与熔断降级 |
| 4 | **AI 提取节目单** | 无结构化节目数据源时，抓电台官网节目单页面 HTML，让模型按严格约束只返回 JSON 数组（防止自由发挥），结果落库标记 `ai_extracted` |
| 5 | （后台离线）**AI 标签补全** | 给无标签电台生成 2-4 个英文标签，增强分类检索；不对用户直接可见 |
| 6 | （后台）翻译、支付凭证文字识别 | 内部运营/客服辅助用途 |

**AI 内容治理**：模型不生成对话式聊天内容、无 AI 语音合成；所有模型输出按用途固定结构化（JSON/定长字段），异常输出会被校验拒绝并回退非 AI 逻辑。

---

## 九、用户信息是如何搜集、使用和保护的

### 9.1 收集哪些信息（最小化清单）

| 信息 | 目的 | 存储 |
|---|---|---|
| **昵称 + 邮箱**（无密码） | 登录标识、找回支持 | `users` 表；**不收集密码**（登录即生成随机 token，服务端不存任何密码/验证码） |
| **随机设备号 device_id**（本地生成的 UUIDv4，存 localStorage） | 未登录时记录收听历史与推荐画像、限流配额 | `listening_anon_log` / 请求参数 |
| **收听历史**（电台、时长、时间） | 用户查看自己的历史、生成推荐 | 登录后 `user_history`；匿名走 `listening_anon_log`（按 IP+电台+6 分钟窗口合并去重） |
| **收藏与收藏分组** | 云同步（VIP） | `user_favorites(_groups)` |
| **IP 地址** | 匿名收听日志去重合并、安全防滥用 | 日志字段，不用于对外画像 |
| **产品埋点**（页面访问、功能事件） | 改进产品 | 保留期：页面浏览 180 天、功能事件 365 天 |

**明确不收集**：密码、手机号、精确地理位置、通讯录、照片、广告标识符；无第三方广告/分析 SDK，无跨 App 追踪。

### 9.2 使用方式

收听数据只用于：用户自己可见的历史/统计、个性化推荐、产品健康度（探测延迟众包）与排行榜（聚合统计，非个人层面展示）。推荐画像发给 AI 的仅为摘要标签（见第八节）。

### 9.3 保护措施

- 无密码体系：不存在密码泄露面；登录 token 有效期 365 天，多设备各自独立 token，过期自动清理
- 匿名记录不含邮箱/姓名；登录后匿名历史**并入**账号做连续体验（保留幂等标记，不外显）
- 传输全程 HTTPS；音频流代理出口不落盘用户数据
- 未成年人：**不面向 13 岁以下儿童收集任何信息**（隐私政策已声明）
- 用户可申请导出/删除数据：隐私政策承诺联系邮箱即可删除账户及关联数据（当前为人工客服通道，见第十五节风险项）

---

## 十、用户是如何登录、播放和暂停收听的（审核员操作指南）

### 登录（可选）

1. 首次进入 App 弹出登录卡：**只需昵称 + 邮箱**（无密码、无验证码），或点「跳过登录」以游客身份使用全部核心播放功能（3 天内不再弹）
2. 登录后解锁：收藏云同步、跨设备历史合并、会员权益
3. 退出：「我的 → 账号卡片右上角红色退出登录按钮」，退出前自动同步收藏

### 播放 / 暂停

1. 主页/探索页点任一电台卡片 → 底部出现迷你播放条并开始播放；进入浮动播放详情页可看当前节目字幕、AI 简介、分享
2. **播放/暂停**：详情页播放按钮，或点迷你播放条（同一电台再点一次即暂停/恢复）；卡顿/断网自动重连，容灾出口自动切换，台源失效有明确 toast 提示
3. **后台/锁屏**：退到后台或锁屏继续播放，锁屏显示电台名与图标，锁屏遥控（播放/暂停）可用——iOS 由 `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter` 实现，安卓由前台服务通知栏实现
4. **定时停止**：我的 → 定时关闭（15/30/45/60 分钟），到点自动停止并（可选）关闭 App
5. 全部播放为流式收听，无换源/破解功能

---

## 十一、儿童使用的风险管控

**定位与分级**：App 回答苹果年龄问卷建议 **4+**：无成人主题设置、无不健康内容推送、无真人社交、无 UGC 动态可见、无广告、无外链商城（隐私政策页为唯一外链，且经系统浏览器打开，不存在实测绕过）。

**当前管控措施：**

- 无社交/聊天/评论功能，用户间无可见交互
- 用户提交表单仅收电台元数据，且必须通过关键词黑名单 + 流验证 + 人工审核才可能展示
- 「儿童」仅为电台内容分类标签（方便按需收听），非功能入口
- 不收集 13 岁以下儿童信息；登录需要用户提供邮箱（建议家长协助）
- 收听内容全为广播电台直播流，不缓存成人内容，无成人内容推荐加权
- 中文台另有展示层地区白名单过滤（`_ZH_REGION_WHITELIST`），缩小不良内容暴露面

**已知边界（如实说明）**：电台音频为第三方实时直播，App 无法逐秒审核直播内容；已通过"源站验证 + 黑名单登记 + 人工下架（管理后台）+ 停播关键词自动下架"的机制治理；建议后续补充（见第十五节）：内容举报按钮与一键屏蔽电台。

---

## 十二、会员（订阅）说明 —— 3.1.1 合规

- iOS 端唯一付费路径为 **App Store 内购自动续订订阅**（商品 `BreezeRadio_Yearly` 年订阅），购买走 `cordova-plugin-purchase`，收据由**服务端向 Apple verifyReceipt 校验**后发放权益
- 提供「**恢复已购**」按钮
- **购买不要求注册（App Store 5.1.1(v)）**：权益有两种归属 —
  - **账号级**（已登录购买）：写入 `user_entitlements`，换设备登录同账号即恢复
  - **设备级**（未登录直接买）：写入 `device_entitlements`，本设备有效；用户可随时**可选**登录，登录后自动调 `/api/v2/iap/apple/attach` 把权益绑定到账号，从而跨设备使用
- 服务端另有 App Store Server Notifications V2（退款/续订/撤销自动同步，账号级与设备级一并处理）与主动对账接口，防旧收据续命
- **iOS 不出现任何第三方支付入口**：微信扫码开通通道明确仅 Android/Web（`isSupported()` 排除 iOS），邀请码为服务端发放的免费额度，不涉 iOS 内支付
- 免费用户与会员的差异：每日 AI 搜索次数、搜索/分类结果条数、收藏云同步（当前门控开关默认关闭，实际全量放行）
- 版本更新入口在 iOS App 内**不显示**（避免 App 外更新指引）

---

## 十三、App 更新机制说明

- 清单 `app-version.json` 含 `versionCode / iosStoreUrl` 等字段；**iOS 无应用内热更新桥**（不含 Android 原生插件），前端不会下载任何可执行/资源包覆盖 App——iOS 更新完全走 App Store，不存在 3.3.2 风险
- App 内仅做版本信息展示，iOS 已隐藏更新卡

---

## 十四、审核员建议测试路径（Demo 素材）

1. 冷启动 → 弹登录卡 → 选择「跳过登录」→ 即可浏览/播放（验证游客可用性）
2. 主页点任一电台 → 试播放/暂停、锁屏遥控、后台播放
3. 探索页选国家/分类 → 点在线状态绿点电台（延迟最低，出声最快）
4. 搜索页搜关键词；VIP 账号可试 AI 搜索"适合孩子听的古典音乐电台"
5. 我的 → 定时关闭 → 验证到点自动停止
6. 如提供 demo 账号：`<DEMO_EMAIL>`（由运营在 ASC 审核备注中填写，本仓库不录入）

---

## 十五、遗漏项自查状态（v6.5.0 已修补）

以下风险项已在本版本 **6.5.0** 中修补并部署（三端）：

| # | 风险项 | 修复方式 | 部署位置 |
|---|---|---|---|
| ✅1 | 账号删除功能（5.1.1(v)） | `POST /api/v2/me/delete-account` + 前端注销弹层（输入 DELETE 双确认）+ 「我的」页「注销账号」按钮 | 沙箱后端 / 沙箱网站 / iOS 真机已装 |
| ✅2 | 内容举报渠道（1.2 内容治理） | `POST /api/v1/stations/report` + 播放页「举报」按钮 + 弹层（匿名可用，同设备同台幂等）+ admin 后台跟进 | 同上 |
| ✅3 | PrivacyInfo.xcprivacy | 新增 iOS 工程隐私清单（UserDefaults CA92.1，不追踪，数据收集声明） | 新产物 `ios/App/App/PrivacyInfo.xcprivacy`，已打进 Xcode 工程 |
| ✅4 | Bundle ID 对齐 | `.env` 的 `BR_APPLE_BUNDLE_ID` 改为 `BreezeRadio`（与 iOS 工程分发描述文件一致）；两端服务重启生效 | 已推送至 `.env` + `.env.bak.*` 备份 |
| ✅5 | 用户协议/EULA | 新增 `www/user-agreement.html`（中英双语）+ 「我的」页「用户协议」卡片入口 | 沙箱 / iOS 真机 |
| ✅6 | App 隐私问卷答案映射（ASC 填写） | 代码事实已具备，材料第九节有明细可直接填报（邮箱→App 功能；设备标识符→App 功能；使用数据→App 功能；**不用于追踪**） | — |
| —7 | Demo 测试账号 | 本次 e2e 验证已建 `br-review-fix-test@example.invalid`（uid=417），已随注销一起清理。如仍需要给审核员演示 VIP 功能，请在 ASC 备注新建只读账号 | |
| —8 | 家长控制 | 未新增（4+ 分级不强制要求），但已通过成人词过滤作兜底 | |
| ✅9 | 「儿童」分类未选育 | 硬过滤覆盖：API `/explore?category=kids` 对 name + tags_enriched 两列做成人/赌博词宽杀 | 沙箱后端 |

**本次新增后端部署脚本**（含预检 / 备份 / 回滚 / 冒烟保护）：`scripts/deploy_review_fix.py`、`server/apply_station_reports_sql.py`

**已验证**：
- 后端冒烟：注销 401/400 ✓、举报 200/400/幂等 ✓、儿童分类 200 ✓
- 服务端 DB 终核验：users / favorites / anon_log 删除前后行数为 0/0/0 ✓
- auth/check：注销前 `status:ok` → 注销后 `status:invalid` ✓
- iOS 真机已安装（bundle=BreezeRadio），PrivacyInfo 确实在 `.app` 内
- 沙箱网站 http://dev.breezeradio.com.cn/ 上线 6.5.0（zipMd5=d86518ee）
- 沙箱 APK 已在 `dev.breezeradio.com.cn/breezeradio-sandbox.apk?v=1000` 可下载

## 十六、2026-10-27 复审反馈（6.7.26/1060）修复

| 反馈项 | 处理 | 证据位置 |
|---|---|---|
| **5.2.3 第三方内容授权** | 出具《内容来源与合规说明》回复信 + 附件清单；App 内用户协议扩写「内容来源与免责」「权利保护与下架（版权投诉）」两节 | `docs/AppStore-5.2.3-回复与证据.md`、`www/user-agreement.html:27-46` |
| **5.1.1(v) 强制注册才能购买** | 购买与注册解耦：未登录可直接购买（设备级权益），登录后可选绑定到账号跨设备同步；购买流程删除登录拦截 | `server/migrate_device_entitlements.sql`、`server/entitlement.py`（`device_entitlements` / `attach_device_subscription_to_user`）、`www/entitlement.js`、`www/iap-apple.js`、`www/vip-wechat.js` |

新增接口：
- `POST /api/v2/iap/apple/attach`（设备级权益 → 账号）
- `POST /api/v2/iap/apple/verify` 支持匿名（`scope: device`）
- `POST /api/v2/vip/wechat/submit` 支持匿名
- `GET /api/v2/me/entitlement?device_id=` 返回 `device_level`

自测（本地，mock DB / 无依赖）：
- `python3 server/test_device_entitlement.py` → 16/16 通过（含防收据跨设备复用、跨账号拒绝迁移、撤销联动）
- `node tests/manual/device-entitlement.check.js` → 10/10 通过（含「未登录点购买不再弹登录页」）

沙箱验证（2026-10-27，`https://dev.breezeradio.com.cn/?sb=<token>`，6.12.0/1132）：
- 数据库迁移已执行（device_entitlements 建表、vip_payment_proofs.user_id 可空）
- 匿名 `verify` 返回 400（收据校验失败）而非 401 → 购买不再要求登录
- 匿名 `reconcile`/`wechat submit` 不再 401；`attach` 未登录仍 401（预期）
- 造设备级权益后 `/me/entitlement` 返回 `vip:true, device_level:true`
- `/api/v1/stations?offset=40`：游客 0 条、设备级会员 50 条 → 付费用户正常解除限额
- 生产只读复查：`br-api` active、`/api/v1/stations` 200（DDL 纯增量未影响线上）

## 附：事实来源文件

- 前端：`www/index.html`、`www/page-router.js`、`www/modules/player-core.js`、`www/station-renderer.js`、`www/station-media.js`、`www/category-tiles.js`、`www/user-auth.js`、`www/entitlement.js`、`www/iap-apple.js`、`www/vip-wechat.js`、`www/settings.js`、`www/i18n-manager.js`
- 后端：`server/api_server.py`、`server/auth_api.py`、`server/entitlement.py`、`server/recommendation.py`、`server/ai_service.py`、`server/epg_fetcher.py`、`server/fetch_stations.py`、`server/verify_audio.py`、`server/check_connectivity.py`、`server/analyze_audio_content.py`、`server/generate_builtin_stations.py`、`server/generate_ranking.py`、`server/migrate_*.sql`
- iOS：`ios/App/app/Info.plist`、`ios/App/app/AppDelegate.swift`、`ios/App/app/NowPlayingManager.swift`
- 政策：`releases/Google Play/privacy_policy.html`（线上 `https://breezeradio.com.cn/privacy/`）
