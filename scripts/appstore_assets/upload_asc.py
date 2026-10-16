#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
上传 App Store 产品页素材到 App Store Connect（App 截屏 / App 预览封面）。

依赖（读仓库根 .env）：
  BR_APPLE_KEY_ID / BR_APPLE_ISSUER_ID / BR_APPLE_PRIVATE_KEY_PATH / BR_APPLE_BUNDLE_ID

用法：
  python3 scripts/appstore_assets/upload_asc.py            # 实际执行上传
  python3 scripts/appstore_assets/upload_asc.py --dry       # 只打印将要执行的操作，不真正上传
  python3 scripts/appstore_assets/upload_asc.py --lang=zh   # 只上传指定语言

注意（Apple 规则）：
  - 每个 screenshot set（按 显示类型 区分）最多 10 张；我们用 9 张（01–09），安全。
  - 截屏按分辨率归类到 displayType；本脚本内置映射，可据 Apple 返回值微调。
  - 需要目标 App Store 版本处于可编辑状态（准备提交 / 被拒等），否则无法写入。
"""
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import load_pem_private_key

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, 'docs', 'appstore-assets')
API = 'https://api.appstoreconnect.apple.com/v1'

# 分辨率 -> App Store Connect 显示类型（可按 Apple 实际校验微调）
DISPLAY_TYPE = {
    (1320, 2868): 'APP_IPHONE_69', (2868, 1320): 'APP_IPHONE_69',
    (1179, 2556): 'APP_IPHONE_67', (2556, 1179): 'APP_IPHONE_67',
    (1206, 2622): 'APP_IPHONE_67', (2622, 1206): 'APP_IPHONE_67',
    (2064, 2752): 'APP_IPAD_13', (2752, 2064): 'APP_IPAD_13',
}
LOCALES = {'zh': 'zh-Hans', 'en': 'en-US'}
LOCALIZATION_LOCALE = {'zh': 'zh-Hans', 'en': 'en-US'}


def load_env():
    env = {}
    for line in open(os.path.join(ROOT, '.env')):
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env[k.strip()] = v.strip()
    return env


class ASC:
    def __init__(self, env):
        self.kid = env['BR_APPLE_KEY_ID']
        self.iss = env['BR_APPLE_ISSUER_ID']
        self.key = load_pem_private_key(
            open(os.path.expanduser(env['BR_APPLE_PRIVATE_KEY_PATH']), 'rb').read(), password=None)
        self._tok = None

    def token(self):
        now = int(time.time())
        header = {'alg': 'ES256', 'kid': self.kid, 'typ': 'JWT'}
        payload = {'iss': self.iss, 'iat': now, 'exp': now + 600, 'aud': 'appstoreconnect-v1'}
        b = lambda d: base64.urlsafe_b64encode(json.dumps(d, separators=(',', ':')).encode()).rstrip(b'=')
        signing_input = b(header) + b'.' + b(payload)
        sig = self.key.sign(signing_input, ec.ECDSA(hashes.SHA256()))
        return signing_input.decode() + '.' + base64.urlsafe_b64encode(sig).decode()

    def req(self, method, path, body=None):
        token = self.token()
        headers = {'Authorization': 'Bearer ' + token,
                   'Content-Type': 'application/json', 'Accept': 'application/json'}
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(API + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            raise RuntimeError(f'{method} {path} -> HTTP {e.code}: {e.read().decode()[:400]}')


def find_app(asc, bundle_id):
    d = asc.req('GET', f'/apps?filter[bundleId]={bundle_id}')['data']
    if not d:
        raise RuntimeError(f'未找到 bundleId={bundle_id} 的 App')
    return d[0]['id']


def find_editable_version(asc, app_id):
    d = asc.req('GET', f'/apps/{app_id}/appStoreVersions?filter[platform]=IOS')['data']
    editable = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED',
                'WAITING_FOR_REVIEW', 'DEVELOPER_REMOVED_FROM_SALE']
    for v in d:
        if v['attributes'].get('appStoreState') in editable:
            return v['id'], v['attributes'].get('versionString')
    # 兜底：取最新的一个
    if d:
        return d[0]['id'], d[0]['attributes'].get('versionString')
    raise RuntimeError('没有可编辑的 iOS App Store 版本，无法上传截屏')


def get_localizations(asc, version_id):
    d = asc.req('GET', f'/appStoreVersions/{version_id}/appStoreVersionLocalizations')['data']
    return {loc['attributes']['locale']: loc['id'] for loc in d}


def get_sets(asc, loc_id):
    d = asc.req('GET', f'/appStoreVersionLocalizations/{loc_id}/appScreenshotSets')['data']
    return {s['attributes']['screenshotDisplayType']: s['id'] for s in d}


def ensure_set(asc, loc_id, display_type):
    sets = get_sets(asc, loc_id)
    if display_type in sets:
        return sets[display_type]
    body = {
        'data': {
            'type': 'appScreenshotSets',
            'attributes': {'screenshotDisplayType': display_type},
            'relationships': {
                'appStoreVersionLocalization': {'data': {'type': 'appStoreVersionLocalizations', 'id': loc_id}}
            }
        }
    }
    return asc.req('POST', '/appScreenshotSets', body)['data']['id']


def upload_one(asc, set_id, path):
    size = os.path.getsize(path)
    md5 = hashlib.md5(open(path, 'rb').read()).hexdigest()
    body = {
        'data': {
            'type': 'appScreenshots',
            'attributes': {'fileName': os.path.basename(path), 'fileSize': size},
            'relationships': {'appScreenshotSet': {'data': {'type': 'appScreenshotSets', 'id': set_id}}}
        }
    }
    created = asc.req('POST', '/appScreenshots', body)['data']
    sid = created['id']
    for op in created['attributes'].get('uploadOperations', []):
        with open(path, 'rb') as f:
            f.seek(op['offset'])
            chunk = f.read(op['length'])
        req = urllib.request.Request(op['url'], data=chunk, method='PUT',
                                     headers={'Content-Type': 'application/octet-stream'})
        with urllib.request.urlopen(req, timeout=60) as r:
            pass
    asc.req('PATCH', f'/appScreenshots/{sid}',
            {'data': {'type': 'appScreenshots', 'id': sid,
                      'attributes': {'uploaded': True, 'sourceFileChecksum': md5}}})


def enumerate_files(only=None):
    plan = []
    for lang, locale in [(l, LOCALES[l]) for l in LOCALES if (only is None or only == l)]:
        for root, _d, files in os.walk(os.path.join(OUT, 'screenshots')):
            for fn in sorted(files):
                if not fn.startswith(f'{lang}-') or not fn.endswith('.png'):
                    continue
                dim = fn.rsplit('_', 1)[1].replace('.png', '')
                width, height = int(dim.split('x')[0]), int(dim.split('x')[1])
                dt = DISPLAY_TYPE.get((width, height))
                if not dt:
                    print(f'  ⚠️ 未知尺寸 {width}x{height}: {fn}')
                    continue
                plan.append((lang, locale, dt, os.path.join(root, fn)))
    return plan


def main():
    env = load_env()
    dry = '--dry' in sys.argv
    only = None
    for a in sys.argv:
        if a.startswith('--lang='):
            only = a.split('=')[1]

    plan = enumerate_files(only)
    if dry:
        for lang, locale, dt, path in plan:
            print(f'  [plan] {lang} {locale} -> set {dt}: {os.path.basename(path)}')
        print(f'\n模拟完成：共 {len(plan)} 张（未连接 App Store Connect）')
        return

    asc = ASC(env)
    # 先验证连通性
    try:
        bundle = env.get('BR_APPLE_BUNDLE_ID', 'com.globalbreeze.radio')
        app_id = find_app(asc, bundle)
    except RuntimeError as e:
        print('❌ App Store Connect API 鉴权失败（401 通常是 Key ID/Issuer ID 不匹配，或密钥未启用 App Store Connect API）：')
        print('   ', e)
        print('   请到 App Store Connect → 用户与访问 → 密钥，核对 Key ID 与 Issuer ID，并确保该密钥已启用。')
        sys.exit(2)

    ver_id, ver = find_editable_version(asc, app_id)
    locs = get_localizations(asc, ver_id)
    print(f'App={app_id} 版本={ver} 可编辑本地化: {list(locs)}')

    for lang, locale, dt, path in plan:
        loc_id = locs.get(locale)
        if not loc_id:
            print(f'  ⚠️ 本地化 {locale} 不存在，跳过 {lang}')
            continue
        set_id = ensure_set(asc, loc_id, dt)
        upload_one(asc, set_id, path)
        print(f'  ✅ {lang} {locale} -> {dt}: {os.path.basename(path)}')
    print(f'\n上传完成：共 {len(plan)} 张')


if __name__ == '__main__':
    main()
