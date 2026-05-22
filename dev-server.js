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
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 8080;

app.use(cors());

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
      'User-Agent': 'Mozilla/5.0 (compatible; RadioProxy/1.0)',
      'Accept': '*/*',
    },
    timeout: 15000,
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

  const options = {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; RadioProxy/1.0)',
      'Icy-Metadata': '1',
      'Connection': 'close',
    },
    timeout: 10000,
  };

  const protocol = parsedUrl.protocol === 'https:' ? https : http;

  const proxyReq = protocol.get(decodedUrl, options, (proxyRes) => {
    if (proxyRes.statusCode >= 400) {
      res.status(502).json({ error: 'Upstream error', status: proxyRes.statusCode });
      return;
    }

    res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');

    if (proxyRes.headers['icy-metaint']) {
      res.setHeader('Icy-Metaint', proxyRes.headers['icy-metaint']);
    }

    proxyRes.pipe(res);

    proxyRes.on('error', (err) => {
      console.error('[Proxy] Stream error: ' + err.message);
    });

    res.on('close', () => { proxyReq.destroy(); });
  });

  proxyReq.on('error', (err) => {
    console.error('[Proxy] Request error: ' + err.message);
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
    if (!res.headersSent) {
      res.status(504).json({ error: 'Timeout fetching stream' });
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
  console.log('');
  console.log('按 Ctrl+C 停止');
  console.log('');
});
