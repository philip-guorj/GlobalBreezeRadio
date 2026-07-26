import subprocess, urllib.parse

def ssh(cmd, timeout=30):
    r = subprocess.run(
        ['ssh', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', 'breezeradio', cmd],
        capture_output=True, timeout=timeout
    )
    return r.stdout.decode('utf-8', errors='replace') + r.stderr.decode('utf-8', errors='replace')

# Use server-side Node.js to simulate browser fetch
# 1. Install node-fetch if not available, then test
url = "https://playerservices.streamtheworld.com/api/livestream-redirect/WRCAAMAAC.aac"

script = r'''
const https = require('https');
const http = require('http');
const urlMod = require('url');

function fetchLikeBrowser(urlStr) {
    return new Promise((resolve, reject) => {
        const parsed = urlMod.parse(urlStr);
        const mod = parsed.protocol === 'https:' ? https : http;
        
        const opts = {
            hostname: parsed.hostname,
            port: parsed.port || 443,
            path: parsed.path,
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
                resolve(fetchLikeBrowser(res.headers.location));
                return;
            }
            let data = [];
            let bytesRead = 0;
            res.on('data', (chunk) => {
                data.push(chunk);
                bytesRead += chunk.length;
                if (bytesRead >= 500000) {
                    console.log('GOT 500KB - stream working');
                }
            });
            res.on('end', () => {
                const total = Buffer.concat(data).length;
                console.log('Stream ended. Total bytes:', total);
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
            console.log('Request timed out after 30s');
            req.destroy();
            resolve(null);
        }, 30000);
    });
}

console.log('Fetching:', process.argv[2]);
fetchLikeBrowser(process.argv[2]).then(() => {
    console.log('Done');
}).catch(e => {
    console.log('Fatal:', e.message);
});
'''

# Write script to server
r = ssh("cat > /tmp/test_browser_fetch.js << 'JSEOF'\n" + script + "\nJSEOF\nnode /tmp/test_browser_fetch.js '" + url + "' 2>&1", 35)
print(r[:2000])
