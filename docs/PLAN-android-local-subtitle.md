# PLAN：Android 端侧本地字幕（原文 + 译文双行）

日期：2026-11-24 · 状态：开发中 · 用户已拍板：只做旗舰端侧 + 全本地 + 原文保留

## 0. 目标 / 非目标

- 目标：旗舰 Android 设备上，端侧完成「播放流 PCM → 原文识别 → 译文翻译 → 双行上屏」，**零网络、零云成本**，首字从云端 ~9s 压到秒级。
- 非目标：iOS（用户明确不做）；非旗舰机型（不显示本地字幕，给显式提示）；字幕历史；音乐台。
- 保留：现有云端字幕链路不动，作为「设置页可切换」的备用（后续），本轮端侧为新增能力。

## 1. 为什么这次能成（与 3.2.57 失败方案的区别）

| 维度 | 3.2.57（已下线） | 本方案 |
|---|---|---|
| 引擎 | sherpa-onnx Moonshine（英文模型、~80MB 随包） | ML Kit GenAI（系统级 Gemini Nano，模型 0MB 进 APK） |
| PCM 通路 | JS `AudioWorklet` 采 → base64 → Java 解码（低效、丢帧） | ExoPlayer `AudioProcessor` 直接 tap PCM（渲染线程旁路，零 base64） |
| 翻译 | 云端 DeepSeek | ML Kit SpeechTranslation 端侧一步到位 |
| 延迟 | 10s 窗口批处理 | 流式 partial，边说边出 |

## 2. 端侧 API 能力（2026-11 官方文档核实）

- **Speech Recognition API**（`com.google.mlkit:genai-speech-recognition:1.0.0-alpha2`）
  - 原文转写，`PartialTextResponse` / `FinalTextResponse` 流式
  - 外部 PCM 输入：`AudioSource.fromPfd(pfd, STREAMING)`，要求 raw 16bit / mono / 16kHz，按实时速率写
  - `checkStatus()` → `FeatureStatus.AVAILABLE/DOWNLOADABLE/...`；`download()` / `warmup()`
  - minSdk 26；Advanced 模式仅旗舰（Pixel 10/11、骁龙 SM8750/8845/8850/8950/8975、天玑 MT6991/6993/6995、Exynos 2600）
- **Speech Translation API**（`com.google.mlkit:genai-speech-translation:1.0.0-alpha1`）
  - 语音→目标语言文本，端侧一步到位；`TranslationAudio(locale, pcmBytes)` 通过 Kotlin Channel/Flow 喂
  - `SpeechTranslatorResponse.Text` 流式译文；同样 `checkStatus/download`
  - 需 Gemini Nano V4（≥4GB 空闲存储）+ TTS app versionCode ≥210665810
- 两者都是 **Kotlin Flow API**，项目为纯 Java → 引入 Kotlin 插件 + 单文件桥接引擎

## 3. 架构与数据流

```
ExoPlayer 音频链（已注入 GainAudioProcessor）
    └─ queueInput(ByteBuffer) 旁路 tap 16bit PCM      [Java: LocalSubtitleProcessor]
         └─ 环形缓冲 / 降采样 48k→16k, stereo→mono
              ├─→ PFD pipe 写线程 → AudioSource.fromPfd → SpeechRecognizer → 原文 partial/final
              └─→ Channel.send(TranslationAudio)     → SpeechTranslator  → 译文 Text
                                                            ↓ 回调
                                              [Kotlin: LocalSubtitleEngine]
                                                            ↓ Java 接口
                                              [LocalSubtitleBridge @JavascriptInterface]
                                                            ↓ evaluateJavascript
                                              www/subtitle-client.js 双行 overlay
```

## 4. 文件落点

**新增**
- `android/app/src/main/java/com/globalbreeze/radio/LocalSubtitleProcessor.java` — BaseAudioProcessor PCM tap + 重采样
- `android/app/src/main/java/com/globalbreeze/radio/LocalSubtitleEngine.kt` — ML Kit 双 client 引擎（Kotlin）
- `android/app/src/main/java/com/globalbreeze/radio/LocalSubtitleBridge.java` — JS 接口
- `docs/PLAN-android-local-subtitle.md`（本文件）

**修改**
- `android/build.gradle` — 加 kotlin-gradle-plugin classpath
- `android/app/build.gradle` — apply kotlin-android、ML Kit 依赖、coroutines、kotlin stdlib（显式，去掉 exclude）
- `android/variables.gradle` — kotlinVersion
- `RadioService.java` — 注入 LocalSubtitleProcessor 到 AudioProcessor 数组；显式关 offload 以保证 tap 生效；播放停/换台时 stop 引擎
- `MainActivity.java` — 注入 LocalSubtitleBridge
- `www/subtitle-client.js` — 本地模式入口 / 双行渲染
- `www/styles.css` — 双行样式
- `www/i18n-manager.js` — 双语文本

## 5. 设备支持与降级

- `isSupported()`：API≥26 + Recognition client `checkStatus()==AVAILABLE`（或 DOWNLOADABLE 触发下载）。
- 不支持 → JS 侧 toast「本设备不支持端侧字幕（需旗舰机型）」，**不**走云端（用户本轮明确只做端侧）。
- AICore 冷启动错误（601/606）→ checkStatus 先拦截，UI 不裸奔。

## 6. 版本 / 发放纪律

- 按 `npm run bump --minor`（新功能）。
- 沙箱 APK 构建：用户已授权「改完直接构建沙箱，不询问」。
- 生产发放：需用户明确「发放」指令。
- 真机验证是唯一无法本地完成的部分（需旗舰 Android 设备）。
