# 广播实时字幕 Worker（broadcast-subtitle-poc）

CF Worker，独立于本仓库前端/后端，通过 Cloudflare 部署管理。

## 定位

- 域名：`subtitle.breezeradio.com.cn`
- 账号：Philip.guorj@gmail.com's Account（`c5a75af4746428f8529d5cf69a4c4f41`）
- Worker 名：`broadcast-subtitle-poc`
- 环境变量（在 CF 控制台设置）：`SILICONFLOW_API_KEY`（免费翻译主链路）、`DEEPSEEK_API_KEY`（兜底）、`SUBTITLE_QUOTA`（KV binding）；`GROQ_API_KEY` 复用 radio-pwa-edge 的 Secret
- ASR：CF Workers AI `@cf/openai/whisper-large-v3-turbo`（音频段转写）
- 翻译：主用免费 `tencent/Hunyuan-MT-7B`（硅基流动），失败兜底 DeepSeek（详见 v0.3.2）

## 源码

- `src/index.ts` — 主模块（v0.2，2026-11-23 部署版）
- `wrangler.json` — 部署配置

## 部署

```bash
# 需要 CF_API_TOKEN（.env 里的 token 可能过期，过期后换新的）
export CLOUDFLARE_API_TOKEN=<token>
cd subtitle-worker
# AI binding（env.AI）与自定义域名路由（subtitle.breezeradio.com.cn）在 CF 控制台/Dashboard 管理，
# 不在 wrangler.json 里——避免误跑 deploy 时把路由绑错。
npx wrangler deploy
```

> ⚠️ **AI binding 是生命线**（2026-11-24 事故记录）：`wrangler.json` 必须带
> `"ai": { "binding": "AI", "type": "ai" }`。用本地 wrangler.json 部署会**整体覆盖**
> 生产 binding——若漏写 AI，`env.AI` 变 undefined，CF AI 分支全部静默失败，
> HLS 字幕全空、客户端卡在「字幕加载中」。部署后务必确认输出里有 `env.AI  AI`。
> 诊断端点 `/api/debug-live`（直连流）+ `/api/cache-check` 可排查 ASR 链路。

**这是生产基础设施**（字幕服务直连用户），改动前需用户明确批准。

## 当前限制（v0.2）

1. **只支持 HLS**：`isAllowedHlsUrl` 要求 URL 含 `.m3u8`，MP3/AAC 直连流直接 400
2. **按分片序号（sn）对齐**：MP3 流没有分片序号，无法复用此对齐机制
3. **每日额度**：`quotaAdd` 存在但 v0.2 没有实际调用（只在 `quotaGet` 读），额度形同虚设
4. **转写缓存**：Cache API `CAPTION_TTL_S=3600s`，同一分片只转一次

## v0.3（live 模式 + HLS 调优）

- 新增 `mode=live`：MP3/AAC 直连流按墙钟 8s 窗口当 sn，对齐机制与 HLS 分片一致
- HLS 调优：`MAX_AHEAD` 8→4、`MAX_SEGMENTS_PER_TICK` 2→4（首字延迟 19s→~10s）
- 修 `quotaAdd` 从未调用的 bug（HLS + live 路径都计入每日 1h 额度）
- live 模式 ASR 走 **Groq 网关**（`models.breezeradio.com.cn/v1/audio/transcriptions`，
  复用 radio-pwa-edge 已配置的 GROQ_API_KEY，本 worker 无需新 secret）而非 CF AI——
  CF AI 的 `whisper-large-v3-turbo` 对裸流（MP3/ADTS 帧）识别率低，
  Groq 网关（whisper 官方支持裸流）实测能正常转写。
  裸流 → 容器封装（`wrapAudioContainer`）作为兜底。

## v0.3.1（live 路径容器修复，2026-11-24 已部署）

live 裸流路径有两个真 bug（HLS 路径不受影响）：

1. **ADTS/AAC 封出来的是坏容器**：旧 `wrapAudioContainer` 只拼 `ftyp + mdat`，没有
   `moov`（stsd/mp4a/esds），Groq 直接 `invalid_media_file`。现在由 `src/aac-m4a.ts`
   按 MP4 规范生成单轨 AAC：`ftyp / moov(mvhd, trak(tkhd, mdia(mdhd, hdlr,
   minf(smhd, dinf, stbl(stsd(mp4a+esds), stts, stsc, stsz, stco))))) / mdat`，
   AudioSpecificConfig 从首帧 ADTS 头推导，一帧 = 1024 采样，帧长用 ADTS 里 13bit 的
   `frame_length`（并在帧尾校验下一个同步字）而不是「找下一个 0xFFF」。
2. **MP3 被误判成 ADTS**：旧判据 `(b1 & 0xF0) === 0xF0` 会把最常见的 MP3 头 `0xFFFB`
   （MPEG1 Layer III 128k）也算成 ADTS，于是 MP3 帧被当 AAC 去封 M4A → 坏文件 → 400。
   正确判据是 ADTS 的 layer 两位必须为 00：`(b1 & 0xF6) === 0xF0`；MP3 原样透传。

实测（本地 esbuild 打包后的真实代码路径，喂真直播流抓的字节，再打真 Groq 网关）：

| 输入 | 产物 | Groq |
|---|---|---|
| ADTS 16s（mp3islam，22050Hz mono） | M4A 133128B | ✅ 转写成功 |
| ADTS 8s 窗口 | M4A 69975B | ✅ |
| ADTS 从半帧开始（模拟抓流边界） | M4A 132753B | ✅ |
| 旧实现（仅 ftyp+mdat） | — | ❌ `invalid_media_file` |
| MP3 128k（Radio1 NL，0xFFFB） | 原样透传 | ✅ 转写成功 |

新容器 `afinfo` 可解析：1ch / 22050Hz / aac / 353 packets。

部署：2026-11-24 16:17（Version ID `ca6dc44e-c629-4434-89d9-bf35f6818f57`），bindings 确认
`AI`/`DEEPSEEK_API_KEY`/`SUBTITLE_QUOTA` 均在。部署后线上复验：

| 用例 | 部署前 | 部署后 |
|---|---|---|
| live ADTS/AAC 直连（mp3islam） | `groq http 400 invalid_media_file` | ✅ 出字（阿拉伯语） |
| live MP3 直连（Radio1 NL，0xFFFB） | 被误判成 ADTS | ✅ 出字 |
| HLS 分片（France Info） | ✅ | ✅ 中文翻译正常 |

`/api/status` 里的 `version` 当时仍硬编码 "0.3"（v0.3.2 已改为 "0.3.2"）。
复验命令：`/api/debug-live?url=<直连流>`（返回 `bytes`/`asr_text`/`asr_err`）。

## v0.3.2（翻译换免费 Hunyuan-MT-7B，待部署）

- 翻译主链路从付费 `deepseek-chat` 改为 **`tencent/Hunyuan-MT-7B`**（经 `https://api.siliconflow.cn/v1`，与服务端 `ai_service.py` 同款）。
  - 提示词逐字照搬 `api_server.py::_translate_chat` 的生产实测版本：
    `将以下文本翻译成<目标语言>：\n<文本>\n\n只返回翻译结果，不要其他内容。`
  - 温度 0.3 / max_tokens 300 / 单请求 12s 超时；实测延迟 500~1000ms，**成本 0**。
- 降级链：`SILICONFLOW_API_KEY`（CF Secret）→ `DEEPSEEK_API_KEY`（付费兜底，模型由已退役的 `deepseek-chat` 改为 `deepseek-flash` 并关闭 thinking）→ 返回空串，客户端显示原文。
  - `SILICONFLOW_API_KEY` 与服务端 `.env` 的 `BR_AI_SILICONFLOW_API_KEY` 是同一把 key，需在 CF 控制台 Secrets 里补配；
    未配时自动走 DeepSeek，不会中断字幕。
- `/api/status` 的 `version` 从硬编码 `"0.3"` 改为 `"0.3.2"`，部署后用
  `curl https://subtitle.breezeradio.com.cn/api/status` 确认版本生效。
- **未改动**：ASR、缓存、额度、部署方式；仍受 README 顶部 AI binding 生命线警告约束。

## 方案 B（新闻/访谈 TOP200 全流类型字幕）
要支持 MP3/AAC 直连流，需要新增时间窗对齐模式：
- Worker：新增 `/api/subtitle2?url=<mp3>&mode=live`，按墙钟时间窗切段，转写结果缓存
- 客户端：MP3 流走时间窗对齐（用 `audio.buffered.end - audio.currentTime` 估算播放延迟）
- 服务端：`/api/v2/subtitle/stations` 白名单去掉 `url_resolved ILIKE '%.m3u8%'`，改为「新闻/访谈标签 ∪ 近30天TOP200」

详见 `docs/PLAN-subtitles-p1.md` 和 CHANGELOG。
