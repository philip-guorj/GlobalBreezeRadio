# -*- coding: utf-8 -*-
"""
电台推荐引擎：时长加权画像 + 标签/语言召回 + 相似用户协同补全
================================================================
登录用户与匿名设备（listening_anon_log 按 device_id）共用一套画像公式：

  单台行为权重：
    历史: w_hist = (1 + ln(1 + min(时长秒,7200)/120)) * 衰减
    收藏: 额外 +2.0（不衰减，持久偏好）
  时间衰减: 0.5^(距最近播放天数/30)，半衰期 30 天
  标签权重: 单台权重均摊到该台每个 tag（降低大标签台对画像的污染）
  语言权重: 该语言所有台的权重累计

召回：
  1) 主召回（基于画像标签+语言 OR 匹配候选 → 内存按画像权重覆盖求和排序）
  2) 协同补全（与"我"共享收听/收藏台的其他用户/设备的常听台，排除已听/已收藏）
  3) 冷启动 → 纯热门（返回 None 由调用方处理）

本模块只依赖传入的数据库 cursor，不引入 FastAPI/app 上下文，便于单测与复用。
"""

import logging
import math
from datetime import datetime, timedelta

logger = logging.getLogger("recommendation")

# ============ 权重参数（集中可调） ============
HISTORY_LOOKBACK_DAYS = 365      # 画像只取最近一年的收听
MIN_LISTEN_SEC = 30              # 低于 30 秒视为误触，不计入画像
COLLAB_MIN_SEC = 60              # 协同判定"真实收听"的门槛（秒）
DURATION_SOFT_CAP = 7200         # 单次时长软上限 2h（防整夜挂机刷权）
FAV_BONUS = 2.0                  # 收藏加分（不衰减）
DECAY_HALF_DAYS = 30             # 时间衰减半衰期（天）
TAG_MAX = 10                     # 参与召回的主标签数
LANG_MAX = 3                     # 参与召回的语言数
MAIN_RECALL_LIMIT = 36           # 主召回内存精排后的上限
COLLAB_NEIGHBOR_LIMIT = 50       # 协同邻居上限
COLLAB_CANDIDATE_LIMIT = 15      # 协同补全台数
PROFILE_MIN_STATIONS = 3         # 有效画像最少不同电台数
PROFILE_MIN_WEIGHT = 4.0         # 有效画像最少累计权重


def _clean_tags(tags_raw: str) -> list[str]:
    """把逗号分隔的 tags 清洗成小写列表（兼容中英文逗号/顿号/空格）"""
    if not tags_raw:
        return []
    import re as _re
    parts = _re.split(r"[,，、;；]", tags_raw)
    out = []
    for p in parts:
        p = p.strip().lower()
        if p and p not in out:
            out.append(p)
    return out


def _decay(age_days) -> float:
    return 0.5 ** (max(age_days, 0) / DECAY_HALF_DAYS)


def _hist_weight(duration_sec: int) -> float:
    """历史收听单次权重：基础1 + 时长对数贡献"""
    d = max(duration_sec, 0)
    return 1.0 + math.log(1.0 + min(d, DURATION_SOFT_CAP) / 120.0)


def _merge_rows(hist_rows, fav_ids) -> dict:
    """
    把 (station_id, tags, language, duration, played_at) 按电台聚合。
    返回 {
      sids: {sid: {'max_dur','played','is_fav','name','tags','language','count'}}
    }
    """
    st = {}
    for sid, name, tags_raw, lang, duration, played_at in hist_rows:
        sid = int(sid)
        rec = st.setdefault(sid, {"max_dur": 0, "played": None, "is_fav": False,
                                  "name": name, "tags": _clean_tags(tags_raw),
                                  "language": (lang or "").strip().lower(), "count": 0})
        duration = int(duration or 0)
        if duration > rec["max_dur"]:
            rec["max_dur"] = duration
        if played_at and (rec["played"] is None or played_at > rec["played"]):
            rec["played"] = played_at
        if duration >= MIN_LISTEN_SEC:
            rec["count"] += 1
    for sid in (fav_ids or []):
        rec = st.setdefault(int(sid), {"max_dur": 0, "played": None, "is_fav": False,
                                       "name": "", "tags": [], "language": "", "count": 0})
        rec["is_fav"] = True
    # 清理：无任何有效收听且非收藏的占位台
    return {sid: r for sid, r in st.items() if r["count"] > 0 or r["is_fav"]}


def _aggregate(merged: dict):
    """把聚合后的电台集合换算成 tag/语言加权画像与电台统计"""
    now = datetime.now()
    tag_w: dict[str, float] = {}
    lang_w: dict[str, float] = {}
    station_count = 0
    total_weight = 0.0
    tops = []          # (sid, station_w) 时长加权排序用
    for sid, r in merged.items():
        if r["max_dur"] < MIN_LISTEN_SEC and not r["is_fav"]:
            continue
        station_count += 1
        w = _hist_weight(r["max_dur"]) if r["count"] > 0 else 0.0
        if r["is_fav"]:
            w += FAV_BONUS
        if r["played"]:
            w *= _decay((now - r["played"]).total_seconds() / 86400.0)
        if w <= 0:
            continue
        total_weight += w
        tops.append((sid, r["max_dur"], w, r["name"]))
        tags = r["tags"]
        if tags:
            per = w / len(tags)
            for t in tags:
                tag_w[t] = tag_w.get(t, 0.0) + per
        if r["language"]:
            lang_w[r["language"]] = lang_w.get(r["language"], 0.0) + w
    return tag_w, lang_w, station_count, total_weight, tops


def build_profile(cur, uid=None, device_id=None):
    """
    构建用户画像。返回 dict 或 None（数据不足，冷启动）。
    cur: psycopg2 cursor（已开事务/连接即可）
    """
    fav_ids = set()
    hist_rows = []
    if uid:
    cur.execute(
        f"""SELECT {_STATION_FIELDS} FROM stations s
            WHERE {where} AND s.delay_ms > 0
            ORDER BY s.clickcount DESC, s.delay_ms ASC
            LIMIT %s""", params)
    rows = []
    for r in cur.fetchall():
        d = dict(zip(_STATION_FIELD_NAMES, r))
        score = 0.0
        cand_tags = _clean_tags(d.get("tags") or "")
        for t in cand_tags:
            score += tagmap.get(t, 0.0)
        lang = (d.get("language") or "").strip().lower()
        if lang and lang in langmap:
            score += langmap[lang] * 0.8
        if score <= 0:
            continue
        d["_score"] = score
        rows.append(d)
    rows.sort(key=lambda x: (-x["_score"], -(x["clickcount"] or 0), x["delay_ms"] or 999))
    return rows[:limit]

def _neighbors_for_uid(cur, my_sids, uid) -> list[int]:
    """与 uid 共享收听/收藏台的其他用户（强度排序）"""
    if not my_sids:
        return []
    pool = sorted(my_sids)[:80]
    strength: dict[int, float] = {}
    # 收听邻居（≥60s 才算）
    cur.execute(
        """SELECT h.user_id, COUNT(*), SUM(h.duration) FROM user_history h
           WHERE h.station_id = ANY(%s) AND h.user_id <> %s AND h.duration >= %s
           GROUP BY h.user_id ORDER BY 2 DESC, 3 DESC LIMIT %s""",
        (pool, uid, COLLAB_MIN_SEC, COLLAB_NEIGHBOR_LIMIT))
    for other, cnt, _ in cur.fetchall():
        strength[int(other)] = strength.get(int(other), 0.0) + float(cnt)
    # 收藏邻居（权重更高：按共同收藏数）
    cur.execute(
        """SELECT f.user_id, COUNT(*) FROM user_favorites f
           WHERE f.station_id = ANY(%s) AND f.user_id <> %s
           GROUP BY f.user_id ORDER BY 2 DESC LIMIT %s""",
        (pool, uid, COLLAB_NEIGHBOR_LIMIT))
    for other, cnt in cur.fetchall():
        strength[int(other)] = strength.get(int(other), 0.0) + float(cnt) * 2.0
    return [o for o, _ in sorted(strength.items(), key=lambda x: -x[1])][:COLLAB_NEIGHBOR_LIMIT]


def _neighbors_for_device(cur, my_sids, device_id) -> list[str]:
    """与当前 device 共享收听台的其它设备"""
    if not my_sids:
        return []
    pool = sorted(my_sids)[:80]
    cur.execute(
        """SELECT l.device_id, COUNT(*), SUM(l.duration) FROM listening_anon_log l
           WHERE l.station_id = ANY(%s) AND l.device_id <> '' AND l.device_id <> %s
             AND l.duration >= %s
           GROUP BY l.device_id ORDER BY 2 DESC, 3 DESC LIMIT %s""",
        (pool, device_id, MIN_LISTEN_SEC, COLLAB_NEIGHBOR_LIMIT))
    return [str(r[0]) for r in cur.fetchall()]


def recall_collab(cur, profile, limit=COLLAB_CANDIDATE_LIMIT) -> list[dict]:
    """
    相似用户协同补全：邻居常听/收藏、但本用户没听过/没收藏的台。
    登录=user_history/user_favorites；匿名=同 device 维度的收听自协同。
    """
    all_sids = profile["all_sids"]
    if len(all_sids) < 2:
        return []
    if profile["kind"] == "user":
        uid = profile["uid"]
        others = _neighbors_for_uid(cur, all_sids, uid)
        if not others:
            return []
        scores: dict[int, float] = {}
        # 邻居收听台
        cur.execute(
            """SELECT l.station_id,
                      SUM(1.0 + ln(1.0 + LEAST(l.duration, %s) / 120.0)) AS sc
               FROM user_history l
               WHERE l.user_id = ANY(%s) AND l.duration >= %s
                 AND l.played_at > NOW() - (%s * INTERVAL '1 day')
                 AND NOT (l.station_id = ANY(%s))
               GROUP BY l.station_id ORDER BY sc DESC LIMIT %s""",
            (DURATION_SOFT_CAP, others, COLLAB_MIN_SEC, HISTORY_LOOKBACK_DAYS,
             sorted(all_sids), max(limit * 4, 60)))
        for sid, sc in cur.fetchall():
            scores[int(sid)] = scores.get(int(sid), 0.0) + float(sc)
        # 邻居收藏台（质量信号更高）
        cur.execute(
            """SELECT f.station_id, COUNT(*) * 2.0 FROM user_favorites f
               WHERE f.user_id = ANY(%s) AND NOT (f.station_id = ANY(%s))
               GROUP BY f.station_id ORDER BY 2 DESC LIMIT %s""",
            (others, sorted(all_sids), max(limit * 2, 30)))
        for sid, sc in cur.fetchall():
            scores[int(sid)] = scores.get(int(sid), 0.0) + float(sc)
    else:
        device_id = profile["device_id"]
        others = _neighbors_for_device(cur, all_sids, device_id)
        if not others:
            return []
        scores = {}
        cur.execute(
            """SELECT l.station_id,
                      SUM(1.0 + ln(1.0 + LEAST(l.duration, %s) / 120.0)) AS sc
               FROM listening_anon_log l
               WHERE l.device_id = ANY(%s) AND l.duration >= %s
                 AND l.played_at > NOW() - (%s * INTERVAL '1 day')
                 AND NOT (l.station_id = ANY(%s))
               GROUP BY l.station_id ORDER BY sc DESC LIMIT %s""",
            (DURATION_SOFT_CAP, others, MIN_LISTEN_SEC, HISTORY_LOOKBACK_DAYS,
             sorted(all_sids), max(limit * 3, 45)))
        for sid, sc in cur.fetchall():
            scores[int(sid)] = scores.get(int(sid), 0.0) + float(sc)

    if not scores:
        return []
    ordered = [sid for sid, _ in sorted(scores.items(), key=lambda x: -x[1])]
    rows_map = _rows_for_ids(cur, ordered[:limit])
    out = []
    for sid in ordered[:limit]:
        if sid in rows_map:
            rows_map[sid]["_score"] = scores[sid]
            out.append(rows_map[sid])
    return out


def merge_candidates(main_rows, collab_rows, total_cap: int) -> list[dict]:
    """合并主召回与协同补全：主召回在前、协同在补位，按 id 去重"""
    seen = set()
    out = []
    for rows in (main_rows, collab_rows):
        for r in rows:
            sid = int(r["id"])
            if sid in seen:
                continue
            seen.add(sid)
            out.append(r)
            if len(out) >= total_cap:
                return out
    return out


def sort_by_profile(main_rows, collab_rows, profile, limit: int) -> list[dict]:
    """无 AI 时的确定性排序：主召回按画像权重序，协同按邻居强度序"""
    return merge_candidates(main_rows, collab_rows, limit)
