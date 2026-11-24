#!/usr/bin/env python3
"""每日服务器备份拉取：服务器 -> 本地内置盘（主） -> 微云同步目录（副本）。

拉取内容（服务器 /home/ubuntu/radio-pwa-backups/ 下各取最新一份）：
  - db-*.sql.gz                 PG 全库 dump
  - www-breezeradio-*.tar.gz   网站前端
  - radio-pwa-*.tar.gz         服务器代码目录

拓扑：
  1) 先下载到 staging 并校验大小，通过后才原子落地到本地日期目录；
  2) 本地内置盘是主落地，微云只是副本——副本失败不影响主落地成功；
  3) 同名同大小的文件若已存在于任一日期目录，跳过重复复制（省微云空间）；
  4) 本地与微云各自独立轮换；数据库 dump 超过阈值未更新会告警。

调度：~/Library/LaunchAgents/com.breezeradio.pull-backup.plist（每日 03:00）
环境变量：
  BR_LOCAL_BACKUP_ROOT   本地主落地根，默认 ~/breeze-backup
  BR_WEIYUN_BACKUP_ROOT  微云副本根，默认 ~/Documents/Weiyun/breeze-backup
  BR_LOCAL_KEEP_DAYS     本地保留天数，默认 14
  BR_WEIYUN_KEEP_DAYS    微云保留天数，默认 3（微云空间有限）
  BR_DB_STALE_WARN_DAYS  数据库 dump 陈旧告警阈值，默认 2

用法：
  python3 scripts/pull_server_backup.py --dry-run   # 只列计划，不下载不复制
  python3 scripts/pull_server_backup.py             # 正式执行
退出码：0 正常；1 SSH/主落地失败；2 本地根目录不可写。
"""
import glob
import os
import shutil
import sys
from datetime import datetime, timedelta

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__))))
try:
    from ssh_client import get_ssh_client, run  # noqa: E402
except ImportError:
    print("[backup] 找不到 scripts/ssh_client.py，退出")
    sys.exit(1)

HOME = os.path.expanduser("~")
LOCAL_ROOT = os.getenv("BR_LOCAL_BACKUP_ROOT", os.path.join(HOME, "breeze-backup"))
WEIYUN_ROOT = os.getenv("BR_WEIYUN_BACKUP_ROOT", os.path.join(HOME, "Documents/Weiyun/breeze-backup"))
REMOTE_DIR = os.getenv("BR_REMOTE_BACKUP_DIR", "/home/ubuntu/radio-pwa-backups")
PATTERNS = ("db-*.sql.gz", "www-breezeradio-*.tar.gz", "radio-pwa-*.tar.gz")
LOCAL_KEEP_DAYS = int(os.getenv("BR_LOCAL_KEEP_DAYS", "14"))
WEIYUN_KEEP_DAYS = int(os.getenv("BR_WEIYUN_KEEP_DAYS", "3"))
DB_STALE_WARN_DAYS = int(os.getenv("BR_DB_STALE_WARN_DAYS", "2"))
DRY_RUN = "--dry-run" in sys.argv

LOG = os.path.join(HOME, "Library/Logs/breeze-backup.log")


def log(msg):
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(("[dry-run] " if DRY_RUN else "") + line)
    if DRY_RUN:
        return
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a") as f:
            f.write(line + "\n")
    except OSError:
        pass


def latest_by_pattern(c, pattern):
    """服务器该模式最新一份的 (路径, mtime_epoch)。"""
    out, _ = run(c, f"ls -1t {REMOTE_DIR}/{pattern} 2>/dev/null | head -1")
    path = (out or "").strip()
    if not path:
        return None, None
    out2, _ = run(c, f"stat -c %Y '{path}' 2>/dev/null")
    try:
        return path, int((out2 or "").strip())
    except ValueError:
        return path, None


def already_have(root, fname, size):
    """任一日期目录已有同名同大小文件则视为已有（避免每天重复占空间）。"""
    for d in glob.glob(os.path.join(root, "[0-9]" * 8)):
        p = os.path.join(d, fname)
        if os.path.exists(p) and os.path.getsize(p) == size:
            return d
    return None


def date_dir(root):
    if DRY_RUN:
        return os.path.join(root, datetime.now().strftime("%Y%m%d"))
    d = os.path.join(root, datetime.now().strftime("%Y%m%d"))
    os.makedirs(d, exist_ok=True)
    return d


def promote(part, final, expected):
    """大小校验通过后原子落地。"""
    got = os.path.getsize(part)
    if got != expected:
        log(f"  ❌ 大小不一致 remote={expected} local={got}")
        os.remove(part)
        return False
    os.replace(part, final)
    return True


def rotate(root, keep_days, label):
    cutoff = datetime.now() - timedelta(days=keep_days)
    removed = 0
    for d in glob.glob(os.path.join(root, "[0-9]" * 8)):
        try:
            if datetime.strptime(os.path.basename(d), "%Y%m%d") < cutoff:
                if not DRY_RUN:
                    shutil.rmtree(d)
                removed += 1
        except ValueError:
            continue
    if removed:
        log(f"{label}清理 {removed} 个过期目录（>{keep_days} 天）")


def main():
    if not os.path.isdir(LOCAL_ROOT) and not DRY_RUN:
        try:
            os.makedirs(LOCAL_ROOT, exist_ok=True)
        except OSError as e:
            log(f"本地备份根目录不可写: {LOCAL_ROOT} ({e})")
            sys.exit(2)

    local_day = date_dir(LOCAL_ROOT)
    staging = os.path.join(LOCAL_ROOT, ".staging")
    if not DRY_RUN:
        os.makedirs(staging, exist_ok=True)

    try:
        c = get_ssh_client()
        sftp = c.open_sftp()
        picked, mtimes = {}, {}
        for pat in PATTERNS:
            path, mtime = latest_by_pattern(c, pat)
            if path:
                picked[pat] = path
                mtimes[pat] = mtime
        if not picked:
            log(f"服务器 {REMOTE_DIR} 没有任何备份档，退出")
            sftp.close()
            c.close()
            sys.exit(1)
    except SystemExit:
        raise
    except Exception as e:
        log(f"SSH 连接/列目录失败: {e}")
        sys.exit(1)

    # 下载 -> staging 校验 -> 本地落地
    ok, failed = [], []
    for pat, rpath in picked.items():
        fname = os.path.basename(rpath)
        st = sftp.stat(rpath)
        old = already_have(LOCAL_ROOT, fname, st.st_size)
        if old:
            log(f"本地已有 {fname}（{old}），跳过下载")
            ok.append(fname)
            continue
        part = os.path.join(staging, fname + ".part")
        try:
            if DRY_RUN:
                log(f"计划下载 {fname} ({st.st_size/1e6:.1f} MB) -> {local_day}")
                ok.append(fname)
                continue
            log(f"下载 {fname} ({st.st_size/1e6:.1f} MB) ...")
            sftp.get(rpath, part)
            if promote(part, os.path.join(local_day, fname), st.st_size):
                ok.append(fname)
                log(f"  ✅ 本地落地 {fname}")
        except Exception as e:
            log(f"  ❌ 下载 {fname} 失败: {e}")
            if os.path.exists(part):
                os.remove(part)
            failed.append(fname)
    sftp.close()
    c.close()

    if not DRY_RUN and not ok:
        log("主落地没有任何成功文件，本次备份失败")
        sys.exit(1)

    # 数据库 dump 陈旧告警（任务丢失时尽早发现）
    db_pat = PATTERNS[0]
    if db_pat in mtimes and mtimes[db_pat]:
        age = (datetime.now().timestamp() - mtimes[db_pat]) / 86400
        if age > DB_STALE_WARN_DAYS:
            log(f"⚠️ 数据库 dump 已 {age:.1f} 天未更新（{os.path.basename(picked[db_pat])}），"
                f"请检查服务器 pg_dump 任务")
    else:
        log("⚠️ 服务器没有 db-*.sql.gz，数据库备份任务可能已丢失")

    # 复制到微云（副本失败只告警）
    weiyun_ok = weiyun_fail = 0
    weiyun_day = None
    if os.path.isdir(os.path.dirname(WEIYUN_ROOT)):
        weiyun_day = date_dir(WEIYUN_ROOT)
        for fname in ok:
            src = os.path.join(local_day, fname)
            size = os.path.getsize(src) if not DRY_RUN else 0
            old = already_have(WEIYUN_ROOT, fname, size) if not DRY_RUN else None
            if old:
                log(f"微云已有 {fname}（{old}），跳过复制")
                continue
            dst = os.path.join(weiyun_day, fname)
            if DRY_RUN:
                log(f"计划复制 {fname} -> {weiyun_day}")
                weiyun_ok += 1
                continue
            part = os.path.join(weiyun_day, "." + fname + ".part")
            try:
                shutil.copy2(src, part)
                if promote(part, dst, size):
                    weiyun_ok += 1
                    log(f"  ✅ 微云副本 {fname}")
            except Exception as e:
                log(f"  ⚠️ 微云复制 {fname} 失败: {e}")
                if os.path.exists(part):
                    os.remove(part)
                weiyun_fail += 1
        if weiyun_fail:
            log(f"⚠️ 微云副本有 {weiyun_fail} 件失败（不影响主落地）")
    else:
        log(f"⚠️ 微云目录父级不存在（{os.path.dirname(WEIYUN_ROOT)}），跳过微云副本")

    rotate(LOCAL_ROOT, LOCAL_KEEP_DAYS, "本地")
    if os.path.isdir(WEIYUN_ROOT):
        rotate(WEIYUN_ROOT, WEIYUN_KEEP_DAYS, "微云")

    log(f"完成 {datetime.now():%Y-%m-%d}: 本地 {len(ok)} 件 -> {local_day}; "
        f"微云 {weiyun_ok} 件 -> {weiyun_day or '(跳过)'}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
