#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_lock.py — 生产构建与沙箱构建的互斥锁。

背景（2026-10-17 事故）：
    build_sandbox_apk.py 的 swap_www_in() 会临时把仓库 `www/` 换成沙箱版
    （改写 dev 域名 + 注入 `&sb=<token>` + 插入 sandbox-bridge.js），构建后
    由 restore_www() 还原。若此刻另一个构建正好在跑 `cap sync`，它就会把
    沙箱前端打进生产包，并且 copyApkToReleases 还会把它留档成生产名。

此锁保证同一时间只有一个顶层构建在跑，杜绝这类「换 www/」窗口被并发踩到。

用法：
    from build_lock import acquire
    acquire("build_apk (生产)")     # 获取失败会 SystemExit；进程退出时自动释放
"""
import atexit
import os
import re
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = ROOT / "tmp" / "build.lock"
# 锁文件超过此时长仍未释放，视为陈旧（进程被强杀/断电等）
STALE_SECONDS = 3 * 3600

_held = False


def _pid_alive(pid: int) -> bool:
    if os.name == "nt":
        # Windows 下 os.kill 语义不同，不做进程探测，交给时间判定，避免误回收
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _is_stale(info: str) -> bool:
    m = re.search(r"pid=(\d+)", info)
    if m and not _pid_alive(int(m.group(1))):
        return True
    try:
        return (time.time() - LOCK.stat().st_mtime) > STALE_SECONDS
    except OSError:
        return False


def acquire(tag: str) -> None:
    """获取构建锁（O_CREAT|O_EXCL 原子独占）。已被占用则 SystemExit。"""
    global _held
    if _held:
        return
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(2):
        try:
            fd = os.open(str(LOCK), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        except FileExistsError:
            info = ""
            try:
                info = LOCK.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                pass
            if _is_stale(info):
                try:
                    LOCK.unlink()
                except OSError:
                    pass
                continue
            raise SystemExit(
                "❌ 已有构建在进行中，拒绝并发启动（避免生产包混入沙箱前端）：\n"
                f"     {info or '（锁文件无内容）'}\n"
                f"   如确认没有其它构建在跑，删除锁文件后重试: {LOCK}")
        line = f"{tag} pid={os.getpid()} since={time.strftime('%Y-%m-%d %H:%M:%S')}\n"
        os.write(fd, line.encode("utf-8"))
        os.close(fd)
        _held = True
        atexit.register(release)
        return
    raise SystemExit("❌ 无法获取构建锁（tmp/build.lock）")


def release() -> None:
    global _held
    if not _held:
        return
    _held = False
    try:
        LOCK.unlink()
    except OSError:
        pass
