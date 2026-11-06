"""推送电台解析记录到 Cloudflare KV，供边缘 /resolve/{uuid} 使用（家服关机也能播云收藏）。

背景（2026-11-06 落地）：
  - `globalbreezeradio.com/resolve/*` 已由 CF Worker `radio-pwa-edge` 接管（Worker Route），
    不再 301 到腾讯机；worker 读 KV `STATION_KV` 直接返回 {station_uuid,name,url,url_resolved,favicon}。
  - worker 另有「读穿透」：KV miss 时回源 `https://breezeradio.com.cn/api/v1/stations/{uuid}`，
    命中即 write-back（30 天 TTL + 超 7 天的命中记录后台异步刷新）。所以**日常不需要跑本脚本**——
    被播过的台会自己沉淀到 KV。
  - 本脚本用于「冷启动 / 批量预热」：把云收藏（或全量可播台）一次性灌进 KV，
    这样家服某天突然关机时，连没被播过的收藏也能解析。

用法：
  BR_DB_HOST/PORT/NAME/USER/PASSWORD（与 app 一致，家服本机 127.0.0.1）
    python3 server/push_catalog_to_kv.py                 # 默认：仅云收藏（推荐，895 条量级）
    python3 server/push_catalog_to_kv.py --scope all      # 全量可播台（4w+，会超 KV 免费写额度）
    python3 server/push_catalog_to_kv.py --push           # 生成后直接 wrangler kv bulk put
    python3 server/push_catalog_to_kv.py --out /tmp/kv.json --ttl 0   # 不设 TTL

注意：
  - KV 免费额度 = 1000 写/天。全量灌库只适合付费套餐，或分批（每次 ≤900 条）。
  - wrangler 4 的 bulk 格式是 **JSON 数组**（旧版换行分隔 JSON 会报 EndOfFileExpected）。
  - 需要 `npx wrangler login`（OAuth）或 `CLOUDFLARE_API_TOKEN` 环境变量。
"""

import argparse
import json
import os
import subprocess
import sys

try:
    import psycopg2
except ImportError:
    print("需要 psycopg2：pip install psycopg2-binary", file=sys.stderr)
    sys.exit(2)

KV_NAMESPACE_ID = os.environ.get("BR_KV_NAMESPACE_ID", "b22349d2788e4429b6e9769173e26418")

# 云收藏口径：user_favorites.station_id 是 stations.id（整数主键），KV 的 key 用 station_uuid
SQL_FAVORITES = """
SELECT DISTINCT s.station_uuid::text, coalesce(s.name, ''), coalesce(s.url, ''),
       coalesce(s.url_resolved, ''), coalesce(s.favicon, '')
FROM user_favorites f
JOIN stations s ON s.id = f.station_id
WHERE coalesce(s.url_resolved, '') <> '' OR coalesce(s.url, '') <> ''
"""

SQL_ALL = """
SELECT s.station_uuid::text, coalesce(s.name, ''), coalesce(s.url, ''),
       coalesce(s.url_resolved, ''), coalesce(s.favicon, '')
FROM stations s
WHERE s.is_active = true
  AND s.lastcheckok = true
  AND (coalesce(s.url_resolved, '') <> '' OR coalesce(s.url, '') <> '')
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scope", choices=["favorites", "all"], default="favorites",
                    help="favorites=仅云收藏（默认）；all=全量可播台（超免费写额度，慎用）")
    ap.add_argument("--out", default=os.path.join("cf-worker", "kv_resolve_bulk.json"))
    ap.add_argument("--ttl", type=int, default=30 * 24 * 3600,
                    help="条目 TTL 秒（默认 30 天；0 = 不过期）")
    ap.add_argument("--push", action="store_true", help="生成后直接 wrangler kv bulk put")
    args = ap.parse_args()

    conn = psycopg2.connect(
        host=os.environ.get("BR_DB_HOST", "127.0.0.1"),
        port=os.environ.get("BR_DB_PORT", "5432"),
        dbname=os.environ.get("BR_DB_NAME", "radiobreeze"),
        user=os.environ.get("BR_DB_USER", "postgres"),
        password=os.environ.get("BR_DB_PASSWORD", ""),
    )
    rows = []
    with conn.cursor() as cur:
        cur.execute(SQL_FAVORITES if args.scope == "favorites" else SQL_ALL)
        for station_uuid, name, url, url_resolved, favicon in cur.fetchall():
            entry = {
                "key": station_uuid,
                "value": json.dumps({
                    "station_uuid": station_uuid,
                    "name": name,
                    "url": url,
                    "url_resolved": url_resolved,
                    "favicon": favicon or "",
                }, ensure_ascii=False),
            }
            if args.ttl and args.ttl > 0:
                entry["expiration_ttl"] = args.ttl
            rows.append(entry)
    conn.close()

    out_dir = os.path.dirname(args.out)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False)
    print(f"已生成 {args.out}（scope={args.scope}，{len(rows)} 条，ttl={args.ttl}s）")

    if len(rows) > 900:
        print("⚠️ 超过 900 条：KV 免费套餐每天 1000 次写，可能触发限流。建议分批或升级套餐。",
              file=sys.stderr)

    if args.push:
        subprocess.run(["npx", "wrangler", "kv", "bulk", "put", args.out,
                        "--namespace-id", KV_NAMESPACE_ID, "--remote"], check=True)
        print("已写入 KV")


if __name__ == "__main__":
    main()
