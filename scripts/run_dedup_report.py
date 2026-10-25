#!/usr/bin/env python3
"""
去重报告包装脚本 — 执行严格去重（dedup_strict.py）+ 发送总结邮件

2026-10-25 改造：
- 引擎由旧的 dedup_stations.py + dedup_by_url.py 切换为统一严格引擎
  dedup_strict.py（URL归一 + 归一名同国 + 模糊候选）；cron 同步提频为每日 04:00。
- 固定 --skip-risky：混合名且含多个URL键的风险组不自动合并，留人工审。
- 模糊候选明细写入 FUZZY_OUT，邮件正文附带（前 FUZZY_MAIL_MAX 对），供人工复核。
- 邮件策略（沿用 2026-10-18 "正常不打扰"约定）：
  执行失败必发；正常完成但存在模糊候选时发（候选即人工待办）；
  成功且无候选则静默。

用法:
  python3 run_dedup_report.py              # 正常执行 + 按需邮件
  python3 run_dedup_report.py --dry-run    # 预览不执行、不发邮件
  python3 run_dedup_report.py --no-mail    # 执行但不发邮件
"""

import argparse
import logging
import re
import subprocess
import sys
import os
from datetime import datetime

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("dedup-report")

BACKEND_DIR = "/home/ubuntu/radio/backend"
SEND_MAIL = "/home/ubuntu/send_mail.py"
MAIL_TO = "philip.guorj@gmail.com"
FUZZY_OUT = "/tmp/br-dedup-fuzzy-candidates.txt"
FUZZY_MAIL_MAX = 30   # 邮件正文最多展示的模糊候选对数
DEDUP_TIMEOUT = 1800  # dedup_strict 全库执行超时上限（秒）

ENGINE = "dedup_strict.py"


def run_script(script_name, args, timeout=DEDUP_TIMEOUT):
    """执行脚本并返回 (stdout, stderr, returncode)"""
    cmd = [sys.executable, os.path.join(BACKEND_DIR, script_name)] + args
    logger.info(f"执行: {' '.join(cmd)}")
    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, cwd=BACKEND_DIR
        )
        return result.stdout, result.stderr, result.returncode
    except subprocess.TimeoutExpired:
        return "", "TIMEOUT", -1
    except Exception as e:
        return "", str(e), -1


def _grab(pattern, text, default=0, group=1):
    """按正则取整数统计值，取不到返回 default"""
    m = re.search(pattern, text)
    return int(m.group(group)) if m else default


def parse_strict_output(output):
    """解析 dedup_strict.py 的汇总统计（dry-run 与正式执行输出均兼容）"""
    info = {
        "groups": _grab(r"找到 (\d+) 组重复", output),
        "plan_groups": _grab(r"本轮将清理 \d+ 条（(\d+) 组）", output),
        "plan_cleanup": _grab(r"本轮将清理 (\d+) 条", output),
        "skipped_risky_groups": _grab(r"跳过风险组[^0-9]*(\d+)\s*组", output),
        "skipped_risky_rows": _grab(r"跳过风险组[^0-9]*\d+\s*组\s*/\s*(\d+)\s*行", output),
        "oversized": _grab(r"超大组 (\d+) 组", output),
        "merged": _grab(r"去重完成:\s*(\d+)\s*组合并", output),
        "deleted": _grab(r"去重完成:\s*\d+\s*组合并,\s*(\d+)\s*条", output),
        "fuzzy": _grab(r"模糊候选:\s*(\d+)\s*对", output),
    }
    fail = re.search(r"失败组 keep_ids=\[([^\]]*)\]", output)
    info["failed"] = fail.group(1).strip() if fail else ""
    return info


def load_fuzzy_lines(path, max_pairs=FUZZY_MAIL_MAX):
    """读取模糊候选明细文件，压缩为邮件正文片段（每对两行）"""
    try:
        with open(path, encoding="utf-8") as f:
            lines = [ln.rstrip() for ln in f if ln.strip()]
    except OSError:
        return None
    # 成对挑选：sim= 行紧跟其 vs 行
    pairs = [ln for ln in lines if ln.strip().startswith(("sim=", "vs #"))]
    if not pairs:
        return None
    shown = pairs[: max_pairs * 2]
    tail = "\n(其余省略)" if len(pairs) > len(shown) else ""
    return "【模糊候选明细（sim / id / 名称 / 国别 / 点击）】\n" + "\n".join(shown) + tail


def send_report(subject, body):
    """调用 send_mail.py 发送报告正文"""
    try:
        cmd = [sys.executable, SEND_MAIL, subject, "--to", MAIL_TO]
        result = subprocess.run(cmd, input=body, capture_output=True, text=True, timeout=60)
        if result.returncode == 0:
            logger.info(f"📧 报告已发送至 {MAIL_TO}")
            return True
        logger.warning(f"⚠️ 邮件发送异常: {result.stderr}")
    except Exception as e:
        logger.error(f"❌ 邮件发送失败: {e}")
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="预览不执行")
    parser.add_argument("--no-mail", action="store_true", help="不发送邮件")
    args = parser.parse_args()

    start_time = datetime.now()
    today = start_time.strftime("%Y-%m-%d")
    dry_label = "[DRY-RUN] " if args.dry_run else ""

    # ── 步骤1/1: 严格统一去重（URL归一 + 归一名同国 + 模糊候选）──
    logger.info(f"{dry_label}步骤1/1: 严格统一去重({ENGINE})...")
    engine_args = (
        ["--dry-run", "--skip-risky", "--fuzzy-out", FUZZY_OUT] if args.dry_run
        else ["--force", "--skip-risky", "--fuzzy-out", FUZZY_OUT]
    )
    out1, err1, rc1 = run_script(ENGINE, engine_args)
    info = parse_strict_output(out1)
    status1 = "✅" if rc1 == 0 else "❌"
    logger.info(
        f"{dry_label}严格去重: {status1} "
        f"(归并 {info['merged']} 组 / 软删 {info['deleted']} 条, "
        f"跳过风险组 {info['skipped_risky_groups']} 组, 模糊候选 {info['fuzzy']} 对)"
    )

    elapsed = (datetime.now() - start_time).total_seconds()

    if args.dry_run:
        pairs_txt = f"(预览) {info['plan_groups']} 组归并, {info['plan_cleanup']} 条软删"
    else:
        pairs_txt = f"{info['merged']} 组归并, {info['deleted']} 条软删"

    report_lines = [
        "= 寰宇听风 · 电台去重日报（严格版）=",
        f"  执行时间: {today}",
        f"  耗时: {elapsed:.0f}秒",
        "",
        "【本轮结果】",
        f"  严格去重: {status1}",
        f"    自动归并(A/B组): {pairs_txt}",
        f"    跳过风险组(混合名+多URL键,留人工审): {info['skipped_risky_groups']} 组 / {info['skipped_risky_rows']} 行",
        f"    超大组保险(>50成员,只告警): {info['oversized']} 组",
        f"    模糊候选(仅报告未合并): {info['fuzzy']} 对",
        "",
        "【保留策略】",
        "  clickcount 最高 → 数据完整度最高 → 更早入库优先",
        "  合并: clickcount 求和 / 空字段补全 / 收藏迁移 / is_active=FALSE 软删",
        "",
        f"  {dry_label}本次执行完成",
    ]

    # 模糊候选明细随正文附上（正式执行时才生成 FUZZY_OUT）
    if not args.dry_run:
        fuzzy_block = load_fuzzy_lines(FUZZY_OUT)
        if fuzzy_block:
            report_lines.extend(["", fuzzy_block])

    # 失败时附错误详情
    if rc1 != 0:
        report_lines.extend(["", f"  ⚠️ 严格去重返回码={rc1}"])
        for line in (err1 or "").split("\n")[:5]:
            if line.strip():
                report_lines.append(f"    {line}")
        if info["failed"]:
            report_lines.append(f"    失败组 keep_ids: {info['failed']}")

    report_body = "\n".join(report_lines)
    print(report_body)

    # ── 邮件策略：失败必发；正常但有模糊候选时发（候选即人工待办）；干净且成功则静默 ──
    if args.no_mail or args.dry_run:
        logger.info("⏭️ 跳过邮件发送")
    elif rc1 != 0:
        subject = f"❌ 寰宇听风 · 电台去重日报（执行异常）{today}"
        send_report(subject, report_body)
    elif info.get("fuzzy"):
        subject = f"📨 寰宇听风 · 电台去重日报 {today}（{info['fuzzy']} 对模糊候选待审）"
        send_report(subject, report_body)
    else:
        logger.info("⏭️ 去重正常完成且无模糊候选，跳过邮件（正常不打扰）")

    # 退出码：严格去重失败即非零
    sys.exit(0 if rc1 == 0 else 1)


if __name__ == "__main__":
    main()
