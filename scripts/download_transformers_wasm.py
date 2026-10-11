"""下载 @huggingface/transformers@3.4.1 自带的 WASM 文件到 www/js/vendor/"""
import urllib.request
import os

BASE = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.1/dist/'
DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'www', 'js', 'vendor')

FILES = [
    'ort-wasm-simd-threaded.jsep.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
]

os.makedirs(DIR, exist_ok=True)
total = 0
for fname in FILES:
    url = BASE + fname
    out = os.path.join(DIR, fname)
    print(f'[下载] {fname} ...', end='', flush=True)
    urllib.request.urlretrieve(url, out)
    sz = os.path.getsize(out)
    total += sz
    print(f' {sz/1024/1024:.1f} MB')

print(f'\n完成！{total/1024/1024:.1f} MB')
for f in sorted(os.listdir(DIR)):
    sz = os.path.getsize(os.path.join(DIR, f))
    print(f'  {f} ({sz/1024/1024:.1f} MB)')
