#!/usr/bin/env python3
"""测试 AI providers"""
import sys
sys.path.insert(0, '/var/www/breezeradio/server')
from ai_service import ai_service
print("Providers:", ai_service.provider_names())
for n in ai_service.provider_names():
    p = ai_service.providers[n]
    print(f"  {n}: model={p.model}, url={p.base_url[:60]}")
