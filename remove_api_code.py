#!/usr/bin/env python3
"""
remove_api_code.py - 从 index.html 删除已提取到 api-manager.js 的代码
"""
import re

def read_file(path):
    with open(path, 'r', encoding='utf-8') as f:
        return f.read()

def write_file(path, content):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)

def remove_var_declaration(content, var_name):
    """删除变量声明（含多行数组）"""
    # 匹配 const API_SERVERS = [...] （多行）
    pattern1 = rf'(?:const|let|var)\s+{re.escape(var_name)}\s*=\s*\[[\s\S]*?\]'
    content = re.sub(pattern1, '\n', content, flags=re.DOTALL)
    
    # 匹配单行声明 let currentApiServer = 0;
    pattern2 = rf'(?:const|let|var)\s+{re.escape(var_name)}\s*=[^;]+;'
    content = re.sub(pattern2, '\n', content)
    
    return content

def remove_function(content, func_name):
    """删除函数定义（含嵌套花括号）"""
    # 找到函数开始位置
    pattern = rf'function\s+{re.escape(func_name)}\s*\('
    match = re.search(pattern, content)
    if not match:
        print(f"  未找到 {func_name}")
        return content
    
    start = match.start()
    
    # 找到函数体开始 {
    brace_start = content.find('{', match.end())
    if brace_start == -1:
        print(f"  未找到 {func_name} 的函数体")
        return content
    
    # 匹配花括号
    brace_count = 1
    in_string = False
    string_char = None
    end = brace_start + 1
    
    for i in range(brace_start + 1, len(content)):
        c = content[i]
        
        if in_string:
            if c == string_char and content[i-1] != '\\':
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
    
    # 删除这个函数
    content = content[:start] + '\n' + content[end:]
    print(f"  ✓ 已删除 {func_name}()")
    return content

def main():
    www_dir = 'D:/Working/Claw/radio-pwa/www'
    html_path = f'{www_dir}/index.html'
    
    print("=== 删除已提取的代码 ===\n")
    
    content = read_file(html_path)
    original_len = len(content)
    
    # 删除变量声明
    print("删除变量声明:")
    content = remove_var_declaration(content, 'API_SERVERS')
    content = remove_var_declaration(content, 'currentApiServer')
    
    # 删除函数
    print("\n删除函数:")
    for func_name in ['getApiUrl', 'switchToNextServer', 'apiFetch', 'fetchWithTimeout']:
        content = remove_function(content, func_name)
    
    new_len = len(content)
    
    print(f"\n=== 完成 ===")
    print(f"原始大小: {original_len} 字符")
    print(f"新大小: {new_len} 字符")
    print(f"减少了: {original_len - new_len} 字符")
    
    # 写回文件
    write_file(html_path, content)
    print(f"\n已更新 index.html")

if __name__ == '__main__':
    main()
