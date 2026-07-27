import json, re
with open(r'D:\Working\Claw\radio-pwa\www\playlists_data.js', 'r', encoding='utf-8') as f:
    content = f.read()
# Extract JSON after var PLAYLISTS_DATA =
m = re.search(r'var PLAYLISTS_DATA\s*=\s*(\{.*\})\s*;?\s*$', content, re.DOTALL)
if m:
    data = json.loads(m.group(1))
    print(f'场景歌单共 {data["count"]} 套')
    for p in data['playlists']:
        slot = p['slot']
        label = p['label'].encode('utf-8').decode('unicode_escape') if '\\ud' in p['label'] else p['label']
        desc = p['description'].encode('utf-8').decode('unicode_escape') if '\\ud' in p['description'] else p['description']
        print(f'\n{"="*50}')
        print(f'{label} (key={p["key"]})')
        print(f'  时段: {slot}')
        print(f'  描述: {desc}')
        print(f'  电台数: {p["count"]}')
        langs = {}
        for s in p['stations']:
            lang = s.get('language','?')
            langs[lang] = langs.get(lang,0)+1
        print(f'  语种分布: {", ".join(f"{k}={v}" for k,v in sorted(langs.items(), key=lambda x:-x[1]))}')
else:
    print('Parse failed')
