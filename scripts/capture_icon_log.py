#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""capture_icon_log.py — 抓取并分析 Android「通知栏电台图标」相关日志。

背景：通知栏大图（专辑图）由原生 RadioService 维护，属于**原生改动**，
www/ 热更包覆盖不到，只有重装 APK 才能验证。本脚本负责：
    找 adb → （可选）覆盖安装沙箱 APK → 抓 RadioService 日志 → 自动给出判读结论。

用法（跨平台入口，见 AGENTS.md）：
    node scripts/py.mjs scripts/capture_icon_log.py                  # 抓 60s 后自动分析
    node scripts/py.mjs scripts/capture_icon_log.py --seconds 120
    node scripts/py.mjs scripts/capture_icon_log.py --install        # 先覆盖安装最新沙箱 APK
    node scripts/py.mjs scripts/capture_icon_log.py --analyze /tmp/radio-icon.log

前置条件：
    1) 手机「开发者选项 → USB 调试」打开；
    2) USB 连接手机，弹窗点「允许」（否则 adb devices 显示 unauthorized）；
    3) 只用一台设备；多台时用 ANDROID_SERIAL=<序列号> 环境变量指定。
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SB_APK_DIR = ROOT / "releases" / "sandbox"

ADB_CANDIDATES = [
    os.environ.get("ADB", ""),
    os.path.expanduser("~/Library/Android/sdk/platform-tools/adb"),   # macOS 默认
    os.path.expanduser("~/Android/Sdk/platform-tools/adb"),           # Linux 默认
    "/usr/lib/android-sdk/platform-tools/adb",
]

# 日志行 → 分类（顺序即展示顺序）
RULES = [
    ("✅ 成功下发", re.compile(r"通知栏图标已更新")),
    ("🔁 直连失败→代理重试", re.compile(r"直连失败，改用腾讯云代理重试")),
    ("⚠️ 图标源 HTTP 错误", re.compile(r"图标源返回\s*(\d+)")),
    ("⚠️ 解码失败(格式不支持)", re.compile(r"图标解码失败")),
    ("⚠️ 加载异常", re.compile(r"加载图标失败:")),
    ("⏭️ base64 归属过期被丢弃", re.compile(r"丢弃归属过期的 base64 图标")),
    ("⏭️ 图标任务过期被跳过", re.compile(r"图标任务已过期|跳过过期的图标加载")),
    ("ℹ️ 主线程跳过(转异步)", re.compile(r"主线程跳过网络图标加载")),
    ("ℹ️ 重复请求去重", re.compile(r"图标已在下载中")),
]


def find_adb() -> str:
    for c in ADB_CANDIDATES:
        if c and Path(c).exists():
            return c
    w = shutil.which("adb")
    if w:
        return w
    sys.exit("❌ 找不到 adb。请安装 Android platform-tools，或用 ADB=/path/to/adb 指定。")


def sh(cmd, timeout=None):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def pick_device(adb: str) -> str:
    out = sh([adb, "devices"]).stdout or ""
    devs = []
    for line in out.splitlines()[1:]:
        if "\t" in line:
            serial, state = line.split("\t", 1)
            devs.append((serial.strip(), state.strip()))
    if not devs:
        sys.exit("❌ 没检测到设备。请插好 USB、打开 USB 调试，并在手机上点「允许」。")
    authed = [d for d in devs if d[1] == "device"]
    if not authed:
        sys.exit(f"❌ 设备未授权（{devs}）。请在手机弹窗点「允许调试」后重试。")
    if len(authed) > 1:
        sys.exit(f"❌ 检测到多台设备 {authed}。请设 ANDROID_SERIAL=<序列号> 后重试。")
    return authed[0][0]


def latest_sandbox_apk() -> Path:
    apks = sorted(SB_APK_DIR.glob("*.apk"), key=lambda p: p.stat().st_mtime)
    if not apks:
        sys.exit(f"❌ {SB_APK_DIR} 下没有 APK。请先跑：python scripts/build_sandbox_apk.py")
    return apks[-1]


def do_install(adb: str, serial: str, apk: Path) -> None:
    print(f"📦 覆盖安装沙箱包：{apk.name}（{apk.stat().st_size} B）")
    r = sh([adb, "-s", serial, "install", "-r", str(apk)], timeout=180)
    out = (r.stdout or "") + (r.stderr or "")
    print("   " + out.strip().replace("\n", "\n   "))
    if r.returncode != 0 or "Success" not in out:
        sys.exit("❌ 安装失败（见上方输出）。注意沙箱包名带 .sandbox 后缀，可与生产包共存。")


def capture(adb: str, serial: str, seconds: int, log_path: Path) -> None:
    print(f"🧹 清空日志缓冲…")
    sh([adb, "-s", serial, "logcat", "-c"])
    print(f"🎧 开始抓取 RadioService 日志（{seconds}s）→ {log_path}")
    print("   ⚠️ 现在请在**手机上复现**：打开 App → 点播 2~3 个电台 → 下拉通知栏看大图")
    print("   （想提前结束：按 Ctrl-C）\n")
    cmd = [adb, "-s", serial, "logcat", "-v", "time", "-s", "RadioService:D", "AudioInterface:D"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    deadline = time.time() + seconds
    try:
        with log_path.open("w", encoding="utf-8") as fh:
            while time.time() < deadline:
                line = proc.stdout.readline()
                if not line:
                    if proc.poll() is not None:
                        break
                    continue
                fh.write(line)
                fh.flush()
                print("   " + line.rstrip())
    except KeyboardInterrupt:
        print("\n⏹️ 手动结束抓取。")
    finally:
        try:
            proc.terminate()
        except Exception:
            pass


def analyze(log_path: Path) -> None:
    txt = log_path.read_text(encoding="utf-8", errors="replace")
    lines = txt.splitlines()
    print("\n" + "=" * 70)
    print(f"📊 日志分析：{log_path}（{len(lines)} 行）")
    print("=" * 70)
    counts, samples = {}, {}
    for label, pat in RULES:
        hits = [ln for ln in lines if pat.search(ln)]
        if hits:
            counts[label] = len(hits)
            samples[label] = hits[:3]
    if not counts:
        print("⚠️ 没有匹配到任何图标相关日志。")
    for label, _ in RULES:
        if label in counts:
            print(f"\n【{label}】× {counts[label]}")
            for s in samples[label]:
                print("   " + s.strip())
    print("\n" + "-" * 70)
    print("🧭 结论：" + _verdict(counts))


def _verdict(c: dict) -> str:
    if c.get("✅ 成功下发"):
        return "✅ 图标通道正常：通知栏图标成功更新。（若肉眼仍看到兜底图，多半是系统通知/锁屏缓存，可重启手机再看。）"
    if c.get("⚠️ 解码失败(格式不支持)"):
        return "❌ 图下载到了但解不了码（.ico/.svg）。canvas 栅格化通道没兜住 → 需查 /proxy/icon 的 SVG→PNG。"
    if c.get("⚠️ 图标源 HTTP 错误"):
        return "❌ 图标源返回 4xx/5xx → iconUrl 不可达，原生直连和代理重试都没拿到图。"
    if c.get("⚠️ 加载异常"):
        return "❌ 加载抛异常（网络/SSL/超时）→ 看异常详情。"
    if c.get("⏭️ base64 归属过期被丢弃") or c.get("⏭️ 图标任务过期被跳过"):
        return "⚠️ 出现竞态丢弃 → 快速切台时旧图标被丢。请放慢速度、只切一个台再看。"
    if c.get("🔁 直连失败→代理重试"):
        return "ℹ️ 直连失败后走了代理重试；最终成败看有没有「✅ 成功下发」。"
    return "🤔 没抓到图标日志 → 可能没触发 ExoPlayer（非原生播放不产生该通知），或复现没覆盖到。"


def main() -> None:
    ap = argparse.ArgumentParser(description="抓取并分析 Android 通知栏图标日志")
    ap.add_argument("--seconds", type=int, default=60, help="抓取秒数（默认 60）")
    ap.add_argument("--install", action="store_true", help="抓取前先覆盖安装最新沙箱 APK")
    ap.add_argument("--apk", help="指定要安装的 APK（默认取 releases/sandbox 最新）")
    ap.add_argument("--out", help="日志输出路径（默认 /tmp/radio-icon-<时间>.log）")
    ap.add_argument("--analyze", help="只分析已有日志文件，不连设备")
    args = ap.parse_args()

    if args.analyze:
        analyze(Path(args.analyze))
        return

    adb = find_adb()
    serial = pick_device(adb)
    print(f"✅ 设备：{serial}\n   adb：{adb}")

    if args.install:
        apk = Path(args.apk) if args.apk else latest_sandbox_apk()
        do_install(adb, serial, apk)

    out = Path(args.out) if args.out else Path(f"/tmp/radio-icon-{datetime.now():%Y%m%d-%H%M%S}.log")
    out.parent.mkdir(parents=True, exist_ok=True)
    capture(adb, serial, args.seconds, out)
    analyze(out)


if __name__ == "__main__":
    main()
