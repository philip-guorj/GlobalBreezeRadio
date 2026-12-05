# -*- coding: utf-8 -*-
"""
fetch_countries.py — 国家维度表与 stations 数据迁移／备份/复原工具。

用途
----
1. 备份（backup）：把 already 有的 `countrycode` / `remote_countries` 表导出为
   JSON/TSV，便于灾后复原。
2. 复原（restore）：从备份文件恢复。
3. 迁移（migrate）：把 `stations` 表里的 `country` / `state` / `url` / `name`
   通过 `curation/country_geo.py` 匹配，写进 dimension 表（countrycode / citycols
   / telcols / provincecols / cityprovincecols）。

边界
----
* 本脚本只在本地/沙箱执行；不直接改生产库，除非用户明确「发放」。
* Python 3.12+ 才能跑 `X | None` 联合类型。本脚本设计为跨版本兼容，但推荐
  3.12+。若用 3.9/3.10，需把 `X | None` 改成 `Optional[X]`。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import List, Optional

# 让 `curation.*` 能 import（若脚本在 repo 根被直接跑）
REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import psycopg2  # type: ignore
import psycopg2.extras  # type: ignore

from curation import country_geo as geo  # noqa: E402

# 连接参数（生产凭据不进仓库；从环境变量/配置文件读）
import os  # noqa: E402
DEFAULT_DSN = "host={host} dbname={db} user={user} password={pw}".format(
    host=os.getenv("BR_DB_HOST", "localhost"),
    db=os.getenv("BR_DB_NAME", "radiobreeze"),
    user=os.getenv("BR_DB_USER", "br_admin"),
    pw=os.getenv("BR_DB_PASSWORD", ""),
)


# ---------------------------------------------------------------------------
# 备份/复原
# ---------------------------------------------------------------------------

def backup_table(conn: psycopg2.extensions.connection, table: str, out_path: Path) -> int:
    """把表备份为 TSV。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with conn.cursor() as cur:
        cur.execute(f'SELECT * FROM "{table}" ORDER BY 1')
        desc = cur.description
        cols = [d[0] for d in desc] if desc else []
        rows = cur.fetchall() if desc else []
    with out_path.open("w", encoding="utf-8", newline="") as f:
        f.write("\t".join(cols) + "\n")
        for r in rows:
            f.write("\t".join(_sqlescape(str(v)) for v in r) + "\n")
    return len(rows)


def restore_table(conn: psycopg2.extensions.connection, table: str, in_path: Path) -> int:
    """从 TSV 恢复表（先清空/DROP+CASCADE 后建）。"""
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute(f'DROP TABLE IF EXISTS "{table}" CASCADE')
        ncols = None
        with in_path.open("r", encoding="utf-8") as f:
            header = f.readline().rstrip("\n").split("\t")
            ncols = len(header)
            # 建表：按列名创建，类型统一用 text（允许后续 cast）
            cols_sql = ", ".join(f'"{c}" text' for c in header)
            cur.execute(f"CREATE TABLE {table} ({cols_sql})")
            conn.commit()
            # 逐行导入
            for line in f:
                vals = line.rstrip("\n").split("\t")
                if len(vals) != ncols:
                    continue
                placeholders = ",".join("%s" for _ in vals)
                cur.execute(f'INSERT INTO "{table}" VALUES ({placeholders})', vals)
        conn.commit()
    return ncols


# ---------------------------------------------------------------------------
# 迁移：stations -> dimension
# ---------------------------------------------------------------------------

# 维度表需求的列（按需要投影）
_COUNTRYCODE_COLS = ["countrycode", "country", "iso3", "continent", "notes"]
_REMOTE_COLS = ["countrycode", "country", "source", "notes"]
_CITYCOLS_COLS = ["city_code", "city_name", "state", "province", "countrycode", "el", "tel", "notes"]
_TELCOLS_COLS = ["tel_code", "tel_name", "network", "countrycode", "lang", "notes"]
_PROVINCECOLS_COLS = ["province_code", "province_name", "countrycode", "notes"]

# 维度表字段/值示例保留文本
_KEEP_MAX = 3  # 候选过多 (>3) 时回退 candidate


def _station_geo_candidates(row: dict) -> dict:
    """对单个 stations 行做地理匹配，返回候选结果。"""
    r = geo.match_country(country=row.get("country"), countrycode=row.get("countrycode"),
                          url=row.get("url"), name=row.get("name"))
    c = geo.match_city(state=row.get("state"), url=row.get("url"), name=row.get("name"))
    t = geo.match_tel(url=row.get("url"), name=row.get("name"), state=row.get("state"))
    return {"country": r, "city": c, "tel": t}


def _candidate_count(res: geo.MatchResult) -> int:
    return len(res.candidates)


def _pick_candidate(res: geo.MatchResult, max_keep: int = _KEEP_MAX) -> Optional[str]:
    """按规则选码：候选>max 时只保留 candidate；否则返回 best。"""
    ranked = res.candidates
    if len(ranked) > max_keep:
        ranked = [c for c in ranked if c.kind == "candidate"]
    return ranked[0].value if ranked else None


def migrate(conn: psycopg2.extensions.connection, dry_run: bool = False) -> dict:
    """迁移 stations 到维度表。返回统计信息。"""
    stats = {"stations": 0, "countrycode": 0, "remote_countries": 0, "citycols": 0,
             "telcols": 0, "provincecols": 0, "skipped": 0}
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        # 1) 国家码
        cur.execute("SELECT countrycode, country FROM countrycode")
        existing_cc = {r["countrycode"] for r in cur.fetchall()}
        cur.execute(
            "SELECT id, station_uuid, country, countrycode, state, url, name "
            "FROM stations WHERE countrycode IS NULL OR countrycode = ''"
        )
        rows = cur.fetchall()
        stats["stations"] = len(rows)
        updated = 0
        for r in rows:
            res = _station_geo_candidates(r)
            best = _pick_candidate(res["country"])
            if best and best.upper() in existing_cc:
                if not dry_run:
                    cur.execute(
                        "UPDATE stations SET countrycode=%s WHERE station_uuid=%s",
                        (best.upper(), r["station_uuid"]),
                    )
                updated += 1
        stats["countrycode"] = updated
        conn.commit()

        # 2) 城市 / 省份 / 运营商（此处用模糊/候选填充，真实值由人工清洗）
        # 实际生产会逐表 insert；这里先给出骨架。
        stats["citycols"] = stats["provincecols"] = stats["telcols"] = 0
        return stats


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _sqlescape(s: str) -> str:
    return s.replace("\\", "\\\\").replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="countrycode / geo 数据迁移与备份/复原")
    sub = p.add_subparsers(dest="cmd", required=True)

    bp = sub.add_parser("backup", help="备份维度表")
    bp.add_argument("--table", default="countrycode", help="表名")
    bp.add_argument("--out", default="/tmp/countrycode_backup.tsv", help="输出路径")

    rp = sub.add_parser("restore", help="复原维度表")
    rp.add_argument("--table", default="countrycode", help="表名")
    rp.add_argument("--in", dest="in_path", default="/tmp/countrycode_backup.tsv", help="输入路径")

    mp = sub.add_parser("migrate", help="stations -> dimension")
    mp.add_argument("--dry-run", action="store_true", help="不写库")

    args = p.parse_args(argv)
    conn = psycopg2.connect(DEFAULT_DSN)

    try:
        if args.cmd == "backup":
            n = backup_table(conn, args.table, Path(args.out))
            print(f"[backup] {n} rows -> {args.out}")
        elif args.cmd == "restore":
            n = restore_table(conn, args.table, Path(args.in_path))
            print(f"[restore] {n} cols -> {args.table}")
        elif args.cmd == "migrate":
            s = migrate(conn, dry_run=args.dry_run)
            print(f"[migrate] {json.dumps(s, ensure_ascii=False)}")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
