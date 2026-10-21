#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按「常听排名」重测响度（长采样版）。

为什么要单独写：
  server/measure_loudness.py 是 10 秒采样 —— 对电视伴音/转播类源不够稳
  （10 秒可能正好抓到偏响的一段，实测凤凰卫视差了 3.4dB）。
  这里用 45 秒采样，只重测点击量最高的 N 个台，成本可控、收益最大。

口径与线上一致：gain_db = -13 - mean_volume(dBFS)；mean < -40dB 视为无效（gain_db 置空）。

用法（服务器上）：
  python3 remeasure_top.py --limit 500 --workers 6 --duration 45
"""
import argparse
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.path.insert(0, '/home/ubuntu/server')
from db_config import get_conn  # noqa: E402

MEAN_RE = re.compile(r'mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB')
MAX_RE = re.compile(r'max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB')
TARGET_DB = -13.0
FLOOR_DB = -40.0


def measure(url: str, duration: int) -> dict:
    cmd = ['ffmpeg', '-hide_banner', '-nostats', '-t', str(duration), '-i', url,
           '-af', 'volumedetect', '-f', 'null', '/dev/null']
    try:
        p = subprocess.run(cmd, capture_output=True, text=False, timeout=duration + 45)
    except subprocess.TimeoutExpired:
        return {'ok': False, 'err': 'timeout'}
    except Exception as e:
        return {'ok': False, 'err': str(e)}
    out = (p.stderr or b'').decode('utf-8', errors='replace') + (p.stdout or b'').decode('utf-8', errors='replace')
    m = MEAN_RE.search(out)
    if not m:
        return {'ok': False, 'err': 'no_audio'}
    mx = MAX_RE.search(out)
    return {'ok': True, 'mean': float(m.group(1)),
            'max': float(mx.group(1)) if mx else None}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=500)
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--duration', type=int, default=45)
    args = ap.parse_args()

    conn = get_conn()
    cur = conn.cursor()
    cur.execute("""
        SELECT id, name, url_resolved, url, clickcount, loudness_db, gain_db
        FROM stations
        WHERE is_active AND coalesce(lastcheckok, true)
          AND coalesce(url_resolved, url) IS NOT NULL
        ORDER BY clickcount DESC NULLS LAST
        LIMIT %s
    """, (args.limit,))
    rows = cur.fetchall()
    print(f'待测 {len(rows)} 个台（按 clickcount 降序，时长 {args.duration}s，并发 {args.workers}）', flush=True)

    results = []
    t0 = time.time()
    done = 0
    changed = 0
    failed = 0
    diffs = []  # 记录有明显变化的台供汇报 (abs(delta) desc)

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        fut = {}
        for r in rows:
            sid, name, u1, u2, clicks, old_l, old_g = r
            url = u1 or u2
            fut[ex.submit(measure, url, args.duration)] = (sid, name, clicks, old_l, old_g)
        for f in as_completed(fut):
            sid, name, clicks, old_l, old_g = fut[f]
            try:
                res = f.result()
            except Exception as e:
                res = {'ok': False, 'err': str(e)}
            done += 1

            if not res.get('ok'):
                failed += 1
            else:
                mean = res['mean']
                if mean < FLOOR_DB:
                    cur.execute("""UPDATE stations SET loudness_db=%s, gain_db=NULL, loudness_measured_at=NOW()
                                   WHERE id=%s""", (mean, sid))
                else:
                    gain = round(TARGET_DB - mean, 1)
                    gain = max(-12.0, min(18.0, gain))     # 与客户端 GAIN_MAX=8x(+18dB) 对齐
                    delta = (gain - float(old_g)) if old_g is not None else 999.0
                    if old_g is None or abs(delta) >= 1.0:
                        changed += 1
                        diffs.append((abs(delta), sid, name, old_l, old_g, mean, gain, clicks))
                        print(f'  [修正] id={sid:<6} {name:<20}: 旧 {old_l}/{old_g}dB → 新 {mean}/{gain}dB (Δ={delta:+.1f}dB, clicks={clicks})', flush=True)
                    cur.execute("""UPDATE stations SET loudness_db=%s, gain_db=%s, loudness_measured_at=NOW()
                                   WHERE id=%s""", (mean, gain, sid))
                conn.commit()

            if done % 20 == 0 or done == len(rows):
                el = time.time() - t0
                print(f'  [进度] {done}/{len(rows)}  已用 {el/60:.1f}m  预计剩余 {el/done*(len(rows)-done)/60:.0f}m  已修正 {changed} 个  失败 {failed}', flush=True)

    conn.close()
    print(f'\n=== 全部完成 ===\n共测: {done} 个, 成功: {done-failed}, 失败: {failed}, 修正(|Δ|≥1dB): {changed} 个, 总耗时: {(time.time()-t0)/60:.1f} 分钟', flush=True)
    if diffs:
        diffs.sort(key=lambda x: x[0], reverse=True)
        print('\n=== 偏差最大的前 20 个台 ===', flush=True)
        for item in diffs[:20]:
            _, sid, name, old_l, old_g, mean, gain, clicks = item
            print(f'  id={sid:<6} {name:<22} 旧: {old_l}dB / {old_g}dB  →  新: {mean}dB / {gain}dB  (clicks={clicks})', flush=True)


if __name__ == '__main__':
    main()
