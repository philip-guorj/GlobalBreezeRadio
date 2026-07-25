#!/usr/bin/env python3
"""
generate_playlists_data.py — 将 playlists.json 转为 playlists_data.js

输出: /var/www/breezeradio/playlists_data.js
依赖: /var/www/breezeradio/static/playlists.json
"""

import json
import logging
from datetime import datetime
from pathlib import Path

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

STATIC_JSON = Path('/var/www/breezeradio/static/playlists.json')
OUTPUT_JS = Path('/var/www/breezeradio/playlists_data.js')


def main():
    if not STATIC_JSON.exists():
        logger.error(f"playlists.json not found at {STATIC_JSON}")
        return

    data = json.loads(STATIC_JSON.read_text(encoding='utf-8'))

    # Build JS file
    lines = []
    lines.append('/**')
    lines.append(f' * playlists_data.js — 智能场景歌单数据')
    lines.append(f' * 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f' * 来源: /static/playlists.json')
    lines.append(f' */')
    lines.append('')
    lines.append('// 智能场景歌单数据')
    lines.append(f'var PLAYLISTS_DATA = {json.dumps(data, ensure_ascii=False)};')
    lines.append('')

    js_content = '\n'.join(lines)
    OUTPUT_JS.write_text(js_content, encoding='utf-8')
    logger.info(f"Generated {OUTPUT_JS} ({OUTPUT_JS.stat().st_size} bytes)")


if __name__ == '__main__':
    main()
