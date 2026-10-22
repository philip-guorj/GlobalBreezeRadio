#!/usr/bin/env python3
"""调试 AI 初始化"""
import sys
import os
sys.path.insert(0, '/var/www/breezeradio/server')

print("Working dir:", os.getcwd())
print("BR_AI_AGNES_API_KEY:", os.getenv("BR_AI_AGNES_API_KEY", "NOT_SET")[:20])
print("BR_AI_SILICONFLOW_API_KEY:", os.getenv("BR_AI_SILICONFLOW_API_KEY", "NOT_SET")[:20])

from ai_service import ai_service
print("\nProviders:", ai_service.provider_names())
for n in ai_service.provider_names():
    p = ai_service.providers[n]
    print(f"  {n}: model={p.model}, key={p.api_key[:10]}...")
