#!/usr/bin/env python3
"""
修复服务器问题：
  1. /etc/letsencrypt/ 证书权限
  2. crontab 备份脚本路径错误（替换为服务端自备份命令）

用法:
    python scripts/repair_server.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run, run_print


def fix_letsencrypt_permissions(client):
    """修复 Let's Encrypt 证书目录权限"""
    print("\n" + "=" * 55)
    print("  1/2 修复 Let's Encrypt 证书权限")
    print("=" * 55)

    # 检查当前权限状态
    run_print(client, "ls -ld /etc/letsencrypt/live /etc/letsencrypt/archive 2>&1",
              "当前权限状态")

    # 修复目录权限
    out, err = run(client, "sudo chmod -R 755 /etc/letsencrypt/live /etc/letsencrypt/archive 2>&1")
    print(f"  chmod: {out} {err}")

    # 确认修复结果
    out, err = run(client, "stat -c '%A %a %n' /etc/letsencrypt/live/www.breezeradio.com.cn/privkey.pem /etc/letsencrypt/live/www.breezeradio.com.cn/fullchain.pem 2>&1")
    print(f"\n  修复后证书权限:")
    for line in out.split("\n"):
        if line.strip():
            print(f"    {line}")

    # 验证 nginx 配置
    out, err = run(client, "sudo nginx -t 2>&1")
    if "successful" in out or "successful" in err:
        print(f"\n  ✅ nginx 配置验证通过")
        run_print(client, "sudo systemctl reload nginx", "重新加载 nginx")
    else:
        print(f"\n  ⚠️  nginx -t 输出: {(out + ' ' + err).strip()}")


def fix_crontab_backup(client):
    """修复 crontab 中的备份路径"""
    print("\n" + "=" * 55)
    print("  2/2 修复 crontab 备份脚本路径")
    print("=" * 55)

    # 获取当前 crontab
    out, err = run(client, "crontab -l")
    if err and "no crontab" in err.lower():
        print("  ⚠️  当前无 crontab，跳过")
        return

    print("\n  当前 crontab:")

    lines = out.split("\n")
    # 查找备份行
    broken_line = None
    fixed_lines = []
    for line in lines:
        # 匹配旧的备份行（包含 backup_to_server.py 的行）
        if "backup_to_server.py" in line:
            broken_line = line.strip()
            # 替换为服务端自备份命令
            fixed_line = (
                "0 2 * * * /bin/bash -c '"
                "mkdir -p /home/ubuntu/radio-pwa-backups && "
                "tar czf /home/ubuntu/radio-pwa-backups/radio-pwa-$(date +\\%Y\\%m\\%d_\\%H\\%M\\%S).tar.gz "
                "--exclude=node_modules --exclude=.git --exclude=__pycache__ "
                "--exclude=\\\"*.pyc\\\" --exclude=.codebuddy "
                "-C /home/ubuntu radio 2>/dev/null && "
                "tar czf /home/ubuntu/radio-pwa-backups/www-breezeradio-$(date +\\%Y\\%m\\%d_\\%H\\%M\\%S).tar.gz "
                "-C /var/www breezeradio 2>/dev/null && "
                "find /home/ubuntu/radio-pwa-backups -name \\\"*.tar.gz\\\" -mtime +14 -delete"
                "' >> /var/log/br-backup.log 2>&1"
            )
            fixed_lines.append(fixed_line)
            print(f"  ❌ 旧: {broken_line}")
            print(f"  ✅ 新: 服务端自备份（打包 radio/ + www/，保留14天）")
        else:
            if line.strip():
                fixed_lines.append(line)

    if not broken_line:
        print("  未找到 backup_to_server.py 行，可能已被修复")
        return

    # 写入新 crontab
    new_crontab = "\n".join(fixed_lines) + "\n"
    escaped = new_crontab.replace("'", "'\\''")
    stdin, stdout, stderr = client.exec_command(f"cat > /tmp/br-crontab-new.txt << 'CRONEOF'\n{new_crontab}\nCRONEOF")
    (stdout.read() + stderr.read()).decode()

    stdin, stdout, stderr = client.exec_command("crontab /tmp/br-crontab-new.txt 2>&1")
    result = (stdout.read() + stderr.read()).decode().strip()
    if result:
        print(f"\n  ⚠️  安装结果: {result}")
    else:
        print(f"\n  ✅ crontab 安装成功")

    # 验证
    run_print(client, "crontab -l", "验证新 crontab")

    # 也更新本地 crontab.txt
    local_crontab = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        "deploy", "crontab.txt"
    )
    with open(local_crontab, "r", encoding="utf-8") as f:
        local_content = f.read()

    old_backup_line = (
        "0 2 * * * /usr/bin/python3 /var/www/breezeradio/scripts/backup_to_server.py"
        " >> /var/log/br-backup.log 2>&1"
    )
    new_backup_line = (
        "0 2 * * * /bin/bash -c '"
        "mkdir -p /home/ubuntu/radio-pwa-backups && "
        "tar czf /home/ubuntu/radio-pwa-backups/radio-pwa-$(date +\\%Y\\%m\\%d_\\%H\\%M\\%S).tar.gz "
        "--exclude=node_modules --exclude=.git --exclude=__pycache__ "
        "--exclude=\"*.pyc\" --exclude=.codebuddy "
        "-C /home/ubuntu radio 2>/dev/null && "
        "tar czf /home/ubuntu/radio-pwa-backups/www-breezeradio-$(date +\\%Y\\%m\\%d_\\%H\\%M\\%S).tar.gz "
        "-C /var/www breezeradio 2>/dev/null && "
        "find /home/ubuntu/radio-pwa-backups -name \"*.tar.gz\" -mtime +14 -delete"
        "' >> /var/log/br-backup.log 2>&1"
    )

    if old_backup_line in local_content:
        local_content = local_content.replace(old_backup_line, new_backup_line)
        with open(local_crontab, "w", encoding="utf-8") as f:
            f.write(local_content)
        print(f"\n  ✅ 本地 deploy/crontab.txt 已同步更新")
    else:
        print(f"\n  ⚠️  本地 crontab.txt 未找到完全匹配的行，请手动检查")


def main():
    client = get_ssh_client()

    fix_letsencrypt_permissions(client)
    fix_crontab_backup(client)

    client.close()
    print("\n" + "=" * 55)
    print("  ✅ 修复完成！")
    print("=" * 55)


if __name__ == "__main__":
    main()
