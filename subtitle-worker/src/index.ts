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
const LIVE_WINDOW_S = 8;         // live 模式：墙钟窗口 8s（对齐 HLS 6.4s 分片量级）
const ORIGIN_ALLOW = /(^|\.)breezeradio\.com\.cn$|^localhost$|^127\.0\.0\.1$/;

export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(testPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/api/subtitle") {
      return handleSubtitle(request, url, env);
    }
    if (url.pathname === "/api/status") {
      return json({ ok: true, service: "broadcast-subtitle", version: "0.3" });
    }
    if (url.pathname === "/api/probe") {
      return handleProbe(url, env);
    }
    return new Response("not found", { status: 404 });
  },
};

// ============================================================
// 字幕接口：GET /api/subtitle?url=<m3u8>&sn=<客户端当前分片序号>
// 返回 { supported, latest_sn, captions:[{sn,text,translation,...}] }
// ============================================================
async function handleSubtitle(request: Request, url: URL, env: any): Promise<Response> {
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
  const todo = segs.filter((s) => s.sn > clientSn && s.sn <= clientSn + MAX_AHEAD);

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

  // 客户端 sn 领先太多（不可能，实时流无回溯）：只报当前窗口
  if (clientSn > edgeWin + 1) {
    return json({ supported: true, latest_sn: edgeWin, avg_duration_s: LIVE_WINDOW_S, captions: [], mode: "live" }, 200, origin);
  }

  const hits: Caption[] = [];
  const pending: number[] = [];
  // 客户端「前方」窗口：clientSn+1 .. min(edgeWin, clientSn+MAX_AHEAD)
  // 可抓的只有 edgeWin（正在进行的窗口，实时流只能从「现在」起读）
  for (let win = Math.max(clientSn + 1, edgeWin - 1); win <= Math.min(edgeWin, clientSn + MAX_AHEAD); win++) {
    const cached = await liveCaptionCacheGet(win, src, srcLang, dstLang);
    if (cached) { if (cached.text) hits.push(cached); continue; }
    const lockKey = win + "|" + src + "|" + srcLang + ">" + dstLang;
    if (win === edgeWin && !LIVE_INFLIGHT.has(lockKey)) {
      LIVE_INFLIGHT.add(lockKey);
      const seg: Seg = { sn: win, url: src, dur: LIVE_WINDOW_S, startMs: win * LIVE_WINDOW_S * 1000 };
      ctx.waitUntil((async () => {
        try {
          const cap = await transcribeLiveWindow(env, seg, src, srcLang, dstLang);
          await liveCaptionCachePut(win, src, cap, srcLang, dstLang);
          if (cap.text) await quotaAdd(env, quotaScope, cap.duration_ms / 1000);
        } catch (e) {
          console.error("[live]", e);
        } finally {
          LIVE_INFLIGHT.delete(lockKey);
        }
      })());
    }
    pending.push(win);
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
  const res = new Response(JSON.stringify(cap), {
    headers: { "content-type": "application/json", "cache-control": `public, max-age=${CAPTION_TTL_S}` },
  });
  await caches.default.put(key, res);
}

/** 从实时流读 LIVE_WINDOW_S 秒音频，转写 + 翻译 */
async function transcribeLiveWindow(env: any, seg: Seg, src: string, srcLang: string, dstLang: string): Promise<Caption> {
  const empty: Caption = { sn: seg.sn, text: "", translation: "", duration_ms: Math.round(seg.dur * 1000), asr_ms: 0, translate_ms: 0 };
  let bytes: Uint8Array;
  try {
    // 读「从当前时刻起」的 LIVE_WINDOW_S 秒实时流：
    // fetch 流式读，读到 LIVE_WINDOW_S 秒（墙钟）或 LIVE_WINDOW_S * 16KB/s（按 128kbps 估）的字节就停。
    // 实时流按 1x 速度出数据，所以读满 LIVE_WINDOW_S 秒墙钟 ≈ 拿到 LIVE_WINDOW_S 秒音频。
    const t0 = Date.now();
    const maxMs = LIVE_WINDOW_S * 1000 + 1500; // 留 1.5s 缓冲
    const r = await fetch(src, { headers: { "user-agent": "BreezeRadio-Subtitle/0.3", "accept": "audio/*, application/octet-stream" } });
    if (!r.ok || !r.body) return empty;
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (Date.now() - t0 < maxMs) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) { chunks.push(value); total += value.length; }
      // 字节数上限保护（防止 128kbps 以上流读超）：LIVE_WINDOW_S * 32KB（256kbps 上限）
      if (total >= LIVE_WINDOW_S * 32 * 1024) break;
    }
    try { await reader.cancel(); } catch { /* ignore */ }
    bytes = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.length; }
  } catch { return empty; }
  if (bytes.length < 2000) return empty;

  const t0 = Date.now();
  const text = (await runAsr(env, bytes)).trim();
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

  const t0 = Date.now();
  const text = (await runAsr(env, bytes)).trim();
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

async function runAsr(env: any, bytes: Uint8Array): Promise<string> {
  const b64 = toB64(bytes);
  try {
    const res: any = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: b64, temperature: 0 });
    return res?.text ?? "";
  } catch (e) {
    console.error("[asr]", e);
    return "";
  }
}

const TRANSLATE_MEMO = new Map<string, string>();

async function translate(env: any, text: string, srcLang = "English", dstLang = "Chinese"): Promise<string> {
  if (!dstLang || dstLang.toLowerCase() === srcLang.toLowerCase()) return ""; // 同语种不翻
  const memoKey = srcLang + ">" + dstLang + "|" + text;
  const memo = TRANSLATE_MEMO.get(memoKey);
  if (memo) return memo;
  const key = env.DEEPSEEK_API_KEY as string | undefined;
  if (!key) return "";
  try {
    const resp = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        temperature: 0.1,
        max_tokens: 300,
        messages: [
          { role: "system", content: `You are a broadcast subtitle translator. Translate from ${srcLang} to ${dstLang}. Output ONLY the translation, no quotes, no explanations.` },
          { role: "user", content: text },
        ],
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return "";
    const j: any = await resp.json();
    const out = (j.choices?.[0]?.message?.content || "").trim();
    if (out) {
      if (TRANSLATE_MEMO.size > 500) TRANSLATE_MEMO.clear();
      TRANSLATE_MEMO.set(memoKey, out);
    }
    return out;
  } catch {
    return "";
  }
}

// ============================================================
// 诊断：/api/probe?url=<m3u8>  → 播放列表可解析性 + 首个分片大小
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
