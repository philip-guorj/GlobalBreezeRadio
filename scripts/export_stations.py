#!/usr/bin/env python3
"""
寰宇听风 · stations 筛选导出 → 电台工坊可接受格式

只读查询 radiobreeze.stations，按 语种/国家/标签/质量/出声 筛选，
导出成「电台工坊」可直接导入的 JSON / CSV 离线文件。

隔离原则（Route A）：
  - 本脚本只「离线导出文件」，电台工坊 App 不连本库、不继承目录、不共享账号。
  - 策展责任落在「你筛选并导出文件」这一步（可控、可下架），不写进 App 代码。
  - 优先导出低商业性类型（新闻/谈话/地方台）；流行乐台版权方最活跃，谨慎。

用法（库在服务器，经 ssh_client 只读执行 psql）：
  /usr/bin/python3 scripts/export_stations.py --lang en --format json
  /usr/bin/python3 scripts/export_stations.py --country US --min-quality 70 \
      --audio-ok --limit 500 --out exports/rw-us.json
  /usr/bin/python3 scripts/export_stations.py --tag news --format csv --out exports/news.csv
  /usr/bin/python3 scripts/export_stations.py --lang zh --dry-run   # 只看 SQL

输出列（对齐电台工坊 engine/m3u-parse.js 的 normalizeEntry 可识别字段）：
  name url country countrycode language tags stream_type codec bitrate
  favicon homepage quality_score audio_ok hls
  其中 url = url_resolved 优先，回退 url。
"""
import argparse
import base64
import csv
import datetime
import json
import os
import sys

# ssh_client 在 scripts/ 下，无论从哪调用都保证可导入
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
try:
    from scripts.ssh_client import get_ssh_client, run
except Exception:
    from ssh_client import get_ssh_client, run

DB = "radiobreeze"

# 导出列（顺序固定，本地按序解析）；前 11 列是电台工坊核心可识别字段
COLUMNS = [
    "name", "url", "country", "countrycode", "language", "tags",
    "stream_type", "codec", "bitrate", "favicon", "homepage",
    "quality_score", "audio_ok", "hls",
]

# SELECT 子句（列序 == COLUMNS）；json_build_object 打包成单列 JSON，
# 规避 psql 多列分隔符歧义（name 可能含 | / 换行等），本地逐行 json.loads 最稳。
_SELECT = (
    "json_build_object("
    "'name',COALESCE(name,''),"
    "'url',COALESCE(NULLIF(url_resolved,''),url,''),"
    "'country',COALESCE(country,''),"
    "'countrycode',COALESCE(countrycode,''),"
    "'language',COALESCE(language,''),"
    "'tags',COALESCE(tags,''),"
    "'stream_type',COALESCE(stream_type,''),"
    "'codec',COALESCE(codec,''),"
    "'bitrate',COALESCE(bitrate,0),"
    "'favicon',COALESCE(favicon,''),"
    "'homepage',COALESCE(homepage,''),"
    "'quality_score',COALESCE(quality_score,0),"
    "'audio_ok',COALESCE(audio_ok,FALSE),"
    "'hls',COALESCE(hls,0)"
    ")"
)


def _esc(v):
    """SQL 字符串字面量转义（单引号翻倍）"""
    return str(v).replace("'", "''")


def build_where(args):
    parts = []
    if args.active_only:
        parts.append("is_active=TRUE")
    if args.lang:
        # language 存 'English'/'english'，languagecodes 存 'en' → 前缀双匹配
        parts.append(
            "(language ILIKE '%s%%' OR languagecodes ILIKE '%s%%')"
            % (_esc(args.lang), _esc(args.lang))
        )
    if args.country:
        # 国家名模糊 + countrycode 精确
        parts.append(
            "(country ILIKE '%%%s%%' OR countrycode ILIKE '%s')"
            % (_esc(args.country), _esc(args.country.upper()))
        )
    if args.tag:
        parts.append("tags ILIKE '%%%s%%'" % _esc(args.tag))
    if args.min_quality is not None:
        parts.append("quality_score >= %d" % int(args.min_quality))
    if args.audio_ok:
        parts.append("audio_ok=TRUE")
    return " AND ".join(parts)


def build_sql(args):
    where = build_where(args) or "TRUE"
    # 默认排序：出声优先 + 高质量优先（导出更适合直接用的台）
    order = "\nORDER BY (audio_ok=TRUE) DESC, quality_score DESC NULLS LAST"
    limit = "\nLIMIT %d" % int(args.limit) if args.limit else ""
    return "SELECT %s\nFROM stations\nWHERE %s%s%s" % (_SELECT, where, order, limit)


def fetch_rows(args):
    """经 SSH 在服务器只读执行 SQL，返回 dict 列表。
    每行是一个 json_build_object 产出的 JSON 对象（本地 json.loads），
    用 base64 管道传 SQL，规避引号注入 + 多列分隔符歧义。"""
    client = get_ssh_client()
    sql = build_sql(args)
    b64 = base64.b64encode(sql.encode("utf-8")).decode("ascii")
    # json_build_object 输出是含换行的 pretty JSON → 必须 -t(只数据)+单列，避免列头/tab 干扰
    remote = 'echo "%s" | base64 -d | sudo -u postgres psql -X -d %s -At' % (b64, DB)
    out, err = run(client, remote, timeout=args.timeout)
    client.close()
    if err and "ERROR" in err:
        raise SystemExit("psql 执行失败:\n" + err)
    rows = []
    for line in out.split("\n"):
        line = line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        # 规整键序 + 补默认值（保持与 COLUMNS 对齐）
        rec = {c: obj.get(c, "") for c in COLUMNS}
        rows.append(rec)
    return rows


def to_json(rows, args, meta):
    payload = {"source": meta["source"], "exported_at": meta["exported_at"],
               "filters": meta.get("filters", {}), "count": len(rows), "stations": rows}
    return json.dumps(payload, ensure_ascii=False, indent=2)


def to_csv(rows, args, meta):
    import io
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    writer.writerow(COLUMNS)
    for r in rows:
        writer.writerow([str(r.get(c, "")) for c in COLUMNS])
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser(description="寰宇听风 stations 筛选导出 → 电台工坊可接受格式")
    ap.add_argument("--lang", help="语种前缀，如 en / zh / de（匹配 language 或 languagecodes）")
    ap.add_argument("--country", help="国家名或国家码，如 US / 美国")
    ap.add_argument("--tag", help="标签子串，如 news / jazz")
    ap.add_argument("--min-quality", type=float, help="quality_score 下限（0-100）")
    ap.add_argument("--audio-ok", action="store_true", help="只要出声验证通过(audio_ok=TRUE)的台")
    ap.add_argument("--include-inactive", action="store_true", help="包含已下架(is_active=FALSE)台（默认只导 active）")
    ap.add_argument("--limit", type=int, help="最多导出条数")
    ap.add_argument("--format", choices=["json", "csv"], default="json", help="输出格式（默认 json）")
    ap.add_argument("--out", help="输出文件路径（默认打印到 stdout）")
    ap.add_argument("--timeout", type=int, default=120, help="远程查询超时秒（默认 120）")
    ap.add_argument("--dry-run", action="store_true", help="只打印 SQL，不连库不导出")
    args = ap.parse_args()
    args.active_only = not args.include_inactive

    if args.dry_run:
        print("-- dry-run，将执行的 SQL：\n")
        print(build_sql(args))
        return

    print("… 连库只读查询 stations（%d 条件）…" % (1 + sum(bool(x) for x in
          [args.lang, args.country, args.tag, args.min_quality, args.audio_ok, args.active_only])))
    rows = fetch_rows(args)
    print("✅ 取到 %d 台" % len(rows))
    if not rows:
        print("（筛选无结果，换个条件试试）")
        return

    meta = {
        "source": "globalbreeze-radio/radiobreeze.stations",
        "exported_at": datetime.datetime.now().isoformat(timespec="seconds"),
        "filters": {k: v for k, v in
                    [("lang", args.lang), ("country", args.country), ("tag", args.tag),
                     ("min_quality", args.min_quality), ("audio_ok", args.audio_ok)] if v},
    }
    content = to_json(rows, args, meta) if args.format == "json" else to_csv(rows, args, meta)

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(content)
        print("已写入 %s（在电台工坊「导入清单」选择该文件）" % args.out)
    else:
        print(content)
    print("\n提示：把导出文件在「电台工坊 → 导入清单」导入即可；优先选新闻/谈话/地方台，流行乐台谨慎。")


if __name__ == "__main__":
    main()
