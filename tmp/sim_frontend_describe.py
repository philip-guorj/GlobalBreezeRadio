#!/usr/bin/env python3
"""
完整模拟前端 _loadDescription 逻辑，对比 zh / en 两个语言下
1) 服务端 /api/v1/ai/describe 返回
2) 前端过滤正则是否拦截
3) _buildFallbackDesc 生成的 fallbackText
4) text !== fallbackText 判断
定位"中文状态英文电台无简介"根因
"""
import json
import re
import sys
import urllib.request

import psycopg2

sys.path.insert(0, "/home/ubuntu")
from db_config import get_db_config

DB_CONFIG = get_db_config()

API = "http://127.0.0.1:8100/api/v1/ai/describe"


def get_en_station():
    """从数据库取一个英文电台"""
    conn = psycopg2.connect(**DB_CONFIG)
    cur = conn.cursor()
    cur.execute(
        "SELECT station_uuid, name, country, language, tags, homepage, favicon "
        "FROM stations WHERE language ILIKE '%english%' AND tags ILIKE '%pop%' "
        "ORDER BY name LIMIT 5"
    )
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return rows


def build_fallback(station, lang):
    """模拟前端 _buildFallbackDesc"""
    name = station[1] or "Unknown"
    country = station[2] or ""
    language = station[3] or ""
    tags = station[4] or ""
    if lang == "zh":
        return (
            f"您现在收听的《{name}》来自{country or '未知地区'}，"
            f"使用{language or '未知'}等语言，主要播放{tags or '多种'}等内容。"
        )
    return (
        f"You're listening to {name} from {country or 'unknown'}."
        f" Broadcasts in {language or 'unknown'}, playing {tags or 'various'} genres."
    )


def call_describe(uuid, lang):
    url = f"{API}?station_uuid={uuid}&lang={lang}"
    req = urllib.request.Request(url, headers={"User-Agent": "sim-frontend/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode())


# 前端过滤正则（从 station-manager.js 复制）
ZH_FIELD_PAT = re.compile(r"，来自.+电台，标签:")
EN_FIELD_PAT = re.compile(r", a .* radio station from .*\. Tags:", re.I)


def main():
    stations = get_en_station()
    print(f"找到 {len(stations)} 个英文电台\n")
    for s in stations:
        uuid, name = s[0], s[1]
        print(f"{'='*70}")
        print(f"电台: {name}  uuid={uuid}")
        for lang in ("zh", "en"):
            print(f"\n--- lang={lang} ---")
            try:
                data = call_describe(uuid, lang)
            except Exception as e:
                print(f"  ❌ HTTP 调用失败: {e}")
                continue
            text = data.get("description") or data.get("ai_description") or data.get("text") or ""
            src = data.get("source")
            sub = data.get("subtitle")
            print(f"  source={src!r}  subtitle={sub!r}")
            print(f"  description 前120字: {text[:120]!r}")

            # 前端过滤1: source==fallback
            if src == "fallback":
                print("  ⚠️ 前端将跳过: source==fallback")
                continue
            # 前端过滤2: 字段拼接正则
            if ZH_FIELD_PAT.search(text) or EN_FIELD_PAT.search(text):
                print("  ⚠️ 前端将跳过: 命中字段拼接正则")
                continue
            # fallbackText
            fb = build_fallback(s, lang)
            print(f"  fallbackText: {fb[:80]!r}")
            if text and text != fb:
                print("  ✅ text != fallbackText → 前端会显示 AI 简介")
            elif not text:
                print("  ⚠️ text 为空 → 前端保持 fallbackText（无 AI 简介）")
            else:
                print("  ⚠️ text == fallbackText → 前端不更新")
        print()


if __name__ == "__main__":
    main()
