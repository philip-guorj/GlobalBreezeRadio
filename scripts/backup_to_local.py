#!/usr/bin/env python3
"""服务器备份「直落本地」——数据流经 SSH 直接写到 Mac 硬盘，服务器不落盘。

背景（2026-12-08）：服务器磁盘占用达 81%，根因是 /home/ubuntu 下三处定时备份目录
累计 15.5 GB。用户决定「备份只保留在本地硬盘」，因此：
  - 服务器 cron `server-backup-all.sh` 已停用（crontab 第 113 行注释）；
  - 备份改由本脚本从服务器流式生成 → 直接落到本地，服务器不产生备份文件。

产出（本地 ~/Documents/Weiyun/ServerBackup/，与既有命名保持一致）：
  db-YYYYMMDD_HHMMSS.sql.gz        pg_dumpall --clean --if-exists | gzip
  config-YYYYMMDD_HHMMSS.tar.gz    /etc/nginx /etc/postgresql /home/ubuntu/.env ...
  crontab-ubuntu-YYYYMMDD_HHMMSS.txt
  www-YYYYMMDD_HHMMSS.tar.gz       全站与代码包（体积大，默认仅周日或 --with-www）

保留策略（按文件名时间戳，只删本脚本命名的文件）：
  db 14 份 / config 14 份 / crontab 14 份 / www 2 份

用法：
  python3 scripts/backup_to_local.py --dry-run          # 只测算体积与命令
  python3 scripts/backup_to_local.py                    # 正式执行（db+config+crontab）
  python3 scripts/backup_to_local.py --with-www         # 追加全站包
  python3 scripts/backup_to_local.py --only config      # 只做一类（config|db|crontab|www）
退出码：0 成功；1 任一步失败；2 本地目录不可写。
"""
import os
import re
import sys
import time
import gzip
import json
from datetime import datetime

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__))))
try:
    from ssh_client import get_ssh_client
except ImportError:
    print("[localbackup] 找不到 scripts/ssh_client.py，退出")
    sys.exit(1)

HOME = os.path.expanduser("~")
# 默认落 ~/Backups/ServerBackup，**不要**用 ~/Documents/Weiyun：
# macOS TCC 保护 Documents，launchd 拉起的 python3 无 Full Disk Access，
# 2026-12-08 03:10 的定时拉取即因 Operation not permitted 失败（日志实证）。
# 需要微云异地副本时，用 BR_LOCAL_BACKUP_ROOT 显式覆盖并在交互会话中运行。
ROOT = os.getenv("BR_LOCAL_BACKUP_ROOT", os.path.join(HOME, "Backups", "ServerBackup"))
LOG = os.path.expanduser("~/Library/Logs/breeze-localbackup.log")
STAGING = os.path.join(ROOT, ".staging")

KEEP = {"db": 14, "config": 14, "crontab": 14, "www": 2}

# 与服务器 server-backup-all.sh 保持一致的取数口径
CMD_DB = "sudo -u postgres pg_dumpall --clean --if-exists 2>/dev/null | gzip -6"
# 注意：路径必须先用 [ -e ] 过滤——缺任一路径 tar 会返回 2（2026-12-08 实测
# /home/ubuntu/radio-pwa/.env 已不存在，原样打包导致 config 任务失败）。
CMD_CONFIG = ("sudo -n tar czf - $(for p in /etc/nginx /etc/postgresql /home/ubuntu/.env; "
              "do [ -e \"$p\" ] && printf '%s ' \"$p\"; done) 2>/dev/null")
CMD_CRONTAB = "crontab -l 2>/dev/null"
CMD_WWW = (
    "tar czf - --exclude=node_modules --exclude=.git --exclude=__pycache__ --exclude='*.pyc' "
    "-C / var/www/breezeradio var/www/radiolist var/www/breeder "
    "home/ubuntu/radio home/ubuntu/server home/ubuntu/dev home/ubuntu/stattools "
    "home/ubuntu/api_server.py home/ubuntu/data home/ubuntu/GeoLite2-City.mmdb "
    "$(find home/ubuntu -maxdepth 1 -name '*.py' ! -name '*.bak*' 2>/dev/null) 2>/dev/null"
)

DRY_RUN = "--dry-run" in sys.argv
WITH_WWW = "--with-www" in sys.argv
ONLY = None
if "--only" in sys.argv:
    ONLY = sys.argv[sys.argv.index("--only") + 1]


def log(msg):
    line = "[%s] %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(("[dry-run] " if DRY_RUN else "") + line, flush=True)
    if not DRY_RUN:
        try:
            os.makedirs(os.path.dirname(LOG), exist_ok=True)
            with open(LOG, "a") as f:
                f.write(line + "\n")
        except OSError:
            pass


def stream(c, cmd, dest, label, min_bytes=1024, timeout_s=7200):
    """执行远端命令，把 stdout 字节流直接写入本地 dest（先 .part，校验后改名）。

    返回 (ok, size, seconds)。不落服务器磁盘：所有中间产物只在管道里。
    """
    part = dest + ".part"
    if DRY_RUN:
        log("  计划执行 %s → %s" % (label, os.path.basename(dest)))
        return True, 0, 0
    ch = c.get_transport().open_session()
    ch.settimeout(120)
    ch.exec_command(cmd)
    t0 = time.time()
    size = 0
    last_report = 0
    try:
        with open(part, "wb") as f:
            while True:
                data = ch.recv(262144)
                if not data:
                    break
                f.write(data)
                size += len(data)
                if time.time() - t0 > 900 and size - last_report > 100 * 1048576:
                    last_report = size
                    log("    …%s 已传 %.0f MB (%.0f KB/s)"
                        % (label, size / 1048576.0, size / 1024.0 / max(time.time() - t0, 1)))
                if time.time() - t0 > timeout_s:
                    raise TimeoutError("超过 %ds 未完成" % timeout_s)
        rc = ch.recv_exit_status()
    except Exception as e:
        try:
            ch.close()
        except Exception:
            pass
        if os.path.exists(part):
            os.remove(part)
        return False, size, time.time() - t0
    finally:
        try:
            ch.close()
        except Exception:
            pass

    secs = time.time() - t0
    if rc != 0:
        log("  ✗ %s 远端退出码 %d（已丢弃 %.1f MB 部分文件）" % (label, rc, size / 1048576.0))
        os.remove(part)
        return False, size, secs
    if size < min_bytes:
        log("  ✗ %s 产物过小 %dB < %dB，丢弃" % (label, size, min_bytes))
        os.remove(part)
        return False, size, secs
    # gzip 完整性校验（截断包必现问题）
    if dest.endswith(".gz"):
        try:
            with gzip.open(part, "rb") as g:
                while g.read(8 * 1048576):
                    pass
        except Exception as e:
            log("  ✗ %s gzip 校验失败：%s，丢弃" % (label, e))
            os.remove(part)
            return False, size, secs
    os.replace(part, dest)
    return True, size, secs


def prune(prefix):
    """只清理本脚本命名规则的文件，保留最新 KEEP[prefix] 份。"""
    keep = KEEP.get(prefix, 7)
    pat = re.compile(r"^%s-(\d{8}_\d{6})\.(?:sql\.gz|tar\.gz|txt)$" % prefix)
    items = []
    for f in os.listdir(ROOT):
        m = pat.match(f)
        if m:
            items.append((m.group(1), f))
    items.sort(reverse=True)
    for ts, f in items[keep:]:
        try:
            os.remove(os.path.join(ROOT, f))
            log("  清理旧副本 %s（保留最新 %d 份）" % (f, keep))
        except OSError as e:
            log("  跳过清理 %s：%s" % (f, e.strerror))


def main():
    try:
        os.makedirs(STAGING, exist_ok=True)
    except OSError as e:
        log("本地备份根不可写：%s" % e)
        sys.exit(2)

    tasks = []
    if ONLY:
        tasks = [ONLY]
    else:
        tasks = ["db", "config", "crontab"]
        if WITH_WWW or datetime.now().weekday() == 6:  # 周日
            tasks.append("www")

    log("开始（任务：%s，目标：%s）" % (",".join(tasks), ROOT))

    c = None
    for attempt in range(4):
        try:
            c = get_ssh_client()
            break
        except Exception as e:
            log("  SSH 连接失败（第 %d 次）：%s" % (attempt + 1, type(e).__name__))
            time.sleep(5)
    if c is None:
        log("SSH 连续失败，中止（未产生任何文件）")
        sys.exit(1)

    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    spec = {
        "db": (CMD_DB, "db-%s.sql.gz" % ts, "全库 pg_dumpall", 1048576),
        "config": (CMD_CONFIG, "config-%s.tar.gz" % ts, "关键配置", 1024),
        "crontab": (CMD_CRONTAB, "crontab-ubuntu-%s.txt" % ts, "crontab", 1),
        "www": (CMD_WWW, "www-%s.tar.gz" % ts, "全站与代码", 1048576),
    }

    failed = []
    results = {}
    for t in tasks:
        cmd, fname, label, minb = spec[t]
        dest = os.path.join(ROOT, fname)
        ok, size, secs = stream(c, cmd, dest, label, min_bytes=minb)
        if ok:
            rate = (size / 1024.0 / secs) if secs > 0 else 0
            log("  ✓ %s  %.1f MB  %.0fs  %.0f KB/s" % (fname, size / 1048576.0, secs, rate))
            results[t] = {"file": fname, "bytes": size, "seconds": round(secs, 1)}
        else:
            failed.append(t)
        if not DRY_RUN:
            prune(t)
    c.close()

    if not DRY_RUN:
        manifest = os.path.join(ROOT, "manifest.json")
        try:
            data = json.load(open(manifest)) if os.path.exists(manifest) else {}
        except Exception:
            data = {}
        data[ts] = {"tasks": results, "failed": failed, "host": "43.159.51.5"}
        with open(manifest, "w") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)

    if failed:
        log("完成但有失败项：%s" % ",".join(failed))
        sys.exit(1)
    log("全部完成")


if __name__ == "__main__":
    main()
