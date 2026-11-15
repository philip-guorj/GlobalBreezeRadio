/**
 * Cloudflare Worker — Radio Proxy（Render radio-proxy-server 的等价实现）
 *
 * 从 render server.js v2.2 移植，补齐：
 *   - 301/302/303/307/308 重定向手动跟随（fetch 默认会跟随但会丢失最终 base）
 *   - HLS m3u8 播放列表重写（分片 / #EXT-X-KEY / #EXT-X-MAP 的 URI="..." 回指本代理）
 *   - /proxy/audio.m3u8 端点（Android 原生 HLS 用）
 *
 * 端点（与 Render / 腾讯云 br-api 完全一致）：
 *   GET /health
 *   GET /proxy/audio?url=<encoded-url>
 *   GET /proxy/audio.m3u8?url=<encoded-url>
 *
 * 注意：Workers 无 Node API（无 Buffer / http 模块），全部用 Web 标准 API。
 */

const HLS_PROXY_PATH = '/proxy/audio?url=';
const VERSION = 'cf-v2.7-edge';
const UPSTREAM_TIMEOUT_MS = 20000;   // Workers 请求总时长上限 30s，留余量
const MAX_REDIRECTS = 5;

// ---- 统一 OpenAI 兼容模型网关（Gemini + Groq 自动分流）----
// 由 Cloudflare 控制台 Secrets 注入 GOOGLE_API_KEY 与 GROQ_API_KEY（源码不落 key）
const GEMINI_UPSTREAM = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GROQ_UPSTREAM = 'https://api.groq.com/openai/v1/chat/completions';

// Gemini 不认的非标参数（CodeBuddy / OpenCode ai-sdk 等常带）
const GEMINI_UNSUPPORTED = new Set([
  'frequency_penalty', 'presence_penalty', 'logprobs', 'top_logprobs',
  'logit_bias', 'seed', 'n', 'best_of', 'echo', 'suffix',
  'store', 'stream_options', 'parallel_tool_calls', 'service_tier',
  'metadata', 'prediction', 'variants',
]);

// Groq 过滤非标参数（防 400）
const GROQ_UNSUPPORTED = new Set([
  'store', 'metadata', 'prediction', 'variants',
]);

// 判断是否为 Gemini 模型
function isGeminiModel(name) {
  if (typeof name !== 'string') return true; // 默认走 Gemini
  const m = name.toLowerCase().trim();
  const pure = m.includes('/') ? m.slice(m.indexOf('/') + 1) : m;
  return pure.startsWith('gemini-');
}

// 旧 Gemini 模型名自动映射
function mapLegacyModel(name) {
  if (typeof name !== 'string') return name;
  const m = name.toLowerCase().trim();
  const pure = m.includes('/') ? m.slice(m.indexOf('/') + 1) : m;
  if (!pure.startsWith('gemini-')) return name;
  if (/^gemini-3/.test(pure)) return pure;
  if (/pro|ultra/.test(pure)) return 'gemini-3.1-pro-preview';
  if (/flash|lite|nano|exp/.test(pure)) return 'gemini-3.8-flash';
  return pure;
}

// 清洗 Groq 模型名（去除客户端可能携带的 groq/ 前缀，并映射短别名）
function sanitizeGroqModel(name) {
  if (typeof name !== 'string') return name;
  let m = name.trim();
  if (m.toLowerCase().startsWith('groq/')) {
    m = m.slice(5);
  }
  const low = m.toLowerCase();
  if (low === 'gpt-oss-120b') return 'openai/gpt-oss-120b';
  if (low === 'gpt-oss-20b') return 'openai/gpt-oss-20b';
  if (low === 'qwen-3.8-27b' || low === 'qwen3.8-27b') return 'qwen/qwen3.8-27b';
  return m;
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

// ---------------- 工具函数 ----------------

function isHlsPlaylist(url, contentType) {
  if ((contentType || '').toLowerCase().includes('mpegurl')) return true;
  return (url || '').toLowerCase().includes('.m3u8');
}

function wrapSegmentUrl(ref, baseUrl) {
  const uri = (ref || '').trim();
  if (!uri) return uri;
  if (uri.includes(HLS_PROXY_PATH)) return uri; // 已包装，防二次嵌套
  try {
    return HLS_PROXY_PATH + encodeURIComponent(new URL(uri, baseUrl).href);
  } catch {
    return uri;
  }
}

// 普通行是分片/子播放列表；#EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA 的 URI="..." 也需重写
function rewriteM3u8(text, baseUrl) {
  return text.split(/\r?\n/).map((raw) => {
    const line = raw.trim();
    if (!line) return raw;
    if (line.startsWith('#')) {
      if (!line.includes('URI="')) return line;
      return line.replace(/URI="([^"]*)"/g, (_m, uri) => 'URI="' + wrapSegmentUrl(uri, baseUrl) + '"');
    }
    return wrapSegmentUrl(line, baseUrl);
  }).join('\n') + '\n';
}

function pickHeaders(upstream, names) {
  const out = new Headers();
  for (const name of names) {
    const v = upstream.headers.get(name);
    if (v !== null) out.set(name, v);
  }
  return out;
}

function textResponse(body, status, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...(extraHeaders || {}) },
  });
}

function concatChunks(chunks, total) {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

// 手动跟随重定向，返回 { resp, finalUrl }
async function fetchWithRedirect(targetUrl, signal) {
  let currentUrl = targetUrl;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const resp = await fetch(currentUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit/537.36',
        'Referer': new URL(currentUrl).origin,
        'Accept': '*/*',
        // 不请求压缩：音频流按原始字节透传，避免二次解压/长度不符
        'Accept-Encoding': 'identity',
      },
      redirect: 'manual',
      signal,
    });

    if (![301, 302, 303, 307, 308].includes(resp.status)) {
      return { resp, finalUrl: currentUrl };
    }

    const location = resp.headers.get('location');
    if (!location) return { resp, finalUrl: currentUrl, redirectError: resp.status };

    try {
      currentUrl = new URL(location, currentUrl).href;
    } catch {
      return { resp: null, finalUrl: currentUrl, badLocation: location };
    }
    if (resp.body) { try { await resp.body.cancel(); } catch { /* ignore */ } }
  }
  return { resp: null, finalUrl: currentUrl, tooManyRedirects: true };
}

// HLS 播放列表读全文重写，其余字节流式透传；baseUrl 必须是最终（重定向后）上游 URL
async function sendUpstream(upstreamResp, baseUrl, signal) {
  const contentType = upstreamResp.headers.get('content-type') || '';

  if (isHlsPlaylist(baseUrl, contentType) && upstreamResp.body) {
    const chunks = [];
    let total = 0;
    const reader = upstreamResp.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const bytes = concatChunks(chunks, total);
    const text = new TextDecoder('utf-8').decode(bytes);

    if (!text.includes('#EXTM3U')) {
      // 像 HLS 但不是播放列表 → 原样返回，避免误伤
      const h = pickHeaders(upstreamResp, ['content-type', 'accept-ranges', 'icy-name', 'icy-genre']);
      if (!h.has('content-type')) h.set('content-type', contentType || 'audio/mpeg');
      h.set('content-length', String(bytes.length));
      for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v);
      return new Response(bytes, { status: 200, headers: h });
    }

    const rewritten = rewriteM3u8(text, baseUrl);
    const out = new TextEncoder().encode(rewritten);
    const h = new Headers({
      'content-type': 'application/vnd.apple.mpegurl',
      'cache-control': 'no-cache',
      'content-length': String(out.length),
      ...CORS_HEADERS,
    });
    return new Response(out, { status: 200, headers: h });
  }

  // 非 HLS：流式透传
  const h = pickHeaders(upstreamResp, ['content-type', 'content-length', 'accept-ranges', 'icy-name', 'icy-genre']);
  if (!h.has('content-type')) h.set('content-type', contentType || 'audio/mpeg');
  for (const [k, v] of Object.entries(CORS_HEADERS)) h.set(k, v);
  // 流式响应不能带 content-length（上游可能被改写/压缩），交给平台分块传输
  h.delete('content-length');
  return new Response(upstreamResp.body, { status: upstreamResp.status, headers: h });
}

// ---------------- Gemini 代理（OpenAI 兼容） ----------------
async function handleGemini(body, env) {
  const apiKey = env && env.GOOGLE_API_KEY;
  if (!apiKey) {
    return textResponse({ error: 'GOOGLE_API_KEY not configured (Cloudflare Worker Secrets)' }, 500);
  }

  // Google 新一代 Auth key（AQ. 开头，2026 年起 AI Studio 默认发放）不支持 OpenAI 兼容路由的
  // `Authorization: Bearer`（会报 401 UNAUTHENTICATED / "Multiple authentication credentials"），
  // 仅接受原生网关的 `x-goog-api-key` 头。老 AIza key 则两种都兼容 —— 按 key 前缀自动选择鉴权方式。
  // 统一使用 Bearer 鉴权：兼容老 AIza key 与 2026 年起默认发放的新 AQ. Auth key
  // （实测 AQ. key 在 OpenAI 兼容路由经 Bearer 可正常通过，x-goog-api-key 反而被拒）
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + apiKey,
  };

  // 过滤 Gemini 不支持的参数（与 Python 版逐字段一致）
  const filtered = {};
  const removed = [];
  for (const [k, v] of Object.entries(body)) {
    if (GEMINI_UNSUPPORTED.has(k)) removed.push(k);
    else filtered[k] = v;
  }
  const isStream = !!filtered.stream;

  if (removed.length) {
    console.log('[GeminiProxy] filtered unsupported params:', removed.join(', '),
                '| model=' + (filtered.model || '?'), '| stream=' + isStream);
  }

  // 旧模型名自动映射（1.x/2.x → 现役 3.x）
  if (typeof filtered.model === 'string') {
    const original = filtered.model;
    filtered.model = mapLegacyModel(filtered.model);
    if (filtered.model !== original) {
      console.log('[GeminiProxy] mapped legacy model:', original, '->', filtered.model);
    }
  }

  // 保护：Gemini 3.x 包含深度思考（Thinking），若 max_tokens 过小会被思考过程消耗殆尽导致输出截断
  if (typeof filtered.max_tokens === 'number' && filtered.max_tokens > 0 && filtered.max_tokens < 1500) {
    filtered.max_tokens = 1500;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000); // 120s 宽松超时
  try {
    // 地理自愈 + 高负载自愈：
    // 1) 400 且含 "not supported for the API use" → Workers 出口 POP 落在 Google 不支持的地区（如 HK），换 POP 重试；
    // 2) 503 / 429 → Gemini 3.x 间歇性 "high demand"/限流，瞬时抖动，短暂等待后重试一次可显著提高主力命中率。
    let resp;
    for (let attempt = 0; ; attempt++) {
      resp = await fetch(GEMINI_UPSTREAM, {
        method: 'POST',
        headers,
        body: JSON.stringify(filtered),
        redirect: 'follow',
        signal: controller.signal,
      });
      if (resp.status !== 400 && resp.status !== 401 && resp.status !== 503 && resp.status !== 429) break;
      const errText = await resp.text();
      const isGeo = resp.status === 400 && errText.includes('not supported for the API use');
      const isAuth = resp.status === 401 && errText.toLowerCase().includes('oauth'); // AQ./AIza key 偶发 OAuth 误判
      const isBusy = (resp.status === 503 || resp.status === 429) && attempt < 1;    // 高负载/限流仅补试一次
      if (attempt < 2 && (isGeo || isAuth || isBusy)) {
        console.log('[GeminiProxy] upstream ' + resp.status +
                    (isGeo ? ' (geo-rejected)' : isAuth ? ' (auth-blip)' : ' (busy)') +
                    ' attempt ' + (attempt + 1) + ', retrying after 800ms');
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[GeminiProxy] upstream ' + resp.status + ': ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (!resp.ok) {
      const errText = await resp.text();
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[GeminiProxy] upstream ' + resp.status + ': ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (isStream) {
      // SSE 透传
      return new Response(resp.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...CORS_HEADERS,
        },
      });
    }

    const json = await resp.json();
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    console.log('[GeminiProxy] ' + (aborted ? 'timeout' : 'error') + ': ' + ((err && err.message) || err));
    return textResponse({
      error: aborted ? 'Gemini upstream timeout' : 'Gemini upstream error',
      message: (err && err.message) || String(err),
    }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- Gemini 向量化代理（OpenAI 兼容 /v1/embeddings） ----------------
// 语义搜索需要实时把用户查询转向量，必须与建库时用同一个模型。
// Gemini 的 OpenAI 兼容 embeddings 端点与 chat 端点不同，需单独代理。
const GEMINI_EMBEDDINGS_UPSTREAM = 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';

// Gemini 向量模型名归一化：
//   text-embedding-004     → 768 维（稳定，语义搜索首选）
//   gemini-embedding-001   → 3072 维，支持 dimensions 参数降维（768/1536）
function normalizeEmbeddingModel(name) {
  if (typeof name !== 'string' || !name.trim()) return 'text-embedding-004';
  let m = name.trim();
  const low = m.toLowerCase();
  if (low.includes('/')) m = m.slice(m.lastIndexOf('/') + 1);
  if (low === 'embedding-001') return 'text-embedding-004';
  if (low === 'gemini-embedding' || low === 'gemini-embeddings') return 'gemini-embedding-001';
  return m;
}

async function handleEmbeddings(body, env) {
  const apiKey = env && env.GOOGLE_API_KEY;
  if (!apiKey) {
    return textResponse({ error: 'GOOGLE_API_KEY not configured (Cloudflare Worker Secrets)' }, 500);
  }

  // 只透传 embeddings 端点认识的字段
  const payload = {};
  for (const k of ['model', 'input', 'dimensions', 'task_type', 'encoding_format']) {
    if (body && body[k] !== undefined) payload[k] = body[k];
  }
  payload.model = normalizeEmbeddingModel(payload.model);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    // 地理自愈：与 chat 端点一致，Workers 出口 POP 可能落在 Google 不支持的地区
    let resp;
    for (let attempt = 0; ; attempt++) {
      resp = await fetch(GEMINI_EMBEDDINGS_UPSTREAM, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (resp.status !== 400) break;
      const errText = await resp.text();
      if (attempt < 2 && errText.includes('not supported for the API use')) {
        console.log('[EmbeddingsProxy] geo-rejected (attempt ' + (attempt + 1) + '), retrying');
        continue;
      }
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[EmbeddingsProxy] upstream 400: ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (!resp.ok) {
      const errText = await resp.text();
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[EmbeddingsProxy] upstream ' + resp.status + ': ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    const json = await resp.json();
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    console.log('[EmbeddingsProxy] ' + (aborted ? 'timeout' : 'error') + ': ' + ((err && err.message) || err));
    return textResponse({
      error: aborted ? 'Embeddings upstream timeout' : 'Embeddings upstream error',
      message: (err && err.message) || String(err),
    }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- Groq 代理（OpenAI 原生兼容，极速推理） ----------------
// 双通道自愈：优先直连 Groq；若因客户端地域（如中国大陆 IP 被 Groq 的 CF 盾拒绝 403）
// 则自动无感切换至新加坡服务器反向代理（清洗 IP 标头），保证 100% 成功率。
const GROQ_DIRECT_UPSTREAM = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_FALLBACK_UPSTREAM = 'https://breezeradio.com.cn/groq/chat/completions';

// ---------------- Groq ASR 代理（OpenAI 兼容 /v1/audio/transcriptions） ----------------
// 服务端语音转写（br-api /api/v1/ai/transcribe 的 "cf" provider）的备用链路：
// SiliconFlow 直连欠费/宕机时走这里；GROQ_API_KEY 只存 CF Secrets，服务端无需持有。
// 双通道自愈（与 chat 端点一致）：CF 边缘出口被 Groq WAF 403 时，自动切到新加坡
// 服务器反向代理 breezeradio.com.cn/groq/audio/transcriptions（清洗 IP 标头）。
const GROQ_ASR_UPSTREAM = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_ASR_FALLBACK_UPSTREAM = 'https://breezeradio.com.cn/groq/audio/transcriptions';
const GROQ_ASR_DEFAULT_MODEL = 'whisper-large-v3-turbo';

// 只允许 whisper 系列进 ASR 端点；未知模型回落默认值（防把 chat 模型名误转发）
function normalizeAsrModel(name) {
  if (typeof name !== 'string' || !name.trim()) return GROQ_ASR_DEFAULT_MODEL;
  const low = name.trim().toLowerCase();
  if (low.startsWith('whisper')) return GROQ_ASR_DEFAULT_MODEL;
  return GROQ_ASR_DEFAULT_MODEL;
}

async function handleAsrTranscriptions(request, env) {
  const apiKey = env && env.GROQ_API_KEY;
  if (!apiKey) {
    return textResponse({ error: 'GROQ_API_KEY not configured (Cloudflare Worker Secrets)' }, 500);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return textResponse({ error: 'Invalid multipart/form-data body' }, 400);
  }
  const file = form.get('file');
  if (!file) return textResponse({ error: 'Missing file field' }, 400);

  // 重建 FormData（Request body 流只能消费一次，双通道需要两份）
  const buildForm = () => {
    const fd = new FormData();
    fd.append('file', file, (file.name && file.name !== 'blob') ? file.name : 'audio.wav');
    fd.append('model', normalizeAsrModel(form.get('model')));
    for (const k of ['language', 'response_format', 'temperature']) {
      const v = form.get(k);
      if (v !== null && v !== '') fd.append(k, v);
    }
    return fd;
  };
  const post = (upstreamUrl, signal) => fetch(upstreamUrl, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey },
    body: buildForm(),
    signal,
  });

  // Workers 免费档 wall-clock 30s 上限；语音搜索音频都很短，25s 留余量
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    let resp = await post(GROQ_ASR_UPSTREAM, controller.signal);

    // ✈ 地理自愈：直连 403（Groq WAF 拦截了 CF 边缘出口）→ 走新加坡隧道
    if (resp.status === 403) {
      const errText = await resp.text();
      if (errText.includes('Forbidden')) {
        console.log('[AsrProxy] direct upstream 403 Forbidden, falling back to Singapore tunnel');
        resp = await post(GROQ_ASR_FALLBACK_UPSTREAM, controller.signal);
      }
    }

    if (!resp.ok) {
      const errText = await resp.text();
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[AsrProxy] upstream ' + resp.status + ': ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }
    const json = await resp.json();
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    console.log('[AsrProxy] ' + (aborted ? 'timeout' : 'error') + ': ' + ((err && err.message) || err));
    return textResponse({
      error: aborted ? 'ASR upstream timeout' : 'ASR upstream error',
      message: (err && err.message) || String(err),
    }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

async function handleGroq(body, env) {
  const apiKey = env && env.GROQ_API_KEY;
  if (!apiKey) {
    return textResponse({ error: 'GROQ_API_KEY not configured (Cloudflare Worker Secrets)' }, 500);
  }

  // 过滤非标字段，并清洗模型名称（去除 groq/ 前缀）
  const filtered = {};
  for (const [k, v] of Object.entries(body)) {
    if (!GROQ_UNSUPPORTED.has(k)) filtered[k] = v;
  }
  if (typeof filtered.model === 'string') {
    filtered.model = sanitizeGroqModel(filtered.model);
  }

  // Groq 只认 `reasoning` 字段，不认 `reasoning_content`。
  // OpenCode 的 OpenAI 兼容层在重打包多轮历史时，会把 reasoning 塞进 `reasoning_content`，
  // 这里在网关侧统一重命名，避免 400。
  if (Array.isArray(filtered.messages)) {
    filtered.messages = filtered.messages.map((m) => {
      if (m && typeof m === 'object' && m.role === 'assistant' && m.reasoning_content !== undefined) {
        const { reasoning_content, ...rest } = m;
        return { ...rest, reasoning: reasoning_content };
      }
      return m;
    });
  }

  // 保护：Groq 多数模型 max_completion_tokens / max_tokens 上限通常为 16384，
  // 客户端（如 OpenCode）常默认发 32k/64k 导致 400，自动限幅
  if (typeof filtered.max_completion_tokens === 'number' && filtered.max_completion_tokens > 16384) {
    filtered.max_completion_tokens = 16384;
  }
  if (typeof filtered.max_tokens === 'number' && filtered.max_tokens > 16384) {
    filtered.max_tokens = 16384;
  }

  const isStream = !!filtered.stream;
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + apiKey,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);

  const tryFetch = async (upstreamUrl) => {
    return await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(filtered),
      redirect: 'follow',
      signal: controller.signal,
    });
  };

  try {
    let resp = await tryFetch(GROQ_DIRECT_UPSTREAM);

    // ✈ 地理自愈：若上游返回 403 Forbidden（Groq WAF 拦截了客户端真实地域），自动走自建新加坡隧道
    if (resp.status === 403) {
      const errText = await resp.text();
      if (errText.includes('Forbidden')) {
        console.log('[GroqProxy] direct upstream 403 Forbidden, falling back to Singapore tunnel');
        resp = await tryFetch(GROQ_FALLBACK_UPSTREAM);
      } else {
        // 其他 403 错误原样解析
        let errJson;
        try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
        return new Response(JSON.stringify(errJson), {
          status: 403,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
    }

    if (!resp.ok) {
      const errText = await resp.text();
      let errJson;
      try { errJson = JSON.parse(errText); } catch { errJson = { error: errText.slice(0, 500) }; }
      console.log('[GroqProxy] upstream ' + resp.status + ': ' + errText.slice(0, 300));
      return new Response(JSON.stringify(errJson), {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
      });
    }

    if (isStream) {
      return new Response(resp.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...CORS_HEADERS,
        },
      });
    }

    const json = await resp.json();
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    console.log('[GroqProxy] ' + (aborted ? 'timeout' : 'error') + ': ' + ((err && err.message) || err));
    return textResponse({
      error: aborted ? 'Groq upstream timeout' : 'Groq upstream error',
      message: (err && err.message) || String(err),
      detail: String((err && err.stack) || err),
    }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

// 统一模型分流处理入口
async function handleChatCompletions(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return textResponse({ error: 'Invalid JSON body' }, 400);
  }

  const model = body.model || '';
  if (isGeminiModel(model)) {
    return handleGemini(body, env);
  } else {
    // 调试标志
    const res = await handleGroq(body, env);
    res.headers.set('X-Breeze-Route', 'groq');
    return res;
  }
}

// 统一模型列表获取入口（OpenAI 兼容 GET /v1/models）
function handleListModels(_env) {
  // 只列免费额度模型；收费模型（gemini-3.1-pro-preview）不在列表中展示，
  // 但仍可通过 /v1/chat/completions 按名调用（mapLegacyModel 映射保留，兼容老客户端）
  const models = [
    { id: 'gemini-3.8-flash', object: 'model', owned_by: 'google' },
    { id: 'qwen/qwen3.8-27b', object: 'model', owned_by: 'groq' },
    { id: 'openai/gpt-oss-120b', object: 'model', owned_by: 'groq' },
    { id: 'openai/gpt-oss-20b', object: 'model', owned_by: 'groq' },
    { id: 'whisper-large-v3-turbo', object: 'model', owned_by: 'groq' },
    { id: 'meta-llama/llama-prompt-guard-2-86m', object: 'model', owned_by: 'groq' },
  ];
  return new Response(JSON.stringify({ object: 'list', data: models }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

// ---------------- 代理主逻辑 ----------------

// 范围 B：实时收听上报（fire-and-forget，跳过 HLS 分片；靠 url_host 折叠 + admin 90s 窗口）
function _isHlsSegment(u) {
  return /\.(ts|m4s|pdt)(\?|#|$)/i.test(u || '');
}
function _telemetryReport(env, ctx, targetUrl, clientIp) {
  const base = (env && env.TELEMETRY_URL) || 'https://breezeradio.com.cn/api/telemetry/active';
  if (!base) return; // 安全 no-op，不影响转发
  const payload = JSON.stringify({ source: 'cf', url: targetUrl, client_ip: clientIp || '' });
  const doReport = async () => {
    try {
      await fetch(base, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Br-Telemetry-Key': (env && env.TELEMETRY_KEY) || '',
        },
        body: payload,
      });
    } catch (e) { /* 上报失败绝不影响音频转发 */ }
  };
  if (ctx) { ctx.waitUntil(doReport()); } else { doReport().catch(() => {}); }
}

async function handleProxy(request, env, ctx) {
  const url = new URL(request.url);

  // 兼容 Java URLEncoder（空格被编成 +）
  let targetUrl;
  try {
    targetUrl = decodeURIComponent((url.searchParams.get('url') || '').replace(/\+/g, '%20'));
  } catch {
    return textResponse({ error: 'Invalid url parameter' }, 400);
  }
  if (!targetUrl) return textResponse({ error: 'Missing url parameter' }, 400);

  // 范围 B：playlist/长流上报一次实时收听（HLS 分片跳过，避免 segment 高频刷 br-api）
  if (!_isHlsSegment(targetUrl)) {
    _telemetryReport(env, ctx, targetUrl, request.headers.get('cf-connecting-ip'));
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return textResponse({ error: 'Invalid URL format' }, 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return textResponse({ error: 'Unsupported protocol', protocol: parsed.protocol }, 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const { resp, finalUrl, redirectError, tooManyRedirects, badLocation } =
      await fetchWithRedirect(targetUrl, controller.signal);

    if (!resp) {
      if (tooManyRedirects) return textResponse({ error: 'Too many redirects' }, 502);
      return textResponse({ error: 'Bad redirect location', location: badLocation }, 502);
    }
    if (redirectError) {
      return textResponse({ error: 'Redirect without location', status: redirectError }, 502);
    }
    if (resp.status !== 200) {
      return textResponse({
        error: 'Target error', status: resp.status, statusText: resp.statusText,
      }, 502);
    }

    return await sendUpstream(resp, finalUrl, controller.signal);
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return textResponse({
      error: aborted ? 'Proxy request timeout' : 'Proxy request failed',
      name: (err && err.name) || 'Error',
      message: (err && err.message) || String(err),
    }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- 入口 ----------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/health') {
      return textResponse({ status: 'ok', version: VERSION, timestamp: new Date().toISOString() });
    }

    if (url.pathname === '/' ) {
      return textResponse({
        service: 'Breeze Model Gateway & Radio Proxy (CF Worker)',
        version: VERSION,
        endpoints: {
          health: '/health',
          models: '/v1/models (GET, lists supported Gemini & Groq models)',
          chat: '/v1/chat/completions (POST, auto-routes Gemini or Groq by model name)',
          embeddings: '/v1/embeddings (POST, Gemini text-embedding-004 / gemini-embedding-001)',
          asr: '/v1/audio/transcriptions (POST, Groq whisper-large-v3-turbo)',
          proxy: '/proxy/audio?url=ENCODED_URL',
          proxyHls: '/proxy/audio.m3u8?url=ENCODED_URL',
          resolve: '/resolve/{station_uuid} (GET, reads KV; 404 if miss)',
        },
      });
    }

    // 边缘解析：station_uuid → 播放地址（KV 缓存，家服关机也能播云收藏）
    if (url.pathname.startsWith('/resolve/')) {
      return handleResolve(url, env, ctx);
    }

    if (url.pathname === '/proxy/audio' || url.pathname === '/proxy/audio.m3u8') {
      return handleProxy(request, env, ctx);
    }

    // 聚合模型列表
    if (url.pathname === '/v1/models' && request.method === 'GET') {
      return handleListModels(env);
    }

    // 统一 OpenAI 兼容端点（自动按 model 分流 Gemini 或 Groq）
    // 例：base=https://models.breezeradio.com.cn/v1  Authorization: Bearer <任意占位>
    if (url.pathname === '/v1/chat/completions' && request.method === 'POST') {
      return handleChatCompletions(request, env);
    }

    // 向量化端点（语义搜索建库/实时查询共用，必须与 chat 分开路由）
    if (url.pathname === '/v1/embeddings' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return textResponse({ error: 'invalid JSON body' }, 400);
      }
      return handleEmbeddings(body, env);
    }

    // ASR 转写端点（OpenAI 兼容 /audio/transcriptions → Groq whisper-large-v3-turbo，
    // 服务端 br-api 的 "cf" provider 备用链路；GROQ_API_KEY 在 CF Secrets）
    if (url.pathname === '/v1/audio/transcriptions' && request.method === 'POST') {
      return handleAsrTranscriptions(request, env);
    }

    return textResponse({ error: 'Not Found' }, 404);
  },
};

// 边缘解析端点：从 KV 读取 station_uuid → {url_resolved,url,name,favicon,station_uuid}
// 未配置 KV 或 miss → 回源（breezeradio.com.cn）并顺带写回 KV（读穿透），
// 回源失败才 404，前端自动回退家服 API（见 player-core.js _resolveStationFromServer）
// 这样：家服在线时任何被播过的台都会沉淀到 KV；家服关机后已沉淀的台仍能从边缘解析。
const RESOLVE_ORIGIN_BASE = 'https://breezeradio.com.cn/api/v1/stations/';
const RESOLVE_ORIGIN_TIMEOUT_MS = 3500;
const RESOLVE_KV_TTL_SEC = 30 * 24 * 3600;   // KV 记录 30 天过期，自愈刷新
const RESOLVE_KV_REFRESH_AFTER_SEC = 7 * 24 * 3600;  // 命中记录超过 7 天 → 后台异步回源刷新

function _trimResolveRecord(data) {
  if (!data || typeof data !== 'object') return null;
  const url = data.url || '';
  const urlResolved = data.url_resolved || '';
  if (!url && !urlResolved) return null;
  return {
    station_uuid: data.station_uuid || '',
    name: data.name || '',
    url,
    url_resolved: urlResolved,
    favicon: data.favicon || '',
  };
}

async function _fetchResolveRecordFromOrigin(uuid) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, RESOLVE_ORIGIN_TIMEOUT_MS);
    const resp = await fetch(RESOLVE_ORIGIN_BASE + encodeURIComponent(uuid), {
      signal: ctrl.signal,
      headers: { 'accept': 'application/json' },
    });
    clearTimeout(timer);
    if (!resp || !resp.ok) return null;
    return _trimResolveRecord(await resp.json());
  } catch (e) {
    return null;
  }
}

async function handleResolve(url, env, ctx) {
  const uuid = url.pathname.slice('/resolve/'.length).trim();
  if (!/^[0-9a-fA-F-]{36}$/.test(uuid)) {
    return textResponse({ error: 'bad uuid' }, 400);
  }
  const kv = env && env.STATION_KV;

  if (kv) {
    try {
      const rec = await kv.get(uuid);
      if (rec) {
        const data = JSON.parse(rec);
        // 边缘命中即刻返回（不等源站）；记录偏旧（>7 天或缺 cached_at）时后台异步刷新，
        // 这样既保持边缘兜底的毫秒级响应，又能自愈源站地址变更。
        const age = Date.now() / 1000 - Number(data.cached_at || 0);
        if (ctx && typeof ctx.waitUntil === 'function' && !(age < RESOLVE_KV_REFRESH_AFTER_SEC)) {
          ctx.waitUntil((async () => {
            const fresh = await _fetchResolveRecordFromOrigin(uuid);
            if (fresh) {
              await kv.put(uuid, JSON.stringify({ ...fresh, cached_at: Math.floor(Date.now() / 1000) }),
                { expirationTtl: RESOLVE_KV_TTL_SEC });
            }
          })().catch(() => {}));
        }
        delete data.cached_at;
        return textResponse(data, 200, {
          'x-br-resolve': 'kv',
          'cache-control': 'public, max-age=300',
        });
      }
    } catch (e) { /* KV 读失败 → 继续回源 */ }
  }

  // 读穿透：KV miss 时向家服取一次，成功就写回 KV
  const rec = await _fetchResolveRecordFromOrigin(uuid);
  if (rec) {
    if (kv && ctx && typeof ctx.waitUntil === 'function') {
      // 异步写回，不拖慢本次响应。30 天 TTL：长期没人播的台自动过期，避免边缘留下永久失效的旧地址
      ctx.waitUntil(kv.put(uuid, JSON.stringify({ ...rec, cached_at: Math.floor(Date.now() / 1000) }),
        { expirationTtl: RESOLVE_KV_TTL_SEC }).catch(() => {}));
    }
    return textResponse(rec, 200, {
      'x-br-resolve': 'origin',
      'cache-control': 'public, max-age=300',
    });
  }

  return textResponse({ error: 'not found' }, 404, { 'x-br-resolve': kv ? 'miss' : 'no-kv' });
}
