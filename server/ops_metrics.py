#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ops_metrics — 运营看板实时指标采集（供 admin_server /admin/ops 与 /admin/api/ops 使用）。

与一次性导出脚本的区别：本模块常驻在后台进程里，每次请求现算（带短 TTL 缓存，
避免 sar/journalctl 这类重操作被频繁触发），保证看板数据是"实时"的。

口径约定：
  - 有效电台 = lastcheckok IS TRUE 且 audio_type <> 'silence'（探测可达 + 非静音）
  - 登录用户 = users 表 / user_history(user_id)；匿名用户 = listening_anon_log(device_id)
  - 有效 VIP = user_entitlements.is_active 且未过期（expires_at IS NULL 视为永久）；
    新增 VIP 按用户首次获得授权的时间计；免费渠道 = invite_code / manual，其余计为付费
"""
import datetime
import os
import subprocess
import threading
import time
from decimal import Decimal

import psycopg2
import psycopg2.extras

from db_config import get_conn

SYSSTAT_DIR = "/var/log/sysstat"
SERVICES = ["br-api", "br-auth", "br-admin"]
WINDOWS = {"1d": 1, "7d": 7, "30d": 30, "90d": 90}

SA_FIELDS = {
    "cpu": ("%user", "%nice", "%system", "%iowait", "%steal", "%idle"),
    "io": ("bread/s", "bwrtn/s"),
    "mem": ("kbmemfree", "kbavail", "kbmemused", "%memused", "kbcached"),
    "load": ("ldavg-1", "ldavg-5", "ldavg-15"),
    "net": ("rxkB/s", "txkB/s"),
}
SA_METRICS = tuple(SA_FIELDS.keys())

# ---- 缓存：sar/journalctl 较重，按需缓存，避免每个请求都跑 ----
_CACHE = {}
_CACHE_LOCK = threading.Lock()
_CACHE_TTL = 60  # 秒


def _cached(key, fn):
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and time.time() - hit[0] < _CACHE_TTL:
            return hit[1]
    try:
        val = fn()
    except Exception as e:
        val = {"error": str(e)}
    with _CACHE_LOCK:
        _CACHE[key] = (time.time(), val)
    return val


# ============================================================
# 1. 服务器实时状态
# ============================================================
def server_realtime():
    s = {}
    try:
        out = subprocess.run(["top", "-bn1"], capture_output=True, text=True, timeout=6).stdout
        for line in out.split("\n"):
            if "%Cpu" in line or "Cpu(s)" in line:
                idle = [p for p in line.split(",") if "id" in p]
                if idle:
                    s["cpu_usage"] = round(100 - float(idle[0].strip().split()[0]), 1)
                break
    except Exception:
        pass
    try:
        out = subprocess.run(["free", "-b"], capture_output=True, text=True, timeout=6).stdout
        for line in out.split("\n"):
            if line.startswith("Mem:"):
                p = line.split()
                s.update(mem_total=int(p[1]), mem_used=int(p[2]), mem_avail=int(p[6]))
                s["mem_pct"] = round((int(p[1]) - int(p[6])) / int(p[1]) * 100, 1)
                break
    except Exception:
        pass
    try:
        out = subprocess.run(["df", "-B1", "/var/www/breezeradio"], capture_output=True, text=True, timeout=6).stdout
        for line in out.split("\n")[1:]:
            if line.strip():
                p = line.split()
                s.update(disk_total=int(p[1]), disk_used=int(p[2]), disk_avail=int(p[3]),
                         disk_pct=float(p[4].replace("%", "")))
                break
    except Exception:
        pass
    try:
        s["uptime"] = subprocess.run(["uptime", "-p"], capture_output=True, text=True, timeout=6).stdout.strip().replace("up ", "")
        s["load_avg"] = subprocess.run(["cat", "/proc/loadavg"], capture_output=True, text=True, timeout=6).stdout.strip().split()[:3]
        s["cpu_cores"] = os.cpu_count()
    except Exception:
        pass
    return s


# ============================================================
# 2. 服务重启次数（journalctl）
# ============================================================
def restart_counts():
    res = {}
    now = datetime.datetime.now()
    for svc in SERVICES:
        per = {}
        for w, days in WINDOWS.items():
            since = (now - datetime.timedelta(days=days)).strftime("%Y-%m-%d")
            cmd = (f"sudo -n journalctl -u {svc} --since '{since}' --no-pager 2>/dev/null "
                   f"| grep -c 'Started'")
            try:
                r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=20)
                per[w] = int((r.stdout or "0").strip() or 0)
            except Exception:
                per[w] = 0
        res[svc] = per
    return res


# ============================================================
# 3. sysstat / sar 负载趋势
# ============================================================
def _sa_files(days):
    if not os.path.isdir(SYSSTAT_DIR):
        return []
    out = []
    today = datetime.date.today()
    for i in range(days - 1, -1, -1):
        d = today - datetime.timedelta(days=i)
        cands = [f"{SYSSTAT_DIR}/sa{d:%d}", f"{SYSSTAT_DIR}/sa{d:%Y%m%d}"]
        ex = [c for c in cands if os.path.exists(c)]
        if ex:
            out.append(max(ex, key=os.path.getmtime))
    return out


def _run_sadf(path):
    cmd = ["sudo", "-n", "sadf", "-d", "-t", "--iface=eth0", path, "--", "-u", "-q", "-r", "-b", "-n", "DEV"]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
        return r.stdout if r.returncode == 0 else ""
    except Exception:
        return ""


def _to_float(v):
    try:
        if v is None or v == "":
            return None
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _parse_sadf(text):
    data = {m: {} for m in SA_METRICS}
    cols, section = [], None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            cols = [c.strip() for c in line[1:].strip().split(";")]
            if "timestamp" not in cols:
                section = None
                continue
            if "%user" in cols and "CPU" in cols:
                section = "cpu"
            elif "bread/s" in cols:
                section = "io"
            elif "%memused" in cols:
                section = "mem"
            elif "ldavg-1" in cols:
                section = "load"
            elif "IFACE" in cols:
                section = "net"
            else:
                section = None
            continue
        if not section:
            continue
        parts = line.split(";")
        if len(parts) < len(cols):
            continue
        row = {cols[i]: parts[i].strip() for i in range(len(cols))}
        if section == "cpu" and row.get("CPU") != "-1":
            continue
        if section == "net" and row.get("IFACE") != "eth0":
            continue
        ts = row.get("timestamp", "")
        if not ts:
            continue
        rec = {k: _to_float(row.get(k)) for k in SA_FIELDS[section]}
        if all(v is None for v in rec.values()):
            continue
        data[section][ts] = rec
    return data


def _bucket_mean(records, fields):
    if not records:
        return [None] * len(fields)
    out = []
    for k in fields:
        vals = [r[k] for r in records if r and r.get(k) is not None]
        out.append(round(sum(vals) / len(vals), 2) if vals else None)
    return out


def load_trend(rng):
    days = {"24h": 2, "7d": 8, "30d": 31, "90d": 91}[rng]
    merged = {m: {} for m in SA_METRICS}
    for p in _sa_files(days):
        part = _parse_sadf(_run_sadf(p))
        for m in SA_METRICS:
            merged[m].update(part[m])
    ts_all = sorted(set().union(*(set(v.keys()) for v in merged.values()))) if merged else []
    if rng == "24h":
        since = (datetime.datetime.now() - datetime.timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
        ts_all = [t for t in ts_all if t >= since]
    if not ts_all:
        return {"ok": False, "reason": "no sar data", "range": rng}
    if rng == "24h":
        buckets = ts_all
        bucket_of = {t: t for t in ts_all}
        label = lambda t: t[5:16]
    else:
        keys = sorted({t[:10] for t in ts_all})
        buckets = keys
        bucket_of = {t: t[:10] for t in ts_all}
        label = lambda k: f"{k[5:7]}-{k[8:10]}"
    labels = [label(b) for b in buckets]
    cpu, cpu_u, cpu_s, cpu_iw = [], [], [], []
    ld1, ld5, ld15, mem, io_r, io_w, net_rx, net_tx = [], [], [], [], [], [], [], []
    all_cpu, cpu_max = [], None
    for b in buckets:
        idxs = [i for i, t in enumerate(ts_all) if bucket_of[t] == b]
        rc = [merged["cpu"][ts_all[i]] for i in idxs]
        u, s, iw = _bucket_mean(rc, ("%user", "%system", "%iowait"))
        idle = _bucket_mean(rc, ("%idle",))[0]
        used = round(100 - idle, 2) if idle is not None else None
        cpu.append(used); cpu_u.append(u); cpu_s.append(s); cpu_iw.append(iw)
        if used is not None:
            all_cpu.append(used)
            cpu_max = max(cpu_max or 0, used)
        rl = [merged["load"][ts_all[i]] for i in idxs]
        a, b5, b15 = _bucket_mean(rl, ("ldavg-1", "ldavg-5", "ldavg-15"))
        ld1.append(a); ld5.append(b5); ld15.append(b15)
        rm = [merged["mem"][ts_all[i]] for i in idxs]
        mem.append(_bucket_mean(rm, ("%memused",))[0])
        ri = [merged["io"][ts_all[i]] for i in idxs]
        rv, wv = _bucket_mean(ri, ("bread/s", "bwrtn/s"))
        io_r.append(rv); io_w.append(wv)
        rn = [merged["net"][ts_all[i]] for i in idxs]
        rx, tx = _bucket_mean(rn, ("rxkB/s", "txkB/s"))
        net_rx.append(rx); net_tx.append(tx)
    return {
        "ok": True, "range": rng, "labels": labels,
        "cpu": cpu, "cpu_user": cpu_u, "cpu_system": cpu_s, "cpu_iowait": cpu_iw,
        "ld1": ld1, "ld5": ld5, "ld15": ld15, "mem": mem,
        "io_r": io_r, "io_w": io_w, "net_rx": net_rx, "net_tx": net_tx,
        "summary": {
            "cpu_avg": round(sum(all_cpu) / len(all_cpu), 1) if all_cpu else None,
            "cpu_max": cpu_max,
            "load1_now": next((x for x in reversed(ld1) if x is not None), None),
            "mem_now": next((x for x in reversed(mem) if x is not None), None),
            "points": len(ts_all),
            "first_ts": ts_all[0] if ts_all else None,
            "last_ts": ts_all[-1] if ts_all else None,
        },
    }


def sar_retention_days():
    return len(_sa_files(91))


# ============================================================
# 4. 数据库指标
# ============================================================
def _q(cur, sql):
    cur.execute(sql)
    return cur.fetchall()


def _v(cur, sql):
    """取单值。

    注意：collect_ops 里的游标是 RealDictCursor，行对象是 dict-like，
    用整数下标 r[0] 会抛 KeyError: 0（曾导致电台/用户/喜好三块数据整体为空）。
    """
    cur.execute(sql)
    r = cur.fetchone()
    if r is None:
        return None
    try:
        return r[0]
    except (KeyError, TypeError):
        return list(r.values())[0]


def _bucket(val, edges):
    if val is None:
        return "未测"
    for label, (lo, hi) in edges:
        if lo <= val < hi:
            return label
    return "其他"


def _stations(cur):
    out = {}
    total = _v(cur, "SELECT COUNT(*) FROM stations")
    valid = _v(cur, "SELECT COUNT(*) FROM stations WHERE lastcheckok IS TRUE AND COALESCE(audio_type,'')<>'silence'")
    out["total"] = total
    out["valid"] = valid
    out["lastcheckok_only"] = _v(cur, "SELECT COUNT(*) FROM stations WHERE lastcheckok IS TRUE")

    def dist(sql, col):
        return [(r[col] or "未知", r["c"]) for r in _q(cur, sql)]

    out["by_country"] = dist("SELECT country, COUNT(*) c FROM stations WHERE country<>'' GROUP BY country ORDER BY c DESC LIMIT 20", "country")
    out["by_language"] = dist("SELECT language, COUNT(*) c FROM stations WHERE language<>'' GROUP BY language ORDER BY c DESC LIMIT 20", "language")
    out["by_codec"] = dist("SELECT codec, COUNT(*) c FROM stations WHERE codec<>'' GROUP BY codec ORDER BY c DESC LIMIT 20", "codec")

    del_edges = [("≤100ms", (0, 100)), ("100-300ms", (100, 300)), ("300-800ms", (300, 800)),
                 ("800-1500ms", (800, 1500)), ("1500-3000ms", (1500, 3000)), (">3000ms", (3000, 1e9))]
    db_ = {k: 0 for k, _ in del_edges}
    db_["未测"] = 0
    for r in _q(cur, "SELECT delay_ms FROM stations"):
        db_[_bucket(r["delay_ms"], del_edges)] += 1
    out["delay_dist"] = [{"label": k, "value": v} for k, v in db_.items()]

    loud_edges = [("<-20", (-1e9, -20)), ("-20~-15", (-20, -15)), ("-15~-10", (-15, -10)),
                  ("-10~-5", (-10, -5)), ("-5~0", (-5, 0)), ("0~+5", (0, 5)), (">+5", (5, 1e9))]
    lb = {k: 0 for k, _ in loud_edges}
    lb["未测"] = 0
    for r in _q(cur, "SELECT loudness_db FROM stations"):
        lb[_bucket(r["loudness_db"], loud_edges)] += 1
    out["loudness_dist"] = [{"label": k, "value": v} for k, v in lb.items()]

    out["daily_new"] = [{"d": r["d"].strftime("%Y-%m-%d"), "c": r["c"]}
                        for r in _q(cur, "SELECT DATE(created_at) d, COUNT(*) c FROM stations WHERE created_at > NOW()-INTERVAL '90 days' GROUP BY d ORDER BY d")]
    for w, days in WINDOWS.items():
        out[f"added_{w}"] = _v(cur, f"SELECT COUNT(*) FROM stations WHERE created_at > NOW()-INTERVAL '{days} days'")
    return out


def _users(cur):
    out = {"total": _v(cur, "SELECT COUNT(*) FROM users")}
    out["daily_signup"] = [{"d": r["d"].strftime("%Y-%m-%d"), "c": r["c"]}
                           for r in _q(cur, "SELECT DATE(created_at) d, COUNT(*) c FROM users WHERE created_at > NOW()-INTERVAL '90 days' GROUP BY d ORDER BY d")]
    for w, days in WINDOWS.items():
        out[f"signup_{w}"] = _v(cur, f"SELECT COUNT(*) FROM users WHERE created_at > NOW()-INTERVAL '{days} days'")
    out["anon_devices_total"] = _v(cur, "SELECT COUNT(DISTINCT device_id) FROM listening_anon_log WHERE device_id<>''")
    for w, days in WINDOWS.items():
        out[f"active_logged_{w}"] = _v(cur, f"SELECT COUNT(DISTINCT user_id) FROM user_history WHERE played_at > NOW()-INTERVAL '{days} days'")
        out[f"active_anon_{w}"] = _v(cur, f"SELECT COUNT(DISTINCT device_id) FROM listening_anon_log WHERE device_id<>'' AND played_at > NOW()-INTERVAL '{days} days'")
    return out


def _listening(cur):
    out = {}
    # 排除服务端挂机打标行（client='idle-farm'，见 api_server.py 的 _mark_idle_farm*）：
    # 这些是"顶满 7200 上限"的挂机播放，不计入收听时长 / 收听次数聚合。
    idle_filter = "(client IS DISTINCT FROM 'idle-farm' OR client = '')"
    for w, days in WINDOWS.items():
        iv = f"INTERVAL '{days} days'"
        lg = _q(cur, f"""
            SELECT COUNT(*) AS listens, COUNT(DISTINCT user_id) AS listeners,
                   COUNT(DISTINCT station_id) AS stations,
                   COALESCE(SUM(duration),0) AS total_sec, COALESCE(AVG(duration),0)::int AS avg_sec
            FROM user_history WHERE played_at > NOW()-{iv} AND {idle_filter}""")[0]
        an = _q(cur, f"""
            SELECT COUNT(*) AS listens, COUNT(DISTINCT ip_address) AS listeners,
                   COUNT(DISTINCT station_id) AS stations,
                   COALESCE(SUM(duration),0) AS total_sec, COALESCE(AVG(duration),0)::int AS avg_sec
            FROM listening_anon_log WHERE played_at > NOW()-{iv} AND {idle_filter}""")[0]
        out[w] = {
            "logged": {"listens": lg["listens"], "listeners": lg["listeners"], "stations": lg["stations"],
                       "total_sec": lg["total_sec"], "avg_sec": lg["avg_sec"]},
            "anon": {"listens": an["listens"], "listeners": an["listeners"], "stations": an["stations"],
                     "total_sec": an["total_sec"], "avg_sec": an["avg_sec"]},
        }
    out["daily_listens"] = [{"d": r["d"].strftime("%Y-%m-%d"), "logged": r["lg"], "anon": r["an"]}
                            for r in _q(cur, """
        SELECT d, SUM(CASE WHEN src='l' THEN c ELSE 0 END) AS lg, SUM(CASE WHEN src='a' THEN c ELSE 0 END) AS an
        FROM (
            SELECT DATE(played_at) d, COUNT(*) c, 'l' src FROM user_history WHERE played_at > NOW()-INTERVAL '90 days' AND (" + idle_filter + ") GROUP BY d
            UNION ALL
            SELECT DATE(played_at) d, COUNT(*) c, 'a' src FROM listening_anon_log WHERE played_at > NOW()-INTERVAL '90 days' AND (" + idle_filter + ") GROUP BY d
        ) t GROUP BY d ORDER BY d""")]
    return out


def _preferences(cur):
    out = {}
    out["pref_audio_type"] = [{"label": (r["preferred_audio_type"] or "未知"), "value": r["c"]}
                              for r in _q(cur, "SELECT preferred_audio_type, COUNT(*) c FROM user_preferences GROUP BY preferred_audio_type ORDER BY c DESC")]
    r0 = _q(cur, "SELECT AVG(preferred_energy) e, AVG(preferred_pitch) p, AVG(preferred_speech_ratio) sr FROM user_preferences")[0]
    out["pref_avg"] = {"energy": round(r0["e"], 3) if r0["e"] is not None else None,
                       "pitch": round(r0["p"], 3) if r0["p"] is not None else None,
                       "speech_ratio": round(r0["sr"], 3) if r0["sr"] is not None else None}
    out["pref_count"] = _v(cur, "SELECT COUNT(*) FROM user_preferences")

    def by(sql, col):
        return [{"label": (r[col] or "未知"), "value": r["c"]} for r in _q(cur, sql)]

    out["fav_by_language"] = by("""SELECT s.language, COUNT(*) c FROM user_favorites f JOIN stations s ON s.id=f.station_id WHERE s.language<>'' GROUP BY s.language ORDER BY c DESC LIMIT 20""", "language")
    out["fav_by_country"] = by("""SELECT s.country, COUNT(*) c FROM user_favorites f JOIN stations s ON s.id=f.station_id WHERE s.country<>'' GROUP BY s.country ORDER BY c DESC LIMIT 20""", "country")
    out["fav_by_audio_type"] = by("""SELECT s.audio_type, COUNT(*) c FROM user_favorites f JOIN stations s ON s.id=f.station_id WHERE s.audio_type<>'' GROUP BY s.audio_type ORDER BY c DESC LIMIT 20""", "audio_type")
    out["listen_by_language"] = by("""SELECT s.language, COUNT(*) c FROM user_history h JOIN stations s ON s.id=h.station_id WHERE s.language<>'' AND (h.client IS DISTINCT FROM 'idle-farm' OR h.client = '') GROUP BY s.language ORDER BY c DESC LIMIT 20""", "language")
    out["listen_by_country"] = by("""SELECT s.country, COUNT(*) c FROM user_history h JOIN stations s ON s.id=h.station_id WHERE s.country<>'' AND (h.client IS DISTINCT FROM 'idle-farm' OR h.client = '') GROUP BY s.country ORDER BY c DESC LIMIT 20""", "country")
    out["listen_by_audio_type"] = by("""SELECT s.audio_type, COUNT(*) c FROM user_history h JOIN stations s ON s.id=h.station_id WHERE s.audio_type<>'' AND (h.client IS DISTINCT FROM 'idle-farm' OR h.client = '') GROUP BY s.audio_type ORDER BY c DESC LIMIT 20""", "audio_type")
    return out


def _online(cur):
    r = _q(cur, """
        SELECT COUNT(*) AS online_now, COUNT(DISTINCT user_id) AS online_logged,
               COUNT(DISTINCT device_id) AS online_anon
        FROM user_usage_sessions WHERE last_active_at > NOW()-INTERVAL '3 minutes'""")[0]
    return {"online_now": r["online_now"], "online_logged": r["online_logged"], "online_anon": r["online_anon"]}


# ============================================================
# 4b. VIP 用户增长
# ============================================================
# 有效 VIP 判定与 admin_server.py 的用户列表口径保持一致：
#   user_entitlements.is_active 且 (expires_at IS NULL OR expires_at > NOW())
# 免费渠道 = invite_code（邀请码兑换）/ manual（管理员发放），其余（wechat_pay / apple_iap 等）计为付费渠道。
_VIP_ACTIVE = "is_active AND (expires_at IS NULL OR expires_at > NOW())"
_VIP_FREE_SOURCES = ("invite_code", "manual")


def _vip(cur):
    """VIP 用户增长 KPI。

    新增 VIP：按用户「首次获得授权」的时间计（该用户全部授权记录的 MIN(created_at)），
    落在窗口内即计入，避免续费/多渠道叠加把同一用户重复统计。
    来源分布为累计口径，同一用户多渠道获得时会分别计入各渠道，故各渠道之和可能大于累计人数。
    """
    out = {"total_users": _v(cur, "SELECT COUNT(*) FROM users")}
    out["active_users"] = _v(
        cur, f"SELECT COUNT(DISTINCT user_id) FROM user_entitlements WHERE {_VIP_ACTIVE}")
    out["active_ratio"] = (round(out["active_users"] * 100.0 / out["total_users"], 1)
                           if out["total_users"] else None)
    for w, days in WINDOWS.items():
        out[f"new_{w}"] = _v(cur, f"""
            SELECT COUNT(*) FROM (
                SELECT user_id, MIN(created_at) AS first_at FROM user_entitlements GROUP BY user_id
            ) t WHERE first_at > NOW()-INTERVAL '{days} days'""")
    src = {(r["source"] or "未知"): r["c"] for r in _q(cur, """
        SELECT source, COUNT(DISTINCT user_id) c FROM user_entitlements GROUP BY source""")}
    out["by_source"] = src
    out["invite_users"] = src.get("invite_code", 0)
    out["manual_users"] = src.get("manual", 0)
    out["paid_users"] = sum(c for s, c in src.items() if s not in _VIP_FREE_SOURCES)
    amt = _q(cur, """
        SELECT COALESCE(SUM(amount),0) AS amt, COUNT(*) AS cnt
        FROM vip_orders WHERE status='success' AND amount IS NOT NULL""")[0]
    out["paid_amount"] = amt["amt"]
    out["paid_orders"] = amt["cnt"]
    return out


# ============================================================
# 5. 汇总入口
# ============================================================
def _jsonable(o):
    """把 psycopg2 返回的 Decimal/日期等收敛为 JSON 可序列化类型。

    背景：Postgres 的 AVG/SUM 是 numeric，psycopg2 映射成 Decimal；而 FastAPI 的
    JSONResponse 走标准 json.dumps，遇到 Decimal 会抛 TypeError，导致整个接口
    500（连服务器数据都渲染不出来）。这里统一转成 int/float。
    """
    if isinstance(o, Decimal):
        return int(o) if o == o.to_integral_value() else float(o)
    if isinstance(o, dict):
        return {k: _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, (datetime.datetime, datetime.date)):
        return o.isoformat()
    return o


def collect_ops():
    """现算全部看板指标。sar/journalctl 结果按 _CACHE_TTL 缓存，DB 部分每次实时查。"""
    db_part = {}
    err = None
    try:
        conn = get_conn()
        try:
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            db_part = {
                "stations": _stations(cur),
                "users": _users(cur),
                "listening": _listening(cur),
                "preferences": _preferences(cur),
                "online": _online(cur),
                "vip": _vip(cur),
            }
        finally:
            conn.close()
    except Exception as e:
        # 带上异常类型与堆栈：曾出现仅显示 "0"（KeyError(0)）导致无法定位的情况
        import traceback
        err = f"{type(e).__name__}: {e}\n{traceback.format_exc()}"

    report = {
        "generated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "server_realtime": _cached("srv", server_realtime),
        "restart_counts": _cached("restart", restart_counts),
        "sar_retention_days": _cached("sar_days", sar_retention_days),
        "load_trend": {
            "24h": _cached("lt24", lambda: load_trend("24h")),
            "7d": _cached("lt7", lambda: load_trend("7d")),
            "30d": _cached("lt30", lambda: load_trend("30d")),
            "90d": _cached("lt90", lambda: load_trend("90d")),
        },
    }
    report.update(db_part)
    if err:
        report["db_error"] = err
    return _jsonable(report)
