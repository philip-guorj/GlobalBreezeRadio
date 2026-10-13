"""测试 sexsoundradio 代理流 - 在服务器上执行"""
import subprocess, sys, time

def run(cmd, timeout=8):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return r.stdout.strip(), r.stderr.strip(), r.returncode
    except subprocess.TimeoutExpired:
        return "(timeout)", "", -1

print("=== 1. 测试代理直接访问 ===")
out, err, rc = run("curl -s --max-time 8 -o /tmp/test_proxy.mp3 'http://127.0.0.1:3000/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3' -w '%{http_code} %{content_type} %{size_download}'")
print(f"HTTP: {out}")
print(f"Error: {err}")

print("\n=== 2. 检查下载文件 ===")
out, err, rc = run("file /tmp/test_proxy.mp3 && ls -la /tmp/test_proxy.mp3 && head -c 500 /tmp/test_proxy.mp3 | xxd | head -10")
print(out)
print(err)

print("\n=== 3. 测试通过 nginx 代理访问 ===")
out, err, rc = run("curl -s --max-time 8 -o /tmp/test_nginx.mp3 'https://breezeradio.com.cn/proxy/audio?url=https://sexsoundradio.com:8000/radio.mp3' -w '%{http_code} %{content_type} %{size_download}'")
print(f"HTTP: {out}")
print(f"Error: {err}")

print("\n=== 4. 检查 nginx 代理文件 ===")
out, err, rc = run("file /tmp/test_nginx.mp3 && ls -la /tmp/test_nginx.mp3 && head -c 500 /tmp/test_nginx.mp3 | xxd | head -10")
print(out)
print(err)

print("\n=== 5. 检查 Node.js 代理日志 ===")
out, err, rc = run("journalctl -u breezeradio-dev --no-pager -n 20 2>/dev/null || pm2 logs breezeradio --nostream --lines 20 2>/dev/null || echo 'no logs found'")
print(out)
print(err)

print("\n=== 6. 检查代理进程状态 ===")
out, err, rc = run("ps aux | grep -E 'node.*3000|dev-server' | grep -v grep")
print(out)
print(err)