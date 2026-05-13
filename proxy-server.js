const express = require('express');
const https = require('https');
const http = require('http');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// 音频代理端点
app.get('/proxy/audio', (req, res) => {
    // 先解码URL（客户端用encodeURIComponent编码过）
    let url;
    try {
        url = decodeURIComponent(req.query.url || '');
    } catch (e) {
        return res.status(400).send('Invalid url parameter (decode failed)');
    }
    
    if (!url) {
        return res.status(400).send('Missing url parameter');
    }
    
    // 验证URL格式
    let urlObj;
    try {
        urlObj = new URL(url);
    } catch (e) {
        return res.status(400).send('Invalid URL format: ' + url);
    }
    
    console.log(`Proxying audio: ${url}`);
    
    const protocol = urlObj.protocol === 'https:' ? https : http;
    
    // 设置响应头（在管道传输前设置）
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
    
    const proxyReq = protocol.get(url, (proxyRes) => {
        // 转发实际的内容类型
        if (proxyRes.headers['content-type']) {
            res.setHeader('Content-Type', proxyRes.headers['content-type']);
        }
        
        // 管道传输数据
        proxyRes.pipe(res);
    });
    
    proxyReq.on('error', (err) => {
        console.error('Proxy request error:', err.message);
        if (!res.headersSent) {
            res.status(500).send('Proxy error: ' + err.message);
        }
    });
    
    // 处理客户端断开连接
    res.on('close', () => {
        proxyReq.destroy();
    });
});

// 健康检查
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 启动服务器
app.listen(PORT, () => {
    console.log(`Audio proxy server running on port ${PORT}`);
    console.log(`Usage: /proxy/audio?url=YOUR_AUDIO_URL`);
});
