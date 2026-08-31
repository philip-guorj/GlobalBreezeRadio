# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

path = r'd:\Working\Claw\radio-pwa\www\playlists_data.js'
with open(path, encoding='utf-8') as f:
    c = f.read()

print('total length:', len(c))
print('first 500:', c[:500])
print('---')
print('last 500:', c[-500:])
