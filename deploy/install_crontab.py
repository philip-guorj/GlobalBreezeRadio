#!/usr/bin/env python3
"""
上传 crontab.txt 到服务器并安装定时任务

用法:
    python deploy/install_crontab.py

操作:
    1. 在服务器创建 /var/www/breezeradio/deploy/ 目录
    2. 上传 crontab.txt（处理 CRLF→LF 转换）
    3. 安装到 ubuntu 用户的 crontab
    4. 创建日志文件
    5. 验证安装结果
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run_print

LOCAL_CRONTAB = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "crontab.txt"
)
REMOTE_CRONTAB_DIR = "/var/www/breezeradio/deploy"
REMOTE_TMP = "/tmp/br-crontab.txt"
LOG_FILES = [
    "/var/log/br-top100.log",
    "/var/log/br-connectivity.log",
    "/var/log/br-fetch.log",
    "/var/log/br-backup.log",
    "/var/log/br-db-backup.log",
    "/var/log/br-loudness.log",
    "/var/log/br-audio-analysis.log",
    "/var/log/br-user-prefs.log",
]


def main():
    if not os.path.exists(LOCAL_CRONTAB):
        print(f"❌ 找不到本地 crontab.txt: {LOCAL_CRONTAB}")
        sys.exit(1)

    client = get_ssh_client()

    # 1. 创建远程目录
    print(f"\n📁 创建远程目录 {REMOTE_CRONTAB_DIR} ...")
    run_print(client, f"mkdir -p {REMOTE_CRONTAB_DIR}", "创建目录")

    # 2. 读取本地文件，确保 LF-only（Windows CRLF 会导致 crontab 报错 bad minute）
    with open(LOCAL_CRONTAB, "r", encoding="utf-8") as f:
        content = f.read()
    content = content.replace("\r\n", "\n").replace("\r", "\n")

    # 3. 通过 heredoc 写入服务器（确保 LF line endings）
    print(f"\n📤 上传 crontab.txt ...")
    escaped = content.replace("'", "'\\''")
    stdin, stdout, stderr = client.exec_command(
        f"cat > {REMOTE_TMP} << 'CRONEOF'\n{content}\nCRONEOF"
    )
    out = (stdout.read() + stderr.read()).decode("utf-8", errors="replace")
    if out.strip():
        print("  ", out.strip())

    # 4. 同时复制到 deploy 目录
    stdin, stdout, stderr = client.exec_command(f"cp {REMOTE_TMP} {REMOTE_CRONTAB_DIR}/crontab.txt")
    (stdout.read() + stderr.read()).decode()

    print(f"   → {REMOTE_CRONTAB_DIR}/crontab.txt")
    print("✅ 上传完成")

    # 5. 安装到 crontab
    print(f"\n📋 安装 crontab ...")
    stdin, stdout, stderr = client.exec_command(f"crontab {REMOTE_TMP} 2>&1")
    result = (stdout.read() + stderr.read()).decode()
    if result:
        print(f"  ⚠️  {result.strip()}")
    else:
        print("  ✅ 安装成功")

    # 6. 创建日志文件
    print(f"\n📝 创建日志文件 ...")
    for log_file in LOG_FILES:
        run_print(client, f"sudo touch {log_file} && sudo chmod 666 {log_file}", f"创建 {log_file}")

    # 7. 验证
    print(f"\n✅ 验证安装结果")
    run_print(client, "crontab -l", "当前 crontab 列表")

    client.close()
    print("\n" + "=" * 50)
    print("  ✅ Crontab 安装完成！")
    print("=" * 50)


if __name__ == "__main__":
    main()
