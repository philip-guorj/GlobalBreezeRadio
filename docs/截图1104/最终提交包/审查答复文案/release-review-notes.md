# App Store 审核说明 — Notes for Review（v6.18.8 / build 1285）

> 提交版本：v6.18.8 (构建号 1285) ｜ 审核日期：2026-11-05 ｜ 审核设备：iPad Air 11-inch (M3)
> 本文件内容直接粘贴到 App Store Connect → App Review Information → Notes。

## 1. 应用是什么

「寰宇听风」（GlobalBreezeRadio）是一款**网络电台收听工具**，不是音视频点播或流媒体内容平台。核心能力：

1. 展示电台的公开元数据（台名、台标、国家、语种、码率、节目单）；
2. 用户点击时，系统播放器直接连接该电台自己对外公开的直播流地址；
3. 提供搜索、分类、收藏、节目单展示与个性化推荐。

## 2. Guideline 5.2.3 — 第三方内容授权（Legal）

### 2.1 内容来源

- 电台目录来自 **Radio Browser**（https://www.radio-browser.info），一个开源、社区维护的全球电台公开目录，其数据接口公开且免费提供（无需密钥、无商业授权门槛）。
- 音频由电台运营方自己的服务器实时播出；我们的服务器只做**流式转发**：不写入磁盘、不留存音频文件、不建立内容库、不提供点播目录。
- 我们**不提供**受版权保护的音乐点播、专辑、歌词、影视内容，也不做任何 DRM 绕过。

### 2.2 权利保护与下架机制

- App 内提供「举报电台」入口（播放页 → 举报，可选原因含「版权问题」），匿名可用；
- 权利人可通过 feedback@globalbreezeradio.com 提出下架请求；
- 收到有效通知后 **24 小时内**下架并在服务端标记屏蔽，后续巡检不重新上架。

### 2.3 附件

1. `radio-browser-api-terms.png` — Radio Browser 公开接口条款页截图
2. `user-agreement-source-disclaimer.png` — App 内用户协议 §2「内容来源与免责」（已移除下载条款）
3. `user-agreement-rights.png` — 用户协议「权利保护与下架」章节
4. `stream-url-examples.txt` — 3-5 个电台流的公开地址示例
5. `app-report-station.png` — App 内「举报电台」弹层截图
6. `radio-browser-attribution.png` — App 内展示数据来源位置
7. `rights-attestation-CN.md` / `rights-attestation-EN.md` — 正式权利声明（中英）
8. `lawyer-opinion-draft.md` — 律师法律意见书（待签字）
9. `ios-lockscreen-nowplaying.png` — iOS 锁屏 Now Playing（4.2 直接证据）

## 3. Guideline 5.2.3 — 音视频下载（IP）

**本应用不提供、也不曾提供第三方音频的下载、缓存、录制或保存功能。**

- 音频仅以流式方式在播放时实时传输，不写入设备存储、不建立离线缓存、不生成任何音频文件。
- 用户协议已更新：删除「下载 / 录音功能」条款，新增「本应用不提供第三方音频的下载或保存功能」条款（中英双语）。
- 登录页 VIP 特性列表已移除「离线下载」条目。
- 代码级证据：grep 导出链（_exportDownload / _downloadBlob / _blobFromCacheEntry / _injectId3Tags / 导出MP3 / showCachePicker / getCacheInfo / _brCachingStations / BreezeRadioCache）全部 0 命中；cache-system.js / recording-manager.js / export-data.js 已删除。

## 4. Guideline 4.2 — 原生化证据

| 能力 | 模块 | 机制 |
|---|---|---|
| 后台音频 | NowPlayingManager.swift | UIBackgroundModes = audio, AVAudioSession .playback |
| 锁屏/控制中心 | NowPlayingManager.swift | MPRemoteCommandCenter + MPNowPlayingInfoCenter |
| 原生播放桥 | RadioPlayerBridge.swift | WKScriptMessageHandler，Web URL 分派到 AVPlayer |
| 麦克风 | station-categories-3.js | getUserMedia({audio}) + MediaRecorder（语音搜索，仅转写，不存储） |
| 推送/本地通知 | AppDelegate.swift | Capacitor Push |

## 5. Guideline 5.1 / 2.5.14 — 隐私/权限

- Info.plist: NSLocationWhenInUseUsageDescription（IP 定位，无原生 GPS）
- Info.plist: NSMicrophoneUsageDescription（语音搜索）
- 购买页隐私提示卡：语音搜索录音仅用于转写，不存储；登录仅用于同步权益

## 6. Guideline 2.1 — Demo 账号

- 邮箱：demo2@apple.pass
- 昵称：appletest2
- 登录方式：邮箱 + 昵称，**无密码**
- VIP 状态：已过期（expires_at = 2026-11-01），用于验证自动续订订阅购买流程
- 免费/未登录态：直接打开 App 不登录，可收听首页基础电台与进行基础搜索

## 7. Guideline 2.3 — 截图

- 截图反映当前版本（6.18.8）的实际使用界面
- 不含登录/引导页作为功能截图
- 锁屏 Now Playing 截图作为 ASC Notes 附件（非商店展示图）

## 8. 版本信息

| 字段 | 值 |
|---|---|
| versionName | 6.18.8 |
| versionCode | 1285 |
| 上次提交（ASC） | 6.13.24 (1205) |
| 本次 | 6.18.8 (1285) |