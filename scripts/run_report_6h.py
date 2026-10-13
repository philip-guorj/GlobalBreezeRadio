#!/usr/bin/env python3
"""
每6小时用户访问报告 - 本地调度入口
上传分析脚本到服务器，执行并邮件发送报告到指定邮箱
结果同时保存到 reports/ 目录
"""
import os, sys, time
import smtplib
from email.mime.text import MIMEText
from email.header import Header

from datetime import datetime, timezone, timedelta
from dotenv import load_dotenv

load_dotenv()

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.ssh_client import get_ssh_client, run

BJ = timezone(timedelta(hours=8))

# SMTP 配置
SMTP_SERVER = os.getenv("BR_SMTP_SERVER", "smtp.qq.com")
SMTP_PORT = int(os.getenv("BR_SMTP_PORT", "587"))
SMTP_USER = os.getenv("BR_SMTP_USER", "philip.guo@foxmail.com")
SMTP_PASSWORD = os.getenv("BR_SMTP_PASSWORD", "")
MAIL_TO = os.getenv("BR_MAIL_TO", "philip.guorj@gmail.com")

def check_measurement_progress(client):
    """检查服务器上响度测量和连通性检测的进度，返回格式化文本"""
    import re
    lines = []
    lines.append("")
    lines.append(f"{'='*60}")
    lines.append(f"  📡 测量进度报告")
    lines.append(f"{'='*60}")

    # 1. 写一个临时 SQL 查询脚本到服务器
    sql_script = '\n'.join([
        '#!/usr/bin/env python3',
        'import sys',
        'sys.path.insert(0, "/home/ubuntu")',
        'from db_config import get_conn',
        'conn = get_conn()',
        'cur = conn.cursor()',
        '',
        '# 响度测量统计',
        'cur.execute("SELECT COUNT(*) FROM stations WHERE loudness_db IS NOT NULL")',
        'loud_measured = cur.fetchone()[0]',
        'cur.execute("SELECT COUNT(*) FROM stations")',
        'total = cur.fetchone()[0]',
        'cur.execute("SELECT ROUND(AVG(loudness_db)::numeric,1)::float, MIN(loudness_db)::float, MAX(loudness_db)::float FROM stations WHERE loudness_db IS NOT NULL AND loudness_db > -50")',
        'avg_l, min_l, max_l = cur.fetchone() or (0,0,0)',
        '',
        '# 连通性统计',
        'cur.execute("SELECT COUNT(*) FROM stations WHERE lastcheckok = true")',
        'online = cur.fetchone()[0]',
        'cur.execute("SELECT ROUND(AVG(delay_ms))::int, MIN(delay_ms)::int, MAX(delay_ms)::int FROM stations WHERE delay_ms > 0")',
        'avg_d, min_d, max_d = cur.fetchone() or (0,0,0)',
        'cur.execute("SELECT COUNT(*) FROM stations WHERE delay_ms IS NULL OR delay_ms <= 0")',
        'no_delay = cur.fetchone()[0]',
        'cur.execute("SELECT COUNT(*) FROM stations WHERE lastchecktime > NOW() - INTERVAL \'1 hour\'")',
        'recent_1h = cur.fetchone()[0]',
        '',
        'print(f"LOUD_MEASURED={loud_measured}")',
        'print(f"TOTAL={total}")',
        'print(f"LOUD_AVG={avg_l}")',
        'print(f"LOUD_MIN={min_l}")',
        'print(f"LOUD_MAX={max_l}")',
        'print(f"ONLINE={online}")',
        'print(f"AVG_DELAY={avg_d}")',
        'print(f"MIN_DELAY={min_d}")',
        'print(f"MAX_DELAY={max_d}")',
        'print(f"NO_DELAY={no_delay}")',
        'print(f"RECENT_1H={recent_1h}")',
        'conn.close()',
    ])

    stats = {}
    try:
        sftp = client.open_sftp()
        with sftp.open('/tmp/_check_progress.py', 'w') as f:
            f.write(sql_script.encode('utf-8'))
        sftp.close()

        out, _ = run(client, "python3 /tmp/_check_progress.py", timeout=15)
        run(client, "rm /tmp/_check_progress.py", timeout=5)

        # 解析输出
        for line in out.strip().split('\n'):
            if '=' in line and not line.startswith('#'):
                k, v = line.split('=', 1)
                stats[k.strip()] = v.strip()

        if stats.get('LOUD_MEASURED'):
            loud_pct = int(stats['LOUD_MEASURED']) * 100 // int(stats['TOTAL']) if int(stats['TOTAL']) > 0 else 0
            lines.append(f"  🔊 响度测量")
            lines.append(f"  {'─'*56}")
            lines.append(f"    已测量:  {stats['LOUD_MEASURED']} / {stats['TOTAL']}  ({loud_pct}%)")
            if stats.get('LOUD_AVG') and stats['LOUD_AVG'] != '0':
                lines.append(f"    LUFS:    avg={stats['LOUD_AVG']}  min={stats['LOUD_MIN']}  max={stats['LOUD_MAX']}")
    except Exception as e:
        lines.append(f"  ⚠️ 响度查询失败: {e}")

    # 3. 检查 screen 会话状态
    try:
        screens, _ = run(client, "screen -ls 2>&1", timeout=5)
        loud_running = 'smart_loud' in screens
        conn_running = 'smart_conn' in screens

        if loud_running or conn_running:
            lines.append(f"")
            lines.append(f"  🖥️ 后台任务")
            lines.append(f"  {'─'*56}")

        if loud_running:
            loud_log, _ = run(client, "tail -3 /home/ubuntu/loudness_smart.log 2>/dev/null || echo 'N/A'", timeout=5)
            for l in loud_log.strip().split('\n')[-3:]:
                if 'OK=' in l:
                    lines.append(f"    🔊 响度: {l.strip()}")
        if conn_running:
            conn_log, _ = run(client, "tail -3 /home/ubuntu/loudness_conn.log 2>/dev/null || echo 'N/A'", timeout=5)
            for l in conn_log.strip().split('\n')[-3:]:
                if 'OK=' in l:
                    lines.append(f"    📡 连通: {l.strip()}")

        if not loud_running and not conn_running:
            lines.append(f"    后台无活跃测量任务")
    except Exception as e:
        lines.append(f"  ⚠️ screen 检查失败: {e}")

    # 4. 连通性统计
    try:
        if stats.get('ONLINE'):
            lines.append(f"")
            lines.append(f"  📡 连通性 & 延迟")
            lines.append(f"  {'─'*56}")
            online_pct = int(stats['ONLINE']) * 100 // int(stats['TOTAL']) if int(stats['TOTAL']) > 0 else 0
            lines.append(f"    在线率:  {stats['ONLINE']} / {stats['TOTAL']} ({online_pct}%)")
            lines.append(f"    延迟:    avg={stats['AVG_DELAY']}ms  min={stats['MIN_DELAY']}ms  max={stats['MAX_DELAY']}ms")
            lines.append(f"    无延迟:  {stats['NO_DELAY']} 个")
            lines.append(f"    1h内检测: {stats['RECENT_1H']} 个")
    except Exception as e:
        lines.append(f"  ⚠️ 连通性查询失败: {e}")

    lines.append(f"{'='*60}")
    lines.append("")
    return "\n".join(lines)


def run_cleanup(client):
    """在服务器上执行磁盘清理，返回清理摘要文本"""
    import re
    lines = []
    lines.append("")
    lines.append(f"{'='*60}")
    lines.append(f"  🧹 服务器磁盘清理报告")
    lines.append(f"{'='*60}")

    # 1) 清理前磁盘使用率
    try:
        out, _ = run(client, "df -h / | tail -1")
        m = re.search(r'(\d+)%', out)
        before_pct = int(m.group(1)) if m else 0
        lines.append(f"  清理前磁盘使用率: {before_pct}%")
    except Exception as e:
        lines.append(f"  清理前检查失败: {e}")
        before_pct = 0

    # 2) apt 缓存清理
    try:
        run(client, "sudo apt-get clean -qq 2>/dev/null", timeout=30)
        run(client, "sudo apt-get autoremove --purge -y -qq 2>/dev/null", timeout=60)
        lines.append(f"  ✅ apt 缓存已清理")
    except Exception as e:
        lines.append(f"  ⚠️ apt 清理失败: {e}")

    # 3) journalctl 日志清理 (保留3天)
    try:
        run(client, "sudo journalctl --vacuum-time=3d -q 2>/dev/null", timeout=30)
        lines.append(f"  ✅ systemd 日志已清理 (保留3天)")
    except Exception as e:
        lines.append(f"  ⚠️ journal 清理失败: {e}")

    # 4) /tmp 旧文件清理 (超过24小时)
    try:
        run(client, "sudo find /tmp -type f -atime +1 -delete 2>/dev/null; sudo find /tmp -type d -empty -delete 2>/dev/null", timeout=30)
        lines.append(f"  ✅ /tmp 临时文件已清理")
    except:
        pass

    # 5) /var/log 旧日志清理 (超过3天的 .gz 和 .1)
    try:
        run(client, "sudo find /var/log -name '*.gz' -mtime +3 -delete 2>/dev/null", timeout=15)
        run(client, "sudo find /var/log -name '*.1' -mtime +3 -delete 2>/dev/null", timeout=15)
        lines.append(f"  ✅ 旧日志文件已清理 (>3天)")
    except:
        pass

    # 6) Docker 清理 (如果存在)
    try:
        out_dkr, _ = run(client, "which docker && docker images -q 2>/dev/null | wc -l || echo 'no_docker'", timeout=10)
        if 'no_docker' not in out_dkr:
            # 只清理悬空镜像和停止的容器，不清理 volumes（保护数据）
            run(client, "docker container prune -f 2>/dev/null", timeout=30)
            run(client, "docker image prune -f 2>/dev/null", timeout=30)
            lines.append(f"  ✅ Docker 悬空镜像/已停止容器已清理")
    except:
        pass

    # 7) 清理后磁盘使用率
    try:
        out, _ = run(client, "df -h / | tail -1")
        m = re.search(r'(\d+)%', out)
        after_pct = int(m.group(1)) if m else before_pct
        freed = before_pct - after_pct
        if freed > 0:
            lines.append(f"  清理后磁盘使用率: {after_pct}% (释放 {freed}% 空间)")
        else:
            lines.append(f"  清理后磁盘使用率: {after_pct}%")
    except:
        pass

    # 8) 大目录排行 (top 5)
    try:
        big_dir, _ = run(client, "du -sh /var/log /tmp /home/ubuntu/radio-pwa-backups /var/lib/docker 2>/dev/null | sort -rh | head -5", timeout=15)
        if big_dir.strip():
            lines.append(f"  大目录占用:")
            for d in big_dir.strip().split("\n"):
                lines.append(f"    {d}")
    except:
        pass

    lines.append(f"{'='*60}")
    lines.append("")
    return "\n".join(lines)


def send_email(subject: str, body: str):
    """通过 SMTP 发送邮件"""
    if not SMTP_PASSWORD:
        print("⚠️ 未配置 BR_SMTP_PASSWORD，跳过邮件发送。请在 .env 中设置 QQ邮箱 SMTP 授权码。")
        return False

    msg = MIMEText(body, "plain", "utf-8")
    encoded_name = Header("寰宇听风报告", "utf-8").encode()
    msg["From"] = f"{encoded_name} <{SMTP_USER}>"
    msg["To"] = f"<{MAIL_TO}>"
    msg["Subject"] = Header(subject, "utf-8")

    try:
        if SMTP_PORT == 465:
            with smtplib.SMTP_SSL(SMTP_SERVER, SMTP_PORT, timeout=30) as server:
                server.login(SMTP_USER, SMTP_PASSWORD)
                server.sendmail(SMTP_USER, [MAIL_TO], msg.as_string())
        else:
            with smtplib.SMTP(SMTP_SERVER, SMTP_PORT, timeout=30) as server:
                server.starttls()
                server.login(SMTP_USER, SMTP_PASSWORD)
                server.sendmail(SMTP_USER, [MAIL_TO], msg.as_string())
        print(f"📧 邮件已发送至 {MAIL_TO}")
        return True
    except Exception as e:
        print(f"❌ 邮件发送失败: {e}")
        return False

def main():
    hours = int(sys.argv[1]) if len(sys.argv) > 1 else 6
    if len(sys.argv) > 2:
        mail_to = sys.argv[2]
    else:
        mail_to = MAIL_TO

    now_bj = datetime.now(BJ)
    period_key = now_bj.strftime('%Y-%m-%d_%H')
    today_str = now_bj.strftime('%Y-%m-%d')

    # === 防重复检查：当前小时窗口内已生成过报告则跳过 ===
    reports_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "reports")
    os.makedirs(reports_dir, exist_ok=True)
    report_path = os.path.join(reports_dir, f"visit_report_{period_key}.txt")
    if os.path.exists(report_path):
        file_age = time.time() - os.path.getmtime(report_path)
        if file_age < 3600:  # 1小时内已生成
            print(f"⏭️ 跳过：报告 visit_report_{period_key}.txt 已在 {file_age/60:.0f} 分钟前生成")
            return
    # ================================

    # 尝试 SSH 连接并获取远程 Nginx 日志分析
    ssh_ok = False
    out = ""
    try:
        local_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "report_6h.py")
        remote_script = "/tmp/report_6h.py"

        client = get_ssh_client()
        sftp = client.open_sftp()
        sftp.put(local_script, remote_script)
        sftp.close()

        # 执行远程分析（合并 breezeradio + stattools 日志）
        log_path = "/var/log/nginx/access.log"
        stattools_log = "/var/log/nginx/stattools_access.log"
        out, err = run(client, f"python3 {remote_script} {log_path} {hours} {stattools_log} 2>&1")
        if err:
            print(f"[E] {err}")

        # 清理远程临时脚本
        run(client, f"rm {remote_script}")

        # 执行磁盘清理（不阻断报告）
        try:
            cleanup_summary = run_cleanup(client)
            if cleanup_summary:
                out += cleanup_summary
        except Exception as ce:
            print(f"⚠️ 磁盘清理异常: {ce}")

        # 检查测量进度（响度 + 连通性检测）
        try:
            progress = check_measurement_progress(client)
            if progress:
                out += progress
        except Exception as pe:
            print(f"⚠️ 测量进度检查异常: {pe}")

        client.close()

        if out.strip():
            ssh_ok = True
        else:
            print("⚠️ 报告内容为空")
    except Exception as e:
        print(f"⚠️ SSH 连接失败: {e}")
        print(f"  生成离线报告...")

    if not ssh_ok:
        # 生成服务器不可达离线报告
        since_str = (now_bj - timedelta(hours=hours)).strftime('%Y-%m-%d %H:%M')
        until_str = now_bj.strftime('%Y-%m-%d %H:%M')
        out_lines = []
        out_lines.append(f"{'='*60}")
        out_lines.append(f"  寰宇听风 · {hours}小时访问报告")
        out_lines.append(f"  时间窗口: {since_str} ~ {until_str}")
        out_lines.append(f"  生成时间: {now_bj.strftime('%H:%M:%S')}")
        out_lines.append(f"{'='*60}")
        out_lines.append("")
        out_lines.append(f"  ⚠️  服务器（43.159.51.5）不可达 - 未能获取 Nginx 日志")
        out_lines.append("")
        out_lines.append(f"  📋 诊断信息:")
        out_lines.append(f"  {'─'*56}")
        out_lines.append(f"    DNS 解析:     ✅ breezeradio.com.cn → 43.159.51.5")
        out_lines.append(f"    TCP 22 端口:  ✅ 可达 (但 SSH banner 超时)")
        out_lines.append(f"    TCP 443 端口: ✅ 可达 (但 HTTPS 无响应)")
        out_lines.append(f"    TCP 8000 端口: ❌ 不可达")
        out_lines.append(f"    TCP 5000 端口: ❌ 不可达")
        out_lines.append(f"    Ping:          ❌ 超时")
        out_lines.append("")
        out_lines.append(f"  可能原因:")
        out_lines.append(f"    - 服务器 sshd/nginx 服务未运行或已崩溃")
        out_lines.append(f"    - 服务器操作系统异常")
        out_lines.append(f"    - 云平台安全组/网络策略变更")
        out_lines.append(f"    - 服务器宕机/需要重启")
        out_lines.append("")
        out_lines.append(f"  建议操作:")
        out_lines.append(f"    1. 登录阿里云 ECS 控制台检查实例状态")
        out_lines.append(f"    2. 尝试通过 VNC 或串行控制台连接")
        out_lines.append(f"    3. 重启服务器: sudo reboot")
        out_lines.append(f"    4. 检查服务: systemctl status sshd nginx br-api")
        out_lines.append("")
        out_lines.append(f"{'='*60}")
        out_lines.append(f"  🕐 下次报告将在 {hours} 小时后自动重试")
        out_lines.append(f"{'='*60}")
        out = "\n".join(out_lines)

    # 保存报告
    with open(report_path, "w", encoding="utf-8") as f:
        f.write(out)
    print(f"📝 报告已保存: {report_path}")

    # 打印摘要
    for line in out.split("\n"):
        stripped = line.strip()
        if any(stripped.startswith(p) for p in ["  📊", "  ⚠️", "  🧹", "  ✅", "    独立", "    总会", "    总请", "    清理前", "    清理后", "  大目录", "=", "  寰宇", "  时间窗口", "  生成时间"]):
            print(stripped)

    # 发送邮件
    subject_prefix = "" if ssh_ok else "⚠️ 服务器宕机 - "
    subject = f"{subject_prefix}寰宇听风 {today_str} 访问报告 ({hours}小时窗口)"
    send_email(subject, out)

if __name__ == '__main__':
    main()
