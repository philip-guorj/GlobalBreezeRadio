# 测试 sexsoundradio 代理

import urllib.request
import json

url = "http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3"

print(f"测试: {url}")
print("-" * 60)

try:
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=10) as resp:
        content_type = resp.headers.get('Content-Type', '')
        content_length = resp.headers.get('Content-Length', '')
        print(f"HTTP 状态: {resp.status}")
        print(f"Content-Type: {content_type}")
        print(f"Content-Length: {content_length}")
        
        # 读取前 100 字节检查是否为音频
        data = resp.read(100)
        print(f"前 100 字节: {data[:20].hex()}")
        
        # MP3 文件开头通常是 ID3 或 FFF
        if data[:3] == b'ID3':
            print("✓ 检测到 MP3 文件（ID3 标签）")
        elif data[0:1] == b'\xff':
            print("✓ 检测到 MP3 流（FF 前缀）")
        else:
            print(f"✗ 未知格式: {data[:10]}")
            
except Exception as e:
    print(f"✗ 错误: {e}")
