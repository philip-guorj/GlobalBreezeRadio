/**
 * Radio PWA 开发服务器
 * 同时提供静态文件服务、/proxy/audio 通用代理、/proxy/hls HLS 专用代理（重写 m3u8 相对路径）
 * 用法: node dev-server.js [port]
 */

const express = require('express');
const path = require('path');
const http = require('http');
const https = require('https');
const url = require('url');
const dns = require('dns');
const cors = require('cors');
const iconv = require('iconv-lite');

// ============================================================
// DNS 配置：使用 Google DNS 和 Cloudflare DNS 避免 Tencent DNS 封锁
// ============================================================
dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);

const app = express();
const PORT = process.env.PORT || parseInt(process.argv[2], 10) || 8080;

app.use(cors());

// ============================================================
// 范围 B：实时收听上报（转发期间周期性 upsert br-api 的 listening_active）
// BR_TELEMETRY_URL 未配置时安全跳过；长流 45s 续活，HLS m3u8 轮询天然刷新。
// ============================================================
const TELEMETRY_URL = process.env.BR_TELEMETRY_URL || 'https://breezeradio.com.cn/api/telemetry/active';
const TELEMETRY_KEY = process.env.BR_TELEMETRY_KEY || '';
const TELEMETRY_INTERVAL_MS = 45000;

function _isHlsSegment(u) {
  return /\.(ts|m4s|pdt)(\?|#|$)/i.test(u || '');
}

function reportActiveListening(targetUrl, clientIp, res) {
  if (!TELEMETRY_URL) return; // 未配置 → 安全 no-op
  const payload = { source: 'proxy', url: targetUrl, client_ip: clientIp || '' };
  const send = () => {
    try {
      fetch(TELEMETRY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Br-Telemetry-Key': TELEMETRY_KEY },
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch (e) { /* fetch 缺失/失败都静默降级，绝不影响音频转发 */ }
  };
  send(); // 首次
  const timer = setInterval(send, TELEMETRY_INTERVAL_MS);
  res.on('close', () => { try { clearInterval(timer); } catch (e) {} });
  res.on('finish', send);
}

// 静态文件服务（www 目录）
const wwwPath = path.join(__dirname, 'www');
app.use(express.static(wwwPath, {
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// ============================================================
// HLS 专用代理 — 重写 m3u8 里的相对路径为代理路径
// ============================================================
app.get('/proxy/hls', (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) return res.status(400).json({ error: 'Missing url parameter' });

  let decodedUrl;
  try { decodedUrl = decodeURIComponent(targetUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL encoding' });
  }

  let parsedUrl;
  try { parsedUrl = new url.URL(decodedUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  console.log('[HLS Proxy] ' + decodedUrl.substring(0, 100));

  const options = {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Referer': parsedUrl.origin + '/',
    },
    timeout: 30000,
  };

  const protocol = parsedUrl.protocol === 'https:' ? https : http;

  const proxyReq = protocol.get(decodedUrl, options, (proxyRes) => {
    const contentType = proxyRes.headers['content-type'] || '';
    const isM3u8 = contentType.includes('mpegurl') || contentType.includes('x-mpegurl') ||
                     decodedUrl.endsWith('.m3u8');

    res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache');

    if (isM3u8) {
      // 收集 m3u8 内容，重写相对路径后返回
      const chunks = [];
      proxyRes.on('data', chunk => chunks.push(chunk));
      proxyRes.on('end', () => {
        const m3u8Body = Buffer.concat(chunks).toString('utf8');
        const baseUrl = decodedUrl.substring(0, decodedUrl.lastIndexOf('/') + 1);
        const rewritten = m3u8Body.split('\n').map(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return line;
          if (/^https?:\/\//i.test(trimmed)) return line;
          // 相对路径 → 拼完整 URL → 编码为代理路径
          try {
            const absoluteUrl = new url.URL(trimmed, baseUrl).toString();
            return '/proxy/hls?url=' + encodeURIComponent(absoluteUrl);
          } catch (e) {
            return line;
          }
        }).join('\n');

        console.log('[HLS Proxy] 重写 m3u8: ' + m3u8Body.split('\n').length + ' 行');
        res.end(Buffer.from(rewritten, 'utf8'));
      });
    } else {
      // 非 m3u8，直接转发流
      proxyRes.pipe(res);
    }

    proxyRes.on('error', (err) => {
      console.error('[HLS Proxy] Stream error: ' + err.message);
    });

    res.on('close', () => { proxyReq.destroy(); });
  });

  proxyReq.on('error', (err) => {
    console.error('[HLS Proxy] Request error: ' + err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Proxy error', message: err.message });
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) {
      res.status(504).json({ error: 'Timeout fetching stream' });
    }
  });
});

// ============================================================
// 健康检查端点
// ============================================================
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// ============================================================
// 通用音频代理端点：/proxy/audio?url=ENCODED_URL
// ============================================================
/**
 * 代理请求函数：向 upstream 发送 HTTP GET 请求，处理结果并 pipe 到 res
 * 支持重试（遇到 502/504 可重试一次），HTTPS→HTTP fallback
 *
 * @param {string} resolvedUrl - 当前尝试的 URL（可能是 HTTPS 升级后的）
 * @param {string|null} fallbackUrl - 原始 HTTP URL（HTTPS 失败时回退）
 * @param {object} res - Express 响应对象
 * @param {number} retryCount - 当前重试次数
 * @param {number} maxRetries - 最大重试次数
 * @param {boolean} isFallbackAttempt - 是否已经是 fallback 尝试
 */
function proxyRequest(resolvedUrl, fallbackUrl, res, retryCount, maxRetries, isFallbackAttempt) {
  let parsedUrl;
  try { parsedUrl = new url.URL(resolvedUrl); } catch (e) {
    if (fallbackUrl && !isFallbackAttempt) {
      console.log('[Proxy] URL 解析失败，尝试 HTTP fallback: ' + fallbackUrl.substring(0, 80));
      proxyRequest(fallbackUrl, null, res, 0, maxRetries, true);
      return;
    }
    if (!res.headersSent) res.status(502).json({ error: 'Invalid URL' });
    return;
  }

  // HTTPS 升级尝试用较短超时（避免非 TLS 端口卡住），普通请求用 30s
  const isHttpsUpgrade = !!fallbackUrl && !isFallbackAttempt;
  const connectTimeout = isHttpsUpgrade ? 8000 : 30000;

  const options = {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Accept': 'audio/webm,audio/ogg,audio/wav,audio/mpeg,*/*;q=0.8',
      'Icy-Metadata': '1',
      'Referer': parsedUrl.origin + '/',
    },
    timeout: connectTimeout,
    rejectUnauthorized: false, // 允许自签名/IP 证书
  };

  const protocol = parsedUrl.protocol === 'https:' ? https : http;

  const proxyReq = protocol.get(resolvedUrl, options, (proxyRes) => {
    // 502/504 → 如果是 HTTPS 升级场景，直接 HTTP fallback（不浪费重试）
    if ((proxyRes.statusCode === 502 || proxyRes.statusCode === 504) && fallbackUrl && !isFallbackAttempt) {
      console.log('[Proxy] HTTPS 返回 ' + proxyRes.statusCode + '，直接 HTTP fallback: ' + fallbackUrl.substring(0, 80));
      proxyReq.destroy();
      proxyRequest(fallbackUrl, null, res, 0, maxRetries, true);
      return;
    }
    // 502/504 非升级场景 → 可重试
    if ((proxyRes.statusCode === 502 || proxyRes.statusCode === 504) && retryCount < maxRetries) {
      console.log('[Proxy] 遇到 ' + proxyRes.statusCode + '，第 ' + (retryCount + 1) + ' 次重试...');
      proxyReq.destroy();
      proxyRequest(resolvedUrl, fallbackUrl, res, retryCount + 1, maxRetries, isFallbackAttempt);
      return;
    }

    // 其他 4xx/5xx → 仍然转发流数据（部分服务器虽然返回非 200，但仍有音频数据）
    if (proxyRes.statusCode >= 400 && !(proxyRes.statusCode === 502 || proxyRes.statusCode === 504)) {
      let firstChunk = false;
      proxyRes.once('data', (chunk) => {
        firstChunk = true;
        if (!res.headersSent) {
          res.writeHead(proxyRes.statusCode, {
            'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
            'Cache-Control': 'no-cache',
          });
          res.write(chunk);
        }
      });
      proxyRes.on('end', () => {
        if (!firstChunk && !res.headersSent) {
          if (fallbackUrl && !isFallbackAttempt) {
            console.log('[Proxy] 非 502 错误但无数据，尝试 HTTP fallback: ' + fallbackUrl.substring(0, 80));
            proxyRequest(fallbackUrl, null, res, 0, maxRetries, true);
            return;
          }
          res.status(502).json({ error: 'Upstream error', status: proxyRes.statusCode });
        } else if (!res.headersSent) {
          res.end();
        }
      });
      proxyRes.on('error', () => {});
      res.on('close', () => { proxyReq.destroy(); });
      return;
    }

    // 正常响应 2xx/3xx
    if (!res.headersSent) {
      res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-cache');
      if (proxyRes.headers['icy-metaint']) {
        res.setHeader('Icy-Metaint', proxyRes.headers['icy-metaint']);
      }
    }

    proxyRes.pipe(res);
    proxyRes.on('error', (err) => {
      console.error('[Proxy] Stream error: ' + err.message);
    });
    res.on('close', () => { proxyReq.destroy(); });
  });

  proxyReq.on('error', (err) => {
    console.error('[Proxy] Request error [' + resolvedUrl.substring(0, 60) + ']: ' + err.message);
    // HTTPS 升级的请求 fail 了 → 跳过重试直接 HTTP fallback（避免 TLS 重试浪费）
    if (fallbackUrl && !isFallbackAttempt) {
      console.log('[Proxy] HTTPS 失败 (' + err.code + ')，直接 HTTP fallback: ' + fallbackUrl.substring(0, 80));
      proxyRequest(fallbackUrl, null, res, 0, maxRetries, true);
      return;
    }
    // 非 fallback 场景的重试
    if (retryCount < maxRetries && (err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET' || err.code === 'ECONNREFUSED')) {
      console.log('[Proxy] 连接错误，第 ' + (retryCount + 1) + ' 次重试...');
      proxyRequest(resolvedUrl, fallbackUrl, res, retryCount + 1, maxRetries, isFallbackAttempt);
      return;
    }
    if (!res.headersSent) {
      if (err.code === 'ETIMEDOUT' || err.code === 'ESOCKETTIMEDOUT') {
        res.status(504).json({ error: 'Timeout fetching stream' });
      } else {
        res.status(502).json({ error: 'Proxy error', message: err.message });
      }
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    // HTTPS 升级的请求超时 → 直接 HTTP fallback（避免超时重试浪费时间）
    if (fallbackUrl && !isFallbackAttempt) {
      console.log('[Proxy] HTTPS 超时，直接 HTTP fallback: ' + fallbackUrl.substring(0, 80));
      proxyRequest(fallbackUrl, null, res, 0, maxRetries, true);
      return;
    }
    if (retryCount < maxRetries) {
      console.log('[Proxy] 超时，第 ' + (retryCount + 1) + ' 次重试...');
      proxyRequest(resolvedUrl, fallbackUrl, res, retryCount + 1, maxRetries, isFallbackAttempt);
      return;
    }
    if (!res.headersSent) {
      res.status(504).json({ error: 'Timeout fetching stream' });
    }
  });
}

// ============================================================
// 并行竞争代理：同时发起 HTTPS 和 HTTP 请求，谁先返回 2xx/3xx 用谁
// ============================================================
function raceRequest(httpsUrl, httpUrl, res) {
  let settled = false;
  let pending = 2;

  const fire = (targetUrl) => {
    let parsedUrl;
    try { parsedUrl = new url.URL(targetUrl); } catch (e) {
      if (!settled && --pending <= 0) {
        settled = true;
        if (!res.headersSent) res.status(502).json({ error: 'Invalid URL' });
      }
      return;
    }

    const options = {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept': 'audio/webm,audio/ogg,audio/wav,audio/mpeg,*/*;q=0.8',
        'Icy-Metadata': '1',
        'Referer': parsedUrl.origin + '/',
      },
      timeout: 30000,
      rejectUnauthorized: false,
    };

    const protocol = parsedUrl.protocol === 'https:' ? https : http;
    const req = protocol.get(targetUrl, options, (proxyRes) => {
      if (settled) {
        req.destroy();
        proxyRes.destroy();
        return;
      }

      // 2xx/3xx → 胜出
      if (proxyRes.statusCode >= 200 && proxyRes.statusCode < 400) {
        settled = true;
        console.log('[Race] ' + targetUrl.substring(0, 80) + ' 胜出 (' + proxyRes.statusCode + ')');

        if (!res.headersSent) {
          res.writeHead(proxyRes.statusCode, Object.assign({
            'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
            'Cache-Control': 'no-cache',
          }, proxyRes.headers['icy-metaint'] ? { 'Icy-Metaint': proxyRes.headers['icy-metaint'] } : {}));
        }

        proxyRes.pipe(res);
        proxyRes.on('error', () => {});
        res.on('close', () => { req.destroy(); });
        return;
      }

      // 非成功 → 消耗数据释放 socket，检查是否全部失败
      proxyRes.resume();
      checkDone();
    });

    req.on('error', (err) => {
      if (settled) return;
      console.log('[Race] ' + targetUrl.substring(0, 60) + ' 错误: ' + (err.code || err.message));
      checkDone();
    });

    req.on('timeout', () => {
      req.destroy();
      if (settled) return;
      console.log('[Race] ' + targetUrl.substring(0, 60) + ' 超时');
      checkDone();
    });
  };

  const checkDone = () => {
    pending--;
    if (pending <= 0 && !settled) {
      settled = true;
      console.log('[Race] HTTPS 和 HTTP 全部失败');
      if (!res.headersSent) {
        res.status(502).json({ error: 'Both HTTPS and HTTP failed' });
      }
    }
  };

  fire(httpsUrl);
  fire(httpUrl);
}

// ============================================================
// 通用音频代理端点：/proxy/audio?url=ENCODED_URL
// ============================================================
app.get('/proxy/audio', (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) return res.status(400).json({ error: 'Missing url parameter' });

  let decodedUrl;
  try { decodedUrl = decodeURIComponent(targetUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL encoding' });
  }

  let parsedUrl;
  try { parsedUrl = new url.URL(decodedUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  console.log('[Proxy] ' + decodedUrl.substring(0, 100));

  // 范围 B：实时收听上报（playlist/长流上报一次，HLS 分片跳过；res 关闭时停止续活）
  const clientIp = ((req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
  if (!_isHlsSegment(decodedUrl)) {
    reportActiveListening(decodedUrl, clientIp, res);
  }

  // HTTP→HTTPS 并行竞争：同时发起 HTTPS 和 HTTP 请求，谁快用谁
  let httpsUrl = decodedUrl;
  let httpUrl = null;
  if (decodedUrl.startsWith('http://')) {
    httpsUrl = 'https://' + decodedUrl.substring(7);
    httpUrl = decodedUrl;
    console.log('[Proxy] 并行竞争: ' + httpsUrl.substring(0, 100) + ' vs ' + httpUrl.substring(0, 100));
  }

  if (httpUrl) {
    // 有 HTTPS+HTTP 两个候选 → 并行竞争
    raceRequest(httpsUrl, httpUrl, res);
  } else {
    // 原本就是 HTTPS（无 HTTP fallback）→ 串行代理
    proxyRequest(httpsUrl, null, res, 0, 1, false);
  }
});

// ============================================================
// 编码检测函数：从 Content-Type 或 HTML <meta> 中提取 charset
// ============================================================
function detectCharset(contentType, htmlBuffer) {
  // 1. Content-Type 响应头
  var m = contentType.match(/charset\s*=\s*([^\s;]+)/i);
  if (m) return m[1].toLowerCase();
  // 2. <meta charset="xxx">（只扫描前 4096 字节提速）
  var head = htmlBuffer.slice(0, 4096).toString('ascii');
  m = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([^\s"';>]+)/i);
  if (m) return m[1].toLowerCase();
  // 3. <meta http-equiv="Content-Type" content="text/html; charset=xxx">
  m = head.match(/<meta[^>]+http-equiv\s*=\s*["']?\s*content-type["']?[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([^\s"';>]+)/i);
  if (m) return m[1].toLowerCase();
  // 默认 UTF-8
  return 'utf-8';
}

// ============================================================
// 页面代理端点：/proxy/page?url=ENCODED_URL
// 同 Python 端的实现，用于 iframe 内嵌浏览
// ============================================================
app.get('/proxy/page', (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) return res.status(400).json({ error: 'Missing url parameter' });

  let decodedUrl;
  try { decodedUrl = decodeURIComponent(targetUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL encoding' });
  }

  let parsedUrl;
  try { parsedUrl = new url.URL(decodedUrl); } catch (e) {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  console.log('[PageProxy] ' + decodedUrl.substring(0, 100));

  const options = {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    timeout: 15000,
  };

  const protocol = parsedUrl.protocol === 'https:' ? https : http;

  const proxyReq = protocol.get(decodedUrl, options, (proxyRes) => {
    const contentType = proxyRes.headers['content-type'] || '';

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Proxy-By', 'BR-PageProxy');

    // 剥离阻止 iframe 的响应头
    delete proxyRes.headers['x-frame-options'];
    delete proxyRes.headers['content-security-policy'];
    delete proxyRes.headers['content-security-policy-report-only'];

    if (contentType.includes('text/html')) {
      // 收集 HTML 二进制块
      const chunks = [];
      proxyRes.on('data', chunk => chunks.push(chunk));
      proxyRes.on('end', () => {
        const rawBuffer = Buffer.concat(chunks);

        // ---- 编码检测 ----
        const charset = detectCharset(contentType, rawBuffer);
        const html = iconv.decode(rawBuffer, charset);

        const baseUrl = parsedUrl.origin + '/';

        // ---- 编码转换：注入导航脚本（拦截 window.open 和链接点击，使所有导航走代理） ----
        const navScript = `<script>
(function(){
  var PREFIX = '/proxy/page?url=';
  function toProxy(u){
    if(!u||u.indexOf('data:')===0||u.indexOf('javascript:')===0||u.indexOf('mailto:')===0) return u;
    if(u.indexOf(PREFIX)>=0) return u;
    var a=document.createElement('a'); a.href=u;
    return PREFIX+encodeURIComponent(a.href);
  }
  window.open=function(u){if(u)window.location.href=toProxy(u);return window;};
  document.addEventListener('click',function(e){
    var el=e.target; while(el&&el.tagName!=='A') el=el.parentNode;
    if(el&&el.tagName==='A'&&el.href&&!e.defaultPrevented){
      var h=el.getAttribute('href');
      if(h&&h.charAt(0)!=='#'&&h.indexOf('javascript:')!==0&&h.indexOf('mailto:')!==0){
        e.preventDefault(); window.location.href=toProxy(el.href);
      }
    }
  },true);
  document.addEventListener('submit',function(e){
    var f=e.target;
    if(f&&f.tagName==='FORM'){
      var a=f.getAttribute('action');
      if(a&&a.charAt(0)!=='#'&&a.indexOf('javascript:')!==0){
        e.preventDefault();
        var el=document.createElement('a'); el.href=a;
        window.location.href=toProxy(el.href);
      }
    }
  },true);
})();
<` + `/script>`;

        // 用正则简单重写 href="/..." 和 src="/..." 等相对路径
        let rewritten = html
          // <base> 标签
          .replace(/<base\s[^>]*href=["'][^"']*["']/i, `<base href="${baseUrl}"`)
          // href="/path" → href="https://domain/path"
          .replace(/\s(href|src|action)=["']\/([^"']*)["']/gi, (match, attr, path) => {
            return ` ${attr}="${parsedUrl.origin}/${path}"`;
          })
          // srcset="/path" 多分辨率
          .replace(/\ssrcset=["']([^"']*)["']/gi, (match, srcset) => {
            const rewrittenParts = srcset.split(',').map(part => {
              part = part.trim();
              if (!part) return '';
              const urlPart = part.split(/\s+/)[0];
              const rest = part.substring(urlPart.length);
              if (urlPart.startsWith('/')) {
                return parsedUrl.origin + urlPart + rest;
              }
              if (!urlPart.startsWith('http://') && !urlPart.startsWith('https://') && !urlPart.startsWith('data:') && !urlPart.startsWith('//')) {
                return baseUrl + urlPart + rest;
              }
              return part;
            });
            return ` srcset="${rewrittenParts.join(', ')}"`;
          });

        // 去除 target="_blank"/"_top"/"_parent"，防止新标签页或顶部导航跳出 iframe
        rewritten = rewritten.replace(/\s+target=["']_(?:blank|top|parent)["']/gi, '');

        // 确保有 base 标签在 head 中
        if (!/<base\s/i.test(rewritten)) {
          rewritten = rewritten.replace('<head>', `<head><base href="${baseUrl}">`);
        }

        // 注入导航脚本（在 </body> 前或末尾）
        const bodyEnd = rewritten.lastIndexOf('</body>');
        if (bodyEnd !== -1) {
          rewritten = rewritten.slice(0, bodyEnd) + navScript + rewritten.slice(bodyEnd);
        } else {
          rewritten += navScript;
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(Buffer.from(rewritten, 'utf8'));
      });
    } else {
      // 非 HTML 透传
      res.setHeader('Content-Type', contentType);
      proxyRes.pipe(res);
    }

    proxyRes.on('error', (err) => {
      console.error('[PageProxy] Stream error: ' + err.message);
    });

    res.on('close', () => { proxyReq.destroy(); });
  });

  proxyReq.on('error', (err) => {
    console.error('[PageProxy] Request error: ' + err.message);
    if (!res.headersSent) {
      const errHtml = `<html><body><h3>代理错误</h3><p>${err.message}</p></body></html>`;
      res.status(502).type('html').send(errHtml);
    }
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) {
      const errHtml = `<html><body><h3>代理错误</h3><p>请求超时</p></body></html>`;
      res.status(504).type('html').send(errHtml);
    }
  });
});

// 404
app.use((req, res) => {
  res.status(404).json({ error: 'Not found', path: req.path });
});

// 错误处理
app.use((err, req, res, next) => {
  console.error('[Error] ' + err.message);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log('');
  console.log('Radio PWA 开发服务器已启动');
  console.log('  PWA:    http://localhost:' + PORT);
  console.log('  代理:   http://localhost:' + PORT + '/proxy/audio?url=...');
  console.log('  HLS:    http://localhost:' + PORT + '/proxy/hls?url=... (自动重写 m3u8 相对路径)');
  console.log('  页面:   http://localhost:' + PORT + '/proxy/page?url=... (iframe 内嵌代理)');
  console.log('');
  console.log('按 Ctrl+C 停止');
  console.log('');
});
