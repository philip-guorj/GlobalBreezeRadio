# RESEARCH：实时字幕 / ASR 工具链调研总结（寰宇听风）

日期：2026-11-08 · 状态：调研完成（作为 P1 方案审批依据；落地设计见 `docs/PLAN-subtitles-p1.md`）

## 1. 背景与调研范围

- 目标：手机终端（App 内 PWA / WKWebView）对**当前播放电台**显示实时字幕（原文 + 可选 LLM 翻译）
- 音频源 = **App 内播放流 tap**（`createMediaElementSource`，零麦克风权限），这是相对「手机怼喇叭/麦克风收音」类方案的核心优势
- 验收口径：partial ≤2s、整句定型 ≤3s；免费优先；默认关闭
- 调研范围：端侧 ASR 生态、云流式 ASR 价格、免费模型平台（硅基流动/cliproxy）、服务端转写、开源先例拆解

## 2. 端侧 / 移动端实时 ASR 生态（P2 候选，$0）

| 工具 | Stars | 形态 / 平台 | 说明 |
|---|---|---|---|
| **sherpa-onnx** | 15.8k | Web-WASM / iOS / Android，流式 | 中英流式识别，三端通吃，**P2 首选** |
| WhisperKit | 6.4k | Apple-only（CoreML） | iOS/macOS 性能最好，PWA 形态用不了（需原生插件） |
| VOSK | 15.2k | 端侧插件，流式 | 模型 ~50MB，语种多，先例项目验证过直播字幕 |
| whisper.cpp | 55k | C++ 多平台 | 批处理/流式皆可，工程自由度最高 |
| transformers.js + browser-whisper | — | 浏览器 WebGPU | 纯 Web 可跑，但模型大、移动端延迟偏紧 |

结论：端侧路线 $0 成本，代价是包体积 + 耗电；P1 方案的 `asr-client` 抽象层已保证 P2 只换源、管线/UI 零改动。

## 3. 开源先例拆解（借什么 / 不抄什么）

### SakiRinn/LiveCaptions-Translator（4k★，实时字幕+翻译交互）
- 实现：经 **UI Automation 借用 Windows 11 LiveCaptions 的系统级识别文本**（无自有 ASR），再走**非官方翻译端点**翻译
- 可借鉴：**三段队列 + 背压**、**上下文窗口翻译（带前 2 句）**、overlay 两档显示交互
- 不抄：麦克风/系统依赖、非官方翻译端点（合规风险）

### botbahlul/VOSK-Powered-Live-Subtitle-V3（安卓直播流实时字幕）
- 实现：**麦克风收音** + VOSK 流式 ASR + overlay 实时字幕
- 可借鉴：**partial/final 两档显示**、**CJK 行高排版**、模型按需下载
- 不抄：麦克风收音方案（本项目用 App 内流 tap，零权限零回声）
- 备注：源码临时快照在 `/tmp/lct`、`/tmp/v3src`（非仓库资产，随时可弃）

## 4. 云流式 ASR 价格核实（2026-11-08，官网口径）

完整对比表见 `docs/PLAN-subtitles-p1.md` §4，要点：

- **讯飞**免费额度最友好：个人 5h/2 路、企业 50h/5 路（各 1 年）；付费 ¥198/40h/10 路 → ¥240000/100000h（折合 ¥2.4–5/h）
- **Azure** $1/h + 免费 5h/月（语种最全）；**Deepgram Nova-3** $0.0077/min（多语 $0.0092）；**OpenAI gpt-4o-mini-transcribe** ≈$0.003/min（未逐一核实，以官方 docs 为准）
- **阿里云 NLS 实时**：⚠️ 官网价格页反爬未核实，**M1 开工前控制台核对**（暂列 P1 默认：境内直连、合规、token 鉴权成熟，新客通常有免费额度）
- 成本量级：每用户每小时开字幕 ≈ ¥2–5（讯飞）/ $0.18–1（海外）；**试点期可免费额度全覆盖**（讯飞 50h + Azure 5h/月 + Deepgram 赠金 + 阿里云新客待核）

## 5. 免费 / 近零成本模型资源

### 5.1 硅基流动（SiliconFlow）——有免费音频模型 ✅

- **`FunAudioLLM/SenseVoiceSmall`**：价格 **¥0**（`type:"audio"` / `speech-to-text`），限流宽松（1000 RPM / 50000 TPM，全等级通用）
  - 能力：ASR + 语种检测（LID）+ 情感识别（SER）+ 音频事件（AED），50+ 语言，中文/粤语优于 Whisper
  - 速度：非自回归，10s 音频 ≈ 70ms 推理（约 Whisper-Large 的 1/15）
  - **限制：非流式** → 10–30s 分块上传，字幕延迟 10–30s、无 partial，**达不到实时 ≤3s 验收**
  - 两个用法：① **M0.5 零成本全链路实验**（mock → 真 ASR 过渡，插在 M0 与 M1 之间，¥0 验证 UI/语种/音乐台空态）；② **P3 服务端 tap 引擎**（funasr 生态有 onnx 版，70ms/10s 在 2 核服务器轻松近实时，端侧/服务器两用）
  - 前置：需要硅基流动 API key（cliproxy 尚未接入音频层）
- `FunAudioLLM/CosyVoice2-0.5B`（TTS，流式 150ms）：免费状态未核实，与本目标无关

### 5.2 cliproxy 本地免费 LLM 网关（文本层）

- `http://127.0.0.1:8317/v1`，`model=auto`（硅基流动 32K → Agnes 512K → DeepSeek 1M 降级链）
- 全部为**文本 LLM**（qwen-free / agnes-free / deepseek-flash / amd-*），**不支持音频输入**
- 结论：「音频发给当前绑定免费模型」不可行；但 **P1.5 字幕翻译、AI 简介、节目名提取等文本层任务可 ¥0 走它**

### 5.3 faster-whisper（SYSTRAN）——服务端评估

- 2 核 3.6G 生产服务器可跑 **base int8**（small ~1.5GB 偏紧）
- 定位：**非实时流式**，适合离线/准离线任务——语速数据、AI 简介、语种校验（可复用 M0 tap 录的 30–60s 样本）
- POC（独立 venv 装包 + 两段样本实测，不碰现有服务）**待 GO**

## 6. 结论与路线图建议

- **P1 实时主线（云流式）**：讯飞免费额度 / 阿里云实时（默认），provider 抽象层可热切 —— 落地方案见 `docs/PLAN-subtitles-p1.md`
- **P1.5 翻译层**：cliproxy 免费 LLM 上下文翻译，¥0
- **M0.5（本轮新增建议）**：SenseVoiceSmall 真 ASR 全链路实验，¥0，插在 M0 与 M1 之间
- **P2 端侧（$0）**：sherpa-onnx WASM 首选 / WhisperKit（iOS 原生）/ VOSK，只换 `asr-client` 源
- **P3 服务端卸载（$0 或极低成本）**：SenseVoiceSmall（funasr/onnx）或 faster-whisper，只换 `asr-client` 源，管线/UI 零改动

## 7. 待办 / 待批项

| 事项 | 状态 |
|---|---|
| P1 字幕方案整体（M0 开工） | 待批 |
| SenseVoiceSmall 回填进 PLAN（M0.5 + P3 引擎行） | 待指令 |
| faster-whisper 服务器 POC | 待 GO |
| 阿里云实时价格控制台核实 | M1 开工前 |
| 硅基流动 API key 开通 | M0.5 / P3 前置 |
