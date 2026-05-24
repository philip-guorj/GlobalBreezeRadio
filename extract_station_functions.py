#!/usr/bin/env python3
"""
extract_station_functions.py - 从 index.html 提取电台管理相关函数
输出到 station-manager.js
"""
import re
import sys

WWW_DIR = 'D:/Working/Claw/radio-pwa/www'
HTML_PATH = f'{WWW_DIR}/index.html'
OUTPUT_PATH = f'{WWW_DIR}/station-manager.js'

# 需要提取的函数列表
STATION_FUNCTIONS = [
    'loadStations',
    'getBackupStations',
    'loadStationsFromAPI',
    'updateStationHighlight',
    'isValidFavicon',
    'displayStations',
    'playStation',
    'togglePlay',
    'reportPlayback',
    'markStationConnected',
    'markStationInvalidIcon',
    'scrollToTop',
    'countryToFlag',
    'heatLevel',
    'formatClicks',
    'delayClass',
    'searchStations',
    'loadInvalidStations',
    'saveInvalidStations',
]

def read_file(path):
    with open(path, 'r', encoding='utf-8') as f:
        return f.read()

def write_file(path, content):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)

def extract_function(code, func_name):
    """提取指定函数的完整定义（包括函数体）"""
    # 匹配函数定义开始
    pattern = rf'function\s+{re.escape(func_name)}\s*\([^)]*\)\s*\{{'
    match = re.search(pattern, code)
    if not match:
        return None, -1
    
    start = match.start()
    brace_count = 0
    in_string = False
    string_char = None
    end = start + len(match.group())
    
    for i in range(start + len(match.group()), len(code)):
        c = code[i]
        
        if in_string:
            if c == string_char and code[i-1] != '\\':
                in_string = False
            continue
        
        if c in ('"', "'"):
            in_string = True
            string_char = c
            continue
        
        if c == '{':
            brace_count += 1
        elif c == '}':
            brace_count -= 1
            if brace_count == 0:
                end = i + 1
                break
    
    return code[start:end], start

def extract_variable(code, var_name):
    """提取变量声明（顶层）"""
    patterns = [
        rf'(?:let|const|var)\s+{re.escape(var_name)}\s*=[^;]+;',
        rf'{re.escape(var_name)}\s*=[^;]+;'
    ]
    for p in patterns:
        match = re.search(p, code)
        if match:
            return match.group(0)
    return None

def main():
    print("=== 提取 station-manager.js ===\n")
    
    # 读取 HTML
    html = read_file(HTML_PATH)
    
    # 获取内联脚本块2
    style_end = html.find('</style>')
    if style_end == -1:
        print("❌ 无法找到 </style>")
        sys.exit(1)
    
    # 找到后面的 <script> 开始
    script_start = html.find('<script>', style_end)
    if script_start == -1:
        print("❌ 无法找到内联脚本块")
        sys.exit(1)
    
    # 找到对应的 </script>
    script_end = html.find('</script>', script_start)
    if script_end == -1:
        print("❌ 无法找到内联脚本块结束")
        sys.exit(1)
    
    script_block = html[script_start + len('<script>'):script_end]
    print(f"✓ 找到内联脚本块: {len(script_block)} 字符\n")
    
    # 提取变量声明
    print("=== 提取变量声明 ===\n")
    var_decls = []
    var_names = [
        'stations', 'currentStationIndex', 'currentStationName',
        'playbackStartTime', '_currentPlayingStation',
        'currentExoPlayerUrl', 'hasShownError', 'totalStations',
        'isUsingExoPlayer', 'showInvalid', 'invalidStations'
    ]
    
    for var_name in var_names:
        decl = extract_variable(script_block, var_name)
        if decl:
            var_decls.append(decl)
            print(f"  ✓ {var_name}")
        else:
            print(f"  ✗ {var_name} - 未找到")
    
    # 提取函数
    print(f"\n=== 提取函数 ===\n")
    func_codes = []
    for func_name in STATION_FUNCTIONS:
        code, pos = extract_function(script_block, func_name)
        if code:
            func_codes.append((func_name, code))
            lines = code.split('\n')
            print(f"  ✓ {func_name}() - {len(lines)} 行")
        else:
            print(f"  ✗ {func_name}() - 未找到")
    
    # 生成模块文件
    print(f"\n=== 生成 station-manager.js ===\n")
    
    content = f"""/**
 * station-manager.js - 电台管理：加载、显示、播放
 * 自动生成于 extract_station_functions.py
 */
(function() {{
    'use strict';

    // ============ 模块变量 ============
    {chr(10).join(var_decls) if var_decls else '// 无模块私有变量'}

    // ============ 模块函数 ============
    {chr(10) + chr(10).join(code for _, code in func_codes)}

    // ============ 暴露到全局 ============
    // TODO: 根据实际需要暴露函数到 window
    console.log('[station-manager.js] 已加载');
}})();
"""
    
    # 保存文件
    write_file(OUTPUT_PATH, content)
    print(f"✓ 已生成: {OUTPUT_PATH}")
    print(f"\n⚠️  下一步:")
    print(f"  1. 手动检查 station-manager.js 的内容")
    print(f"  2. 补全 '暴露到全局' 部分（window.xxx = xxx）")
    print(f"  3. 更新 index.html 引用这个模块")
    print(f"  4. 从内联脚本中删除已提取的代码")
    print(f"  5. 用 Playwright 测试")

if __name__ == '__main__':
    main()
