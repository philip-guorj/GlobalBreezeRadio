# iOS 端侧字幕落地交接单（派给有 Xcode 环境的 agent）

> 生成：2026-11-28 · 由 lead 会话完成骨架，待 Xcode agent 接管编译 + 真机验证。

## 2026-11-28 07:1x 更新：本地收尾已完成（未装 Xcode，未真机验证）

- 下方「待办 1～3」已在本会话完成：Swift 三个文件重写为可编译写法（AVAssetReaderTrackOutput +
  CMSampleBuffer 提取 float PCM、semaphore 同步网络、`SFSpeechAudioBufferRecognitionRequest.endAudio()`、
  en→en-US locale 映射、`stopLocked()` 消除串行队列竞态）；3 个新文件已注册进
  `App.xcodeproj` 的 group/FileReference/Sources；Info.plist 已加
  `NSSpeechRecognitionUsageDescription`（未用麦克风，故**不加** NSMicrophoneUsageDescription）。
- 修正 `RadioPlayerBridge.play()` 通知给字幕桥的 URL：改为 `lastFinalUrl`（播放器实际出口），
  原 `lastRouteUrl` 带 `direct://` / `tencent://` 前缀，解码器无法构造 URL。
- 补代理场景：HLS 播放列表若走 `/proxy/audio?url=`，分片相对路径先按源站 URL 解析，
  再用同一代理前缀重新编码；否则相对分片会变成 `breezeradio.com.cn/seg0.ts` 死链。
- 修正 JS shim 不再覆盖前端定义的 `_onBRLocalSubtitleState`；原生 state 同时喂
  `__brNativeLocalState`（供 getState）与前端回调；识别会话真正打开后才报 `ready`，
  让前端 15s 看门狗与 begin() 时序正确；权限/会话错误报 `unsupported` 触发云端回落。
- 校验：本机只有 CommandLineTools（**无 Xcode.app / iOS SDK**），无法 xcodebuild 真机编译；
  已用 macOS SDK 对 HlsAudioDecoder + SpeechRecognizer + LocalSubtitleBridge（UIKit/Capacitor 桩）
  做 `swiftc -typecheck` 全部通过，5 个 Swift 文件 `-frontend -parse` 通过，plist/pbxproj lint 通过。
- 剩余：装 Xcode 后按下方第 5 节真机验证；原生改动需升版，本地构建 IPA 需用户批准，ASC 上传逐次单独批准。

## 一句话目标
iOS 壳实现 `window.BRLocalSubtitle` 端侧字幕（内部音频：并行拉电台流解码 + 系统 Speech 识别 + 云端翻译兜底），与 Android `LocalSubtitleEngine` 协议对齐，**前端零改动**（`subtitle-client.js` 已存在该协议）。

## 已完成的文件（本会话产出，已落盘）

| 文件 | 角色 | 状态 |
|---|---|---|
| `ios/App/app/HlsAudioDecoder.swift` | 内部音频捕获：HLS 分片下载 + MP3/AAC 直连流解码 → 16kHz mono float PCM | ✅ 已写（需编译验证） |
| `ios/App/app/SpeechRecognizer.swift` | SFSpeechRecognizer 端侧流式识别（中英文），喂 16kHz PCM，吐 interim/final 文本 | ✅ 已写（需编译验证） |
| `ios/App/app/LocalSubtitleBridge.swift` | `BRLocalSubtitle` JS 桥 + 状态机 + 云端翻译兜底 + 整句结算 | ✅ 已写（需编译验证） |
| `ios/App/app/RadioPlayerBridge.swift` | 已在 `play(url:)` 尾部加 `LocalSubtitleBridge.shared.notifyCurrentStreamUrl(lastRouteUrl)` | ✅ 已改 |
| `ios/App/app/AppDelegate.swift` | `didFinishLaunching` 加 `LocalSubtitleBridge.shared.activate()` | ✅ 已改 |

## 待其他 agent 完成（按序）

### 1. 编译验证（必做，本机无 Xcode SDK）
```
cd ios/App && xcodebuild -project App.xcodeproj -scheme App -sdk iphoneos build 2>&1 | grep -E 'error:|warning:'
```
预期报错点（骨架阶段已知风险）：
- `HlsAudioDecoder` 的 `AVAssetReaderOutput` 构造签名（`AVAssetReaderOutput(assetReaderInput:outputFormat:)` 是旧 API，新版用 `AVAssetReaderOutput(tracks:outputSettings:)` 或直接 `assetReader.add` 默认）——按本机 Xcode SDK 版本调整。
- `CMSampleBuffer` 内存管理（`CFRelease` vs ARC）——iOS 16+ 部分 API 已自动管理。
- `SpeechRecognizer` 的 `SFSpeechAudioBufferRecognitionRequest` 需 `import Speech`，且要在 `Info.plist` 声明 `NSSpeechRecognitionUsageDescription` + `NSMicrophoneUsageDescription`（即使不用麦克风，Speech 框架要求声明）。
- `cloudTranslate` 的 `try await URLSession.shared.data(for:)` 是 iOS 15+ API，若 min target < 15 需改用 `dataTask` + completion。

### 2. 加入 Xcode 工程（3 个新文件）
`ios/App/App.xcodeproj/project.pbxproj` 目前只注册了 `AppDelegate / NowPlayingManager / RadioPlayerBridge / sourcecode`。需把 `HlsAudioDecoder.swift`、`SpeechRecognizer.swift`、`LocalSubtitleBridge.swift` 加入 Sources（或改用 Xcode 自动文件组，若已用 folder reference）。

### 3. Info.plist 权限
`ios/App/App/Info.plist` 增加：
```xml
<key>NSSpeechRecognitionUsageDescription</key>
<string>寰宇听风使用语音识别为电台生成实时字幕，识别在设备本地完成。</string>
<key>NSMicrophoneUsageDescription</key>
<string>（Speech 框架要求声明；本功能实际不采麦克风，仅满足系统校验）</string>
```

### 4. 前端（www/，无需改动，仅确认）
- `subtitle-client.js` 的 `localBridge()` 返回 `window.BRLocalSubtitle`；`localSupported()` 调 `b.isSupported()`；`toggleLocal()` 调 `localBridge().start(langOf(station), targetLangOf())`。
- 本会话的 JS shim（`injectShim`）已实现 `isSupported/start/begin/stop/getState` 五方法，**与前端现有调用完全对齐，无需改 www/**。
- 确认 `localSupportsStation` 的英语闸（当前仅英语台出字幕）在 iOS 端同样生效（`start` 内 `unsupported-lang` 分支已对齐）。

### 5. 真机验证（Xcode agent）
1. 装到真机（`build_ipa.sh` 本地构建可批；ASC 上传要单独批准，见 AGENTS.md）。
2. 打开极简播放页 → 选一个**英语 HLS 台** → 点 CC。
3. 预期：`state=active` → 几秒内 `_onBRLocalSubtitleOriginal` 出原文 → 译文行出现（云端翻译）；翻译挂时 `translate-fallback` 显示原文。
4. 换 MP3 直连流台（如 BBC World Service MP3），确认内部音频解码路径生效。
5. 息屏/后台：确认字幕跟随播放（内部音频不依赖前台，比麦克风方案强）。

## 关键设计决策（已在代码注释里，供 agent 参考）

- **内部音频而非麦克风外放**：戴耳机主流场景麦克风失效；电台是网络流，原生并行拉同一份流解码最干净，与 Android ExoPlayer tap 语义一致。
- **SFSpeechRecognizer 端侧优先**：`supportsOnDeviceRecognition` 可用时 `requiresOnDeviceRecognition=true`，音频不出设备；多语言（中/英）比 Whisper 英语-only 强。
- **整句结算 + 去重翻译**：与 Android `accumulateForTranslation`/`lastTranslatedSource` 同口径，避免重复翻同一句、避免把句子从中间切断。
- **翻译兜底**：云端 `/api/v2/translate` 失败/超时 → `onTranslated(原文)` + 一次 `translate-fallback` 状态（不刷屏），字幕永不中断。
- **电台流地址由原生持有**：`RadioPlayerBridge.play()` 通知 `currentStreamUrl`，前端 `start()` 只传语言（与 Android 前端传 sn/url 不同——iOS 不依赖前端解析播放进度）。

## 已知局限（agent 不必解决，记录在案）
- 真·无限 MP3 直播流的"跟播"目前用 30s 窗口重开近似（`runLinear`），非理想无限流；HLS 台不受影响。
- `AVAssetReader` 对部分 AAC 直连流的直播边界行为未真机验证。
- 字幕仍仅英语源（产品决策，多语言待换 Qwen3-ASR/Moonshine 档，另立任务）。

## 版本/部署规则（AGENTS.md）
- 原生改动 → 需升版 + 重建 iOS IPA（`build_ipa.sh` 本地可批；ASC 上传逐次单独批准）。
- 本机无 Xcode SDK，**编译 + 真机验证必须交给有 Xcode 的 agent**。
