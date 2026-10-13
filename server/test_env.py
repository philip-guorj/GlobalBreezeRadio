#!/usr/bin/env python3
"""测试环境变量读取"""
import os
print("AGNES_KEY:", os.getenv("BR_AI_AGNES_API_KEY", "NOT_FOUND")[:20])
print("NVIDIA_KEY:", os.getenv("BR_AI_NVIDIA_API_KEY", "NOT_FOUND")[:20])
