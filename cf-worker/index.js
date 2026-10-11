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
const VERSION = 'cf-v2.0';
const UPSTREAM_TIMEOUT_MS = 20000;   // Workers 请求总时长上限 30s，留余量
const MAX_REDIRECTS = 5;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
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

function textResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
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

// ---------------- 代理主逻辑 ----------------

async function handleProxy(request) {
  const url = new URL(request.url);

  // 兼容 Java URLEncoder（空格被编成 +）
  let targetUrl;
  try {
    targetUrl = decodeURIComponent((url.searchParams.get('url') || '').replace(/\+/g, '%20'));
  } catch {
    return textResponse({ error: 'Invalid url parameter' }, 400);
  }
  if (!targetUrl) return textResponse({ error: 'Missing url parameter' }, 400);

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
        service: 'Radio Proxy Server (CF Worker)',
        version: VERSION,
        endpoints: {
          health: '/health',
          proxy: '/proxy/audio?url=ENCODED_URL',
          proxyHls: '/proxy/audio.m3u8?url=ENCODED_URL',
          resolve: '/resolve/{station_uuid} (GET, reads KV; 404 if miss)',
        },
      });
    }

    // 边缘解析：station_uuid → 播放地址（KV 缓存，家服关机也能播云收藏）
    if (url.pathname.startsWith('/resolve/')) {
      return handleResolve(url, env);
    }

    if (url.pathname === '/proxy/audio' || url.pathname === '/proxy/audio.m3u8') {
      return handleProxy(request);
    }

    return textResponse({ error: 'Not Found' }, 404);
  },
};

// 边缘解析端点：从 KV 读取 station_uuid → {url_resolved,url,name,favicon,station_uuid}
// 未配置 KV 或 miss → 404，前端自动回退家服 API（见 player-core.js _resolveStationFromServer）
async function handleResolve(url, env) {
  const uuid = url.pathname.slice('/resolve/'.length).trim();
  if (!/^[0-9a-fA-F-]{36}$/.test(uuid)) {
    return textResponse({ error: 'bad uuid' }, 400);
  }
  const kv = env && env.STATION_KV;
  if (!kv) return textResponse({ error: 'kv not configured' }, 404);
  try {
    const rec = await kv.get(uuid);
    if (!rec) return textResponse({ error: 'not found' }, 404);
    const data = JSON.parse(rec);
    return textResponse(data, 200);
  } catch (e) {
    return textResponse({ error: 'resolve failed', message: String((e && e.message) || e) }, 500);
  }
}
