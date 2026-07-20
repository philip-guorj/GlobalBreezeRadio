"""
epg_adapters.py — 电台"正在播放"适配器系统

架构：
  ┌─────────────────────────────────────────┐
  │  get_now_playing(url, station_id)       │
  │  ├── Layer 1: ICY 元数据（所有电台）      │
  │  ├── Layer 2: Station Adapter（已知大台） │
  │  └── → 返回 {title, artist?, song?}     │
  └─────────────────────────────────────────┘

新增适配器：
  1. 在 _ADAPTERS 字典中注册 station_id → 函数
  2. 函数签名: async def adapter(station_id) → dict | None
"""

import logging
import re
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

# ============================================================
# 适配器接口
# ============================================================

# 已知 station_id → 适配器函数映射
# key 为 radio-browser 中的 station name 或 station_uuid，不区分大小写
_ADAPTERS = {}


def register(station_id: str):
    """装饰器：注册适配器"""
    def wrapper(func):
        _ADAPTERS[station_id.lower()] = func
        return func
    return wrapper


async def get_now_playing(url: str, station_name: str = "") -> Optional[dict]:
    """
    主入口：先 ICY，再尝试适配器 fallback
    返回 {title, artist?, song?, source} 或 None
    """
    result = None

    # Layer 1: ICY 元数据（已有逻辑，在此跳过，由调用方控制）
    # Layer 2: Station Adapter
    if station_name:
        adapter = _find_adapter(station_name)
        if adapter:
            try:
                result = await adapter(station_name)
                if result and result.get("title"):
                    result["source"] = result.get("source", "adapter")
                    return result
            except Exception as e:
                logger.warning(f"[epg] adapter failed for {station_name}: {e}")

    return result


def _find_adapter(station_name: str):
    """模糊匹配适配器"""
    key = station_name.lower().strip()
    # 精确匹配
    if key in _ADAPTERS:
        return _ADAPTERS[key]
    # 部分匹配
    for adapter_key, adapter_func in _ADAPTERS.items():
        if adapter_key in key or key in adapter_key:
            return adapter_func
    return None


# ============================================================
# BBC 适配器
# ============================================================

# BBC Sounds 服务 ID → 显示名称映射
_BBC_STATIONS = {
    "bbc_world_service": "World Service",
    "bbc_radio_four": "BBC Radio 4",
    "bbc_radio_five_live": "BBC Radio 5 Live",
    "bbc_radio_one": "BBC Radio 1",
    "bbc_radio_two": "BBC Radio 2",
    "bbc_radio_three": "BBC Radio 3",
    "bbc_radio_four_extra": "BBC Radio 4 Extra",
    "bbc_radio_six_music": "BBC 6 Music",
    "bbc_asian_network": "BBC Asian Network",
    "bbc_radio_one_xtra": "BBC 1Xtra",
    "bbc_radio_scotland": "BBC Radio Scotland",
    "bbc_radio_nan_gaidheal": "BBC Radio nan Gàidheal",
    "bbc_radio_wales": "BBC Radio Wales",
    "bbc_radio_cymru": "BBC Radio Cymru",
    "bbc_radio_ulster": "BBC Radio Ulster",
    "bbc_radio_foyle": "BBC Radio Foyle",
    "bbc_radio_london": "BBC Radio London",
    # 别名（radio-browser 中的站名）
    "bbc world service": "bbc_world_service",
    "bbc radio 4": "bbc_radio_four",
    "bbc radio 5 live": "bbc_radio_five_live",
}


@register("bbc_world_service")
@register("bbc_radio_four")
@register("bbc_radio_five_live")
@register("bbc_radio_one")
@register("bbc_radio_two")
@register("bbc_radio_three")
@register("bbc_radio_four_extra")
@register("bbc_radio_six_music")
@register("bbc_asian_network")
@register("bbc_radio_scotland")
@register("bbc_radio_ulster")
@register("bbc_radio_wales")
@register("bbc_radio_cymru")
async def _bbc_adapter(station_name: str) -> Optional[dict]:
    """
    BBC 适配器：抓取 BBC 节目表页面，解析当前节目。

    支持电台（有公开节目表页面）：
    - BBC Radio 1/2/3/4/5L/6M/4X/Asian Network
    - BBC 地方台（Scotland/Wales/Ulster 等）
    - ❌ BBC World Service（无公开节目表）
    """
    from datetime import datetime, timezone
    from bs4 import BeautifulSoup

    # BBC 服务 ID → 节目表 URL 映射（已知可用的）
    _SCHEDULE_URLS = {
        "bbc_radio_three": "https://www.bbc.co.uk/schedules/p00fzl8t",  # ✅ confirmed
        "bbc_radio_four": "https://www.bbc.co.uk/schedules/p00fzl8u",   # TODO: verify
        "bbc_radio_five_live": "https://www.bbc.co.uk/schedules/p00fzl8v",  # TODO: verify
        "bbc_radio_six_music": "https://www.bbc.co.uk/schedules/p00fzl8w",
        "bbc_radio_four_extra": "https://www.bbc.co.uk/schedules/p00fzl8x",
        "bbc_asian_network": "https://www.bbc.co.uk/schedules/p00fzl90",
        "bbc_radio_scotland": "https://www.bbc.co.uk/schedules/p00fzl93",
        "bbc_radio_nan_gaidheal": "https://www.bbc.co.uk/schedules/p00fzl94",
        "bbc_radio_wales": "https://www.bbc.co.uk/schedules/p00fzl95",
        "bbc_radio_cymru": "https://www.bbc.co.uk/schedules/p00fzl96",
        "bbc_radio_ulster": "https://www.bbc.co.uk/schedules/p00fzl97",
        "bbc_radio_foyle": "https://www.bbc.co.uk/schedules/p00fzl98",
        "bbc_radio_london": "https://www.bbc.co.uk/schedules/p00fzl99",
    }

    sid = _resolve_bbc_sid(station_name)
    schedule_url = _SCHEDULE_URLS.get(sid)
    if not schedule_url:
        logger.debug(f"[bbc] no schedule URL for {sid}")
        return None

    try:
        timeout = httpx.Timeout(8.0, connect=5.0, read=6.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            resp = await client.get(
                schedule_url,
                headers={"User-Agent": "Mozilla/5.0 (compatible; BreezeRadio/4.4.32)"}
            )
            if resp.status_code != 200:
                return None

            html = resp.text
            soup = BeautifulSoup(html, "html.parser")
            now = datetime.now(timezone.utc)

            # 解析节目时间表：查找 h3（时间）→ h4（节目名）对
            current_programme = None
            current_time_str = None
            best_diff = float("inf")

            for h3 in soup.find_all("h3"):
                time_text = h3.get_text(strip=True)
                # 时间格式如 "01:00" 或 "13:00"
                if not time_text or not _is_time_str(time_text):
                    continue

                # 找同容器内的下一个 h4（find_next 搜索所有后继节点）
                h4 = h3.find_next("h4") if h3 else None
                if not h4:
                    continue
                prog_name = h4.get_text(strip=True)
                if not prog_name:
                    continue

                # 解析时间
                try:
                    parts = time_text.split(":")
                    prog_hour, prog_min = int(parts[0]), int(parts[1])
                    prog_dt = now.replace(hour=prog_hour, minute=prog_min, second=0, microsecond=0)
                except (ValueError, IndexError):
                    continue

                # 计算与当前时间的距离
                diff = (prog_dt - now).total_seconds()
                if diff < 0:
                    # 已播过 → 记录最近的过去节目
                    if abs(diff) < best_diff:
                        best_diff = abs(diff)
                        current_programme = prog_name
                        current_time_str = time_text
                elif diff < 7200:  # 接下来 2 小时内 → 当前或即将
                    if abs(diff) < best_diff:
                        best_diff = abs(diff)
                        current_programme = prog_name
                        current_time_str = time_text

            if current_programme:
                return {
                    "title": current_programme,
                    "time": current_time_str,
                    "source": "bbc_schedule"
                }

            return None

    except Exception as e:
        logger.warning(f"[bbc] schedule error for {sid}: {e}")
        return None


def _resolve_bbc_sid(station_name: str) -> str:
    """将电台名称转为 BBC 服务 ID"""
    key = station_name.lower().strip()
    if key in _BBC_STATIONS:
        resolved = _BBC_STATIONS[key]
        if resolved.startswith("bbc_"):
            return resolved
    if not key.startswith("bbc_"):
        return f"bbc_{key}"
    return key


def _is_time_str(s: str) -> bool:
    """检查字符串是否为 HH:MM 格式"""
    return bool(re.match(r'^\d{1,2}:\d{2}$', s))


def _clean_html(text: str) -> str:
    """去除 HTML 标签，清理空白"""
    text = re.sub(r'<[^>]+>', '', text)
    text = re.sub(r'\s+', ' ', text).strip()
    return text
