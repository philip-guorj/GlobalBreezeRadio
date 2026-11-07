#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
部署后清 Cloudflare 边缘缓存里的 HTML。

为什么需要
  CF 对首页 `/` 命中了某条 Cache Rule（响应头 `cache-control: public, max-age=14400`），
  部署只更新了源站文件，边缘仍返回旧 HTML —— 客户端「我的 → 关于与支持」读的是
  `meta[name=version]`，于是显示旧版本号（2026-11-07 实测：源站 6.19.54，边缘 6.19.3）。
  `/index.html` 是 DYNAMIC 不缓存，所以只有根路径 `/` 会中招。

用法
  python3 scripts/purge_cf_cache.py            # 清生产 + 沙箱的 HTML
  python3 scripts/purge_cf_cache.py --prod-only
  python3 scripts/purge_cf_cache.py --check    # 只打印当前边缘状态，不清

凭据：环境变量 CF_API_TOKEN，或 .env 里的 CF_API_TOKEN（需 Zone.Cache Purge 权限）。
失败不抛异常：清缓存是收尾动作，不应让部署整体失败。
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TARGETS = [
    ('breezeradio.com.cn', '17db76c0bf3455ad17bf2324c569f7d5',
     ['https://breezeradio.com.cn/', 'https://breezeradio.com.cn/index.html',
      'https://www.breezeradio.com.cn/', 'https://www.breezeradio.com.cn/index.html']),
    ('dev.breezeradio.com.cn', '17db76c0bf3455ad17bf2324c569f7d5',
     ['https://dev.breezeradio.com.cn/', 'https://dev.breezeradio.com.cn/index.html']),
]


def _load_token():
    tok = os.getenv('CF_API_TOKEN', '').strip()
    if tok:
        return tok
    env_path = os.path.join(ROOT, '.env')
    if os.path.exists(env_path):
        for line in open(env_path, encoding='utf-8', errors='replace'):
            if line.strip().startswith('CF_API_TOKEN='):
                return line.split('=', 1)[1].strip().strip('"\'')
    return ''


def purge(token, zone, files):
    req = urllib.request.Request(
        f'https://api.cloudflare.com/client/v4/zones/{zone}/purge_cache', method='POST',
        data=json.dumps({'files': files}).encode(),
        headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {'success': False, 'http': e.code, 'body': e.read().decode()[:200]}


def check(url):
    """原样请求该 URL（不加查询串），打印 cf-cache-status 与 meta 版本。

    注意：任何 cache-buster 都会让 CF 不再命中 `/` 的缓存规则，
    测出来的 DYNAMIC 是假象 —— 必须原样请求才看得见真实状态。
    """
    req = urllib.request.Request(url, headers={'User-Agent': 'br-purge/1.0'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            body = r.read(200000).decode('utf-8', 'replace')
            m = re.search(r'meta name="version" content="([^"]*)"', body)
            return r.headers.get('cf-cache-status') or 'NONE', (m.group(1) if m else '?')
    except Exception as e:
        return 'ERR', str(e)[:40]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prod-only', action='store_true')
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()

    if args.check:
        for name, _, files in TARGETS[:1] if args.prod_only else TARGETS:
            for u in files[:2]:
                print(f'  {u:44s} cf={check(u)[0]} ver={check(u)[1]}')
        return 0

    token = _load_token()
    if not token:
        print('  ⚠️ 未配置 CF_API_TOKEN，跳过清缓存（线上 HTML 可能仍是旧版）')
        return 0

    failed = 0
    for name, zone, files in (TARGETS[:1] if args.prod_only else TARGETS):
        r = purge(token, zone, files)
        if r.get('success'):
            print(f'  🧹 已清 CF 缓存: {name} ({len(files)} 个 URL)')
        else:
            failed += 1
            print(f'  ⚠️ 清缓存失败 {name}: {json.dumps(r)[:160]}')

    # 清完立刻自证：首页应当是新版且 cf-cache-status=MISS/HIT
    for name, _, files in (TARGETS[:1] if args.prod_only else TARGETS):
        st, ver = check(files[0])
        print(f'  校验 {files[0]:40s} cf={st} ver={ver}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
