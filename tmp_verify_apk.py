import zipfile, re, sys

apk_path = sys.argv[1] if len(sys.argv) > 1 else 'd:/Working/Claw/radio-pwa/releases/寰宇听风-5.34.0.apk'
print(f"Checking: {apk_path}")

with zipfile.ZipFile(apk_path, 'r') as z:
    # Check index.html meta
    index = z.read('assets/public/index.html').decode('utf-8')
    v_match = re.search(r'meta name="version" content="([^"]+)"', index)
    code_match = re.search(r'meta name="app-version-code" content="(\d+)"', index)
    print(f'index.html meta version: {v_match.group(1) if v_match else "NOT FOUND"}')
    print(f'index.html meta app-version-code: {code_match.group(1) if code_match else "NOT FOUND"}')

    # Check RadioService fix in DEX
    classes = z.namelist()
    dex_files = [c for c in classes if c.endswith('.dex')]
    print(f'DEX files: {dex_files}')

    found_am = False
    found_register = False
    found_skip_next = False
    found_skip_prev = False
    for dex in dex_files:
        raw = z.read(dex)
        if b'AudioManager' in raw:
            found_am = True
            print(f'  AudioManager found in {dex}')
        if b'registerMediaButtonEventReceiver' in raw:
            found_register = True
            print(f'  registerMediaButtonEventReceiver found in {dex}')
        if b'onSkipToNext' in raw:
            found_skip_next = True
            print(f'  onSkipToNext found in {dex}')
        if b'onSkipToPrevious' in raw:
            found_skip_prev = True
            print(f'  onSkipToPrevious found in {dex}')

    print()
    print(f'AudioManager fix: {"YES" if found_am else "NO"}')
    print(f'registerMediaButtonEventReceiver: {"YES" if found_register else "NO"}')
    print(f'onSkipToNext: {"YES" if found_skip_next else "NO"}')
    print(f'onSkipToPrevious: {"YES" if found_skip_prev else "NO"}')

    all_ok = found_am and found_register and found_skip_next and found_skip_prev
    print()
    print(f'Overall: {"PASS" if all_ok else "FAIL"}')
