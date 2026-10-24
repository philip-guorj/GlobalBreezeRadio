#!/usr/bin/env python3
"""
BR 电台去重 · 严格版统一引擎（2026-10-25）

整合原 dedup_stations.py（同名去重）与 dedup_by_url.py（同址去重），并强化匹配规则：

[规则A] URL 归一化重复 —— 视为同一条流，自动归并
        url / url_resolved 归一化后相同（小写主机、剥 scheme、剥默认端口 :80/:443、
        去尾斜杠、丢 token 等易变 query 参数、query 排序）。
        原 dedup_by_url.py 仅做字符串精确比较，scheme/端口/参数变体全漏。

[规则B] 名称归一化 + 同国 —— 视为同一电台，自动归并
        归一名（折重音 NFKD、去标点含下划线、casefold、压空白）相同
        且 countrycode 相同。原 dedup_stations.py 仅 LOWER(name) 精确匹配，
        重音/标点/大小写变体会漏网。

[规则C] 模糊重名候选 —— 只报告，不自动归并
        近 --fuzzy-days 天（默认7天）新增电台 × 同国同首字桶，
        归一名相似度 >= --fuzzy-sim（默认0.90），且未被 A/B 命中、
        URL 归一键不同。WRJM 备用频道 / Fréquence 3+ 年代分台这类
        「名字像但不一定是同一台」的对子交给人工审阅。

合并语义照搬 dedup_stations.py（软删，可追溯）：
保留 clickcount 最高 -> 数据最完整 -> 更早入库者优先；
clickcount 求和；空字段补全；收藏迁移到保留行；被并方置 is_active = FALSE。

保险丝：单组成员超过 --max-group（默认50）只告警、不自动归并，
防止老数据超大组一次性误清。

位置与运行：
- repo:    scripts/dedup_strict.py（--selftest 本地纯逻辑自检，无 DB）
- 服务器:   上传到 /home/ubuntu/radio/backend/，与 dedup_utils.py 同目录，
            复用 backend/db_config.get_conn 连生产库。
- 规模:     约 4.5 万活跃电台全量拉入内存（几十 MB），单进程可行。

用法:
  python3 dedup_strict.py --selftest        # 本地纯逻辑自检（无需 DB）
  python3 dedup_strict.py                   # 全库去重（交互确认）
  python3 dedup_strict.py --force           # 全库去重（自动执行）
  python3 dedup_strict.py --dry-run         # 仅预览清单，不写库
  python3 dedup_strict.py --recent 7        # 只并入包含近7天电台的组
  python3 dedup_strict.py --name "xxx"      # 只处理归一名等于该值的组
  python3 dedup_strict.py --min-dupes 3     # 只处理 3 台及以上的组
  python3 dedup_strict.py --no-fuzzy        # 本轮不做模糊候选报告
  python3 dedup_strict.py --skip-risky      # 跳过混合名且含多个URL键的风险组（留人工审）
  python3 dedup_strict.py --fuzzy-out /tmp/fuzzy.txt
"""

import argparse
import logging
import os
import sys
from collections import defaultdict
from datetime import datetime, timedelta

_here = os.path.dirname(os.path.abspath(__file__))
for _p in (_here, os.path.join(_here, "..", "server"), "/home/ubuntu/radio/backend"):
    _p = os.path.abspath(_p)
    if os.path.isdir(_p) and _p not in sys.path:
        sys.path.insert(0, _p)

from dedup_utils import normalize_name, normalize_url, similarity

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("dedup-strict")

MAX_GROUP_SIZE = 50   # 超过此成员数的组只告警不动
FUZZY_SIM = 0.90      # 模糊重名报告阈值（不自动并）
FUZZY_DAYS = 7        # 模糊候选扫描"近 N 天新增"
LIST_CAP = 300        # dry-run 逐组明细最多打印条数（计数不受影响）


def _import_get_conn():
    """延迟加载 db_config.get_conn；本地无 DB 环境返回 None（--selftest 不受影响）"""
    try:
        from db_config import get_conn
        return get_conn
    except Exception:
        return None


# ============================================================
# 全库加载
# ============================================================

LOAD_ROWS_SQL = """
    SELECT id, station_uuid, name, url, url_resolved, homepage, favicon,
           country, countrycode, state, language, languagecodes,
           tags, codec, bitrate, hls, clickcount, lastcheckok,
           delay_ms, created_at, updated_at
    FROM stations
    WHERE is_active = TRUE
"""


def _to_naive(dt):
    """timestamptz -> naive 本地时间，避免与 naive cutoff 比较时报 TypeError"""
    if isinstance(dt, datetime) and dt.tzinfo is not None:
        return dt.astimezone().replace(tzinfo=None)
    return dt


def load_rows(conn):
    """全库活跃电台 -> list[dict]，一次性拉入内存（约4.5万行，几十MB）"""
    with conn.cursor() as cur:
        cur.execute(LOAD_ROWS_SQL)
        cols = [d[0] for d in cur.description]
        rows = [dict(zip(cols, row)) for row in cur.fetchall()]
    for r in rows:
        r["created_at"] = _to_naive(r.get("created_at"))
        r["updated_at"] = _to_naive(r.get("updated_at"))
    return rows


def _completeness(r):
    """数据完整度打分（与 dedup_stations.score_station 的非点击项口径一致）"""
    score = 0
    for k in ("country", "language", "homepage"):
        if r.get(k) and str(r[k]).strip():
            score += 5
    if r.get("favicon") and str(r["favicon"]).strip():
        score += 3
    if r.get("lastcheckok"):
        score += 3
    if r.get("bitrate") and r["bitrate"] > 64:
        score += 2
    if r.get("tags") and str(r["tags"]).strip():
        score += 2
    if r.get("url_resolved") and str(r["url_resolved"]).strip():
        score += 2
    if r.get("delay_ms") and r["delay_ms"] > 0:
        score += 1
    return score


def _keep_key(r):
    """keep 排序键：clickcount DESC -> 完整度 DESC -> id ASC（更早入库优先）"""
    return (-(r.get("clickcount") or 0), -_completeness(r), r["id"])


def get_favorites_for_stations(conn, station_ids):
    """查询收藏数：id -> cnt"""
    if not station_ids:
        return {}
    with conn.cursor() as cur:
        cur.execute("""
            SELECT station_id, count(*) AS cnt
            FROM user_favorites
            WHERE station_id = ANY(%s)
            GROUP BY station_id
        """, (station_ids,))
        return {r[0]: r[1] for r in cur.fetchall()}


# ============================================================
# 分组引擎
# ============================================================

class DupFinder:
    """统一重复分组器：URL 归一键 + 归一名(名,国) 键做 union-find，附模糊候选。"""

    def __init__(self, rows, max_group=MAX_GROUP_SIZE,
                 fuzzy_days=FUZZY_DAYS, fuzzy_sim=FUZZY_SIM):
        self.rows = rows
        self.max_group = max_group
        self.fuzzy_days = fuzzy_days
        self.fuzzy_sim = fuzzy_sim
        self.cutoff = datetime.now() - timedelta(days=fuzzy_days)

        parent = {r["id"]: r["id"] for r in rows}

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        def union(a, b):
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

        url_index = defaultdict(list)
        name_index = defaultdict(list)
        self.url_keys = {}
        for r in rows:
            keys = set()
            for f in ("url", "url_resolved"):
                k = normalize_url(r.get(f))
                if k:
                    keys.add(k)
            self.url_keys[r["id"]] = frozenset(keys)
            for k in keys:
                url_index[k].append(r["id"])
            nm = normalize_name(r.get("name"))
            cc = (r.get("countrycode") or "").strip()
            if nm:
                name_index[(nm, cc)].append(r["id"])

        for ids in url_index.values():
            for i in ids[1:]:
                union(ids[0], i)
        for ids in name_index.values():
            for i in ids[1:]:
                union(ids[0], i)

        comps = defaultdict(list)
        for r in rows:
            comps[find(r["id"])].append(r)

        self.groups = []      # 全部 len>=2 的连通分量，keep 在首位
        self.oversized = []
        for comp in comps.values():
            if len(comp) < 2:
                continue
            comp.sort(key=_keep_key)
            self.groups.append(comp)
            if len(comp) > max_group:
                self.oversized.append(comp)
        self.groups.sort(key=len, reverse=True)

        # id -> 组成员集合（含超大组），用于同组排除与模糊候选过滤
        self.groups_map = {}
        for comp in self.groups:
            ids = frozenset(r["id"] for r in comp)
            for i in ids:
                self.groups_map[i] = ids

    def iter_groups(self):
        """产出自动归并组 (keep, merges)；超过 max_group 的超大组不产出"""
        for comp in self.groups:
            if len(comp) <= self.max_group:
                yield comp[0], comp[1:]

    def is_same_group(self, id_a, id_b):
        g = self.groups_map.get(id_a)
        return g is not None and id_b in g

    def fuzzy_candidates(self):
        """模糊重名对（只报告）：近 fuzzy_days 天新增 × 同国同首字桶 × sim>=fuzzy_sim。

        排除：同组成员（A/B 已抓）、URL 归一键有交集者。
        """
        recent = []
        for r in self.rows:
            t = r.get("created_at")
            if t is not None and t >= self.cutoff:
                recent.append(r)

        buckets = defaultdict(list)
        for r in self.rows:
            nm = normalize_name(r.get("name"))
            if not nm:
                continue
            buckets[((r.get("countrycode") or "").strip(), nm[:1])].append(r)

        seen = set()
        out = []
        for r in recent:
            nm = normalize_name(r.get("name"))
            if not nm:
                continue
            bkey = ((r.get("countrycode") or "").strip(), nm[:1])
            rkeys = self.url_keys.get(r["id"], frozenset())
            for o in buckets.get(bkey, ()):
                if o["id"] == r["id"]:
                    continue
                rk = (min(r["id"], o["id"]), max(r["id"], o["id"]))
                if rk in seen:
                    continue
                seen.add(rk)
                if self.is_same_group(r["id"], o["id"]):
                    continue
                if self.url_keys.get(o["id"], frozenset()) & rkeys:
                    continue
                onm = normalize_name(o.get("name"))
                if not onm:
                    continue
                s = similarity(nm, onm)
                if s >= self.fuzzy_sim:
                    out.append((s, r, o))
        out.sort(key=lambda t: (-t[0], t[1]["id"]))
        return out


# ============================================================
# 合并执行（语义照搬 dedup_stations.py.update_station_data，软删）
# ============================================================

def update_station_data(conn, keep_id, merge_ids):
    """合并数据到保留电台：clickcount 求和 / 补全空字段 / 收藏迁移 / 软删"""
    with conn.cursor() as cur:
        # 1. 合并 clickcount
        cur.execute("""
            UPDATE stations SET clickcount = (
                SELECT COALESCE(SUM(clickcount), 0) FROM stations
                WHERE id = ANY(%s)
            ) WHERE id = %s
        """, (merge_ids + [keep_id], keep_id))

        # 2. 补全空字段（供体取 merge_ids 中 clickcount/完整度最高的一条）
        cur.execute("""
            UPDATE stations SET
                country        = COALESCE(NULLIF(stations.country, ''), sub.country),
                countrycode    = COALESCE(NULLIF(stations.countrycode, ''), sub.countrycode),
                language       = COALESCE(NULLIF(stations.language, ''), sub.language),
                languagecodes  = COALESCE(NULLIF(stations.languagecodes, ''), sub.languagecodes),
                homepage       = COALESCE(NULLIF(stations.homepage, ''), sub.homepage),
                favicon        = COALESCE(NULLIF(stations.favicon, ''), sub.favicon),
                tags           = COALESCE(NULLIF(stations.tags, ''), sub.tags),
                url_resolved   = COALESCE(NULLIF(stations.url_resolved, ''), sub.url_resolved)
            FROM (
                SELECT
                    COALESCE(NULLIF(country, ''), '') as country,
                    COALESCE(NULLIF(countrycode, ''), '') as countrycode,
                    COALESCE(NULLIF(language, ''), '') as language,
                    COALESCE(NULLIF(languagecodes, ''), '') as languagecodes,
                    COALESCE(NULLIF(homepage, ''), '') as homepage,
                    COALESCE(NULLIF(favicon, ''), '') as favicon,
                    COALESCE(NULLIF(tags, ''), '') as tags,
                    COALESCE(NULLIF(url_resolved, ''), '') as url_resolved
                FROM stations WHERE id = ANY(%s)
                ORDER BY
                    CASE WHEN clickcount > 0 THEN 3
                         WHEN country != '' AND language != '' THEN 2
                         ELSE 1 END DESC,
                    clickcount DESC, id ASC
                LIMIT 1
            ) sub
            WHERE stations.id = %s
        """, (merge_ids, keep_id))

        # 3. 收藏迁移：先把不冲突的指向保留行，再删掉与保留行重复的收藏
        for del_id in merge_ids:
            cur.execute("""
                UPDATE user_favorites
                SET station_id = %s
                WHERE station_id = %s
                  AND NOT EXISTS (
                    SELECT 1 FROM user_favorites uf2
                    WHERE uf2.user_id = user_favorites.user_id
                      AND uf2.station_id = %s
                  )
            """, (keep_id, del_id, keep_id))
            cur.execute("""
                DELETE FROM user_favorites
                WHERE station_id = %s
                  AND EXISTS (
                    SELECT 1 FROM user_favorites uf2
                    WHERE uf2.user_id = user_favorites.user_id
                      AND uf2.station_id = %s
                  )
            """, (del_id, keep_id))

        # 4. 软删：从前端隐藏，记录保留可追溯/可恢复
        cur.execute("UPDATE stations SET is_active = FALSE WHERE id = ANY(%s)", (merge_ids,))


def dedup_batch(conn, pending, dry_run=False, show_favs=True, list_cap=LIST_CAP):
    """执行合并。pending: [(keep, merges), ...]。返回 (kept, removed, skipped_keep_ids)

    dry_run 只打印与计数，不写库；
    正式执行逐组提交（单组失败只回滚该组，不影响已成功的）。
    """
    kept, removed, skipped = 0, 0, []

    for idx, (keep, merges) in enumerate(pending):
        merge_ids = [r["id"] for r in merges]

        if dry_run:
            if idx < list_cap:
                fav_txt = ""
                if show_favs:
                    favs = get_favorites_for_stations(conn, [keep["id"]] + merge_ids)
                    if favs.get(keep["id"]):
                        fav_txt += f" [收藏:{favs[keep['id']]}]"
                    for did in merge_ids:
                        if favs.get(did):
                            fav_txt += f" [id={did}收藏:{favs[did]}]"
                logger.info("  [DRY-RUN] [%s] 保留 id=%s (clickcount=%s)%s -> 软删 %s",
                            (keep.get("name") or "")[:48], keep["id"],
                            keep.get("clickcount") or 0, fav_txt, merge_ids)
            elif idx == list_cap:
                logger.info(f"  [DRY-RUN] …其余 {len(pending) - list_cap} 组略（下方计数已包含）")
            kept += 1
            removed += len(merge_ids)
            continue

        try:
            update_station_data(conn, keep["id"], merge_ids)
            conn.commit()
            kept += 1
            removed += len(merge_ids)
            logger.info("  已合并 [%s]: 保留 id=%s, 软删 %d 条",
                        (keep.get("name") or "")[:48], keep["id"], len(merge_ids))
        except Exception as e:
            conn.rollback()
            logger.error("  处理组(keep=%s) 失败: %s", keep["id"], e)
            skipped.append(keep["id"])

    return kept, removed, skipped


# ============================================================
# selftest（纯分组逻辑，无 DB）
# ============================================================

def _selftest_rows():
    now = datetime.now()

    def row(i, name, url, cc, clk, ok=False, country="", language="",
            home="", fav="", tags="", bitrate=0, age_days=1):
        return {"id": i, "station_uuid": f"st-{i}", "name": name, "url": url,
                "url_resolved": None, "homepage": home, "favicon": fav,
                "country": country, "countrycode": cc, "state": "",
                "language": language, "languagecodes": "", "tags": tags,
                "codec": "MP3", "bitrate": bitrate, "hls": False,
                "clickcount": clk, "lastcheckok": ok, "delay_ms": 0,
                "created_at": now - timedelta(days=age_days),
                "updated_at": now - timedelta(days=age_days)}

    return [
        # WKTT：主机不同（gtaradio.net vs audio.gtaradio.net），URL 规则抓不到
        #       -> 名称归一规则抓（真实 10-24 案例改写）
        row(333792, "WKTT 106.6 (We Know The Truth)", "https://gtaradio.net/4/wktt",
            "US", 100, ok=True, country="United States", language="english", bitrate=128),
        row(333794, "WKTT 106.6 (We Know The Truth)", "https://audio.gtaradio.net/4/wktt",
            "US", 20),
        # ESKA2 Szczecin：同名同国（真实 10-25 案例改写）
        row(334921, "ESKA2 Szczecin", "https://ic1.smcdn.pl/1260-1.mp3",
            "PL", 50, ok=True, country="Poland", language="polish", bitrate=128),
        row(334948, "ESKA2 Szczecin", "https://smcdn.pl/", "PL", 0),
        # 下划线归一："Radio_X_2!" 与 "radio x 2" 应归一成同键（本次修复关键验证）
        row(111, "Radio_X_2!", "https://a.example/s1", "US", 3),
        row(112, "radio x 2", "https://b.example/s2", "US", 5),
        # 非重复对照组：同名但国家不同，不成组
        row(201, "Radio X", "https://c.example/1", "US", 9),
        row(202, "Radio X", "https://c.example/2", "JP", 9),
        # 模糊候选：同国、URL 不同、归一名相似度约 0.957 -> 只进报告
        row(301, "DISCO 80-90X", "https://disco-a.example/stream1",
            "FR", 12, ok=True, country="France", language="french", bitrate=128, age_days=0),
        row(302, "DISCO 80-90", "https://disco-b.example/stream2",
            "FR", 8, ok=True, country="France", language="french", bitrate=128, age_days=0),
    ]


def run_selftest():
    """无 DB 自检：归一化断言 + 分组断言 + keep 方向断言 + 模糊候选断言"""
    # 1) 归一化
    got = normalize_name("Rádio-X_2!")
    assert got == "radio x 2", f"normalize_name 下划线归一失败: {got!r}"
    assert normalize_name("ESKA2 Szczecin") == "eska2 szczecin"
    k1 = normalize_url("http://h.com:443/Stream/?token=x")
    k2 = normalize_url("HTTPS://H.com/stream")
    assert k1 == k2, f"URL 归一失败: {k1!r} vs {k2!r}"
    assert normalize_url("") is None
    assert normalize_url(None) is None
    assert normalize_url("https://h.com:8080/s") != normalize_url("https://h.com/s"), \
        "非默认端口不应剥掉"

    # 2) 分组
    finder = DupFinder(_selftest_rows())
    groups = list(finder.iter_groups())
    assert len(groups) == 3, \
        f"期望 3 组, 得 {len(groups)}: {[(g['name'], [m['name'] for m in ms]) for g, ms in groups]}"
    key_sets = {tuple(sorted([g["id"]] + [m["id"] for m in ms])) for g, ms in groups}
    assert (333792, 333794) in key_sets, f"WKTT 组缺失: {key_sets}"
    assert (334921, 334948) in key_sets, f"ESKA2 组缺失: {key_sets}"
    assert (111, 112) in key_sets, f"下划线归一组缺失: {key_sets}"

    # 3) keep 方向：clickcount 高者保留
    keeps = {g["id"]: [m["id"] for m in ms] for g, ms in groups}
    assert keeps.get(333792) == [333794], keeps
    assert keeps.get(334921) == [334948], keeps
    assert keeps.get(112) == [111], keeps

    # 4) 同名不同国不成组
    for keep, merges in groups:
        ids = [keep["id"]] + [m["id"] for m in merges]
        assert 201 not in ids and 202 not in ids, f"201/202 误成组: {ids}"

    # 5) 模糊候选：仅 DISCO 一对（WKTT/ESKA2/下划线组已被 A/B 命中应被排除）
    cands = finder.fuzzy_candidates()
    assert len(cands) == 1, [(round(s, 3), a["id"], b["id"]) for s, a, b in cands]
    s, a, b = cands[0]
    assert {a["id"], b["id"]} == {301, 302}, (a["id"], b["id"])
    assert 0.90 <= s < 1.0, s

    logger.info("=" * 60)
    logger.info("SELFTEST ✅ 全部通过")
    logger.info("  归一化 6 项断言 / 分组 3 组 (WKTT·ESKA2·下划线) / keep 方向 3 项")
    logger.info(f"  模糊候选 1 对 (DISCO, sim={s:.3f}) 且同组对已正确排除")
    logger.info("=" * 60)


# ============================================================
# main
# ============================================================

def main():
    parser = argparse.ArgumentParser(
        description='BR 电台去重 · 严格版（URL归一 + 归一名同国 + 模糊候选）')
    parser.add_argument('--force', action='store_true', help='自动执行，不交互确认')
    parser.add_argument('--dry-run', action='store_true', help='仅预览清单，不写库')
    parser.add_argument('--name', help='只处理归一名等于该值的组')
    parser.add_argument('--min-dupes', type=int, default=2, help='组内最少成员数（默认2）')
    parser.add_argument('--recent', type=int, help='只并入包含近 N 天新增电台的组')
    parser.add_argument('--max-group', type=int, default=MAX_GROUP_SIZE,
                        help=f'超大组保险阈值（默认{MAX_GROUP_SIZE}，只告警不归并）')
    parser.add_argument('--fuzzy-days', type=int, default=FUZZY_DAYS,
                        help=f'模糊候选扫描近 N 天新增（默认{FUZZY_DAYS}）')
    parser.add_argument('--fuzzy-sim', type=float, default=FUZZY_SIM,
                        help=f'模糊候选相似度阈值（默认{FUZZY_SIM}）')
    parser.add_argument('--fuzzy-out', help='模糊候选明细输出文件路径')
    parser.add_argument('--no-fuzzy', action='store_true', help='本轮不做模糊候选报告')
    parser.add_argument('--skip-risky', action='store_true',
                        help='跳过混合名且含多个URL归一键的风险组（留待人工审阅）')
    parser.add_argument('--selftest', action='store_true', help='本地纯逻辑自检（无 DB）')
    args = parser.parse_args()

    if args.selftest:
        run_selftest()
        return

    get_conn = _import_get_conn()
    if get_conn is None:
        logger.error("找不到可用的 db_config.get_conn（本地自检请加 --selftest）")
        sys.exit(1)

    logger.info("=" * 60)
    logger.info("BR 电台去重 · 严格版")
    logger.info(f"  模式: {'DRY-RUN(不执行)' if args.dry_run else '正式执行'}")
    if args.recent:
        logger.info(f"  范围: 只并入包含近 {args.recent} 天新增电台的组")
    if args.name:
        logger.info(f"  过滤: 归一名 = {normalize_name(args.name)!r}")
    if args.skip_risky:
        logger.info("  过滤: 跳过混合名且含多个URL键的风险组（保留人工审阅）")
    if args.force:
        logger.info("  确认: 自动执行")
    logger.info("=" * 60)

    try:
        conn = get_conn()
    except Exception as e:
        logger.error(f"DB 连接失败: {e}")
        sys.exit(1)

    try:
        logger.info("正在加载全库活跃电台 …")
        rows = load_rows(conn)
        logger.info(f"  活跃电台 {len(rows)} 条")
        if not rows:
            logger.info("无需处理")
            return

        finder = DupFinder(rows, max_group=args.max_group,
                           fuzzy_days=args.fuzzy_days, fuzzy_sim=args.fuzzy_sim)

        pending = [(c[0], c[1:]) for c in finder.groups if len(c) <= args.max_group]
        if args.min_dupes > 2:
            pending = [(k, m) for (k, m) in pending if 1 + len(m) >= args.min_dupes]
        if args.recent:
            cutoff = datetime.now() - timedelta(days=args.recent)
            pending = [(k, m) for (k, m) in pending
                       if any(r.get("created_at") and r["created_at"] >= cutoff
                              for r in [k] + m)]
        if args.name:
            target = normalize_name(args.name)
            pending = [(k, m) for (k, m) in pending
                       if any(normalize_name(r.get("name")) == target for r in [k] + m)]

        if args.skip_risky:
            def _risky(kp, mg):
                comp = [kp] + mg
                # 名称互相不同的混合组（不是同名变体）
                if len({normalize_name(r.get("name")) for r in comp}) <= 1:
                    return False
                # 组内出现多个不同的URL归一键（同键重复除外）
                ks = set()
                for r in comp:
                    ks |= finder.url_keys.get(r["id"], frozenset())
                return len(ks) > 1
            _g_before = len(pending)
            _rows_before = sum(1 + len(m) for _, m in pending)
            pending = [(k, m) for (k, m) in pending if not _risky(k, m)]
            logger.info("  跳过风险组（混合名+多URL键）: %d 组 / %d 行",
                        _g_before - len(pending), _rows_before - sum(1 + len(m) for _, m in pending))

        total_cleanup = sum(len(m) for _, m in pending)
        n_oversized = len(finder.oversized)
        n_oversized_rows = sum(len(c) for c in finder.oversized)
        logger.info(f"找到 {len(finder.groups)} 组重复")
        logger.info(f"本轮将清理 {total_cleanup} 条（{len(pending)} 组）"
                    f"；超大组 {n_oversized} 组（{n_oversized_rows} 条）仅告警不动")
        for comp in finder.oversized[:5]:
            names = [(r.get("name") or "")[:24] for r in comp[:4]]
            logger.info(f"    [超大组 {len(comp)} 人] names={names} …")

        logger.info("\n重复最多的 TOP 10:")
        for keep, merges in pending[:10]:
            logger.info("  [%s] 保留 id=%s (clickcount=%s) -> 软删 %s",
                        (keep.get("name") or "")[:48], keep["id"],
                        keep.get("clickcount") or 0, [r["id"] for r in merges])

        kept = removed = 0
        skipped = []

        if args.dry_run:
            show_favs = len(pending) <= 60
            kept, removed, skipped = dedup_batch(
                conn, pending, dry_run=True, show_favs=show_favs)
        else:
            if not args.force:
                ans = input(f"\n将软删 {total_cleanup} 条记录（{len(pending)} 组），"
                            f"确认执行? [y/N]: ").strip().lower()
                if ans not in ("y", "yes"):
                    logger.info("已取消")
                    return
            logger.info("\n开始归并 …")
            kept, removed, skipped = dedup_batch(conn, pending, dry_run=False)
            logger.info(f"\n去重完成: {kept} 组合并, {removed} 条软删")
            if skipped:
                logger.warning(f"  失败组 keep_ids={skipped}")

        # ---- 规则 C：模糊候选（只报告，不归并）----
        if not args.no_fuzzy:
            if args.dry_run:
                cand_finder = finder  # 未写库，直接用原快照
            else:
                # 正式跑后重载快照，避免报告里混进刚被合并的台
                logger.info("重载活跃电台以生成模糊候选 …")
                cand_finder = DupFinder(load_rows(conn), max_group=args.max_group,
                                        fuzzy_days=args.fuzzy_days,
                                        fuzzy_sim=args.fuzzy_sim)
            cands = cand_finder.fuzzy_candidates()
            logger.info(f"模糊候选: {len(cands)} 对（仅报告，未合并）")
            for s, a, b in cands[:20]:
                logger.info("  [模糊候选] sim=%.2f id=%s %s <-> id=%s %s",
                            s, a["id"], (a.get("name") or "")[:32],
                            b["id"], (b.get("name") or "")[:32])
            fuzzy_out = args.fuzzy_out or os.path.join(_here, "fuzzy_candidates_latest.txt")
            try:
                lines = [
                    f"BR 电台模糊重名候选 · 生成于 {datetime.now():%Y-%m-%d %H:%M:%S}",
                    f"扫描: 近 {args.fuzzy_days} 天新增 × 同国同首字桶 · "
                    f"阈值 {args.fuzzy_sim} · 共 {len(cands)} 对（仅报告，未归并）",
                    "",
                ]
                for s, a, b in cands:
                    lines.append(f"sim={s:.3f}  #{a['id']} {(a.get('name') or '')[:48]} "
                                 f"[{(a.get('countrycode') or '')[:4]}] clk={a.get('clickcount') or 0}")
                    lines.append(f"        vs #{b['id']} {(b.get('name') or '')[:48]} "
                                 f"[{(b.get('countrycode') or '')[:4]}] clk={b.get('clickcount') or 0}")
                with open(fuzzy_out, "w", encoding="utf-8") as f:
                    f.write("\n".join(lines) + "\n")
                logger.info(f"候选明细已写入 {fuzzy_out}")
            except Exception as e:
                logger.warning(f"候选明细写入失败({fuzzy_out}): {e}")

        if args.dry_run:
            logger.info("[DRY-RUN] 结束，未对数据库做任何修改")

    finally:
        conn.close()


if __name__ == '__main__':
    main()
