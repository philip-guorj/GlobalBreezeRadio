"""
BBC EPG 节目表获取模块 — 从 BBC Schedules 页面 JSON-LD 提取全量节目表

用法：
    python3 -c "from epg_bbc import fetch_bbc_schedule; import asyncio; print(asyncio.run(fetch_bbc_schedule()))"
"""
import asyncio
import json
import logging
import re
from datetime import datetime, timezone
from typing import Optional

import httpx

logger = logging.getLogger("epg_bbc")

# BBC 服务 ID → 节目表 URL（与 epg_adapters.py 一致）
# 注：radio2(p00fzl8s), radio4(p00fzl8u), foyle(p00fzl98) 已迁移至 React SPA，暂无服务端数据
BBC_SCHEDULE_URLS = {
    "bbc_radio_one":      "https://www.bbc.co.uk/schedules/p00fzl8r",
    "bbc_radio_three":    "https://www.bbc.co.uk/schedules/p00fzl8t",
    "bbc_radio_five_live":"https://www.bbc.co.uk/schedules/p00fzl8v",
    "bbc_radio_six_music":"https://www.bbc.co.uk/schedules/p00fzl8w",
    "bbc_radio_four_extra":"https://www.bbc.co.uk/schedules/p00fzl8x",
    "bbc_asian_network":  "https://www.bbc.co.uk/schedules/p00fzl90",
    "bbc_radio_scotland": "https://www.bbc.co.uk/schedules/p00fzl93",
    "bbc_radio_nan_gaidheal":"https://www.bbc.co.uk/schedules/p00fzl94",
    "bbc_radio_wales":    "https://www.bbc.co.uk/schedules/p00fzl95",
    "bbc_radio_cymru":    "https://www.bbc.co.uk/schedules/p00fzl96",
    "bbc_radio_ulster":   "https://www.bbc.co.uk/schedules/p00fzl97",
    "bbc_radio_foyle":    "https://www.bbc.co.uk/schedules/p00fzl98",
    "bbc_radio_london":   "https://www.bbc.co.uk/schedules/p00fzl99",
    # NOTE: BBC World Service has no public schedule page; will return 404
}

# Radio-Browser 站名 → BBC 服务 ID
BBC_STATION_MAP = {
    "bbc radio 1": "bbc_radio_one",
    "bbc radio 2": "bbc_radio_two",
    "bbc radio 3": "bbc_radio_three",
    "bbc radio 4": "bbc_radio_four",
    "bbc radio 5 live": "bbc_radio_five_live",
    "bbc 6 music": "bbc_radio_six_music",
    "bbc radio 4 extra": "bbc_radio_four_extra",
    "bbc asian network": "bbc_asian_network",
    "bbc radio scotland": "bbc_radio_scotland",
    "bbc radio nan gaidheal": "bbc_radio_nan_gaidheal",
    "bbc radio wales": "bbc_radio_wales",
    "bbc radio cymru": "bbc_radio_cymru",
    "bbc radio ulster": "bbc_radio_ulster",
    "bbc radio foyle": "bbc_radio_foyle",
    "bbc radio london": "bbc_radio_london",
    "bbc world service": "bbc_world_service",
    "bbc world service (english)": "bbc_world_service",
}


def resolve_service_id(station_name: str) -> Optional[str]:
    """根据电台名查找 BBC 服务 ID"""
    key = station_name.lower().strip()
    if key in BBC_STATION_MAP:
        return BBC_STATION_MAP[key]
    for k, v in BBC_STATION_MAP.items():
        if k in key or key in k:
            return v
    return None


async def fetch_bbc_schedule(station_name: str, date_str: Optional[str] = None) -> Optional[dict]:
    """
    抓取 BBC 电台某天的完整节目表（返回 JSON-LD 解析结果）
    
    Args:
        station_name: Radio-Browser 中的站名（如 "BBC Radio 1"）
        date_str: 日期 "YYYY-MM-DD"，默认今天
    
    Returns:
        { station_name, programs: [{title, start, end, description, series}], timezone }
    """
    sid = resolve_service_id(station_name)
    if not sid:
        logger.debug(f"[bbc] 无法识别 BBC 电台: {station_name}")
        return None
    
    base_url = BBC_SCHEDULE_URLS.get(sid)
    if not base_url:
        return None
    
    if date_str:
        url = f"{base_url}/{date_str}"
    else:
        url = base_url
    
    try:
        timeout = httpx.Timeout(10.0, connect=5.0, read=8.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            resp = await client.get(url, headers={
                "User-Agent": "Mozilla/5.0 (compatible; BreezeRadio/4.7.3)"
            })
            if resp.status_code != 200:
                logger.warning(f"[bbc] {url} 返回 {resp.status_code}")
                return None
            
            html = resp.text
            return _parse_bbc_jsonld(html, station_name, sid)
    
    except Exception as e:
        logger.warning(f"[bbc] 抓取失败 {station_name}: {e}")
        return None


def _parse_bbc_jsonld(html: str, station_name: str, sid: str) -> dict:
    """从 BBC schedules 页面提取 JSON-LD 节目数据"""
    programs = []
    seen = set()
    
    # 提取所有 JSON-LD 块
    for match in re.finditer(
        r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>',
        html, re.DOTALL
    ):
        raw = match.group(1).strip()
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        
        # 处理 @graph 数组
        items = data.get("@graph", [data]) if isinstance(data, dict) else []
        for item in items:
            if not isinstance(item, dict):
                continue
            if item.get("@type") != "RadioEpisode":
                continue
            
            title = item.get("name", "").strip()
            if not title:
                continue
            
            pub = item.get("publication", {})
            start_str = pub.get("startDate", "")
            end_str = pub.get("endDate", "")
            desc = item.get("description", "").strip()
            series = item.get("partOfSeries", {})
            series_name = series.get("name", "") if isinstance(series, dict) else ""
            
            if not start_str or not end_str:
                continue
            
            # 去重
            dedup_key = f"{start_str}|{title}"
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            
            programs.append({
                "title": title,
                "start": start_str,
                "end": end_str,
                "description": desc[:200] if desc else "",
                "series": series_name,
            })
    
    # 排序
    programs.sort(key=lambda p: p["start"])
    
    return {
        "station_name": station_name,
        "sid": sid,
        "programs": programs,
        "timezone": "Europe/London",
        "count": len(programs),
    }


async def fetch_all_bbc_schedules(date_str: Optional[str] = None) -> list:
    """抓取所有已知 BBC 电台的节目表"""
    results = []
    for sname in BBC_STATION_MAP:
        logger.info(f"[bbc] 抓取 {sname}...")
        r = await fetch_bbc_schedule(sname, date_str)
        if r and r["programs"]:
            results.append(r)
            logger.info(f"  → {r['count']} 个节目")
        await asyncio.sleep(0.5)  # Rate limit
    return results


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    r = asyncio.run(fetch_bbc_schedule("BBC Radio 3"))
    if r:
        print(json.dumps(r, indent=2, ensure_ascii=False)[:2000])
