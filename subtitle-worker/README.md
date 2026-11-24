# 广播实时字幕 Worker（broadcast-subtitle-poc）

CF Worker，独立于本仓库前端/后端，通过 Cloudflare 部署管理。

## 定位

- 域名：`subtitle.breezeradio.com.cn`
- 账号：Philip.guorj@gmail.com's Account（`c5a75af4746428f8529d5cf69a4c4f41`）
- Worker 名：`broadcast-subtitle-poc`
- 环境变量（在 CF 控制台设置）：`DEEPSEEK_API_KEY`、`SUBTITLE_QUOTA`（KV binding）
- ASR：CF Workers AI `@cf/openai/whisper-large-v3-turbo`（音频段转写）
- 翻译：DeepSeek API（`deepseek-chat`，temperature 0.1）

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

## 方案 B（新闻/访谈 TOP200 全流类型字幕）

要支持 MP3/AAC 直连流，需要新增时间窗对齐模式：
- Worker：新增 `/api/subtitle2?url=<mp3>&mode=live`，按墙钟时间窗切段，转写结果缓存
- 客户端：MP3 流走时间窗对齐（用 `audio.buffered.end - audio.currentTime` 估算播放延迟）
- 服务端：`/api/v2/subtitle/stations` 白名单去掉 `url_resolved ILIKE '%.m3u8%'`，改为「新闻/访谈标签 ∪ 近30天TOP200」

详见 `docs/PLAN-subtitles-p1.md` 和 CHANGELOG。
