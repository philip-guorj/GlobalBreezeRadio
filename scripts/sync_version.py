#!/usr/bin/env python3
"""
同步版本号：从 android/version.properties 读取，更新到 www/index.html
用法: python scripts/sync_version.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).parent.parent
VERSION_PROPS = ROOT / "android" / "version.properties"
INDEX_HTML = ROOT / "www" / "index.html"


def get_version():
    """从 version.properties 读取版本号"""
    props = {}
    with open(VERSION_PROPS, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if "=" in line:
                k, v = line.split("=", 1)
                props[k.strip()] = v.strip()
    return props.get("versionName", "0.0.0"), props.get("versionCode", "1")


def update_index_html(version_name, version_code):
    """更新 index.html 中的版本号，并刷新所有 <script src> 的 ?v= 缓存参数"""
    content = INDEX_HTML.read_text(encoding="utf-8")
    
    # 替换 <meta name="version" content="x.x.x">
    pattern = r'(<meta\s+name="version"\s+content=")[^"]*(")'
    content, count = re.subn(pattern, rf'\g<1>{version_name}\g<2>', content)
    
    # 替换 <meta name="app-version-code" content="xxx">
    code_pattern = r'(<meta\s+name="app-version-code"\s+content=")\d+(")'
    content, code_count = re.subn(code_pattern, rf'\g<1>{version_code}\g<2>', content)
    if code_count == 0:
        print(f"[WARN] index.html 中未找到 app-version-code meta 标签")
    else:
        print(f"[OK] app-version-code meta 标签已更新为 {version_code}")
    
    if count == 0:
        print(f"[WARN] index.html 中未找到 version meta 标签")
        return False
    
    # 刷新所有 <script ... src="xxx.js?v=OLD"> 的缓存版本参数，
    # 否则浏览器会按旧 ?v= URL 命中缓存，导致服务端已更新的 JS 不生效
    def _bump(m):
        return f'{m.group(1)}?v={version_name}{m.group(2)}'
    script_pattern = r'(<script[^>]*\ssrc="[^"]+?)\?v=[^"]*(")'
    content, scount = re.subn(script_pattern, _bump, content)
    print(f"[OK] 刷新 {scount} 个 script 标签的 ?v= 缓存参数 -> {version_name}")
    
    INDEX_HTML.write_text(content, encoding="utf-8")
    print(f"[OK] index.html 版本号已更新为 {version_name}")
    return True


def main():
    version_name, version_code = get_version()
    print(f"[INFO] version.properties: {version_name} (code={version_code})")
    
    # 更新 index.html（传入 version_code 用于更新 app-version-code meta）
    update_index_html(version_name, version_code)
    
    # 同时更新 capacitor.config.json（如果需要）
    cap_config = ROOT / "capacitor.config.json"
    if cap_config.exists():
        import json
        with open(cap_config, "r", encoding="utf-8") as f:
            config = json.load(f)
        if config.get("version") != version_name:
            config["version"] = version_name
            with open(cap_config, "w", encoding="utf-8") as f:
                json.dump(config, f, indent=2, ensure_ascii=False)
            print(f"[OK] capacitor.config.json 版本号已更新为 {version_name}")
    
    print(f"\n[DONE] 版本同步完成: {version_name}")


if __name__ == "__main__":
    main()