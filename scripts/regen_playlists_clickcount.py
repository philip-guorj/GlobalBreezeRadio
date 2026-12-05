#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""regen_playlists_clickcount.py — 给场景歌单数据补 clickcount（热度）

背景（2026-12-05）：
    www/playlists_data.js 由 /static/playlists.json 于 2026-09-03 生成，字段里
    没有 clickcount，导致首页「场景歌单」栏的方卡全都没有热度。库内数据是有的
    （203/209 台有值），只是这个静态文件没带。

门槛：
    实测该栏目点击量普遍极低（前 12 张卡里 >=50 的只有 0~3 张，中位数 6）。
    若全量写入，首屏会出现大量「2 / 4 / 9」这类个位数，观感比不显示更差。
    因此只把 clickcount >= --min（默认 50）的台写进数据；低值台保持无该字段，
    前端 _buildRecommendCard 的 `clickcount > 0` 判断自然跳过，不显示热度。
    门槛只在数据层生效 → 其他栏目（猜你喜欢/热播/附近）完全不受影响。

用法：
    python3 scripts/regen_playlists_clickcount.py            # 门槛 50，直接写文件
    python3 scripts/regen_playlists_clickcount.py --min 30   # 换门槛
    python3 scripts/regen_playlists_clickcount.py --dry-run  # 只看统计不写
"""
import argparse
import base64
import json
import os
import re
import shlex
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from dotenv import load_dotenv  # noqa: E402

load_dotenv(os.path.join(ROOT, ".env"))

DATA_FILE = os.path.join(ROOT, "www", "playlists_data.js")
RE_JSON = re.compile(r"var PLAYLISTS_DATA = (\{.*\});\s*$", re.S)

HEADER = """/**
 * playlists_data.js — 智能场景歌单数据
 * 生成时间: {ts}
 * 来源: /static/playlists.json
 * 热度: clickcount 取自 stations 表，仅写入 >= {min_cc} 的台
 *       （本栏目点击量普遍偏低，低值不入库以免首屏满屏个位数）
 */

// 智能场景歌单数据
"""


def _load(path):
    txt = open(path, encoding="utf-8").read()
    m = RE_JSON.search(txt)
    if not m:
        sys.exit(f"❌ 无法从 {path} 解析 PLAYLISTS_DATA")
    return json.loads(m.group(1))


def _fetch_clickcounts(ids):
    """通过 SSH 到生产机查 clickcount，返回 {id(int): clickcount(int)}。"""
    from scripts.ssh_client import get_ssh_client, run

    pw = os.getenv("BR_DB_PASSWORD", "")
    if not pw:
        sys.exit("❌ BR_DB_PASSWORD 未设置")
    remote_code = (
        "import psycopg2, json, sys\n"
        "ids = json.loads(open('/tmp/plids.json').read())\n"
        "conn = psycopg2.connect(host='127.0.0.1', port=5432, dbname='radiobreeze',"
        " user='br_admin', password=" + repr(pw) + ")\n"
        "cur = conn.cursor()\n"
        "cur.execute('SELECT id, clickcount FROM stations WHERE id = ANY(%s)', (ids,))\n"
        "out = {str(r[0]): (r[1] or 0) for r in cur.fetchall()}\n"
        "print(json.dumps(out))\n"
        "conn.close()\n"
    )
    b64 = base64.b64encode(remote_code.encode()).decode()
    payload = json.dumps(sorted(ids))
    cmd = (
        "echo %s | base64 -d > /tmp/plq.py && echo %s > /tmp/plids.json "
        "&& python3 /tmp/plq.py; rm -f /tmp/plq.py /tmp/plids.json"
    ) % (shlex.quote(b64), shlex.quote(payload))
    client = get_ssh_client()
    try:
        out, err = run(client, cmd, timeout=180)
    finally:
        client.close()
    line = ""
    for ln in reversed(out.strip().splitlines()):
        if ln.startswith("{"):
            line = ln
            break
    if not line:
        sys.exit(f"❌ 远程查询无结果。stderr={err[:300]}")
    return {int(k): int(v) for k, v in json.loads(line).items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min", type=int, default=50, help="点击量显示门槛，默认 50")
    ap.add_argument("--dry-run", action="store_true", help="只统计不写文件")
    ap.add_argument("--file", default=DATA_FILE)
    args = ap.parse_args()

    data = _load(args.file)
    playlists = data.get("playlists") or []

    ids = set()
    for pl in playlists:
        for st in pl.get("stations") or []:
            if st.get("id"):
                ids.add(int(st["id"]))
    print(f"📄 歌单 {len(playlists)} 个，唯一电台 {len(ids)} 台")

    cc = _fetch_clickcounts(ids)
    print(f"🔎 库中命中 {len(cc)} 台")

    # 写回：只给达标台加 clickcount；未达标的移除旧字段（保证可重复执行）
    shown = hidden = missing = 0
    first12 = {}
    for pl in playlists:
        sts = pl.get("stations") or []
        cnt = 0
        for idx, st in enumerate(sts):
            sid = int(st["id"]) if st.get("id") else None
            val = cc.get(sid, 0) if sid else 0
            if sid and sid not in cc:
                missing += 1
            if val >= args.min:
                st["clickcount"] = val
                shown += 1
                if idx < 12:
                    cnt += 1
            else:
                st.pop("clickcount", None)
                hidden += 1
        first12[pl.get("key", "?")] = cnt

    data["clickcount_min"] = args.min
    data["clickcount_updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")

    print(f"✅ 写入热度: {shown} 台（>= {args.min}）| 不显示: {hidden} 台 | 库中缺失: {missing} 台")
    print("\n各歌单「首屏前 12 张」有热度的张数：")
    for k, v in first12.items():
        print(f"  {k:20s} {v:2d}/12")

    if args.dry_run:
        print("\n[dry-run] 未写文件")
        return

    body = json.dumps(data, ensure_ascii=False)
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    with open(args.file, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(HEADER.format(ts=ts, min_cc=args.min))
        fh.write(f"var PLAYLISTS_DATA = {body};\n")
    print(f"\n💾 已写入 {args.file}（{os.path.getsize(args.file)} B）")


if __name__ == "__main__":
    main()
