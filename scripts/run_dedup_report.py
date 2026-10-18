#!/usr/bin/env python3
"""
去重报告包装脚本 — 执行去重 + 发送总结邮件
在 crontab 中替换原有的两个独立去重条目

用法:
  python3 run_dedup_report.py              # 正常执行 + 邮件报告
  python3 run_dedup_report.py --dry-run    # 预览不执行
  python3 run_dedup_report.py --no-mail    # 执行但不发邮件
"""

import argparse
import logging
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

LOG_FILE_NAME = "/var/log/br-dedup.log"
LOG_URL_FILE = "/var/log/br-dedup-url.log"


def run_script(script_name, args, timeout=600):
    """执行脚本并返回输出"""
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


def parse_summary(output):
    """从脚本输出中提取汇总数据"""
    merged = 0
    deleted = 0
    for line in output.split("\n"):
        if "组合并" in line:
            # "去重完成: 1451 组合并, 2089 条已删除"
            parts = line.split(":")[-1].strip()
            parts = parts.split(",")
            for p in parts:
                p = p.strip()
                if "组合并" in p:
                    merged = int(p.split("组")[0].strip())
                elif "条已删除" in p:
                    deleted = int(p.split("条")[0].strip())
    return merged, deleted


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="预览不执行")
    parser.add_argument("--no-mail", action="store_true", help="不发送邮件")
    args = parser.parse_args()

    start_time = datetime.now()
    today = start_time.strftime("%Y-%m-%d")
    dry_label = "[DRY-RUN] " if args.dry_run else ""

    # ── 步骤1: 同名去重 ──
    logger.info(f"{dry_label}步骤1/2: 同名去重...")
    force_args = ["--dry-run"] if args.dry_run else ["--force"]
    out1, err1, rc1 = run_script("dedup_stations.py", force_args)
    merged1, deleted1 = parse_summary(out1) if not args.dry_run else (0, 0)
    if args.dry_run:
        # dry-run 时从输出中解析预览数据
        for line in out1.split("\n"):
            if "找到" in line and "组重复" in line:
                try:
                    merged1 = int(line.split("找到")[1].split("组")[0].strip())
                except:
                    pass
            elif "总共可清理" in line:
                try:
                    deleted1 = int(line.split("总共可清理")[1].split("条")[0].strip())
                except:
                    pass
    status1 = "✅" if rc1 == 0 else "❌"
    logger.info(f"{dry_label}同名去重: {status1} ({merged1}组合并, {deleted1}条删除)")

    # ── 步骤2: URL去重 ──
    logger.info(f"{dry_label}步骤2/2: URL去重...")
    out2, err2, rc2 = run_script("dedup_by_url.py", force_args)
    merged2, deleted2 = parse_summary(out2) if not args.dry_run else (0, 0)
    if args.dry_run:
        for line in out2.split("\n"):
            if "可清理" in line and "条" in line:
                try:
                    deleted2 = int(line.split("可清理")[1].split("条")[0].strip())
                except:
                    pass
        for line in out2.split("\n"):
            if "url 重复" in line:
                try:
                    merged2 = int(line.split("url 重复:")[1].split("组")[0].strip())
                except:
                    pass
    status2 = "✅" if rc2 == 0 else "❌"
    logger.info(f"{dry_label}URL去重: {status2} ({merged2}组合并, {deleted2}条删除)")

    # ── 构建报告 ──
    total_merged = merged1 + merged2
    total_deleted = deleted1 + deleted2
    elapsed = (datetime.now() - start_time).total_seconds()

    report_lines = [
        f"= 寰宇听风 · 电台去重周报 =",
        f"  执行时间: {today} 04:00",
        f"  耗时: {elapsed:.0f}秒",
        "",
        "【去重结果】",
        f"  ① 同名去重: {merged1}组合并, {deleted1}条删除  {status1}",
        f"  ② URL去重:  {merged2}组合并, {deleted2}条删除  {status2}",
        f"  ─────────────────────",
        f"  合计: {total_merged}组合并, {total_deleted}条删除",
        "",
    ]

    # 失败时添加错误详情
    if rc1 != 0:
        report_lines.append(f"  ⚠️ 同名去重返回码={rc1}")
        for line in (err1 or "").split("\n")[:5]:
            if line.strip():
                report_lines.append(f"    {line}")
    if rc2 != 0:
        report_lines.append(f"  ⚠️ URL去重返回码={rc2}")
        for line in (err2 or "").split("\n")[:5]:
            if line.strip():
                report_lines.append(f"    {line}")

    # 保留策略说明
    report_lines.extend([
        "",
        "【保留策略】",
        "  主排序: clickcount(点击量) DESC",
        "  辅排序: 数据完整度得分 DESC",
        "  平局: 更早入库的优先",
        "",
        f"  {dry_label}本次清理完成",
    ])

    report_body = "\n".join(report_lines)
    print(report_body)

    # ── 发送邮件：仅在去重执行失败时发送 ──
    # 正常完成不发信（2026-10-18 用户要求：正常不打扰，异常才通知）
    if not args.no_mail and not args.dry_run:
        if rc1 != 0 or rc2 != 0:
            subject = f"❌ 寰宇听风 · 电台去重周报（执行异常）{today}"
            try:
                cmd = [sys.executable, SEND_MAIL, subject, "--to", MAIL_TO]
                result = subprocess.run(
                    cmd, input=report_body, capture_output=True, text=True, timeout=60
                )
                if result.returncode == 0:
                    logger.info(f"📧 邮件已发送至 {MAIL_TO}")
                else:
                    logger.warning(f"⚠️ 邮件发送异常: {result.stderr}")
            except Exception as e:
                logger.error(f"❌ 邮件发送失败: {e}")
        else:
            logger.info("⏭️ 去重正常完成，跳过邮件（仅异常时发送）")
    elif args.dry_run:
        logger.info("⏭️  [DRY-RUN] 跳过邮件发送")
    else:
        logger.info("⏭️  --no-mail 跳过邮件发送")

    # 退出码：只要有一个失败就非零
    sys.exit(0 if rc1 == 0 and rc2 == 0 else 1)


if __name__ == "__main__":
    main()
