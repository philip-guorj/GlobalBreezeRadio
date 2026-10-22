"""
BR 电台简介闲时预热（Cache Warming）— 每天凌晨低峰期增量预热热门电台简介

目的：
  80% 的收听集中在 20% 的热门电台。在 AI 用量低谷（凌晨）提前把「常听电台」的
  简介生成好并写入 station_schedules.description 缓存，用户打开播放页时直接命中
  缓存（毫秒级返回），无需在高峰期实时等待 AI，也避免高峰期 AI 上游拥堵/限流。

策略：
  1. 候选集（并集，去重）：
       - 近 N 天收听时长 Top（默认 7 天 Top 300）
       - 收藏数 Top（默认 Top 100）
       - 内置备用电台（builtin_stations.json，若可读）
  2. 增量幂等：只处理「该语言简介缺失 / 已失效（超 30 天）」的电台，
     已有有效缓存的直接跳过，因此首日补齐后每天通常只需几分钟。
  3. 串行 + 节流：逐个生成、逐个落库，每次调用间 sleep（默认 2.5s），
     避免触发上游 RPM/TPM 限流；连续失败达阈值自动熔断休眠。
  4. 写入格式与 api_server 完全一致：description 存 JSON 字典
     {"zh": "字幕\\n---sep---\\n正文", "en": "..."}，各语言独立互不覆盖。

用法：
  python3 warmup_station_descriptions.py                # 默认预热 Top300 + 收藏Top100（zh）
  python3 warmup_station_descriptions.py --limit 50     # 本轮最多处理 50 个
  python3 warmup_station_descriptions.py --langs zh,en  # 中英文都预热
  python3 warmup_station_descriptions.py --dry-run      # 只看计划，不调用 AI、不落库

crontab（每天 03:30，低峰期）：
  30 3 * * * /usr/bin/python3 /home/ubuntu/radio/backend/warmup_station_descriptions.py >> /var/log/br-desc-warmup.log 2>&1
"""
import argparse
import json
import logging
import os
import re
import sys
import time
from datetime import datetime

import psycopg2
import psycopg2.extras

# 平级导入（兼容本地 server/ 目录与服务器 /home/ubuntu/radio/backend/ 平级布局）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from db_config import get_conn
from ai_service import ai_service

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("warmup_describe")

# 与 api_server.py 读侧缓存 TTL 保持一致（30 天）：超过此天数的缓存视同失效，需要重新预热
CACHE_DAYS = 30

# builtin_stations.json 候选路径（线上 / 本地）
_BUILTIN_PATHS = (
    "/var/www/breezeradio/www/builtin_stations.json",
    "/var/www/breezeradio/builtin_stations.json",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "www", "builtin_stations.json"),
)


# ----------------------------------------------------------
# 候选电台：常听 = 近 N 天收听时长 Top + 收藏 Top + 内置备用电台
# ----------------------------------------------------------
def get_duration_top(limit: int, days: int) -> list[str]:
    """按近 N 天收听时长排序的电台 UUID（匿名 + 登录合并，与 /api/v1/stations/top 同源逻辑）"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT s.station_uuid::text AS station_uuid
                FROM (
                    SELECT station_id, duration FROM listening_anon_log
                    WHERE played_at > NOW() - (%s || ' days')::interval
                    UNION ALL
                    SELECT station_id, duration FROM user_history
                    WHERE played_at > NOW() - (%s || ' days')::interval
                ) d
                JOIN stations s ON d.station_id = s.id
                WHERE s.is_active = true AND s.station_uuid IS NOT NULL
                GROUP BY s.station_uuid
                ORDER BY COALESCE(SUM(d.duration), 0) DESC
                LIMIT %s
            """, (str(days), str(days), limit))
            return [r[0] for r in cur.fetchall()]
    finally:
        conn.close()


def get_favorite_top(limit: int) -> list[str]:
    """按收藏数排序的电台 UUID"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT s.station_uuid::text AS station_uuid
                FROM user_favorites f
                JOIN stations s ON f.station_id = s.id
                WHERE s.is_active = true AND s.station_uuid IS NOT NULL
                GROUP BY s.station_uuid
                ORDER BY COUNT(*) DESC
                LIMIT %s
            """, (limit,))
            return [r[0] for r in cur.fetchall()]
    finally:
        conn.close()


def get_builtin_uuids() -> list[str]:
    """内置备用电台的 UUID（文件不可读时静默返回空列表）"""
    for p in _BUILTIN_PATHS:
        p = os.path.abspath(p)
        if not os.path.exists(p):
            continue
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            out = []
            for s in data.get("data", []):
                u = (s or {}).get("station_uuid")
                if u:
                    out.append(u)
            logger.info(f"内置备用电台: {len(out)} 个（来源 {p}）")
            return out
        except Exception as e:
            logger.warning(f"读取内置电台文件失败 {p}: {e}")
    logger.warning("未找到 builtin_stations.json，跳过内置电台候选")
    return []


def get_candidates(top_n: int, fav_n: int, days: int) -> list[str]:
    """候选 UUID 并集（保持优先级顺序：收听 Top → 收藏 Top → 内置）"""
    ordered: list[str] = []
    seen: set[str] = set()

    for label, uuids in (
        (f"近 {days} 天收听 Top{top_n}", get_duration_top(top_n, days) if top_n > 0 else []),
        (f"收藏 Top{fav_n}", get_favorite_top(fav_n) if fav_n > 0 else []),
        ("内置备用电台", get_builtin_uuids()),
    ):
        new = [u for u in uuids if u and u not in seen]
        for u in new:
            seen.add(u)
            ordered.append(u)
        logger.info(f"  {label}: {len(new)} 个新候选（累计 {len(ordered)}）")

    return ordered


# ----------------------------------------------------------
# 缓存读取 / 有效性判断（与 api_server 读侧规则一致）
# ----------------------------------------------------------
def _lang_value_valid(raw_map: dict, lang: str) -> bool:
    """判断缓存字典中该语言的值是否有效（zh 要求中文占比 >= 30%）"""
    v = raw_map.get(lang)
    if not isinstance(v, str) or not v.strip():
        return False
    if lang == "zh":
        zh = len(re.findall(r"[\u4e00-\u9fff]", v))
        if zh / max(len(v), 1) < 0.30:
            return False
    return True


def get_existing_cache(uuids: list[str]) -> dict[str, tuple[dict, object]]:
    """批量读取已有缓存，返回 {uuid: (desc_map, updated_at)}"""
    if not uuids:
        return {}
    conn = get_conn()
    try:
        out: dict[str, tuple[dict, object]] = {}
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT station_uuid, description, updated_at
                FROM station_schedules
                WHERE station_uuid = ANY(%s) AND description != ''
            """, (uuids,))
            for row in cur.fetchall():
                raw = row["description"] or ""
                desc_map = {}
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        desc_map = parsed
                    else:
                        raise ValueError
                except (ValueError, TypeError):
                    # 旧版纯文本缓存：按内容语言归入对应语言键
                    has_zh = bool(re.search(r"[\u4e00-\u9fff]", raw))
                    desc_map = {"zh" if has_zh else "en": raw}
                out[row["station_uuid"]] = (desc_map, row["updated_at"])
        return out
    finally:
        conn.close()


def needs_warmup(desc_map: dict, updated_at, lang: str) -> bool:
    """该语言是否需要预热：缺失/无效，或缓存已超过 CACHE_DAYS 天"""
    if not _lang_value_valid(desc_map, lang):
        return True
    if not updated_at:
        return True
    try:
        age = (datetime.now() - updated_at).total_seconds()
    except Exception:
        return True
    return age > CACHE_DAYS * 86400


# ----------------------------------------------------------
# 电台信息拼装（与 api_server.ai_describe 完全一致的字段格式）
# ----------------------------------------------------------
def build_station_info(station: dict, lang: str) -> str:
    delay_ms = station.get("delay_ms", 0) or 0
    if lang == "en":
        return (
            f"Name: {station['name']}\n"
            f"Country: {station.get('country', '')}\n"
            f"Language: {station.get('language', '')}\n"
            f"Tags: {station.get('tags', '')}\n"
            f"Codec: {station.get('codec', '')} {station.get('bitrate', '')}kbps\n"
            f"Delay: {delay_ms}ms"
        )
    return (
        f"名称: {station['name']}\n"
        f"国家: {station.get('country', '')}\n"
        f"语言: {station.get('language', '')}\n"
        f"标签: {station.get('tags', '')}\n"
        f"编码: {station.get('codec', '')} {station.get('bitrate', '')}kbps\n"
        f"延迟: {delay_ms}ms"
    )


def get_station_rows(uuids: list[str]) -> list[dict]:
    """按 UUID 取回电台基础字段（保持候选集顺序）"""
    if not uuids:
        return []
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT station_uuid::text AS station_uuid, name, country, language, tags, codec, bitrate, delay_ms
                FROM stations
                WHERE station_uuid::text = ANY(%s) AND is_active = true
            """, (uuids,))
            by_uuid = {r["station_uuid"]: dict(r) for r in cur.fetchall()}
        return [by_uuid[u] for u in uuids if u in by_uuid]
    finally:
        conn.close()


# ----------------------------------------------------------
# 落库（与 api_server 写侧完全一致的 JSON 按语言合并 upsert）
# ----------------------------------------------------------
def save_description(station_uuid: str, lang: str, raw: str) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            desc_map = {}
            cur.execute("SELECT description FROM station_schedules WHERE station_uuid = %s", (station_uuid,))
            old_row = cur.fetchone()
            if old_row and old_row[0]:
                old_raw = old_row[0]
                try:
                    parsed = json.loads(old_raw)
                    if isinstance(parsed, dict):
                        desc_map = parsed
                except (ValueError, TypeError):
                    has_zh = bool(re.search(r"[\u4e00-\u9fff]", old_raw))
                    desc_map = {"zh" if has_zh else "en": old_raw}
            desc_map[lang] = raw
            cur.execute("""
                INSERT INTO station_schedules (station_uuid, description, programs, timezone, source, created_at, updated_at)
                VALUES (%s, %s, '[]'::jsonb, '', 'ai_describe', NOW(), NOW())
                ON CONFLICT (station_uuid) DO UPDATE SET
                    description = EXCLUDED.description,
                    updated_at = NOW()
            """, (station_uuid, json.dumps(desc_map, ensure_ascii=False)))
        conn.commit()
        return True
    except Exception as e:
        conn.rollback()
        logger.warning(f"  ⚠️ [warmup] 缓存写入失败 {station_uuid}/{lang}: {e}")
        return False
    finally:
        conn.close()


# ----------------------------------------------------------
# 主流程
# ----------------------------------------------------------
def main():
    parser = argparse.ArgumentParser(description="BR 电台简介闲时预热")
    parser.add_argument("--top", type=int, default=300, help="近 N 天收听时长 Top 数量（默认 300，0=不参与）")
    parser.add_argument("--favs", type=int, default=100, help="收藏数 Top 数量（默认 100，0=不参与）")
    parser.add_argument("--days", type=int, default=7, help="收听统计回看天数（默认 7）")
    parser.add_argument("--langs", type=str, default="zh", help="预热语言，逗号分隔（默认 zh）")
    parser.add_argument("--limit", type=int, default=0, help="本轮最多生成 N 个（默认 0=不限）")
    parser.add_argument("--sleep", type=float, default=2.5, help="每次 AI 调用之间的间隔秒数（默认 2.5）")
    parser.add_argument("--max-minutes", type=float, default=0, help="本轮最长运行分钟数（默认 0=不限）")
    parser.add_argument("--dry-run", action="store_true", help="只输出计划，不调用 AI、不落库")
    args = parser.parse_args()

    langs = [x.strip() for x in args.langs.split(",") if x.strip()]

    print("=" * 56)
    print("BR 电台简介闲时预热 (Cache Warming) v1.0")
    print("=" * 56)
    logger.info(f"参数: top={args.top} favs={args.favs} days={args.days} langs={langs} "
                f"limit={args.limit or '不限'} sleep={args.sleep}s dry_run={args.dry_run}")

    if not ai_service.available():
        logger.error("AI 服务不可用，请检查 API 配置（BR_AI_* 环境变量）")
        return 1

    logger.info(f"AI Provider 调度链: {' → '.join(ai_service._ordered_names)}")

    # 1) 候选集
    logger.info("【1/3】汇总常听电台候选...")
    candidates = get_candidates(args.top, args.favs, args.days)
    if not candidates:
        logger.info("没有候选电台，退出")
        return 0

    # 2) 过滤出需要预热的（缺失 / 失效 / 过期）
    logger.info("【2/3】筛选缺失简介的电台（增量幂等）...")
    rows = get_station_rows(candidates)
    cache = get_existing_cache([r["station_uuid"] for r in rows])

    todo: list[tuple[dict, str]] = []
    already = 0
    for r in rows:
        uuid = r["station_uuid"]
        desc_map, updated_at = cache.get(uuid, ({}, None))
        for lang in langs:
            if needs_warmup(desc_map, updated_at, lang):
                todo.append((r, lang))
            else:
                already += 1

    logger.info(f"候选电台 {len(rows)} 个，任务对 {len(todo)} 个待生成，{already} 个已命中有效缓存")
    if not todo:
        logger.info("全部已预热，无需处理 ✅")
        return 0

    if args.limit > 0:
        todo = todo[:args.limit]
        logger.info(f"按 --limit 截取前 {len(todo)} 个")

    if args.dry_run:
        logger.info("[dry-run] 待生成清单：")
        for r, lang in todo[:50]:
            logger.info(f"  - [{lang}] {r['name']} ({r['station_uuid']})")
        if len(todo) > 50:
            logger.info(f"  ... 其余 {len(todo) - 50} 个省略")
        return 0

    # 3) 串行生成 + 节流 + 熔断
    logger.info("【3/3】开始串行预热（含节流保护）...")
    started = time.time()
    ok = fail = 0
    consec_fail = 0

    for i, (r, lang) in enumerate(todo, 1):
        if args.max_minutes > 0 and (time.time() - started) / 60.0 >= args.max_minutes:
            logger.info(f"达到 --max-minutes {args.max_minutes} 分钟上限，提前收工")
            break

        uuid = r["station_uuid"]
        info = build_station_info(r, lang)
        t0 = time.time()
        try:
            raw = ai_service.describe(info, lang=lang)
        except Exception as e:
            raw = None
            logger.warning(f"  ❌ [{i}/{len(todo)}] {r['name']} 调用异常: {e}")

        dt = time.time() - t0
        if raw:
            saved = save_description(uuid, lang, raw)
            if saved:
                ok += 1
                consec_fail = 0
                subtitle = raw.split("---sep---")[0].strip().replace("\n", " ")[:28]
                logger.info(f"  ✅ [{i}/{len(todo)}] [{lang}] {r['name']} ({dt:.1f}s) 字幕: {subtitle}")
            else:
                fail += 1
                consec_fail += 1
        else:
            fail += 1
            consec_fail += 1
            logger.warning(f"  ⚠️ [{i}/{len(todo)}] [{lang}] {r['name']} 生成失败（{dt:.1f}s）")

        # 熔断：连续失败达 3 次，说明上游可能整体限流/故障，休眠后继续
        if consec_fail >= 3:
            logger.warning("连续失败 3 次，休眠 60s 后再继续（规避上游限流）")
            time.sleep(60)
            consec_fail = 0
        elif i < len(todo):
            time.sleep(args.sleep)

    elapsed = time.time() - started
    print("=" * 56)
    print(f"完成！成功 {ok} 个，失败 {fail} 个，耗时 {elapsed / 60:.1f} 分钟")
    print("=" * 56)
    return 0


if __name__ == "__main__":
    sys.exit(main())
