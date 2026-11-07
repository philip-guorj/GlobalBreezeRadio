#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
backfill_favicons.py — 空 favicon 台图标回填（**在服务器上执行**）。

目标
  stations.is_active 且 favicon 为空的台——主要是外部清单批量入库的台
  （源数据无 favicon 字段），客户端表现为大面积单字字母图标。

口径（按 host 去重：探测一次 host，回写该 host 上全部台）
  1. https://<host>/favicon.ico（失败再试 http://）→ 校验为真图片
  2. 未命中 → GET https://<host>/ 首页(≤200KB) → 解析 <link rel="icon"> 候选 → 抓取校验
  带端口 host（纯推流端口）跳过——几乎不提供服务端图标。
  限速 4 req/s；单请求 6s 超时；浏览器 UA；每 host 结果记账。

回写
  stations.favicon = 校验通过的 URL（按 host 批量 UPDATE，仅空 favicon 行）。
  favicon_backfill_log(host, favicon_url, stations, ok, at) 自动建表、逐 host 记账。
  幂等：只挑空 favicon 的台，可重复跑（重跑只补新增/上次失败的 host）。

用法（服务器）
  nohup python3 backfill_favicons.py >> /var/log/br_backfill_favicons.log 2>&1 &
"""
import html as html_mod
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict

import psycopg2
import psycopg2.extras

DB = dict(
    host=os.getenv('BR_DB_HOST', '127.0.0.1'),
    port=int(os.getenv('BR_DB_PORT', '5432')),
    dbname=os.getenv('BR_DB_NAME', 'radiobreeze'),
    user=os.getenv('BR_DB_USER', 'br_admin'),
    password=os.getenv('BR_DB_PASSWORD', ''),
)
if not DB['password']:
    sys.exit('BR_DB_PASSWORD 未设置（读 .env）')

RATE = 4.0          # 请求/秒
TIMEOUT = 6.0
MAX_ICON = 1_500_000
MAX_PAGE = 200_000
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
IMG_MAGIC = (b'\x89PNG', b'\xff\xd8\xff', b'GIF8', b'\x00\x00\x01\x00')
IMG_TYPES = ('image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp',
             'image/vnd.microsoft.icon', 'image/x-icon', 'image/bmp',
             'application/octet-stream', 'application/x-icon', 'application/octetstream')

_last = [0.0]
def throttle():
    wait = 1.0 / RATE - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    _last[0] = time.time()

def get(url, cap):
    """GET → (status, content_type, body)；失败 (None, '', b'')"""
    throttle()
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            body = r.read(cap + 1)
            return r.status, r.headers.get('Content-Type', '').split(';')[0].strip().lower(), body
    except Exception:
        return None, '', b''

def is_image(ct, body):
    if not body or len(body) < 24 or len(body) > MAX_ICON:
        return False
    if ct and ct not in IMG_TYPES:
        # 允许 content-type 缺失/错误，但 text/* 一律拒（推流端口 200 text/plain 的假阳性）
        if ct.startswith('text/'):
            return False
    if body[:4] in IMG_MAGIC:
        return True
    low = body[:256].lstrip()
    if low.startswith(b'<svg') or low.startswith(b'<?xml'):
        return True
    if body[:4] == b'RIFF' and body[8:12] == b'WEBP':
        return True
    return False

LINK_TAG_RE = re.compile(r'<link\b[^>]*>', re.I | re.S)
ICON_RELS = {'icon', 'shortcut icon', 'apple-touch-icon', 'apple-touch-icon-precomposed',
             'mask-icon'}

def page_icon_candidates(page_url, page_html):
    out = []
    for tag in LINK_TAG_RE.finditer(page_html):
        t = tag.group(0)
        rm = re.search(r'rel\s*=\s*["\']([^"\']*)["\']', t, re.I)
        hm = re.search(r'href\s*=\s*["\']([^"\']*)["\']', t, re.I)
        if not rm or not hm:
            continue
        rels = {x.strip().lower() for x in rm.group(1).split(' ')}
        if not rels & ICON_RELS:
            continue
        href = html_mod.unescape(hm.group(1)).strip()
        if not href or href.startswith(('data:', 'javascript:')):
            continue
        absu = urllib.parse.urljoin(page_url, href)
        if absu.startswith(('http://', 'https://')) and absu not in out:
            out.append(absu)
        if len(out) >= 4:
            break
    return out

def probe_host(host):
    """返回校验通过的 favicon URL 或 None"""
    base = f'https://{host}'
    # 1) favicon.ico（https → http）
    for u in (base + '/favicon.ico', f'http://{host}/favicon.ico'):
        st, ct, body = get(u, MAX_ICON)
        if st == 200 and is_image(ct, body):
            return u
    # 2) 首页 link 标签
    for pb in (base, f'http://{host}'):
        st, ct, body = get(pb + '/', MAX_PAGE)
        if st != 200 or not body:
            continue
        try:
            page = body.decode('utf-8', 'replace')
        except Exception:
            continue
        if '<link' not in page.lower():
            continue
        for cand in page_icon_candidates(pb + '/', page):
            st2, ct2, body2 = get(cand, MAX_ICON)
            if st2 == 200 and is_image(ct2, body2):
                return cand
        break
    return None

def main():
    conn = psycopg2.connect(**DB)
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS favicon_backfill_log (
            host text PRIMARY KEY,
            favicon_url text,
            stations int DEFAULT 0,
            ok boolean,
            at timestamptz DEFAULT now()
        );""")
    conn.commit()

    cur.execute("""
        SELECT split_part(coalesce(url, ''), '/', 3) AS host, count(*) AS n
        FROM stations
        WHERE is_active AND (favicon IS NULL OR btrim(favicon) = '')
        GROUP BY 1 ORDER BY n DESC;""")
    hosts = [(h, int(n)) for h, n in cur.fetchall() if h and ':' not in h and not h.startswith('[')]
    # 已记账 host 跳过（幂等重跑）
    cur.execute("SELECT host FROM favicon_backfill_log WHERE ok")
    done = {r[0] for r in cur.fetchall()}
    todo = [(h, n) for h, n in hosts if h not in done]
    print(f'[backfill] 待探测 host {len(todo)}（跳过已记账 {len(done)}），台数合计 '
          f'{sum(n for _, n in todo)}', flush=True)

    ok_hosts, ok_stations, t0 = 0, 0, time.time()
    for i, (host, n) in enumerate(todo, 1):
        url = probe_host(host)
        upd = 0
        if url:
            cur.execute("""
                UPDATE stations SET favicon = %s, updated_at = now()
                WHERE is_active AND (favicon IS NULL OR btrim(favicon) = '')
                  AND split_part(coalesce(url, ''), '/', 3) = %s;""", (url, host))
            upd = cur.rowcount
        cur.execute("""
            INSERT INTO favicon_backfill_log(host, favicon_url, stations, ok)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (host) DO UPDATE SET favicon_url = EXCLUDED.favicon_url,
                stations = EXCLUDED.stations, ok = EXCLUDED.ok, at = now();""",
            (host, url, upd, bool(url)))
        conn.commit()
        ok_hosts += 1 if url else 0
        ok_stations += upd
        if i % 50 == 0 or i == len(todo):
            el = time.time() - t0
            print(f'  [{i}/{len(todo)}] 命中 host {ok_hosts}（{ok_hosts * 100 // max(i, 1)}%）'
                  f'｜回写台 {ok_stations}｜已用 {el / 60:.1f}min', flush=True)
    print(f'[backfill] DONE：host 命中 {ok_hosts}/{len(todo)}，回写 stations {ok_stations}', flush=True)
    conn.close()

if __name__ == '__main__':
    main()
