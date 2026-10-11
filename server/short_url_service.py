#!/usr/bin/env python3
"""
轻量级短链接服务
使用 Base62 编码生成短码，存储在内存字典中（重启后失效）
适合分享电台链接
"""

from http.server import HTTPServer, BaseHTTPRequestHandler
import json
import time
import hashlib
import string
import urllib.parse

# 短链接存储 {short_code: {url, created_at, clicks}}
short_url_store = {}

# Base62 字符集
BASE62 = string.ascii_lowercase + string.ascii_uppercase + string.digits
SHORT_URL_PREFIX = 'https://breezeradio.com.cn/s/'

def encode_to_base62(number):
    """将数字编码为 Base62 字符串"""
    if number == 0:
        return BASE62[0]
    
    result = []
    while number > 0:
        result.append(BASE62[number % 62])
        number //= 62
    
    return ''.join(reversed(result))

def generate_short_code(url):
    """根据 URL 生成唯一的短码"""
    # 使用 SHA256 的前 8 位作为短码（48 位熵，碰撞概率极低）
    hash_obj = hashlib.sha256(url.encode('utf-8'))
    hash_int = int(hash_obj.hexdigest()[:8], 16)
    return encode_to_base62(hash_int)

def get_or_create_short_code(url):
    """获取或创建短链接"""
    # 先检查是否已存在
    for code, data in short_url_store.items():
        if data['url'] == url:
            return code
    
    # 生成新短码
    short_code = generate_short_code(url)
    
    # 处理碰撞（极小概率）
    attempts = 0
    while short_code in short_url_store and attempts < 100:
        short_code = encode_to_base62(int(time.time() * 1000) % len(BASE62) ** 8)
        attempts += 1
    
    short_url_store[short_code] = {
        'url': url,
        'created_at': time.time(),
        'clicks': 0
    }
    
    return short_code

class ShortURLHandler(BaseHTTPRequestHandler):
    """短链接 HTTP 处理器"""
    
    def do_GET(self):
        parsed_path = urllib.parse.urlparse(self.path)
        path = parsed_path.path
        
        # 重定向到短链接
        if path.startswith('/s/'):
            short_code = path[3:]  # 去掉 '/s/' 前缀
            
            if short_code in short_url_store:
                data = short_url_store[short_code]
                data['clicks'] += 1
                
                # 302 重定向
                self.send_response(302)
                self.send_header('Location', data['url'])
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write(f'<html><body><p>加载中...</p><script>window.location.href="{data["url"]}"</script></body></html>'.encode('utf-8'))
            else:
                self.send_response(404)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write('短链接不存在'.encode('utf-8'))
        
        # 创建短链接 API
        elif path == '/api/shorten':
            content_length = int(self.headers['Content-Length'])
            post_data = self.rfile.read(content_length)
            post_data = json.loads(post_data.decode('utf-8'))
            
            url = post_data.get('url', '')
            if not url:
                self.send_error(400, 'Missing url parameter')
                return
            
            short_code = get_or_create_short_code(url)
            short_url = SHORT_URL_PREFIX + short_code
            
            response = {
                'short_url': short_url,
                'short_code': short_code,
                'original_url': url
            }
            
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.end_headers()
            self.wfile.write(json.dumps(response, ensure_ascii=False).encode('utf-8'))
        
        else:
            self.send_response(404)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.end_headers()
            self.wfile.write('Not Found'.encode('utf-8'))
    
    def log_message(self, format, *args):
        """简化日志"""
        pass  # 静默模式，需要调试时取消注释

def run_server(port=18889):
    """启动短链接服务"""
    server = HTTPServer(('0.0.0.0', port), ShortURLHandler)
    print(f'短链接服务已启动: http://localhost:{port}')
    print(f'API: POST /api/shorten')
    print(f'Redirect: GET /s/<code>')
    
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n服务已停止')
        server.server_close()

if __name__ == '__main__':
    import sys
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 18889
    run_server(port)
