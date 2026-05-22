/**
 * Radio PWA 开发服务器
 * 同时提供静态文件服务和 /proxy/audio 代理转发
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
const PROXY_PORT = 3000; // 代理服务器的端口（如果独立运行的话）

// 启用 CORS
app.use(cors());

// 静态文件服务（www 目录，与 dev-server.js 同级）
const wwwPath = path.join(__dirname, 'www');
app.use(express.static(wwwPath, { setHeaders: (res, filePath) => {
  // 不缓存 HTML/JS，方便开发调试
  if (/\.(html|js|css)$/.test(filePath)) {
    res.setHeader('Cache-Control', 'no-cache');
  }
}}));

// ============================================================
// 代理端点：/proxy/audio?url=ENCODED_URL
// ============================================================
app.get('/proxy/audio', (req, res) => {
  const targetUrl = req.query.url;

  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing url parameter' });
  }

  let decodedUrl;
  try {
    decodedUrl = decodeURIComponent(targetUrl);
  } catch (e) {
    return res.status(400).json({ error: 'Invalid URL encoding' });
  }

  let parsedUrl;
  try {
    parsedUrl = new url.URL(decodedUrl);
  } catch (e) {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  console.log(`[Proxy] ${decodedUrl.substring(0, 100)}...`);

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
    // 转发 Content-Type
    res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');

    if (proxyRes.headers['icy-metaint']) {
      res.setHeader('Icy-Metaint', proxyRes.headers['icy-metaint']);
    }

    // 管道转发流
    proxyRes.pipe(res);

    proxyRes.on('error', (err) => {
      console.error(`[Proxy] Stream error: ${err.message}`);
    });

    res.on('close', () => {
      proxyReq.destroy();
    });
  });

  proxyReq.on('error', (err) => {
    console.error(`[Proxy] Request error: ${err.message}`);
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
  console.error(`[Error] ${err.message}`);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(``);
  console.log(`🎵 Radio PWA 开发服务器已启动`);
  console.log(`   PWA:    http://localhost:${PORT}`);
  console.log(`   代理:   http://localhost:${PORT}/proxy/audio?url=...`);
  console.log(``);
  console.log(`按 Ctrl+C 停止`);
  console.log(``);
});
