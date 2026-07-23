#!/usr/bin/env python3
import sys, os, subprocess
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
subprocess.run(['scp', '-o', 'ConnectTimeout=60', '-P', '22',
    'releases/寰宇听风-4.5.14.apk',
    'ubuntu@43.159.51.5:/var/www/breezeradio/breezeradio.apk'],
    cwd='D:\\Working\\Claw\\radio-pwa')
print('APK uploaded via scp')
