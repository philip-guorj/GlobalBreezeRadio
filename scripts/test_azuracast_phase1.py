#!/usr/bin/env python3
"""Test Phase 1 v2: verify AzuraCast detection with location field + listen_url matching"""
import sys, os, json, asyncio
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))
import httpx
from urllib.parse import urlparse as _urlparse

_AZURACAST_CACHE: dict[str, dict] = {}

async def test_azura_cast(url: str) -> dict | None:
    """Mirror of the corrected _try_azura_cast logic"""
    parsed = _urlparse(url)
    hostname = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    cache_key = f"{hostname}:{port}"

    print(f"[TEST] URL: {url}")
    print(f"  -> hostname={hostname}, port={port}")

    cached = _AZURACAST_CACHE.get(cache_key)
    web_url: str | None = cached.get("web_url") if cached else None

    if not web_url:
        status_url = f"{parsed.scheme}://{hostname}:{port}/status-json.xsl"
        print(f"[TEST] Checking: {status_url}")
        try:
            timeout = httpx.Timeout(8.0, connect=5.0)
            async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
                resp = await client.get(status_url, headers={"User-Agent": "BreezeRadio/4.4.32"})
                print(f"  -> status: {resp.status_code}")
                if resp.status_code != 200:
                    return None
                data = resp.json()
                icestats = data.get("icestats") or {}

                location = (icestats.get("location") or "").strip()
                print(f"  -> location: {location!r}")
                if location.lower() != "azuracast":
                    print(f"  [FAIL] not AzuraCast (location={location!r})")
                    return None

                api_host = icestats.get("host", "").strip() or hostname
                web_url = f"{parsed.scheme}://{api_host}"
                print(f"  [OK] AzuraCast detected! web_url={web_url}")
                _AZURACAST_CACHE[cache_key] = {"web_url": web_url}
        except Exception as e:
            print(f"  [FAIL] detection error: {e}")
            return None

    if not web_url:
        return None

    try:
        np_url = f"{web_url}/api/nowplaying"
        print(f"[TEST] Fetching: {np_url}")
        timeout = httpx.Timeout(8.0, connect=5.0)
        async with httpx.AsyncClient(timeout=timeout, verify=False) as client:
            resp = await client.get(np_url, headers={"User-Agent": "BreezeRadio/4.4.32"})
            print(f"  -> status: {resp.status_code}")
            if resp.status_code != 200:
                return None

            stations_list = resp.json()
            print(f"  -> {len(stations_list)} station(s)")

            for st in stations_list:
                listen_url = (st.get("station") or {}).get("listen_url", "") or ""
                print(f"    station={st.get('station',{}).get('name','?')}, listen_url={listen_url}")
                if listen_url.rstrip("/") == url.rstrip("/"):
                    np_data = st.get("now_playing") or {}
                    song = np_data.get("song") or {}
                    title = song.get("title", "") or ""
                    artist = song.get("artist", "") or ""
                    print(f"    [OK] matched! title={title!r}, artist={artist!r}")
                    if title:
                        result = {
                            "title": f"{artist} - {title}" if artist else title,
                            "artist": artist,
                            "song": title,
                            "source": "azuracast",
                        }
                        print(f"    Result: {json.dumps(result, ensure_ascii=False)}")
                        return result
            print(f"  [FAIL] no station matched listen_url={url}")
    except Exception as e:
        print(f"  [FAIL] nowplaying error: {e}")

    return None


async def main():
    test_urls = [
        "https://azuracast.vibesounds.in:8010/radio.mp3",
    ]

    for url in test_urls:
        print("\n" + "=" * 60)
        result = await test_azura_cast(url)
        print(f"\n{'[OK]' if result else '[FAIL]'} Result: {result}")
        print("=" * 60)

    print(f"\nCache: {json.dumps(_AZURACAST_CACHE, ensure_ascii=False)}")


if __name__ == "__main__":
    asyncio.run(main())
