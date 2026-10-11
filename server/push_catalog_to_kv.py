"""
推送「活跃且解析成功」的电台子集到 Cloudflare KV，供边缘 /resolve/{uuid} 使用。

目标：家服关机时，用户云收藏（仅带 station_uuid）仍能从 CF 边缘 KV 解析出播放地址。

用法：
  1. 配置环境变量 BR_DB_HOST/PORT/NAME/USER/PASSWORD（与 app 一致）
  2. 生成 KV 批量文件：  python server/push_catalog_to_kv.py
  3. 写入 KV（需本机已 npx wrangler login）：
        npx wrangler kv bulk put --binding STATION_KV --path kv_bulk.json
     或设置环境变量 BR_KV_PUSH=1 让本脚本直接调用 wrangler 写入。

说明：
  - 仅推送 is_active AND lastcheckok AND url_resolved 非空的台，控制 KV 体积。
  - kv_bulk.json 为换行分隔的 JSON（wrangler bulk 格式）：{"key":uuid,"value":"{...}"}
  - 建议家服定时任务每天跑一次（台址会变），保证 KV 与库接近一致。
"""

import json
import os
import subprocess
import sys

try:
    import psycopg2
except ImportError:
    print("需要 psycopg2：pip install psycopg2-binary", file=sys.stderr)
    sys.exit(2)

SQL = """
SELECT station_uuid, name, url, url_resolved, favicon
FROM stations
WHERE is_active = true
  AND lastcheckok = true
  AND url_resolved IS NOT NULL
  AND url_resolved <> ''
"""


def main():
    conn = psycopg2.connect(
        host=os.environ.get("BR_DB_HOST", "127.0.0.1"),
        port=os.environ.get("BR_DB_PORT", "5432"),
        dbname=os.environ.get("BR_DB_NAME", "radiobreeze"),
        user=os.environ.get("BR_DB_USER", "postgres"),
        password=os.environ.get("BR_DB_PASSWORD", ""),
    )
    rows = []
    with conn.cursor() as cur:
        cur.execute(SQL)
        for station_uuid, name, url, url_resolved, favicon in cur.fetchall():
            rows.append({
                "key": str(station_uuid),
                "value": json.dumps({
                    "station_uuid": str(station_uuid),
                    "name": name,
                    "url": url,
                    "url_resolved": url_resolved,
                    "favicon": favicon or "",
                }, ensure_ascii=False),
            })
    conn.close()

    out = "kv_bulk.json"
    with open(out, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"已生成 {out}，共 {len(rows)} 条")

    if os.environ.get("BR_KV_PUSH") == "1":
        try:
            subprocess.run(["npx", "wrangler", "kv", "bulk", "put",
                            "--binding", "STATION_KV", "--path", out], check=True)
            print("已写入 KV")
        except Exception as e:  # noqa: BLE001
            print(f"KV 写入失败（可手动执行 wrangler kv bulk put）：{e}", file=sys.stderr)


if __name__ == "__main__":
    main()
