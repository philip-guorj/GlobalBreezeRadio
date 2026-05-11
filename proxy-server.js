const express = require('express');
const https = require('https');
const http = require('http');
const cors = require('cors');

const app = express();
const PORT = 3000;

// 启用CORS
app.use(cors());
app.use(express.json());

// 音频代理端点
app.get('/proxy/audio', (req, res) => {
    const url = req.query.url;
    
    if (!url) {
        return res.status(400).send('Missing url parameter');
    }
    
    console.log(`Proxying audio: ${url}`);
    
    // 解析URL
    const urlObj = new URL(url);
    const protocol = urlObj.protocol === 'https:' ? https : http;
    
    // 设置响应头
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');
    
    // 发起请求
    const proxyReq = protocol.get(url, (proxyRes) => {
        // 转发响应头
        res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'audio/mpeg');
        
        // 管道传输数据
        proxyRes.pipe(res);
    });
    
    proxyReq.on('error', (err) => {
        console.error('Proxy request error:', err);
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
    console.log(`🎵 音频代理服务器运行在 http://localhost:${PORT}`);
    console.log(`📻 使用方法: http://localhost:${PORT}/proxy/audio?url=YOUR_AUDIO_URL`);
});
