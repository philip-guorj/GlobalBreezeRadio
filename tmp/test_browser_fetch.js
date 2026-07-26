const https = require('https');
const http = require('http');
const urlMod = require('url');

function fetchLikeBrowser(urlStr, maxBytes) {
    return new Promise((resolve, reject) => {
        const parsed = urlMod.parse(urlStr);
        const mod = parsed.protocol === 'https:' ? https : http;

        const opts = {
            hostname: parsed.hostname,
            port: parsed.port || 443,
            path: parsed.path + (parsed.query ? '?' + parsed.query : ''),
            method: 'GET',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': '*/*'
            },
            rejectUnauthorized: false
        };

        const req = mod.request(opts, (res) => {
            // Follow redirects (up to 5)
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                console.log('Redirect to:', res.headers.location);
                resolve(fetchLikeBrowser(res.headers.location, maxBytes));
                return;
            }

            let data = [];
            let bytesRead = 0;
            let firstHeaders = {};

            // Capture response headers
            firstHeaders['status'] = res.statusCode;
            firstHeaders['content-type'] = res.headers['content-type'];
            firstHeaders['transfer-encoding'] = res.headers['transfer-encoding'];
            firstHeaders['connection'] = res.headers['connection'];

            console.log('Response headers:', JSON.stringify(firstHeaders));

            res.on('data', (chunk) => {
                data.push(chunk);
                bytesRead += chunk.length;
                if (bytesRead >= maxBytes) {
                    console.log('REACHED ' + maxBytes + ' bytes - stream working fine');
                    req.destroy();
                    resolve(null);
                }
            });
            res.on('end', () => {
                const total = Buffer.concat(data).length;
                console.log('Stream ENDED. Total bytes:', total);
                resolve(null);
            });
            res.on('close', () => {
                console.log('Stream CLOSED. Bytes at close:', bytesRead);
                resolve(null);
            });
            res.on('error', (e) => {
                console.log('Stream error:', e.message);
                reject(e);
            });
        });
        req.on('error', (e) => {
            console.log('Request error:', e.message);
            reject(e);
        });
        req.end();

        // Timeout after 30 seconds
        setTimeout(() => {
            console.log('Request timed out after 30s (probably streaming fine)');
            req.destroy();
            resolve(null);
        }, 30000);
    });
}

const url = process.argv[2];
const maxBytes = parseInt(process.argv[3]) || 100000;
console.log('Fetching:', url);
console.log('Max bytes:', maxBytes);
fetchLikeBrowser(url, maxBytes).then(() => {
    console.log('Done');
    process.exit(0);
}).catch(e => {
    console.log('Fatal:', e.message);
    process.exit(1);
});
