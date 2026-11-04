# 重新提交说明 — v6.18.8 / build 1285

> 本次重新提交的依据是当前版本 **v6.18.8（构建号 1285）**（本地真源）。
> 上一版提交物（v6.13.24 命名）中的版本号与实际不符，现统一更正为 6.18.8/1285。
> 审核拒绝：Submission ID `0ed024d7-baae-4c17-b925-349537edbe87`，审核日期 2026-11-04，审核设备 iPad Air 11-inch (M3)，审核版本 6.13.24 (1205)。

## 1. 我们提供的是什么

「寰宇听风」是一款网络电台收听工具，**不是音视频点播或流媒体内容平台**。核心能力：

1. 展示电台的公开元数据（台名、台标、国家、语种、码率、节目单）；
2. 用户点击时，系统播放器直接连接该电台**自己对外公开的直播流地址**；
3. 提供搜索、分类、收藏、节目单展示与个性化推荐。

**本应用不提供、也不曾提供第三方音频的下载、缓存、录制或保存功能。**

## 2. 音频不由我们托管 — 本次整改：彻底移除下载功能

按 Apple Guideline 5.2.3（音视频下载）的要求，**已整体移除所有第三方音频的下载/缓存/离线功能**：

- 删除文件：`cache-system.js`、`recording-manager.js`、`export-data.js`；
- 删除用户可见入口：浮动播放页「下载」按钮、我的页「下载管理」子卡、电台卡片「📦已下载」徽章；
- 删除 i18n 键：`download`、`playCached`、`deleteCache`、`segments`、`cached`、`dur*`、`mb`、`confirmDelete*`、`deleteWarning`、`cannotDownload`、`selectDuration`、`startDownload`、`segmentCount`、`segmentDownloading`、`downloadedPrefix`、`hlsCannotDownload`、`downloadDataError`、`downloadFailed`、`downloadStopped`、`downloadComplete`、`downloadTooFast`、`saveDownloadFailed`、`clickToStop`、`readingCache`、`readCacheFailed`、`cacheInvalid`、`cachePlaying`、`downloadedLabel`、`sppDownload`、`sppStopDownload`、`authFeatOffline`、`authFeatOfflineDesc`、`recordingMgrTitle`、`downloadStarted`、`navRecording`、`mineDownloadsTitle`、`mineDownloadsDesc`；
- 更新用户协议：删除「下载 / 录音功能」条款，新增「本应用不提供第三方音频的下载或保存功能」条款（中英双语）；
- 登录页 VIP 特性列表移除「离线下载」条目。

**整改证据（grep 0 命中）：**

| 关键词 | 命中数 |
|---|---|
| _exportDownload | 0 |
| _downloadBlob | 0 |
| _blobFromCacheEntry | 0 |
| _injectId3Tags | 0 |
| 导出MP3 | 0 |
| showCachePicker | 0 |
| getCacheInfo | 0 |
| _brCachingStations | 0 |
| BreezeRadioCache | 0 |
| cache-system.js | 0（文件已删除） |
| recording-manager.js | 0（文件已删除） |
| export-data.js | 0（文件已删除） |

## 3. 目录数据来源

1. 电台目录来自 **Radio Browser**（`https://www.radio-browser.info`），开源、社区维护、公开接口免费提供；
2. 电台元数据的权利归各电台或原权利人，我们在用户协议中已声明；
3. 我们自己的服务器只做元数据索引与检索，**不对音频内容做二次加工或再分发**；
4. App 内「代理」仅用于跨域/混合内容播放，属于技术转发，音频仍来自原电台服务器。

## 4. 公开广播的可收听性

这些电台流为面向公众的广播（public broadcast / internet radio），任何浏览器访问同一 URL 均可收听。我们的行为与用户在 Safari 中打开该电台官网收听一致，不构成对第三方受版权保护作品的复制或再传播。

## 5. 权利保护与下架机制

1. App 内「举报电台」入口（播放页 → 举报，可选原因含「版权问题」）；
2. 权利人可通过 feedback@globalbreezeradio.com 提出下架请求；
3. 收到有效通知后 **24 小时内**下架并在服务端标记屏蔽，后续巡检不重新上架。

## 6. 本次新增的审查整改项

### 6.1 Guideline 3.1.1 — 邀请码改为「官方赠送」（非购买解锁路径）

邀请码文案已全面改为「领取/赠送」：`mineInviteTitle` / `mineInviteRedeem` / `mineInviteInputHint` / `mineInviteSourceNote` / `vipInviteLink`。

### 6.2 Guideline 4.2 — 原生化证据

| 能力 | 模块 | 机制 |
|---|---|---|
| 后台音频 | NowPlayingManager.swift | UIBackgroundModes = audio, AVAudioSession .playback |
| 锁屏/控制中心 | NowPlayingManager.swift | MPRemoteCommandCenter + MPNowPlayingInfoCenter |
| 原生播放桥 | RadioPlayerBridge.swift | WKScriptMessageHandler，Web URL 分派到 AVPlayer |
| 麦克风 | station-categories-3.js | getUserMedia({audio}) + MediaRecorder（语音搜索，仅转写，不存储） |
| 推送/本地通知 | AppDelegate.swift | Capacitor Push |

### 6.3 Guideline 5.1.5 — 位置权限补充声明

`ios/App/app/Info.plist` 已添加 `NSLocationWhenInUseUsageDescription`（IP 定位，无原生 GPS）。

### 6.4 Guideline 2.5.14 — 录音指示器

语音搜索录音期间：红色凸起按钮 + 扩散光环动画，文案「正在聆听，松开发送（最长 30 秒）」；录音最长 30 秒；购买页有隐私提示卡。

## 7. 版本信息

| 字段 | 值 |
|---|---|
| versionName | 6.18.8 |
| versionCode | 1285 |
| 上次提交 | v6.13.24（1201，ASC 在审） |
| 本次 | **6.18.8（1285）** |

## 8. 随信附上的证据

1. Radio Browser 公开接口条款页截图；
2. App 内用户协议 §2 内容来源与免责（更新版，已移除下载条款）；
3. App 内用户协议 §3 权利保护与下架；
4. App 内「举报电台」弹层截图；
5. App 内用户协议 §1–2（含 Radio Browser 名称）；
6. 流地址为电台官方公开端点的示例（stream-url-examples）；
7. 录音导出已移除的代码截图（grep 0 命中）；
8. 购买页隐私提示卡截图；
9. 邀请码文案修改对比（兑换 → 领取，免费赠送）；
10. `NSLocationWhenInUseUsageDescription`（Info.plist 截图，注明不申请 GPS）；
11. iOS 锁屏 Now Playing 界面截图（4.2 直接证据）；
12. 搜索页 + 语音搜索/AI 智能搜索截图；
13. 正式权利声明（中英）；
14. 律师法律意见书（待签字）。

## 9. Demo 账号（App Review 可直接使用）

登录账号（邮箱 + 昵称）：邮箱 `demo2@apple.pass`，昵称 `appletest2`（登录接口 = 邮箱 + 昵称，**无密码**）

密码/登录方式：邮箱 + 昵称，无密码登录

VIP 状态：该账号原有年度自动续订订阅（BreezeRadio_VIP_Yearly）已于 **2026-11-01 过期**，登录后可见过期状态，并可直接进入自动续订订阅购买流程。

免费/非登录态：直接打开 App 不登录，可收听首页基础电台与进行基础搜索

> 该账号已创建并验证（user_id=561；登录接口实测 `vip:false, logged_in:true`）。
> 后端已联机，所有节点可正常访问（`breezeradio.com.cn` + Cloudflare Worker 代理）。

## 10. 附件清单

详见 `evidence-6.18.8.txt` §7。