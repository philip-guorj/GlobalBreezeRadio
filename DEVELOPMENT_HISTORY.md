# 寰宇听风 (BreezeRadio) — 开发历史与独特优势

> 一个面向全球华人的跨平台互联网电台聚合应用
> 当前版本：v3.34.0 | 构建数：171 | APK 大小：3.74 MB

---

## 一、开发历程

### 🚀 早期探索（v3.2.44 ~ v3.2.57，约 14 个版本）

项目从零搭建，确立了 **PWA + Capacitor 混合架构**：
- 基础电台播放（HLS.js + Web Audio API）
- 代理服务器方案解决 CORS 限制
- 电台数据从 radio-browser.info 采集
- 经历 APK 体积从 3.76 MB → 112.98 MB → 3.65 MB 的大起大落（Whisper 模型打包尝试后回退）

### 🎛️ 播放引擎升级（v3.3.0 ~ v3.4.1）

引入 Android 原生播放器，解决 Web 端音频限制：
- **ExoPlayer 原生播放器**：替代 Web Audio，支持更多流媒体格式
- **AGC 自动增益控制**：GainAudioProcessor 在 PCM 层面动态调节音量
- **四通道路由**：代理 → 直连 → Render 容灾，确保全球可达
- 开始生成 Google Play AAB 格式

### 👤 用户体系搭建（v3.5.0 ~ v3.6.1）

建立完整的用户生态：
- 邮箱登录/注册 + Token 认证
- 收藏同步（本地 ↔ 云端）
- 收听历史上报（`user_history` 表）
- 15 分钟自动同步机制
- v3.5.5~v3.5.9 经历 ProGuard 优化导致闪退的严重问题，最终修复

### 🌍 国际化与离线（v3.8.0 ~ v3.10.14，约 20 个版本）

用户体验大幅提升：
- **多语言支持**：中英文完整翻译，i18n 模块化管理
- **离线缓存系统**：基于 IndexedDB 的音频流缓存，支持 30min/1h/2h 下载
- **Service Worker**：APP 壳离线缓存，network-first 策略
- **设置面板**：音量稳定开关、AI 搜索开关、自动播放、定时关闭
- **手势操作**：边缘滑动返回、双击回顶
- v3.10 系列密集迭代 15 个子版本，打磨细节

### 🧠 AI 智能化（v3.11.0 ~ v3.16.0）

引入 AI 能力，让电台发现更智能：
- **AI 语义搜索**：自然语言搜索电台（"适合睡觉听的音乐"）
- **AI 电台推荐**：基于用户偏好推荐
- **AI 标签补全**：自动为电台生成多语言标签
- **音频内容分析**：ffmpeg FFT 帧级分析，语音/音乐分类
- **响度标准化**：ffmpeg volumedetect 测量，目标响度 -13 LUFS
- **短链接分享**：Base62 编码，7 天过期
- v3.15.0：Google Play 正式提报版本

### 📊 数据驱动（v3.20.0 ~ v3.29.0，约 15 个版本）

用数据驱动电台质量和用户体验：
- **连通性检测自动化**：异步并发检测所有电台流地址
- **慢速电台标记**：95%/99% 分位数延迟，自动标记 `is_active`
- **用户偏好计算**：基于收听/收藏历史计算音频特征偏好
- **AI 字幕**：Whisper 实时语音转录（AudioWorklet 三线程架构）
- **备用电台列表**：按语种分类，每月自动生成，服务器失联时离线使用
- **访问日报**：每日自动生成用户访问报告并邮件发送

### 🔧 持续优化（v3.30.0 ~ v3.34.0，当前）

打磨细节，完善生态：
- 卡片视图延迟数据+小绿点实时状态
- 独立播放器页面 `/live/{uuid}`
- 定时关闭功能（15/30/45/60 分钟滚轮选择器）
- **App 端收听历史上报**：通知栏停止时自动上报，日报可统计全端数据
- 多 AI Provider 支持（Groq/DeepSeek/NVIDIA/Gemini），自动故障切换

---

## 二、版本统计

| 阶段 | 版本范围 | 版本数 | 里程碑 |
|------|----------|--------|--------|
| 早期探索 | v3.2.44 ~ v3.2.57 | 14 | PWA + Capacitor 架构确立 |
| 播放引擎 | v3.3.0 ~ v3.4.1 | 5 | ExoPlayer + AGC 增益控制 |
| 用户体系 | v3.5.0 ~ v3.6.1 | 15 | 登录/收藏/历史上报 |
| 国际化 | v3.8.0 ~ v3.10.14 | 20 | i18n + 离线缓存 + 设置面板 |
| AI 智能 | v3.11.0 ~ v3.16.0 | 14 | AI 搜索/推荐/标签/音频分析 |
| 数据驱动 | v3.20.0 ~ v3.29.7 | 17 | 连通性检测/用户偏好/访问日报 |
| 持续优化 | v3.30.0 ~ v3.34.0 | 15 | 全端统计/多 AI Provider |
| **合计** | | **约 100 个版本** | 从 3.76 MB 到 3.74 MB，持续迭代 |

---

## 三、技术架构

```
┌─────────────────────────────────────────────────────┐
│                   前端 (PWA + Capacitor)              │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────┐ │
│  │ 电台管理  │ │ 用户认证  │ │ 离线缓存  │ │ 设置   │ │
│  │ 83KB     │ │ 54KB     │ │ 64KB     │ │ 64KB   │ │
│  └──────────┘ └──────────┘ └──────────┘ └────────┘ │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────┐ │
│  │ AI 搜索  │ │ 音频分析  │ │ 音量稳定  │ │ i18n   │ │
│  │ 13KB     │ │ 9KB      │ │ 8KB      │ │ 36KB   │ │
│  └──────────┘ └──────────┘ └──────────┘ └────────┘ │
├─────────────────────────────────────────────────────┤
│               Android Native (Java)                  │
│  ┌──────────────────────────────────────────────┐   │
│  │ ExoPlayer + GainAudioProcessor + AudioWorklet │   │
│  │ 前台 Service + MediaSession + 通知栏控制       │   │
│  │ 四通道容灾路由 + 收听历史上报                   │   │
│  └──────────────────────────────────────────────┘   │
├─────────────────────────────────────────────────────┤
│               后端 (FastAPI + PostgreSQL)             │
│  ┌──────────┐ ┌──────────┐ ┌──────────────────┐    │
│  │ API 服务  │ │ 管理后台  │ │ AI 服务 (多Provider)│   │
│  │ 76KB     │ │ 43KB     │ │ 19KB              │    │
│  └──────────┘ └──────────┘ └──────────────────┘    │
│  ┌──────────┐ ┌──────────┐ ┌──────────────────┐    │
│  │ 音频分析  │ │ 连通检测  │ │ 响度测量           │    │
│  │ 31KB     │ │ 8KB      │ │ 12KB              │    │
│  └──────────┘ └──────────┘ └──────────────────┘    │
├─────────────────────────────────────────────────────┤
│              自动化运维 (Crontab 12 项定时任务)       │
│  日报/备份/采集/检测/分析/偏好计算/备用电台生成       │
└─────────────────────────────────────────────────────┘
```

---

## 四、独特优势

### 🎯 1. 全球化容灾 + 数据驱动的电台质量体系

四通道容灾链（腾讯云代理 → 直连 → Render 代理 → 离线备用电台）确保全球可达；每个电台定期异步并发连通性检测，95%/99% 分位数延迟自动标记慢速电台；服务器端 ffmpeg 测量响度并预置增益，播放时 PCM 层面自动补偿，实现跨电台统一听感。

### 🧠 2. AI 全链路贯穿 — 从数据到体验

AI 不仅用于搜索推荐，而是贯穿全流程：语义搜索（自然语言找电台）→ 标签自动补全（中英文）→ 音频内容分析（ffmpeg FFT 帧级语音/音乐分类）→ 用户偏好计算（基于收听/收藏历史）→ 智能推荐。支持 Groq/DeepSeek/NVIDIA/Gemini 四 Provider 自动故障切换。

### 📱 3. 一套代码，全端覆盖 — 真正的跨平台

`www/` 目录 25 个 JS 模块同时驱动 PWA Web 和 Android App。Web 端用 HLS.js + Web Audio API 三节点处理链（DynamicsCompressor + AnalyserNode + GainNode），Android 端用 ExoPlayer 原生播放 + 前台 Service 后台持续播放 + MediaSession 锁屏/蓝牙控制。同一代码库无重复开发。

### 💾 4. 离线优先 + 极致轻量

IndexedDB 音频分段缓存（30min/1h/2h）+ HLS 直播流离线回放 + Service Worker APP 壳缓存 + 服务器失联时自动切换本地 Top100 备用电台列表。APK 仅 3.74 MB，纯原生 JS 零框架依赖，25 个模块按需加载。

### ⚙️ 5. 全自动化运维 — 零人工干预

12 项 crontab 定时任务覆盖：每日电台数据采集、连通性检测、响度测量、音频内容分析、用户偏好计算、备用电台生成、访问日报+邮件、数据库备份。从电台入库到质量评估到用户报告，全链路自动化。

---

## 五、关键数据

| 指标 | 数值 |
|------|------|
| 总构建版本数 | ~100 个 |
| 前端 JS 模块 | 25 个 |
| 后端 Python 模块 | 20 个 |
| 自动化运维任务 | 12 项 crontab |
| APK 大小 | 3.74 MB |
| 支持 AI Provider | 4 个（Groq/DeepSeek/NVIDIA/Gemini） |
| 数据库 | PostgreSQL，20+ 张表 |
| 支持平台 | Android 5.1+ / PWA Web / Google Play |
| 电台数据源 | radio-browser.info + 自建数据库 |
---

## 六、iOS 原生播放器桥（息屏后台续播，治本）

**问题**：iOS 端电台原走 WKWebView 的 HTML5 `<audio>`；息屏/后台时 iOS 节流 webview 媒体 I/O + 后台网络 → 直播流停供 → 网页看门狗（`_MAX_AUTO_RESUME_RETRIES≈10`，~20–45s）才自动重连恢复，表现为「息屏后暂停一段再重新播放」。Android 用原生 ExoPlayer 前台服务，无此问题。

**方案**：新增 `ios-native/RadioPlayerBridge.swift` —— 原生 **AVPlayer** 引擎 + `WKScriptMessageHandler`，注入 `window.RadioPlayer`（对齐 Android `AudioInterface` 的完整 JS 方法面）。网页 `stream-router.js` 的 `isNative = !!(window.Capacitor && window.RadioPlayer)` 一旦为 true，`getAudioUrl` 产出 `exoplayer://[direct://|tencent://]<url>`，`www/modules/player-core.js` 按前缀分发到 `RadioPlayer.play()`，改由原生 AV 播放，**后台不被节流**，息屏持续播放。

**要点**：
- `getAppVersionCode()` 返回 819（≥ `NATIVE_HLS_MIN_CODE`=761 → HLS 走原生路径，AVPlayer 原生解 .m3u8）。
- `buildUrl / needProxy / DOMESTIC_DIRECT_HOSTS / FOREIGN_HLS_HOSTS` 与 `android/.../AudioInterface.java` 逐项一致——**改代理/直连策略必须 Android / iOS 桥 / 网页三端同步**（历史教训：四处各写一份清单导致「两端策略相反」，见 AudioInterface 注释）。
- Android-only 方法（APK 下载/热更、通知栏图标位图、AGC/增益 DSP、诊断日志）在 iOS 桥里为安全 no-op 桩；音量 `setVolume` 真实现，`setGainDb` best-effort 折算 0..1。
- 状态回推：块式 KVO 监听 `AVPlayerItem.status/.error` → `evaluateJavaScript` 回填 `__brSetNativePlaying(playing)` / `__brNativePlaybackFailed()`，驱动网页 200ms 起播轮询（`_startExoPlaybackCheck`）与锁屏 Now Playing。
- 中断自愈：`AVAudioSession.interruptionNotification` 结束（来电等）自动 `setActive + play` 恢复；回前台同理。
- 接入：`AppDelegate.didFinishLaunchingWithOptions` 调 `RadioPlayerBridge.shared.activate()`（模板 `ios-native/AppDelegate.swift` 与实际编译 `ios/App/app/AppDelegate.swift` 双份一致）；`setup_ios.sh` 拷桥文件并幂等注入 `App.xcodeproj/project.pbxproj` 4 处条目（ID `F0A1B2C3D4E5F60718293A51/52`）。

**编译验证**：`xcodebuild build -workspace App.xcworkspace -scheme App -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO` → **BUILD SUCCEEDED**。

**⚠️ 真机验证清单（模拟器无声，必须真机）**：
1. 点任一直播/HLS 电台 → 图标应进入播放态（200ms 轮询 `isPlaying()` 确认 AVPlayer 起播）。
2. **核心验收**：播放中按电源键息屏 / 切后台 → 持续 30s+ 声音不中断（此前 ~20s 会暂停）。
3. 锁屏 Now Playing：标题/图标/播放暂停键正常（NowPlayingManager + 本桥状态回推）。
4. 来电 → 挂断后自动续播；切 App 回前台续播。
5. 换台（锁屏/耳机 next/prev）不卡。
6. 国内台（直连）与国外台（代理 / FOREIGN_HLS 直连）都能出声。

**屏幕熄灭/后台断流自动恢复（新增）**
- 现象：Moonrise Radio（国外渐进式 MP3，经 `/proxy/audio` 代理）屏幕熄灭/切后台后断流，AVPlayer EOS 后**永久停止**；凤凰卫视资讯台（直连）不受影响。与 Android ExoPlayer 前台服务不一致。
- 根因：progressive 流经代理隧道，iOS 背景节流/代理空闲断开导致流终止；原生侧无自动恢复。
- 修复：AVPlayerItem `.failed` 时原生自动重连 `3 × 3s`（`nativeRetryCount/maxNativeRetry`），超限后交 JS 看门狗（`_MAX_AUTO_RESUME_RETRIES=10 ≈45s`），还原「熄屏后暂停→自动恢复」体验。
- 验证：本章末「真机验证」。

**交付约束**：此桥为原生改动，**不能热更**，须 `cd ios/App && ./build_ipa.sh [--upload]` 出 IPA 走 App Store 发版（需自增 `CFBundleVersion`，见 build_ipa.sh 注释）。

**锁屏「正在播放」卡片与控制（6.12.10 ~ 6.12.17）**
- 现象：原生接管播放后，锁屏/控制中心的播放卡片整块消失；修好后卡片出现，但第二行固定显示「晚间新闻」、封面不随换台、无图标电台沿用上一台封面、首播时迷你播放条不亮。
- 根因与修复（逐条对应真机日志证据）：
  1. **卡片消失**：音频会话带 `.mixWithOthers` → 可混音会话无法成为系统 Now Playing 应用。改为纯 `.playback`（`AppDelegate` + 桥内 `activatePlaybackSession` 两处）。
  2. **卡片内容依赖网页 DOM**：原生播放时网页 `<audio>` 不再触发 play/pause，`NowPlayingManager` 无从刷新。新增 `setNativeNowPlaying(title:isPlaying:faviconURL:artist:)`，由桥在 `setStationName / setStationIcon / updateNotificationSubtitle / play / pause / stop / timeControlStatus` 变化时直供，并显式置 `MPNowPlayingInfoCenter.playbackState`。
  3. **第二行恒为旧节目名**：EPG `updateNotificationSubtitle` 只在节目切换时更新，换台不清。桥在 `setStationName` 时清空副标题，回落 App 名，等新台 EPG 再覆盖；`setNativeNowPlaying` 允许传空以清 `nativeArtist`。
  4. **迷你条首播不亮**：桥只在 `AVPlayerItem.status == readyToPlay` 推状态，而直播流是「readyToPlay（仍 waiting）→ playing」，JS 永远收到 `playing=false`。改为按 `timeControlStatus` 变化推（playing→true，paused→false，waiting 不推，避免缓冲闪暂停）。
  5. **封面不跟台**：① 仅把 `lastArtwork` 置 nil、`nowPlayingInfo` 字典里的旧 artwork 未移除；② 换台瞬间网页 canvas 的**上一台**封面迟到并覆盖；③ 一次播放连写 5 次 nowPlayingInfo，iOS 忽略重复 artwork 更新。修复：换台显式 `removeValue(forKey: MPMediaItemPropertyArtwork)`、canvas 下发带电台名校验丢弃过期封面、写入签名去重。
  6. **无图标电台沿用上一台封面**：`stationFavicon` 是全局变量，`setStationName` 与 `setStationIcon` 是两条异步消息，中间刷新用旧 favicon 取了上一台的图。修复：`setStationName` 到即清空 favicon；`setStationIcon` 消息带电台名，原生不匹配直接丢弃。
  7. **观感拖泥带水**（闪上一台/闪 App 图标）：占位图顶得太早、真图来得太慢。改为**缓存优先**（启动后台预取前 80 个电台图标落盘，命中即同步换图）+ 无缓存时给真图 **1.5s 宽限期**，超时才顶 App 图标占位。
- 取证：`NowPlayingManager` 全部日志经 `RadioPlayerBridge.slog()` 落 `Documents/rp.log`（`devicectl device copy from --domain-type appDataContainer` 取回），不依赖 console 抓取。
- 验证（iPhone 12 mini / 6.12.17）：锁屏卡片出现且播放/暂停/上下台可用、播放持续；切台封面一次到位；无图标台显示 App 图标。
