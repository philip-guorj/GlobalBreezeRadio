#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""确保旧域 301 跳转的 nginx conf 在位且合法；**只在确实坏了才修复**，正常时空操作。

背景（2026-10-18 定稿）：
  旧域 globalbreezeradio.com 的 301 由源站 nginx 的独立 conf 提供
  （/etc/nginx/sites-available/globalbreezeradio-redirect + sites-enabled symlink），
  历史上被 deploy_nginx 覆盖后「静默丢失」。其丢失形态往往是：**conf 内容被写成空/坏，
  导致 nginx -t 语法错、reload 失败**，但 nginx 仍靠内存里的旧配置撑着，直到下次
  restart 才崩——纯 curl 探测会一直「看似正常」，救不到这种磁盘已坏的情况。

  故本脚本**不靠 curl 判断**，而是直接校验：
    ① sites-available 文件内容含 `return 301`（非空/非坏）
    ② sites-enabled 的 symlink 存在
    ③ nginx -t 通过
  任一不满足 → 从权威源（/var/www/breezeradio/deploy/nginx/globalbreezeradio-redirect.conf，
  或本脚本同目录的 ../deploy/nginx/...）重写 conf + 重建 symlink + nginx -t + reload。

设计：
  - 幂等：正常时多次运行无副作用（不 cp、不 reload）。
  - 轻量：正常路径只做「读 2 个文件 + 1 次 nginx -t」，不联网、不 SSH、不 reload。
  - 只在异常路径才写盘 + reload，且 reload 前必然通过 nginx -t（坏配置不会上线）。

运行位置：本脚本在**服务器本机**跑（sudo 免密），由 crontab 调度（当前 */5）。
退出码：0 = conf 正常（含刚修复成功）；1 = 修复后复验仍异常；2 = 找不到权威源/reload 失败。
"""
import os
import subprocess

# 权威 conf 源（部署脚本维护、纳入版本管理）。按序找第一个存在的。
CANDIDATE_CONFS = [
    "/var/www/breezeradio/deploy/nginx/globalbreezeradio-redirect.conf",
    os.path.join(os.path.dirname(os.path.abspath(__file__)),
                 "..", "deploy", "nginx", "globalbreezeradio-redirect.conf"),
]
AVAIL = "/etc/nginx/sites-available/globalbreezeradio-redirect"
ENAB = "/etc/nginx/sites-enabled/globalbreezeradio-redirect"

REQUIRED_MARKER = "return 301"


def run(cmd, timeout=30):
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True,
                           timeout=timeout)
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired:
        return 124, "TIMEOUT"


def find_conf():
    for p in CANDIDATE_CONFS:
        p = os.path.abspath(p)
        if os.path.exists(p):
            return p
    return None


def is_healthy():
    """判定 conf 是否健康：① 内容含 301 规则；② symlink 在；③ nginx -t 通过。"""
    if not os.path.exists(AVAIL):
        return False, "sites-available conf 不存在"
    try:
        with open(AVAIL, encoding="utf-8", errors="replace") as f:
            if REQUIRED_MARKER not in f.read():
                return False, "sites-available conf 缺少 'return 301'（被覆盖/清空）"
    except OSError:
        return False, "读取 sites-available conf 失败"
    if not os.path.islink(ENAB) and not os.path.exists(ENAB):
        return False, "sites-enabled symlink 缺失"
    rc, out = run("sudo nginx -t 2>&1")
    if rc != 0 or "successful" not in out:
        return False, "nginx -t 失败（磁盘配置已坏，nginx 仍靠旧内存配置撑着）"
    return True, "正常"


def main():
    ok, why = is_healthy()
    if ok:
        print("✅ 旧域 301 conf 健康（%s），无需修复（未动 nginx）。" % why)
        return 0

    print("⚠️  旧域 301 conf 异常（%s），开始修复 …" % why)
    conf = find_conf()
    if not conf:
        print("❌ 找不到权威 conf 源，已尝试: %s" % CANDIDATE_CONFS)
        return 2

    rc, out = run("sudo cp %s %s" % (conf, AVAIL))
    print("📤 写回 sites-available: rc=%s %s" % (rc, out.strip()[:120]))
    run("sudo ln -sf %s %s" % (AVAIL, ENAB))
    print("🔗 确保 sites-enabled symlink")

    rc, out = run("sudo nginx -t 2>&1")
    print("🔍 nginx -t:\n" + out.strip())
    if rc != 0 or "successful" not in out:
        print("❌ 重写后 nginx -t 仍失败，未 reload，请人工介入。")
        return 2
    run("sudo systemctl reload nginx")
    print("♻️  nginx 已重载")

    ok, why = is_healthy()
    if ok:
        print("✅ 已修复并复验通过。")
        return 0
    print("❌ 修复后复验仍异常（%s），请人工介入。" % why)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
