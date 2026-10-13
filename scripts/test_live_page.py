#!/usr/bin/env python3
"""Test if live player page works"""
import requests

url = "https://breezeradio.com.cn/live/81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4?uuid=81a9eb5b-2da6-472c-a6c7-1ebe3f3e87c4&url=https%3A%2F%2Fsexsoundradio.com%3A8000%2Fradio.mp3&name=Sex+Sound+Radio&lang=zh"

print("🔍 测试页面访问:")
print(f"URL: {url[:100]}...")
print()

headers = {
    'User-Agent': 'Twitterbot/1.0'
}

try:
    response = requests.get(url, headers=headers, timeout=10, allow_redirects=True)
    print(f"Status: {response.status_code}")
    print(f"Content-Type: {response.headers.get('Content-Type', 'N/A')}")
    print(f"Content-Length: {len(response.text)}")
    print()
    print("First 500 chars of response:")
    print(response.text[:500])
except Exception as e:
    print(f"Error: {e}")
