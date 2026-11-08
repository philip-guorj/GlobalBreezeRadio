# PLAN：实时字幕 P1（云流式 ASR · 极简播放页）

日期：2026-11-08 · 状态：**待批**（用户确认方案后开工；生产冻结中，全部里程碑只发沙箱）

## 0. 目标与非目标

- 目标：极简播放页对**当前播放电台**显示实时字幕（原文；可选 LLM 翻译），云流式 ASR，**纯 PWA 热更落地**（不重编 APK/IPA）
- 非目标（P2/P3 另行）：端侧本地 ASR（sherpa-onnx/WhisperKit/VOSK）、服务端 tap 转写、字幕历史回放、音乐台（无人声，自动空闲）
- 验收口径：
  - 新闻/谈话类电台：语音→字幕 partial 延迟 ≤2s，整句定型 ≤3s
  - partial（弱显）/final（定型）两档显示；CJK 行高适配；超长句截短
  - 音乐台/无人声 ≥10s：overlay 自动淡出为空闲态
  - **默认关闭**，用户显式开启（设置持久化 `brSubsOn`）；明暗双模式
- 方案先例参考：`SakiRinn/LiveCaptions-Translator`（三段队列+背压+上下文翻译）、`botbahlul/VOSK-Powered-Live-Subtitle-V3`（partial/final 两档显示、CJK 排版、按需下模型）——**不抄**其麦克风收音与非官方翻译端点

## 1. 架构图

```
<audio id="audioPlayer">  ← 唯一共享 audio 元素（index.html:205；MP3 直连与 hls.js MSE 都走它）
   └─ createMediaElementSource（仅一次；必须连 ctx.destination）
        └─ AudioWorklet：48k→16k mono Int16 重采样，100ms/帧
             └─ 帧队列（有界 50 帧≈5s，溢出丢最旧）
                  └─ asr-client（WSS 流式，provider 无关接口；语种提示来自 station.language）
                       ├─ onPartial → ┐
                       └─ onFinal   → ├─ subtitle-pipeline（句子队列+背压[8 句]+上下文窗口）
                                      │        └─(P1.5 可选) LLM 上下文感知翻译
                                      └─ subtitle-overlay（极简播放页：两档显示/状态前缀/CJK 行高）
```

音频源 = **App 内播放流 tap**（非麦克风）：零麦克风权限、零回声/环境噪声，这是相对「手机怼喇叭」类方案的核心优势。

## 2. 文件落点

**新增（4 模块 + 1 worklet，均 `?v=` 指纹挂 index.html）**

| 文件 | 职责 |
|---|---|
| `www/subtitles/audio-tap.js` | AudioContext/worklet 单例管理：懒初始化、start/stop、失败降级（tap 失败只禁用字幕，**绝不影响播放**） |
| `www/subtitles/audio-tap.worklet.js` | 重采样（线性插值 48k→16k）+ Int16 打包 + 100ms 帧队列回调 |
| `www/subtitles/asr-client.js` | WSS 流式 ASR 客户端 + provider 接口 `{connect(cfg), sendFrame(pcm), onPartial, onFinal, close()}`；P1 实现阿里云，Deepgram/Azure 后续可插 |
| `www/subtitles/subtitle-pipeline.js` | 句子有界队列+背压（堵了显示 `[Paused]`）、上下文窗口（最近 2 句供翻译）、partial/final 归并、换台会话代际守卫（仿 `audioEl._hls` 代际模式） |
| `www/subtitles/subtitle-overlay.js` | 极简播放页挂载 + 开关按钮 + 两档渲染 + 空闲/告警状态机 |

**修改（锚点）**

- `www/index.html:205` `<audio id="audioPlayer">` 不动，仅 tap；`<head>` 尾部按序加 4 个 subtitle script
- `www/pure-listen.js`（~L202-213 页面骨架）：`#plName` 与 `#plSrc` 之间加 `#plSubs` 字幕区 + 字幕开关（与 src chips 同排风格）
- `www/i18n-manager.js`：`subsOn/subsOff/subsNoSpeech/subsPaused/subsUnavail` 中英双键（放 `exploreLang*` 邻近区）
- `www/styles.css`：`.pl-subs*` 亮/暗两套——partial `opacity:.55`、final 正常；CJK `line-height:1.6`；状态前缀色

## 3. 关键实现要点

- **tap 约束**：`createMediaElementSource` 每元素只能调一次且调用后元素输出改走 context（必须手动连 `destination` 否则无声）；hls.js 的 MSE 路径同样被元素出口拦截，一处 tap 全覆盖；与 `volume-stabilizer` 不冲突（音量仍走 element.volume）
- **采样**：AudioContext 跟随硬件（48k），worklet 内降 16k mono（ASR 标准输入）；上传量 ≈32KB/s ≈1.9MB/min
- **生命周期**：关闭/离开极简播放页/换台 → 立即 stop + 清 overlay；换台 = ASR 会话重置（新流语种可能不同，重发 language hint）
- **语种提示**：`station.language`（radio-browser 码）→ provider 语言参数，映射表复用 `language-prefs.js` 的 30 语种枚举；无该字段/超 provider 支持 → auto-detect
- **音乐台**：provider VAD 无语音超时 → 10s 空闲淡出；station.category 命中音乐小类 → 开字幕时提示「该台以音乐为主」
- **重连**：WSS 断线 3 次指数退避，仍失败 → `[WARNING]` 状态 + 自动关

## 4. 云 ASR 选型（P1）

| provider | 协议 | 中/英 | 国内延迟 | 计费（2026-11-08 官网核实，除注明外） | 备注 |
|---|---|---|---|---|---|
| **阿里云 NLS 实时** | WSS | 中英（多语有限） | **低（境内直连）** | ⚠️ 官网价格页反爬未能核实，开工前控制台核对（同类参考：讯飞 ¥2.4–5/h） | **P1 默认**：境内合规、token 鉴权成熟；新客通常有免费额度 |
| **讯飞 实时语音转写** | WSS | 中（最佳）/英+方言 | 低 | **免费**：个人 5h/2 路、企业 50h/5 路（各 1 年）；套餐 **¥198/40h/10 路**（≈¥4.95/h）→ ¥4000/1000h（¥4/h）→ ¥17500/5000h（¥3.5/h）→ ¥240000/100000h（¥2.4/h），均 1 年有效 | 中文+方言最佳；并发随套餐 |
| Deepgram Nova-3 | WSS | ~30 语种（英最佳） | 高（海外端点） | **$0.0077/min**（$0.0065 Growth 档）≈$0.46/h；多语版 $0.0092/min；注册赠 $ 额度 | 外语台优先 |
| Azure STT 流式 | WSS | 100+ 语种 | 高 | **$1/h**，免费 5h/月 | 多语最全 |
| OpenAI gpt-4o-mini-transcribe | WSS | 多语强 | 高 | **≈$0.003/min**（$0.006 为 4o 版）≈$0.18/h，以官方 docs 为准 | 单位时最便宜、质量高 |

**成本口径（按「开启字幕的收听时长」计费，关字幕 = 0 元）**
- 每用户每小时开字幕：≈ **¥2–5（讯飞）/ $0.18–1（海外四家）**——角分级/小时
- 月度整 app（按开字幕时长）：300h/月 ≈ ¥300–1500；3000h/月 ≈ ¥7200–15000（讯飞小/大套餐）或 $540–3000（海外）
- **P1 试点期可全程免费额度覆盖**：讯飞企业 50h（1 年）+ 阿里云新客免费（待核）+ Azure 5h/月 + Deepgram 注册赠金；超了再买 ¥198 档也才 40h
- 长期零成本路径：**P2 端侧（sherpa/WhisperKit/VOSK）= $0**（换 app 包体积+耗电）；控制手段：默认关、可后挂 VIP 门控（同 AI 搜索口径）

→ provider 抽象层保证 P2 端侧（sherpa-onnx WASM / WhisperKit / VOSK Capacitor 插件）与 P3 服务端 tap（proxy + faster-whisper + WS 下发）**只换 asr-client 源，管线/UI 零改动**。

## 5. 延迟预算

100ms 帧 + ~300ms 网络 RTT + provider 首个 partial 400–800ms + 渲染 ≈ **1–2s（partial）/ 2–3s（定型）**。

## 6. 隐私与权限

- **零麦克风权限**（iOS 无 ATT 触发）；WKWebView 需 WSS + AudioWorklet（iOS ≥14.5，本 app 目标版本满足；更老设备 ScriptProcessor 兜底，再不行 M0 自检页标「不支持」）
- 音频明文上云 → **默认关闭、每次显式开启**；设置页展示当前 provider；电台为公开内容，风险低

## 7. 里程碑（全部只发沙箱）

| 阶段 | 内容 | 量级 |
|---|---|---|
| **M0** | tap + worklet + **mock ASR**（假 partial/final）+ overlay 两档显示——先验管线与 UI，零云依赖 | ~1 天 |
| **M1** | 阿里云实时接通 + 语种提示 + 空闲态 + 开关持久化（`brSubsOn`） | 2–3 天 |
| **M2** | 打磨（CJK 行高/截短/状态前缀/明暗）+ **P1.5 可选**：LLM 上下文感知翻译开关（带前 2 句上下文，LCT 同款） | 1–2 天 |

每里程碑独立 bump（预计 1383/1384/1385 段，以开工时实际版本为准）→ 沙箱验证 → 待用户验收。

## 8. 风险与对策

- tap 初始化异常（罕见）→ try/catch 全包裹，失败 = 仅字幕不可用 + toast，播放链路零影响
- 快速换台并发 → 会话代际守卫（同 `station-hls.js` 的 `audioEl._hls` 模式）
- provider 额度/token 过期 → 重连 3 次退避 + `[WARNING]` 显式状态
- 云价波动 → provider 抽象层一键切换；单用户 1.9MB/min 上传，VIP/限额策略可后挂

## 9. 与既有任务的关系

- BACKLOG「语速数据 / AI 简介」：M0 的 tap 可顺手录 30–60s 样本上传服务端（faster-whisper，上一轮已评估），共用同一音频基建
- 极简播放页其它 📝（换台键/复古风格/三页轮播）：字幕 overlay 挂 `#plName` 与 `#plSrc` 之间，不抢手势区；风格定稿后样式跟随
