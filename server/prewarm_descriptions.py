"""热门电台 AI 简介预热（2026-11-12）。

用法（沙箱 API 主机 /home/ubuntu/dev 下）：
    python3 prewarm_descriptions.py --limit 100          # 预热热门 100 台（zh）
    python3 prewarm_descriptions.py --limit 100 --lang en
    python3 prewarm_descriptions.py --limit 10 --dry-run

说明：
- 按 clickcount 取热门台，跳过 30 天内已有有效同语种简介的台；
- 与 /api/v1/ai/describe 同一管线（ai_service.describe + 清洗 + 语言 JSON 合并落库）；
- 只生成内容，不改表结构；生成失败/为空直接跳过，由接口层元数据兜底保证不缺文案。
"""
import argparse
import json
import re
import time

import psycopg2.extras

from ai_service import ai_service, _strip_describe_noise, _clean_subtitle
from db_config import get_conn

_SPLIT = re.compile(r"[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}", re.IGNORECASE)


def _build_info(st, lang):
    delay = st.get("delay_ms") or 0
    if lang == "en":
        return (f"Name: {st['name']}\nCountry: {st.get('country','')}\nLanguage: {st.get('language','')}\n"
                f"Tags: {st.get('tags','')}\nCodec: {st.get('codec','')} {st.get('bitrate','')}kbps\nDelay: {delay}ms")
    return (f"名称: {st['name']}\n国家: {st.get('country','')}\n语言: {st.get('language','')}\n"
            f"标签: {st.get('tags','')}\n编码: {st.get('codec','')} {st.get('bitrate','')}kbps\n延迟: {delay}ms")


def _parse(raw):
    if not raw:
        return "", ""
    parts = _SPLIT.split(raw, 1)
    if len(parts) == 2:
        return _clean_subtitle(parts[0]), _strip_describe_noise(parts[1])
    return "", _strip_describe_noise(raw)


def _fresh(cached_desc, cached_at, lang):
    """30 天内已有有效同语种简介 → 跳过。"""
    if not cached_desc or not cached_at:
        return False
    try:
        if (time.time() - cached_at.timestamp()) > 30 * 86400:
            return False
        m = json.loads(cached_desc)
        v = m.get(lang) if isinstance(m, dict) else None
    except (ValueError, TypeError):
        v = cached_desc if lang == "zh" and re.search(r"[\u4e00-\u9fff]", cached_desc or "") else None
    if not isinstance(v, str) or not v.strip():
        return False
    if lang == "zh":
        zh = len(re.findall(r"[\u4e00-\u9fff]", v))
        return zh / max(len(v), 1) >= 0.30
    return True


def _save(conn, uid, lang, raw):
    with conn.cursor() as cur:
        desc_map = {}
        cur.execute("SELECT description FROM station_schedules WHERE station_uuid = %s", (uid,))
        old = cur.fetchone()
        if old and old[0]:
            try:
                parsed = json.loads(old[0])
                if isinstance(parsed, dict):
                    desc_map = parsed
            except (ValueError, TypeError):
                has_zh = bool(re.search(r"[\u4e00-\u9fff]", old[0]))
                desc_map["zh" if has_zh else "en"] = old[0]
        desc_map[lang] = raw
        cur.execute("""
            INSERT INTO station_schedules (station_uuid, description, programs, timezone, source, created_at, updated_at)
            VALUES (%s, %s, '[]'::jsonb, '', 'ai_describe_prewarm', NOW(), NOW())
            ON CONFLICT (station_uuid) DO UPDATE SET
                description = EXCLUDED.description,
                updated_at = NOW()
        """, (uid, json.dumps(desc_map, ensure_ascii=False)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=100)
    ap.add_argument("--lang", default="zh")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--sleep", type=float, default=0.3)
    args = ap.parse_args()

    conn = get_conn()
    ok = skipped = empty = 0
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT s.station_uuid::text AS uid, s.name, s.country, s.language, s.tags,
                       s.codec, s.bitrate, s.delay_ms, ss.description AS cached_desc, ss.updated_at AS cached_at
                FROM stations s
                LEFT JOIN station_schedules ss ON ss.station_uuid::text = s.station_uuid::text
                WHERE s.is_active = true
                ORDER BY s.clickcount DESC NULLS LAST
                LIMIT %s
            """, (args.limit * 5,))
            rows = cur.fetchall()
        for row in rows:
            if ok >= args.limit:
                break
            st = dict(row)
            if _fresh(st.get("cached_desc"), st.get("cached_at"), args.lang):
                skipped += 1
                continue
            if args.dry_run:
                print(f"[dry] {st['name']} ({st['uid']})")
                ok += 1
                continue
            try:
                raw = ai_service.describe(_build_info(st, args.lang), lang=args.lang)
            except Exception as e:
                raw = ""
                print(f"[error] {st['name']}: {e}")
            _sub, desc = _parse(raw)
            if not desc:
                empty += 1
                print(f"[empty] {st['name']}")
                continue
            if not raw:
                continue
            _save(conn, st["uid"], args.lang, raw)
            conn.commit()
            ok += 1
            print(f"[ok {ok}] {st['name']}")
            time.sleep(args.sleep)
    finally:
        conn.close()
    print(f"PREWARM_DONE ok={ok} skipped={skipped} empty={empty} lang={args.lang}")


if __name__ == "__main__":
    main()

