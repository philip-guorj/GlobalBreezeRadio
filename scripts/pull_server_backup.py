#!/usr/bin/env python3
"""每日服务器备份拉取（异地备份落地到本机外接硬盘）。

拉取内容（服务器 /home/ubuntu/radio-pwa-backups/ 下各取最新一份）：
  - db-*.sql.gz        PG 全库 dump（crontab 30 2 * * * 生成）
  - www-breezeradio-*.tar.gz  网站前端（crontab 0 2 * * * 生成）
  - radio-pwa-*.tar.gz 服务器代码目录

目的地：/Volumes/AI-DEV-BACK/breeze-backup/<YYYYMMDD>/（外接硬盘）
轮换：目的地日期目录超过 14 天自动删除。

由 launchd（com.breezeradio.pull-backup）每日 03:00 调度；
「异地的唯一真源」，服务器侧同名每日档只保留 2 天兜底。
退出码：0 正常；1 SSH/下载失败；2 外接盘未挂载。
"""
import glob
import os
import shutil
import sys
import time
from datetime import datetime, timedelta

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__))))
try:
    from ssh_client import get_ssh_client, run  # noqa: E402
except ImportError:
    print("[backup] 找不到 scripts/ssh_client.py，且服务器未配置，退出")
    sys.exit(1)

DEST_ROOT = "/Volumes/AI-DEV-BACK/breeze-backup"
REMOTE_DIR = "/home/ubuntu/radio-pwa-backups"
PATTERNS = ("db-*.sql.gz", "www-breezeradio-*.tar.gz", "radio-pwa-*.tar.gz")
KEEP_DAYS = 14

LOG = os.path.expanduser("~/Library/Logs/breeze-backup.log")


def log(msg):
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(line)
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a") as f:
            f.write(line + "\n")
    except OSError:
        pass


def latest_by_pattern(c, pattern):
    """服务器上该模式最新的一个文件路径（mtime 最大）"""
    out, err = run(c, f"ls -1t {REMOTE_DIR}/{pattern} 2>/dev/null | head -1")
    path = (out or "").strip()
    return path or None


def main():
    # 1. 外接盘必须挂载
    if not os.path.ismount("/Volumes/AI-DEV-BACK") and not os.path.isdir(DEST_ROOT):
        log("外接硬盘未挂载（/Volumes/AI-DEV-BACK 不存在），跳过本次备份")
        sys.exit(2)
    os.makedirs(DEST_ROOT, exist_ok=True)
    day_dir = os.path.join(DEST_ROOT, datetime.now().strftime("%Y%m%d"))
    os.makedirs(day_dir, exist_ok=True)

    # 2. 连接并列出三个最新档
    try:
        c = get_ssh_client()
        sftp = c.open_sftp()
        picked = {}
        for pat in PATTERNS:
            path = latest_by_pattern(c, pat)
            if path:
                picked[pat] = path
        if not picked:
            log(f"服务器 {REMOTE_DIR} 没有任何备份档，退出")
            sys.exit(1)

        # 3. 下载 + 大小校验
        ok, failed = [], []
        for pat, rpath in picked.items():
            fname = os.path.basename(rpath)
            lpath = os.path.join(day_dir, fname)
            st = sftp.stat(rpath)
            log(f"下载 {fname} ({st.st_size/1e6:.1f} MB) ...")
            sftp.get(rpath, lpath + ".part")
            local_size = os.path.getsize(lpath + ".part")
            if local_size != st.st_size:
                log(f"  ❌ 大小不一致 remote={st.st_size} local={local_size}")
                os.remove(lpath + ".part")
                failed.append(fname)
                continue
            os.rename(lpath + ".part", lpath)
            ok.append(fname)
            log(f"  ✅ {fname}")
        sftp.close()
        c.close()
    except Exception as e:
        log(f"SSH/下载失败: {e}")
        sys.exit(1)

    if failed:
        log(f"本次有 {len(failed)} 件下载失败: {', '.join(failed)}")

    # 4. 外接盘轮换：删除超过 14 天的日期目录
    cutoff = datetime.now() - timedelta(days=KEEP_DAYS)
    removed = 0
    for d in glob.glob(os.path.join(DEST_ROOT, "[0-9]" * 8)):
        try:
            if datetime.strptime(os.path.basename(d), "%Y%m%d") < cutoff:
                shutil.rmtree(d)
                removed += 1
        except ValueError:
            continue
    if removed:
        log(f"外接盘清理 {removed} 个过期目录（>{KEEP_DAYS} 天）")

    log(f"完成 {datetime.now():%Y-%m-%d}: {len(ok)} 件 → {day_dir}")
    return 0 if ok and not failed else (0 if ok else 1)


if __name__ == "__main__":
    sys.exit(main())
