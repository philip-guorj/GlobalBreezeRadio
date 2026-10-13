#!/usr/bin/env python3
"""测试 Gemini via Cloudflare Worker 代理"""
import os
import sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from dotenv import load_dotenv
load_dotenv()

print("=" * 50)
print("测试 Gemini via Cloudflare Worker 代理")
print("=" * 50)

print(f"BR_AI_API_KEY: {os.getenv('BR_AI_API_KEY')}")
print(f"BR_AI_BASE_URL: {os.getenv('BR_AI_BASE_URL')}")
print(f"BR_AI_MODEL: {os.getenv('BR_AI_MODEL')}")

try:
    from ai_service import ai_service
    print(f"AI Service loaded")
    # 尝试获取 provider 列表
    try:
        providers = ai_service.provider_names()
        print(f"Providers: {providers}")
    except AttributeError:
        print("Providers: method not available")
    print(f"Available: {ai_service.available()}")
    
    if ai_service.available():
        print("\n测试聊天请求...")
        result, provider = ai_service.chat([
            {"role": "user", "content": "Hello, say hi in Chinese"}
        ], max_tokens=50)
        print(f"Provider: {provider}")
        print(f"Response: {result}")
        
        if result:
            print("\n✅ Gemini via Worker 代理连接成功！")
        else:
            print("\n❌ 请求失败，未返回内容")
    else:
        print("\n❌ AI 服务不可用")
        
except Exception as e:
    print(f"\n❌ 错误: {e}")
    import traceback
    traceback.print_exc()