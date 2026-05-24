#!/usr/bin/env python3
"""
remove_audio_code.py - 从 index.html 删除已提取到 audio-manager.js 的代码
用法: python remove_audio_code.py
"""

import re
import sys

WWW_DIR = 'D:/Working/Claw/radio-pwa/www'
HTML_PATH = f'{WWW_DIR}/index.html'


def read_file(path):
    with open(path, 'r', encoding='utf-8') as f:
        return f.read()


def write_file(path, content):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)


def remove_variable(content, var_name):
    """删除变量声明（顶层）"""
    # 匹配 let/const/var 声明
    patterns = [
        rf'\s*let\s+{var_name}\s*=\s*[^;]+;\s*\n',
        rf'\s*const\s+{var_name}\s*=\s*[^;]+;\s*\n',
        rf'\s*var\s+{var_name}\s*=\s*[^;]+;\s*\n',
        # 多行数组
        rf'\s*const\s+{var_name}\s*=\s*\[[\s\S]*?\];\s*\n',
    ]
    original = content
    for p in patterns:
        content = re.sub(p, '\n', content, flags=re.DOTALL)
    return content


def remove_function(content, func_name):
    """删除指定函数的完整定义"""
    # 找到函数定义开始
    pattern = rf'function\s+{re.escape(func_name)}\s*\('
    idx = content.find(pattern)
    if idx == -1:
        print(f'  [warn] 未找到函数: {func_name}')
        return content

    # 找到函数体开始的后花括号
    brace_start = content.find('{', idx + len(pattern))
    if brace_start == -1:
        print(f'  [warn] 未找到函数体: {func_name}')
        return content

    # 匹配花括号（考虑字符串）
    brace_count = 1
    in_string = False
    string_char = None
    end = brace_start + 1

    for i in range(brace_start + 1, len(content)):
        c = content[i]

        if in_string:
            if c == string_char and content[i - 1] != '\\':
                in_string = False
            i += 1
            continue

        if c in ('"', "'"):
            in_string = True
            string_char = c
            i += 1
            continue

        if c == '{':
            brace_count += 1
        elif c == '}':
            brace_count -= 1
            if brace_count == 0:
                end = i + 1
                break

        i += 1

    # 找到函数开始的行首
    line_start = content.rfind('\n', 0, idx) + 1

    # 删除这个函数
    new_content = content[:line_start] + '\n' + content[end:]

    print(f'  [ok] 已删除函数: {func_name}()')
    return new_content


def main():
    print('=== 从 index.html 删除 audio-manager 相关代码 ===\n')

    content = read_file(HTML_PATH)
    original_len = len(content)

    # 1. 删除变量声明
    print('[1/3] 删除变量声明...')
    vars_to_remove = [
        'audioContext',
        'gainNode',
        'compressor',
        'analyserNode',
        'dataArray',
        'bufferLength',
        'visualizationRunning',
        'timeDataArray',
        'smoothedGain',
        'isStabilized',
        'stabilizeInterval',
        'savedVolume',
        'testedStationUrls',
    ]
    for v in vars_to_remove:
        new_content = remove_variable(content, v)
        if new_content != content:
            print(f'  [ok] 已删除变量: {v}')
            content = new_content
        else:
            print(f'  [warn] 未找到变量: {v}')

    # 2. 删除常量
    print('\n[2/3] 删除常量...')
    constants = [
        'TARGET_RMS',
        'SMOOTH_FACTOR',
        'GAIN_MIN',
        'GAIN_MAX',
        'MEASURE_INTERVAL',
        'SILENCE_THRESHOLD',
    ]
    for c in constants:
        new_content = remove_variable(content, c)
        if new_content != content:
            print(f'  [ok] 已删除常量: {c}')
            content = new_content
        else:
            print(f'  [warn] 未找到常量: {c}')

    # 3. 删除函数
    print('\n[3/3] 删除函数...')
    funcs_to_remove = [
        'initAudioContext',
        'startVisualization',
        'stopVisualization',
        'updateGlow',
        'calculateRMS',
        'updateStabilization',
        'startStabilization',
        'stopStabilization',
    ]
    for f in funcs_to_remove:
        content = remove_function(content, f)

    # 保存
    write_file(HTML_PATH, content)

    new_len = len(content)
    print(f'\n=== 完成 ===')
    print(f'原始大小: {original_len} 字符')
    print(f'新大小: {new_len} 字符')
    print(f'减少了: {original_len - new_len} 字符')


if __name__ == '__main__':
    main()
