// 广播实时字幕 Worker v0.3（沙箱接入版 + MP3 直连流 live 模式）
//
// 与 v0.2 的差别：
//   1. 新增 /api/subtitle?...&mode=live：MP3/AAC 直连流（无 m3u8）也支持字幕。
//      对齐机制：把墙钟时间切成固定窗口（LIVE_WINDOW_S=8s），每个窗口编号 =
//      floor(Date.now()/1000 / LIVE_WINDOW_S)，当作 sn。客户端轮询传 sn=<当前
//      窗口序号>，Worker 抓取「客户端前方 ≤ MAX_AHEAD 个窗口」对应的音频段
//      （实时流：从当前时刻起读窗口时长的字节流，读完 abort），转写后缓存。
//      客户端按播放进度（buffered.end - currentTime 估算 lag）算出当前窗口
//      序号，播到该窗口才上屏，音字对齐原理与 HLS 分片完全一致。
//   2. HLS 调优：MAX_AHEAD 8→4、MAX_SEGMENTS_PER_TICK 2→4（减少首字等待），
//      客户端 POLL_MS 1200→400（配合本参数，HLS 首字延迟从 ~19s 降到 ~10s）。
//
// 对齐细节（live 模式）：
//   - Worker 侧：窗口 W 的音频 = 从「W 的墙钟起点」开始读 LIVE_WINDOW_S 秒的字节流。
//     但实时流无法 seek 到过去，所以 Worker 只能抓「从当前时刻起」的窗口。
//     实际实现：客户端传 sn=N（它认为当前播放的窗口），Worker 抓当前实时流
//     的 LIVE_WINDOW_S 秒，转写结果编号 = 当前墙钟窗口索引（≈ N + 若干），
//     缓存 key 含窗口索引，多人同看一台共享。客户端轮询拿到 sn=N'（N'>N）的
//     字幕后，等播放进度走到 N' 对应的墙钟时刻才上屏（与 HLS 分片逻辑一致）。
//   - 代价：窗口边界 8s 固定，句子会被切；延迟 ~15–17s（比 HLS 现状 19s 略好）。
//     要压到 2s 需走 P1 tap 流式 ASR（不同架构，另行立项）。

import { wrapAdtsAsM4a } from "./aac-m4a";

type Seg = { sn: number; url: string; dur: number; startMs: number };
type Caption = {
  sn: number;
  text: string;
  translation: string;
  duration_ms: number;
  asr_ms: number;
  translate_ms: number;
};

const DAILY_QUOTA_SEC = 1 * 3600; // 服务端兜底：同一 IP/设备每天最多 1 小时音频
const MAX_AHEAD = 4;             // 最多领先客户端 4 个分片（v0.3 调优：8→4，减少首字等待）
const MAX_SEGMENTS_PER_TICK = 4; // 每次轮询最多转写 4 段（v0.3 调优：2→4，并行首字更快）
const PLAYLIST_TTL_MS = 4000;    // 播放列表缓存
const CAPTION_TTL_S = 3600;      // 字幕缓存（同一分片/窗口只转一次）
const LIVE_WINDOW_S = 5;         // live 模式：墙钟窗口 5s（原 8s：抓 12s+ASR 3s 远超窗口，字幕永远赶不上自己的窗口）
const LIVE_CAPTURE_S = 6;        // live 模式：抓 6s（窗口 5s + 1s 余量；尾部半帧由 alignAudioFrames 丢掉）
const ORIGIN_ALLOW = /(^|\.)breezeradio\.com\.cn$|^localhost$|^127\.0\.0\.1$/;

export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(testPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/api/subtitle") {
      try {
        return await handleSubtitle(request, url, env, ctx);
      } catch (e: any) {
        console.error("[subtitle]", e?.stack || e);
        return json({ supported: false, reason: "internal: " + String(e?.message || e) }, 500, request.headers.get("Origin") || "");
      }
    }
    if (url.pathname === "/api/status") {
      return json({ ok: true, service: "broadcast-subtitle", version: "0.3.2" });
    }
    if (url.pathname === "/api/probe") {
      return handleProbe(url, env);
    }
    if (url.pathname === "/api/cache-check") {
      return handleCacheCheck(url);
    }
    if (url.pathname === "/api/debug-live") {
      return handleDebugLive(request, url, env);
    }
    return new Response("not found", { status: 404 });
  },
};

// ============================================================
// 字幕接口：GET /api/subtitle?url=<m3u8>&sn=<客户端当前分片序号>
// 返回 { supported, latest_sn, captions:[{sn,text,translation,...}] }
// ============================================================
async function handleSubtitle(request: Request, url: URL, env: any, ctx: ExecutionContext): Promise<Response> {
  const origin = request.headers.get("Origin") || "";
  const host = origin ? safeHost(origin) : "";
  if (origin && !ORIGIN_ALLOW.test(host)) {
    return json({ supported: false, reason: "origin_not_allowed" }, 403);
  }
  const src = (url.searchParams.get("url") || "").trim();
  const srcLang = (url.searchParams.get("src") || "English").trim().slice(0, 24);
  const dstLang = (url.searchParams.get("dst") || "Chinese").trim().slice(0, 24);
  const clientSn = parseInt(url.searchParams.get("sn") || "0", 10) || 0;
  const mode = (url.searchParams.get("mode") || "hls").trim().toLowerCase();
  const deviceKey = (url.searchParams.get("dev") || "").slice(0, 64);
  const cfIp = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
  const quotaScope = (deviceKey || cfIp).replace(/[^0-9a-zA-Z:._-]/g, "_").slice(0, 80);
  const usedSec = await quotaGet(env, quotaScope);
  if (usedSec >= DAILY_QUOTA_SEC) {
    return json({ supported: false, reason: "daily_quota" }, 200, origin);
  }
  if (!src) return json({ supported: false, reason: "missing_url" }, 400, origin);

  // ---- live 模式：MP3/AAC 直连流，墙钟窗口当 sn ----
  if (mode === "live") {
    if (!isAllowedAudioUrl(src)) return json({ supported: false, reason: "url_not_allowed" }, 400, origin);
    return handleLiveSubtitle(ctx, env, src, clientSn, srcLang, dstLang, quotaScope, origin);
  }

  // ---- HLS 模式（默认） ----
  if (!isAllowedHlsUrl(src)) return json({ supported: false, reason: "url_not_allowed" }, 400, origin);

  let playlist: { seq: number; segs: { url: string; dur: number }[] };
  try {
    playlist = await loadPlaylist(src);
  } catch (e: any) {
    return json({ supported: false, reason: "playlist_failed: " + String(e?.message || e) }, 200, origin);
  }
  if (!playlist.segs.length) return json({ supported: false, reason: "no_segments" }, 200, origin);

  const segs: Seg[] = [];
  let acc = 0;
  playlist.segs.forEach((s, i) => {
    segs.push({ sn: playlist.seq + i, url: s.url, dur: s.dur, startMs: acc });
    acc += s.dur * 1000;
  });
  const latestSn = segs[segs.length - 1].sn;

  // 只处理客户端「前方」的分片：sn > clientSn 且 sn <= clientSn+MAX_AHEAD
  // 兜底：部分老 APK 会把 sn 算得远落后于直播边缘（ExoPlayer 只给剩余窗口时长），
  // 那样 todo 全是已经播过去的分片，永远出不了字。这里把过旧的 clientSn 拉回
  // latestSn - MAX_AHEAD，保证至少能处理到紧邻直播边缘的分片。
  const effClientSn = Math.max(clientSn, latestSn - MAX_AHEAD);
  const todo = segs.filter((s) => s.sn > effClientSn && s.sn <= effClientSn + MAX_AHEAD);

  // 每次最多处理 2 段，且**并行**：串行时首条字幕要等两段 ASR 跑完（10s+），
  // 并行后首条字幕 ≈ 单段耗时（实测 5s 内），体验差别明显。
  const batch = todo.slice(0, MAX_SEGMENTS_PER_TICK);
  const caps = await Promise.all(
    batch.map(async (seg) => {
      const cached = await captionCacheGet(seg.url, srcLang, dstLang);
      if (cached) return cached;
      const cap = await transcribeSegmentUrl(env, seg, srcLang, dstLang);
      await captionCachePut(seg.url, cap);
      return cap;
    })
  );
  const captions: Caption[] = caps.filter((c) => c.text);
  captions.sort((a, b) => a.sn - b.sn);
  // v0.3：修 quotaAdd 从未调用的 bug——HLS 路径也计入每日 1h 额度（只在转写成功时计）
  const freshSec = captions.reduce((a, c) => a + (c.duration_ms / 1000), 0);
  if (freshSec > 0) void quotaAdd(env, quotaScope, freshSec);
  const avgDur = segs.length ? segs.reduce((a, b) => a + b.dur, 0) / segs.length : 0;
  return json({ supported: true, latest_sn: latestSn, avg_duration_s: Number(avgDur.toFixed(2)), captions }, 200, origin);
}

// ============================================================
// live 模式：MP3/AAC 直连流，墙钟窗口当 sn
//   窗口 W = [W*LIVE_WINDOW_S, (W+1)*LIVE_WINDOW_S)（epoch 秒）
//   字幕 sn = 抓取时刻所在窗口；客户端「播放窗口」=
//   floor((Date.now() - lagMs) / LIVE_WINDOW_S)，lagMs = 播放器落后直播边缘
//   （buffered.end - currentTime + 流传输延迟），所以 Worker 抓「现在」的音频
//   = 客户端 lag 之后才会播到的内容，编号一致、上屏时机由客户端按窗口对齐。
//   抓取 + 转写在 waitUntil 里跑（单次请求不能阻塞 8s+ASR，客户端每 400ms 轮询），
//   本次返回 pending，下一次轮询命中 Cache 即拿到字幕。同一窗口多人共享一次转写。
// ============================================================
const LIVE_INFLIGHT = new Set<string>();   // isolate 内防并发重复抓取

async function handleLiveSubtitle(
  ctx: ExecutionContext, env: any, src: string, clientSn: number,
  srcLang: string, dstLang: string, quotaScope: string, origin: string
): Promise<Response> {
  const edgeWin = Math.floor(Date.now() / 1000 / LIVE_WINDOW_S);

  const hits: Caption[] = [];
  const pending: number[] = [];

  // 实时流只能抓「现在」的窗口（edgeWin）。
  // 客户端 sn 落后太多（> MAX_AHEAD 个窗口）：中间窗口音频已过去抓不到，
  // 直接返回空 captions + latest_sn，客户端下次按 latest_sn 对齐（不阻塞）。
  if (clientSn < edgeWin - MAX_AHEAD) {
    return json({
      supported: true, latest_sn: edgeWin, avg_duration_s: LIVE_WINDOW_S,
      captions: [], pending, mode: "live",
    }, 200, origin);
  }

  // 客户端「前方」窗口：edgeWin-1（上一窗口，可能已缓存）+ edgeWin（正在抓）
  // edgeWin-1：音频已在过去 0–8s 内被抓过（若有人先轮询过），查缓存直接返回；
  //   没缓存则不抓（实时流无回溯），不进 pending。
  // 回看最近 LIVE_BACKLOG 个窗口：抓取 + ASR 加起来约 8~9s，比一个窗口长，
  // 只查 edgeWin-1 会「写完就已经过窗口」，字幕永远发不出去（美国台字幕不出来的根因）。
  const LIVE_BACKLOG = 4;
  let curCached: Caption | null = null;
  const seen = new Set<number>();
  for (let w = edgeWin - (LIVE_BACKLOG - 1); w <= edgeWin; w++) {
    const c = await liveCaptionCacheGet(w, src, srcLang, dstLang);
    if (w === edgeWin) curCached = c;
    if (c && c.text && !seen.has(c.sn)) { hits.push(c); seen.add(c.sn); }
  }

  // edgeWin：当前窗口，没缓存就启动后台抓取（waitUntil，不阻塞本次请求）
  if (curCached) {
    // 已在上面收集
  } else {
    const lockKey = edgeWin + "|" + src + "|" + srcLang + ">" + dstLang;
    if (!LIVE_INFLIGHT.has(lockKey)) {
      LIVE_INFLIGHT.add(lockKey);
      const seg: Seg = { sn: edgeWin, url: src, dur: LIVE_WINDOW_S, startMs: edgeWin * LIVE_WINDOW_S * 1000 };
      ctx.waitUntil((async () => {
        try {
          const t0 = Date.now();
          const cap = await transcribeLiveWindow(env, seg, src, srcLang, dstLang);
          console.log("[live] win=" + edgeWin + " text=" + (cap.text ? cap.text.slice(0, 40) : "(empty)") + " asr_ms=" + cap.asr_ms + " total_ms=" + (Date.now() - t0));
          // 失败（text 空）也写缓存（TTL 60s，避免后续 60s 内反复重抓同窗口）；
          // 成功则 TTL 1h（正常共享）。liveCaptionCachePut 按 cap.text 是否非空选 TTL。
          await liveCaptionCachePut(edgeWin, src, cap, srcLang, dstLang);
          if (cap.text) await quotaAdd(env, quotaScope, cap.duration_ms / 1000);
        } catch (e) {
          console.error("[live] win=" + edgeWin + " error=" + (e?.message || e));
        } finally {
          LIVE_INFLIGHT.delete(lockKey);
        }
      })());
    }
    pending.push(edgeWin);
  }

  hits.sort((a, b) => a.sn - b.sn);
  return json({
    supported: true, latest_sn: edgeWin, avg_duration_s: LIVE_WINDOW_S,
    captions: hits, pending, mode: "live",
  }, 200, origin);
}

/** live 模式缓存：key = 窗口索引 + URL + 语种对（Cache API） */
async function liveCaptionCacheGet(win: number, src: string, srcLang = "English", dstLang = "Chinese"): Promise<Caption | null> {
  const key = new Request(
    "https://caption-cache.internal/live?w=" + win
    + "&u=" + encodeURIComponent(src)
    + "&s=" + encodeURIComponent(srcLang) + "&d=" + encodeURIComponent(dstLang)
  );
  const hit = await caches.default.match(key);
  if (!hit) return null;
  try { return await hit.json(); } catch { return null; }
}

async function liveCaptionCachePut(win: number, src: string, cap: Caption, srcLang = "English", dstLang = "Chinese") {
  const key = new Request(
    "https://caption-cache.internal/live?w=" + win
    + "&u=" + encodeURIComponent(src)
    + "&s=" + encodeURIComponent(srcLang) + "&d=" + encodeURIComponent(dstLang)
  );
  // 成功字幕缓存 1h（多人共享）；失败（text 空）只缓存 60s——
  // 避免同一窗口反复重抓浪费，但又允许 1 分钟后重试（流可能恢复/窗口内有新语音）
  const ttl = cap.text ? CAPTION_TTL_S : 60;
  const res = new Response(JSON.stringify(cap), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}` },
  });
  await caches.default.put(key, res);
}


/** 从 MPEG-TS 分片里抽出 ADTS AAC 裸流。
 *  HLS 的 .ts 分片里是 AAC，但 Groq 只吃 mp3/mp4/m4a 容器——CF AI 额度耗尽时
 *  没法直接把它喂给 Groq。这里按 188 字节 TS 包解析：先找音频 PID
 *  （PES stream_id 0xC0-0xDF），再拼 ES 载荷、去掉 PES 头，最后定位 ADTS 同步字。 */
function extractAdtsFromTs(raw: Uint8Array): Uint8Array | null {
  const TS = 188;
  if (raw.length < TS * 2) return null;
  let base = 0;
  while (base < raw.length && raw[base] !== 0x47) base++;
  if (base + TS > raw.length) return null;

  let audioPid = -1;
  for (let p = base; p + TS <= raw.length; p += TS) {
    if (raw[p] !== 0x47) continue;
    const pid = ((raw[p + 1] & 0x1f) << 8) | raw[p + 2];
    const pusi = (raw[p + 1] >> 6) & 1;
    const afc = (raw[p + 3] >> 4) & 0x3;
    let off = p + 4;
    if (afc & 0x2) off += 1 + raw[off];
    if (!(afc & 0x1)) continue;
    if (pusi && off + 4 <= p + TS && raw[off] === 0 && raw[off + 1] === 0 && raw[off + 2] === 1) {
      const sid = raw[off + 3];
      if (sid >= 0xc0 && sid <= 0xdf) { audioPid = pid; break; }
    }
  }
  if (audioPid < 0) return null;

  const parts: Uint8Array[] = [];
  for (let p = base; p + TS <= raw.length; p += TS) {
    if (raw[p] !== 0x47) continue;
    const pid = ((raw[p + 1] & 0x1f) << 8) | raw[p + 2];
    if (pid !== audioPid) continue;
    const pusi = (raw[p + 1] >> 6) & 1;
    const afc = (raw[p + 3] >> 4) & 0x3;
    let off = p + 4;
    if (afc & 0x2) off += 1 + raw[off];
    if (!(afc & 0x1)) continue;
    if (pusi && off + 4 <= p + TS && raw[off] === 0 && raw[off + 1] === 0 && raw[off + 2] === 1) {
      off += 9 + raw[off + 8]; // 跳过 PES 头（可选头长度在 byte 8）
    }
    if (off < p + TS) parts.push(raw.subarray(off, p + TS));
  }
  if (!parts.length) return null;
  let total = 0;
  for (const q of parts) total += q.length;
  const joined = new Uint8Array(total);
  let w = 0;
  for (const q of parts) { joined.set(q, w); w += q.length; }
  for (let k = 0; k + 7 < joined.length; k++) {
    if (joined[k] === 0xff && (joined[k + 1] & 0xf6) === 0xf0) return joined.subarray(k);
  }
  return null;
}

/** 从实时流读 LIVE_WINDOW_S 秒音频，转写 + 翻译 */
/** 解析 ADTS 帧头，返回帧长（含头）；不是有效帧头返回 0 */
function adtsFrameLenOf(b: Uint8Array, off: number): number {
  if (off + 7 > b.length) return 0;
  if (b[off] !== 0xff || (b[off + 1] & 0xf6) !== 0xf0) return 0;
  const hdr = b[off + 1] & 0x01 ? 7 : 9;
  const len = ((b[off + 3] & 0x03) << 11) | (b[off + 4] << 3) | ((b[off + 5] & 0xe0) >> 5);
  return len >= hdr ? len : 0;
}

// MPEG 音频码率表（kbps），按 [Layer I, II, III] × 版本
const MPEG_BR_V1: number[][] = [
  [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
];
const MPEG_BR_V2: number[][] = [
  [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

/** 解析 MPEG 音频（MP3/MP2）帧头，返回帧长；不是有效帧头返回 0 */
function mpegFrameLenOf(b: Uint8Array, off: number): number {
  if (off + 4 > b.length) return 0;
  if (b[off] !== 0xff || (b[off + 1] & 0xe0) !== 0xe0) return 0;
  const ver = (b[off + 1] >> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5, 1=保留
  const layerBits = (b[off + 1] >> 1) & 0x03; // 3=I, 2=II, 1=III, 0=保留
  if (ver === 1 || layerBits === 0) return 0;
  const layer = 4 - layerBits;
  const brIdx = (b[off + 2] >> 4) & 0x0f;
  const srIdx = (b[off + 2] >> 2) & 0x03;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return 0;
  const mpeg1 = ver === 3;
  const sr = (mpeg1 ? [44100, 48000, 32000] : [22050, 24000, 16000])[srIdx] / (ver === 0 ? 2 : 1);
  const kbps = (mpeg1 ? MPEG_BR_V1 : MPEG_BR_V2)[layer - 1][brIdx - 1];
  const pad = (b[off + 2] >> 1) & 0x01;
  const len =
    layer === 1
      ? Math.floor((12 * kbps * 1000) / sr + pad) * 4
      : (layer === 3 && !mpeg1 ? Math.floor((72 * kbps * 1000) / sr) : Math.floor((144 * kbps * 1000) / sr)) + pad;
  return len > 4 ? len : 0;
}

/** 把裸流对齐到完整帧（丢掉开头半帧和结尾半帧）。
 *  必须真解析帧头：payload 里随时会出现 0xFF 0xEx/Fx 的假同步字，
 *  只按「FF Ex」猜边界会把起点切到帧中间（实测 iHeart 流约 1/3 的窗口会切错，
 *  切完后首字节碰巧像 MP3 头 → 被当 MP3 直传 Groq → 400 unsupported_audio_format）。
 *  判定方式：从这个位置起连续 3 帧帧长都自洽才算真起点。 */
export function alignAudioFrames(raw: Uint8Array): Uint8Array {
  if (raw.length < 64) return raw;
  const limit = Math.min(raw.length - 16, 8192);
  for (let start = 0; start < limit; start++) {
    if (raw[start] !== 0xff) continue;
    for (const parse of [adtsFrameLenOf, mpegFrameLenOf]) {
      const f0 = parse(raw, start);
      const f1 = f0 ? parse(raw, start + f0) : 0;
      const f2 = f1 ? parse(raw, start + f0 + f1) : 0;
      if (!f0 || !f1 || !f2) continue;
      let off = start;
      let last = start;
      while (true) {
        const n = parse(raw, off);
        if (!n || off + n > raw.length) break;
        off += n;
        last = off;
      }
      if (last - start >= 1024) return raw.subarray(start, last);
      break;
    }
  }
  return raw; // 认不出帧结构 → 原样（下游还有一次兜底）
}

/** 裸流 → 标准容器封装（whisper 识别率修正）：
 *  - 裸 MP3 帧（FF Ex）：whisper/Groq 对裸 MP3 帧识别良好，**原样传**。
 *  - 裸 AAC/ADTS（FF Fx &F0==F0）：封装成合法 M4A（见 aac-m4a.ts；必须带 moov/stsd/esds，
 *    只有 ftyp+mdat 的话 Groq 报 invalid_media_file）。
 *  返回 [封装后字节, 建议扩展名, content-type]。 */
export function wrapAudioContainer(raw: Uint8Array): [Uint8Array, string, string] {
  if (raw.length < 16) return [raw, "mp3", "audio/mpeg"];
  const b0 = raw[0], b1 = raw[1];

  // 已是标准容器 → 不动（按首字节猜类型）
  if (raw.subarray(0, 3).toString("latin1") === "ID3") return [raw, "mp3", "audio/mpeg"];
  if (raw.subarray(4, 8).toString("latin1") === "ftyp") return [raw, "m4a", "audio/mp4"];

  // 裸 MPEG 音频帧（MP3/MP2，layer≠00）→ 原样，Groq 能直接解。
  // 注意 MP3 头 0xFFFB 也满足 &F0==F0，必须用 layer 位（0x06）区分，否则会被当 ADTS 去封 M4A。
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0) return [raw, "mp3", "audio/mpeg"];

  // 裸 AAC/ADTS（layer=00）→ 封装成合法 M4A（必须带 moov/stsd/esds，只有 ftyp+mdat 时
  // Groq 报 invalid_media_file）。交给 muxer 自己扫同步字，所以不要求第 0 字节就是帧头。
  const m4a = wrapAdtsAsM4a(raw);
  if (m4a) return [m4a, "m4a", "audio/mp4"];

  // 未知格式 → 原样
  return [raw, "mp3", "audio/mpeg"];
}

/** 从实时流抓 LIVE_CAPTURE_S 秒音频（墙钟上限，不切半帧） */
async function captureLiveStream(src: string): Promise<Uint8Array | null> {
  const maxMs = LIVE_CAPTURE_S * 1000;
  const t0 = Date.now();
  const r = await fetch(src, {
    signal: AbortSignal.timeout(maxMs + 5000),
    headers: { "user-agent": "BreezeRadio-Subtitle/0.3", "accept": "audio/*, application/octet-stream" },
  });
  if (!r.ok || !r.body) {
    console.log("[live] fetch http=" + r.status + " hasBody=" + !!r.body + " url=" + src.slice(0, 80));
    return null;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const started = Date.now(); // 从「拿到响应头」开始计时：建连/TLS 不该算进抓取窗口
  while (Date.now() - started < maxMs) {
    const { value, done } = await Promise.race([
      reader.read(),
      new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) =>
        setTimeout(() => resolve({ value: undefined, done: true }), Math.max(0, maxMs - (Date.now() - started)) + 200)
      ),
    ]);
    if (done) break;
    if (value) { chunks.push(value); total += value.length; }
  }
  // 注意：不能 await cancel —— 它要等 socket 收尾，实测多花 3~4s，
  // 正好把窗口余量吃光（这是「抓 12s 却耗时 13.7s」的另一半原因）
  reader.cancel().catch(() => {});
  console.log("[live] captured bytes=" + total + " ms=" + (Date.now() - started) + " total=" + (Date.now() - t0) + " url=" + src.slice(0, 60));
  if (total < 2000) return null;
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.length; }
  return bytes;
}

async function transcribeLiveWindow(env: any, seg: Seg, src: string, srcLang: string, dstLang: string): Promise<Caption> {
  const empty: Caption = { sn: seg.sn, text: "", translation: "", duration_ms: Math.round(seg.dur * 1000), asr_ms: 0, translate_ms: 0 };

  // 抓取重试：CF 边缘预缓冲随机，偶发读到 <2KB（流断/抖动）→ 3s 后重抓，最多 3 次
  let bytes: Uint8Array | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      bytes = await captureLiveStream(src);
    } catch (e: any) {
      console.error("[live] capture error (attempt " + attempt + ") " + (e?.message || e));
      bytes = null;
    }
    if (bytes && bytes.length >= 2000) break;
    if (attempt < 2) {
      console.log("[live] capture too short (attempt " + attempt + "), retry in 1s");
      await new Promise((res) => setTimeout(res, 1000));
    }
  }
  if (!bytes || bytes.length < 2000) {
    console.log("[live] capture failed after 3 attempts, url=" + src.slice(0, 60));
    return empty;
  }

  // 帧对齐（丢首尾半帧）+ 容器封装
  bytes = alignAudioFrames(bytes);
  if (bytes.length < 2000) return empty;
  const [wrapped, ext, ctype] = wrapAudioContainer(bytes);

  const t0 = Date.now();
  const text = (await runAsr(env, wrapped, ext, ctype, true)).trim();
  const asrMs = Date.now() - t0;
  if (!text) {
    // 第一次 ASR 空（可能是 Groq 对该字节序列解码失败，或该窗口恰好纯音乐）
    // 重试一次：重新抓取 + 换 ASR 顺序（runAsr 内部已 CF AI→Groq 双通道）
    console.log("[live] asr empty first try, re-capturing once");
    const bytes2 = await captureLiveStream(src).catch(() => null);
    if (bytes2 && bytes2.length >= 2000) {
      const b2 = alignAudioFrames(bytes2);
      if (b2.length >= 2000) {
        const [w2, e2, c2] = wrapAudioContainer(b2);
        const retry = (await runAsr(env, w2, e2, c2, true)).trim();
        if (retry) {
          const t1 = Date.now();
          const translation = await translate(env, retry, srcLang, dstLang);
          return {
            sn: seg.sn, text: retry, translation,
            duration_ms: Math.round(seg.dur * 1000),
            asr_ms: Date.now() - t0, translate_ms: Date.now() - t1,
          };
        }
      }
    }
    return empty; // 两次都空 → 该窗口可能纯音乐，返回空（正常）
  }
  const t1 = Date.now();
  const translation = await translate(env, text, srcLang, dstLang);
  const trMs = Date.now() - t1;
  return {
    sn: seg.sn,
    text,
    translation,
    duration_ms: Math.round(seg.dur * 1000),
    asr_ms: asrMs,
    translate_ms: trMs,
  };
}

/** 取播放列表（含 master playlist 一级展开），带 4s 缓存 */
async function loadPlaylist(src: string): Promise<{ seq: number; segs: { url: string; dur: number }[] }> {
  const cacheKey = new Request("https://caption-cache.internal/pl?u=" + encodeURIComponent(src));
  const hit = await caches.default.match(cacheKey);
  if (hit) return await hit.json();

  let mediaUrl = src;
  let text = await fetchText(mediaUrl, 8000);
  if (text.includes("#EXT-X-STREAM-INF")) {
    const variant = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))[0];
    if (!variant) throw new Error("master playlist without variant");
    mediaUrl = new URL(variant, src).toString();
    text = await fetchText(mediaUrl, 8000);
  }
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  let seq = 0;
  let nextDur = 0;
  const segs: { url: string; dur: number }[] = [];
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) seq = parseInt(line.slice(22), 10) || 0;
    else if (line.startsWith("#EXTINF:")) nextDur = parseFloat(line.slice(8).split(",")[0]) || 0;
    else if (!line.startsWith("#")) {
      segs.push({ url: new URL(line, mediaUrl).toString(), dur: nextDur || 4 });
      nextDur = 0;
    }
  }
  const out = { seq, segs };
  const res = new Response(JSON.stringify(out), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${PLAYLIST_TTL_MS / 1000}` },
  });
  await caches.default.put(cacheKey, res);
  return out;
}

async function captionCacheGet(segUrl: string, srcLang = "English", dstLang = "Chinese"): Promise<Caption | null> {
  const key = new Request("https://caption-cache.internal/cap?u=" + encodeURIComponent(segUrl)
    + "&s=" + encodeURIComponent(srcLang) + "&d=" + encodeURIComponent(dstLang));
  const hit = await caches.default.match(key);
  if (!hit) return null;
  try { return await hit.json(); } catch { return null; }
}

async function captionCachePut(segUrl: string, cap: Caption, srcLang = "English", dstLang = "Chinese") {
  const key = new Request("https://caption-cache.internal/cap?u=" + encodeURIComponent(segUrl)
    + "&s=" + encodeURIComponent(srcLang) + "&d=" + encodeURIComponent(dstLang));
  const res = new Response(JSON.stringify(cap), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${CAPTION_TTL_S}` },
  });
  await caches.default.put(key, res);
}

async function transcribeSegmentUrl(env: any, seg: Seg, srcLang: string, dstLang: string): Promise<Caption> {
  const empty: Caption = { sn: seg.sn, text: "", translation: "", duration_ms: Math.round(seg.dur * 1000), asr_ms: 0, translate_ms: 0 };
  let bytes: Uint8Array;
  try {
    const r = await fetch(seg.url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return empty;
    bytes = new Uint8Array(await r.arrayBuffer());
  } catch { return empty; }
  if (bytes.length < 2000) return empty; // 过小的分片（占位/静音）

  // HLS 分片走 CF AI（TS/AAC/MP3 容器识别好）；Groq 网关不支持 TS，useGroq=false
  const t0 = Date.now();
  let text = (await runAsr(env, bytes, "mp3", "audio/mpeg", false)).trim();
  if (!text) {
    // CF AI 没出字（免费额度耗尽 / 识别失败）→ 从 TS 抽 AAC 封 M4A 交给 Groq。
    // Groq 不支持 .ts 容器，这是 HLS 台目前唯一的兜底通道。
    const adts = extractAdtsFromTs(bytes);
    if (adts) {
      const m4a = wrapAdtsAsM4a(adts);
      if (m4a) text = (await runAsr(env, m4a, "m4a", "audio/mp4", true, true)).trim();
    }
  }
  const asrMs = Date.now() - t0;
  if (!text) return empty;
  const t1 = Date.now();
  const translation = await translate(env, text, srcLang, dstLang);
  const trMs = Date.now() - t1;
  return {
    sn: seg.sn,
    text,
    translation,
    duration_ms: Math.round(seg.dur * 1000),
    asr_ms: asrMs,
    translate_ms: trMs,
  };
}

/** ASR：
 *  - CF Workers AI（whisper-large-v3-turbo）：对标准容器（TS 分片 / M4A / MP3）识别好，
 *    是 HLS 路径的主通道。
 *  - Groq 网关兜底：**仅对裸流（ext=mp3/m4a，live 模式）启用**——Groq 不支持 TS 容器，
 *    HLS 分片回落 Groq 必然 400。live 模式裸流 CF AI 识别率低，Groq 兜底提高成功率。
 *  所以：`useGroq` 只在 live 裸流路径传 true。 */
async function runAsr(env: any, bytes: Uint8Array, ext = "mp3", ctype = "audio/mpeg", useGroq = false, skipAi = false): Promise<string> {
  const b64 = toB64(bytes);
  const model = "whisper-large-v3-turbo";
  // 1) CF Workers AI（标准容器首选；裸流 CF AI 识别率低但先试，失败再 Groq）
  try {
    if (env.AI && !skipAi) {
      const res: any = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: b64, temperature: 0 });
      const text = (res?.text ?? "").trim();
      if (text) return text;
      // 空文本（可能是该段纯音乐，或裸流识别率低）→ 继续兜底
    } else {
      console.error("[asr] env.AI binding missing!");
    }
  } catch (e) {
    console.error("[asr] CF AI failed:", e);
  }
  // 2) Groq 网关兜底（仅裸流 live 模式；TS 容器不走这里）
  if (!useGroq) return "";
  try {
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: ctype }), "audio." + ext);
    fd.append("model", model);
    const tr0 = Date.now();
    const r = await fetch("https://models.breezeradio.com.cn/v1/audio/transcriptions", {
      method: "POST",
      headers: { "user-agent": "BreezeRadio-Subtitle/0.3" },
      body: fd,
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) {
      const bodyTxt = await r.text().catch(() => "");
      console.error("[asr] groq gateway http", r.status, bodyTxt.slice(0, 200));
      return "";
    }
    const j: any = await r.json();
    if (j?.error) { console.error("[asr] groq gateway err", j.error, "ms=", Date.now() - tr0); return ""; }
    console.log("[asr] groq gateway ok ms=" + (Date.now() - tr0) + " ext=" + ext + " text_len=" + (j?.text || "").length);
    return (j?.text ?? "").trim();
  } catch (e) {
    console.error("[asr] groq gateway failed:", e);
    return "";
  }
}

const TRANSLATE_MEMO = new Map<string, string>();
const TRANSLATE_TIMEOUT_MS = 12000;

/** 目标语言 → 提示词里的语言名，与 api_server.py 的 target_lang_map 同口径。
 *  前端 langPair() 只会给 Chinese / English，未命中时原样透传。 */
function translateTargetName(lang: string): string {
  const l = (lang || "").toLowerCase();
  if (l.indexOf("zh") === 0 || l.indexOf("chinese") >= 0) return "中文";
  if (l.indexOf("en") === 0 || l.indexOf("english") >= 0) return "English";
  return lang;
}

/** 主链路：免费 tencent/Hunyuan-MT-7B（硅基流动托管）。
 *  提示词与 api_server.py::_translate_chat 生产实测版本逐字一致，
 *  避免「服务端免费、Worker 收费」两套口径。实测延迟 500~1000ms。 */
async function hunyuanTranslate(text: string, dstLang: string, key: string): Promise<string> {
  const prompt = `将以下文本翻译成${translateTargetName(dstLang)}：\n${text}\n\n只返回翻译结果，不要其他内容。`;
  const resp = await fetch("https://api.siliconflow.cn/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: "tencent/Hunyuan-MT-7B",
      temperature: 0.3,
      max_tokens: 300,
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
  });
  if (!resp.ok) {
    throw new Error(`http ${resp.status} ${(await resp.text().catch(() => "")).slice(0, 120)}`);
  }
  const j: any = await resp.json();
  return (j.choices?.[0]?.message?.content || "").trim();
}

/** 兜底：原 DeepSeek 链路（付费，仅 hunyuanmt 未配 key / 失败时触发）。 */
async function deepseekTranslate(text: string, srcLang: string, dstLang: string, key: string): Promise<string> {
  const resp = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      // deepseek-chat 已退役，官方名为 deepseek-flash；显式关 thinking（V4 默认开，白烧 token）
      model: "deepseek-flash",
      temperature: 0.1,
      max_tokens: 300,
      extra_body: { thinking: { type: "disabled" } },
      messages: [
        { role: "system", content: `You are a broadcast subtitle translator. Translate from ${srcLang} to ${dstLang}. Output ONLY the translation, no quotes, no explanations.` },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
  });
  if (!resp.ok) return "";
  const j: any = await resp.json();
  return (j.choices?.[0]?.message?.content || "").trim();
}

async function translate(env: any, text: string, srcLang = "English", dstLang = "Chinese"): Promise<string> {
  if (!dstLang || dstLang.toLowerCase() === srcLang.toLowerCase()) return ""; // 同语种不翻
  const memoKey = srcLang + ">" + dstLang + "|" + text;
  const memo = TRANSLATE_MEMO.get(memoKey);
  if (memo) return memo;
  const memoize = (out: string): string => {
    if (TRANSLATE_MEMO.size > 500) TRANSLATE_MEMO.clear();
    TRANSLATE_MEMO.set(memoKey, out);
    return out;
  };

  // 1) 免费 Hunyuan-MT-7B：CF Secret SILICONFLOW_API_KEY
  //    （与服务端 BR_AI_SILICONFLOW_API_KEY 是同一把 key）
  const sfKey = env.SILICONFLOW_API_KEY as string | undefined;
  if (sfKey) {
    try {
      const out = await hunyuanTranslate(text, dstLang, sfKey);
      if (out) return memoize(out);
    } catch (e: any) {
      console.error("[translate] hunyuanmt failed, fallback to deepseek:", String(e?.message || e));
    }
  }

  // 2) 原有 DeepSeek 兜底
  const dsKey = env.DEEPSEEK_API_KEY as string | undefined;
  if (dsKey) {
    try {
      const out = await deepseekTranslate(text, srcLang, dstLang, dsKey);
      if (out) return memoize(out);
    } catch (e: any) {
      console.error("[translate] deepseek failed:", String(e?.message || e));
    }
  }
  return "";
}

// ============================================================
// 诊断：/api/probe?url=<m3u8>  → 播放列表可解析性 + 首个分片大小
// ============================================================
async function handleCacheCheck(url: URL): Promise<Response> {
  const src = (url.searchParams.get("url") || "").trim();
  const win = parseInt(url.searchParams.get("win") || "0", 10) || 0;
  const srcLang = url.searchParams.get("src") || "English";
  const dstLang = url.searchParams.get("dst") || "Chinese";
  const cached = await liveCaptionCacheGet(win, src, srcLang, dstLang);
  return json({ win, src: src.slice(0, 80), found: !!cached, text: cached ? (cached.text || "(empty)").slice(0, 100) : null, asr_ms: cached ? cached.asr_ms : null });
}

/** 同步抓取一次直连流（不走 waitUntil），返回诊断信息：fetch 状态 / 字节数 / 耗时 / ASR 结果 */
async function handleDebugLive(request: Request, url: URL, env: any): Promise<Response> {
  const src = (url.searchParams.get("url") || "").trim();
  if (!isAllowedAudioUrl(src)) return json({ ok: false, reason: "url_not_allowed" });
  const t0 = Date.now();
  let httpStatus = 0, hasBody = false, bytes = 0, fetchMs = 0, readMs = 0;
  let text = "";
  let asrErr = "";
  let allBytes: Uint8Array | null = null;
  try {
    const r = await fetch(src, {
      signal: AbortSignal.timeout(12000),
      headers: { "user-agent": "BreezeRadio-Subtitle/0.3", "accept": "audio/*, application/octet-stream" },
    });
    httpStatus = r.status; hasBody = !!r.body;
    if (r.body) {
      const t1 = Date.now();
      const reader = r.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      const maxMs = 8000 + 1500; // 诊断用 8s（避免同步超时；生产 transcribeLiveWindow 用 LIVE_CAPTURE_S）
      while (Date.now() - t1 < maxMs) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) { chunks.push(value); total += value.length; }
        // 不按字节截断（避免切半帧），只按墙钟上限
      }
      try { await reader.cancel(); } catch { /* ignore */ }
      readMs = Date.now() - t1;
      bytes = total;
      if (total >= 2000) {
        allBytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { allBytes.set(c, off); off += c.length; }
        allBytes = alignAudioFrames(allBytes); // 丢首尾半帧，Groq 才能解
      }
    }
    fetchMs = Date.now() - t0;
    if (allBytes) {
      const [wrapped, ext, ctype] = wrapAudioContainer(allBytes);
      const t2 = Date.now();
      // 直接走 Groq 网关（不经 runAsr 的 CF AI 前置，纯诊断）
      try {
        const fd = new FormData();
        fd.append("file", new Blob([wrapped], { type: ctype }), "audio." + ext);
        fd.append("model", "whisper-large-v3-turbo");
        const gr = await fetch("https://models.breezeradio.com.cn/v1/audio/transcriptions", {
          method: "POST",
          headers: { "user-agent": "BreezeRadio-Subtitle/0.3" },
          body: fd,
          signal: AbortSignal.timeout(30000),
        });
        const gj: any = await gr.json().catch(() => ({}));
        if (!gr.ok) asrErr = "groq http " + gr.status + " " + JSON.stringify(gj).slice(0, 150);
        else if (gj?.error) asrErr = String(gj.error).slice(0, 150);
        else text = (gj?.text || "").trim().slice(0, 120);
        console.log("[debug-live] groq http=" + gr.status + " text=" + text + " err=" + asrErr);
      } catch (e: any) {
        asrErr = "groq exc " + String(e?.message || e);
      }
    }
  } catch (e: any) {
    return json({ ok: false, error: String(e?.message || e), httpStatus, bytes, total_ms: Date.now() - t0 });
  }
  return json({ ok: true, httpStatus, hasBody, bytes, fetch_ms: fetchMs, read_ms: readMs,
    asr_text: text, asr_err: asrErr, total_ms: Date.now() - t0, url: src.slice(0, 80), wrapped: true });
}

// ============================================================
// 诊断端点保留：/api/cache-check（查某窗口缓存是否命中）、
// /api/debug-live（同步抓 8s 直连流 + Groq 网关，返回字节数/ASR 结果）
// 已移除 /api/asr-test（CF AI + Groq 双侧诊断，问题定位后删除）
// ============================================================

async function handleProbe(url: URL, env: any): Promise<Response> {
  const src = (url.searchParams.get("url") || "").trim();
  if (!isAllowedHlsUrl(src)) return json({ ok: false, reason: "url_not_allowed" });
  const t0 = Date.now();
  try {
    const pl = await loadPlaylist(src);
    const first = pl.segs[0];
    let bytes = 0;
    if (first) {
      const r = await fetch(first.url, { signal: AbortSignal.timeout(6000) });
      bytes = (await r.arrayBuffer()).byteLength;
    }
    return json({ ok: true, seq: pl.seq, segments: pl.segs.length, firstBytes: bytes, ms: Date.now() - t0 });
  } catch (e: any) {
    return json({ ok: false, error: String(e?.message || e), ms: Date.now() - t0 });
  }
}

// ============================================================
// 工具
// ============================================================
function dayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

let LAST_KV_ERROR = "";
async function quotaGet(env: any, scope: string): Promise<number> {
  const kv = env.SUBTITLE_QUOTA;
  if (!kv) { LAST_KV_ERROR = "no_binding"; return 0; }
  try {
    const v = await kv.get(`q:${dayKey()}:${scope}`);
    LAST_KV_ERROR = "";
    return Number(v || 0) || 0;
  } catch (e: any) { LAST_KV_ERROR = String(e?.message || e); return 0; }
}

async function quotaAdd(env: any, scope: string, sec: number) {
  const kv = env.SUBTITLE_QUOTA;
  if (!kv || sec <= 0) return;
  try {
    const key = `q:${dayKey()}:${scope}`;
    const cur = Number((await kv.get(key)) || 0) || 0;
    await kv.put(key, String(Math.round(cur + sec)), { expirationTtl: 172800 });
  } catch { /* 计数失败不影响出字幕 */ }
}

function json(o: any, status = 200, origin?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "vary": "Origin" };
  if (origin) headers["access-control-allow-origin"] = origin;
  return new Response(JSON.stringify(o), { status, headers });
}

function toB64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(bin);
}

function safeHost(origin: string): string {
  try { return new URL(origin).hostname; } catch { return ""; }
}

/** 只允许 http(s) 的 m3u8；拒绝内网/回环地址/非 80,443 端口（SSRF 基线防护） */
function isAllowedHlsUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (!/\.m3u8($|\?)/i.test(u.pathname + (u.search || ""))) return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  const h = u.hostname.toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return false;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
  return true;
}

/** 允许 http(s) 的音频直连流（MP3/AAC/OGG/ICY/Shoutcast）；拒绝内网/回环/非 80,443 端口。
 *  live 模式专用：不要求 .m3u8，但要求是已知音频扩展名或无扩展名（ICY 流）。 */
function isAllowedAudioUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  const h = u.hostname.toLowerCase();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return false;
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
  // 允许：.mp3/.aac/.ogg/.m4a/.opus/.webm 或无扩展名（ICY/Shoutcast 流，如 /stream;1）
  const path = u.pathname.toLowerCase();
  const ext = path.match(/\.([a-z0-9]{2,5})$/);
  if (ext) {
    const ok = ["mp3", "aac", "ogg", "oga", "m4a", "opus", "webm", "flac"].indexOf(ext[1]) >= 0;
    if (!ok) return false;
  }
  // 无扩展名也允许（ICY 流常是 /stream、/audio、/channel1 等路径），
  // 但拒绝明显的非音频路径（.m3u8 走 HLS 模式，.json/.xml/.txt 等拒绝）
  if (!ext) {
    if (/\.(m3u8|json|xml|txt|html?|php|asp)$/i.test(path)) return false;
  }
  return true;
}

async function fetchText(u: string, ms: number): Promise<string> {
  const r = await fetch(u, { signal: AbortSignal.timeout(ms), headers: { "user-agent": "BreezeRadio-Subtitle/0.3" } });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return await r.text();
}

// ============================================================
// 自测页（沙箱只用来验证接口，不接 App）
// ============================================================
function testPage() {
  return `<!doctype html><meta charset="utf-8"><title>字幕 Worker 自测</title>
<body style="font:14px/1.6 -apple-system;max-width:820px;margin:2rem auto">
<h3>字幕接口自测</h3>
<p>输入一个 HLS 播放列表地址（.m3u8），点开始：每 2s 拉一次，返回前方分片的字幕。</p>
<input id="u" style="width:70%" value="https://as-hls-ww-live.akamaized.net/pool_87948813/live/ww/bbc_world_service/bbc_world_service.isml/bbc_world_service-audio%3d96000.norewind.m3u8">
<button id="go">开始</button>
<pre id="log" style="background:#111;color:#0f0;padding:1rem;max-height:60vh;overflow:auto"></pre>
<script>
let timer=null, sn=0;
const log=(s)=>document.getElementById('log').textContent+=s+"\\n";
document.getElementById('go').onclick=async()=>{
  if(timer){clearInterval(timer);timer=null;return;}
  const u=document.getElementById('u').value;
  timer=setInterval(async()=>{
    try{
      const r=await fetch('/api/subtitle?sn='+sn+'&url='+encodeURIComponent(u));
      const j=await r.json();
      if(!j.supported){log('unsupported: '+j.reason);clearInterval(timer);timer=null;return;}
      if(j.latest_sn) sn=Math.min(j.latest_sn, Math.max(sn, 0));
      for(const c of (j.captions||[])){ log('sn='+c.sn+' | '+c.translation+'  ('+c.text.slice(0,50)+')'); sn=Math.max(sn,c.sn); }
    }catch(e){log('ERR '+e);}
  },2000);
};
</script>`;
}
