#!/usr/bin/env python3
"""
generate_stations_full.py — 生成「全量电台」静态 JSON（供前端下载到本地 IndexedDB）

设计：
  本地库为主方案里，前端一次性 fetch 这个静态 JSON（nginx/CDN 服务），
  落进 IndexedDB，离线也能读 5万 电台。比 100 条/页翻 500 页稳定得多。

输出：
  www/stations_full.json      人类可读（调试用）
  www/stations_full.json.gz   gzip 压缩（前端实际下载这个，nginx 自动解）

字段：与 /api/v1/stations 返回列对齐（前端 window.stations 直接消费），
      只导 is_active = true 的台。

用法（在服务器上跑，或本地有 DB 访问权限时）：
  python3 scripts/generate_stations_full.py

  可选：
    --limit 10000     限制条数（调试/分批验证）
    --out <dir>       输出目录（默认 项目根/www）
    --no-gz           不生成 .gz

定时刷新：cron 每日 1 次（电台库每日体检后生成），例如
  30 5 * * * cd /home/ubuntu/radio-pwa && python3 scripts/generate_stations_full.py >> logs/stations_full.log 2>&1
"""
import os
import sys
import json
import gzip
import argparse
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))
from db_config import get_db_config  # noqa: E402

import psycopg2  # noqa: E402
import psycopg2.extras  # noqa: E402

# 与 /api/v1/stations 的 SELECT 列保持一致（去掉 preference_score 动态列）
SELECT_COLS = [
    "id", "station_uuid", "name", "url", "url_resolved",
    "homepage", "favicon", "country", "countrycode", "state",
    "language", "languagecodes", "tags", "codec", "bitrate",
    "hls", "votes", "delay_ms", "clickcount", "clicktrend",
    "stream_type", "lastcheckok", "lastchecktime",
    "audio_speech_rate", "audio_type",
    "loudness_db", "loudness_measured_at", "gain_db",
    "geo_lat", "geo_long", "created_at", "updated_at", "is_active",
]
COLS_SQL = ", ".join("s." + c for c in SELECT_COLS)

BATCH = 5000


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="限制条数（0=全量）")
    ap.add_argument("--free-limit", type=int, default=99,
                    help="免费层台数（输出 stations_free.json 取全量排序后的前 N，0=不生成免费层）")
    ap.add_argument("--out", default=os.path.join(ROOT, "www"), help="输出目录")
    ap.add_argument("--no-gz", action="store_true", help="不生成 .gz")
    args = ap.parse_args()

    conn = psycopg2.connect(**get_db_config())
    cur = conn.cursor()

    where = "WHERE s.is_active = true"
    limit_sql = (" LIMIT " + str(args.limit)) if args.limit > 0 else ""

    # 先取总数
    cur.execute("SELECT COUNT(*) FROM stations s " + where)
    total = cur.fetchone()[0]
    print(f"[stations_full] is_active 总数: {total}")

    # 服务端排序（避免 5万条客户端 sort），与 builtin 一致：在线优先 + 点击量
    order = "ORDER BY CASE WHEN s.lastcheckok = true AND s.delay_ms > 0 THEN 0 ELSE 1 END, s.clickcount DESC NULLS LAST"

    # 普通游标分批读（named cursor 的 description 访问时机不稳，改普通游标 + fetchmany）。
    # 6万行一次性拉到客户端约几百 MB，独立脚本可接受（不受 api_server 的 1536M 限制）。
    scur = conn.cursor()
    scur.execute(f"SELECT {COLS_SQL} FROM stations s {where} {order} {limit_sql}")
    colnames = [d[0] for d in scur.description]
    data = []
    while True:
        rows = scur.fetchmany(BATCH)
        if not rows:
            break
        for r in rows:
            d = dict(zip(colnames, r))
            # 序列化：JSON 不能吃的类型转字符串
            for k in ("lastchecktime", "loudness_measured_at", "created_at", "updated_at"):
                if d.get(k) is not None and not isinstance(d[k], (int, float, str)):
                    d[k] = str(d[k])
            # 去 None，减体积（前端读不到即当空）
            d = {k: v for k, v in d.items() if v is not None}
            data.append(d)
    scur.close()
    print(f"[stations_full] 读取 {len(data)} 条")

    conn.close()

    payload = {
        "count": len(data),
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "data": data,
    }

    os.makedirs(args.out, exist_ok=True)
    json_path = os.path.join(args.out, "stations_full.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    raw_kb = os.path.getsize(json_path) / 1024
    print(f"[stations_full] 明文 {json_path}  ({raw_kb:.0f} KB)")

    if not args.no_gz:
        gz_path = json_path + ".gz"
        with open(json_path, "rb") as src, open(gz_path, "wb") as dst:
            with gzip.GzipFile(filename="", mode="wb", fileobj=dst) as gz:
                for chunk in iter(lambda: src.read(1 << 20), b""):
                    gz.write(chunk)
        gz_kb = os.path.getsize(gz_path) / 1024
        print(f"[stations_full] gzip {gz_path}  ({gz_kb:.0f} KB, 压缩比 {gz_kb / raw_kb * 100:.0f}%)")

    # 免费层：全量排序后的前 N 台（在线优先+点击量），供未购用户本地下载
    if args.free_limit > 0:
        free_rows = data[:args.free_limit]
        free_payload = {
            "count": len(free_rows),
            "tier": "free",
            "generated_at": payload["generated_at"],
            "data": free_rows,
        }
        free_path = os.path.join(args.out, "stations_free.json")
        with open(free_path, "w", encoding="utf-8") as f:
            json.dump(free_payload, f, ensure_ascii=False, separators=(",", ":"))
        fkb = os.path.getsize(free_path) / 1024
        print(f"[stations_free] {free_path}  ({len(free_rows)} 台, {fkb:.0f} KB)")

    print("[stations_full] ✅ 完成")


if __name__ == "__main__":
    main()
