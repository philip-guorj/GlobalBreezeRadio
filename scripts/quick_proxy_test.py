# 快速测试代理诊断脚本

import subprocess
import sys

def main():
    print("=" * 60)
    print("代理诊断测试")
    print("=" * 60)
    
    commands = [
        # 1. 检查代理进程是否运行
        ["ssh", "ubuntu@breezeradio.com.cn", "ps aux | grep node | grep 3000"],
        
        # 2. 检查代理返回的内容类型
        ["ssh", "ubuntu@breezeradio.com.cn", 
         "curl -s -o /dev/null -w 'HTTP_CODE:%{http_code}\\nCONTENT_TYPE:%{content_type}\\nSIZE:%{size_download}\\nTIME:%{time_total}s' --max-time 5 http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3"],
        
        # 3. 检查前端能否访问代理
        ["ssh", "ubuntu@breezeradio.com.cn",
         "curl -s -o /dev/null -w 'HTTP_CODE:%{http_code}\\nCONTENT_TYPE:%{content_type}' http://breezeradio.com.cn:8100/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3"],
        
        # 4. 查看 Node.js 代理日志
        ["ssh", "ubuntu@breezeradio.com.cn",
         "journalctl -u breezeradio-proxy --since '5 min ago' --no-pager | tail -20"],
    ]
    
    for i, cmd in enumerate(commands, 1):
        print(f"\n--- 测试 {i}: {' '.join(cmd[2:]) if len(cmd) > 2 else cmd[1]} ---")
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
            if result.stdout:
                print(result.stdout)
            if result.stderr:
                print("STDERR:", result.stderr[:200])
        except subprocess.TimeoutExpired:
            print("超时")
        except Exception as e:
            print(f"错误: {e}")

if __name__ == "__main__":
    main()
