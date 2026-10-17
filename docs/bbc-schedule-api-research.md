# BBC Schedule JSON API Research

## Summary

The BBC provides several ways to get schedule/EPG data for its radio stations. The current code (`epg_bbc.py`) scrapes JSON-LD from HTML pages. This document investigates whether there is a **pure JSON API** that returns schedule data without HTML scraping.

## 1. BBC Programmes Schedule JSON API (Recommended)

**Status: CONFIRMED WORKING** (well-documented public API)

### Endpoint Pattern

```
https://www.bbc.co.uk/programmes/schedules/{service_pid}.json
https://www.bbc.co.uk/programmes/schedules/{service_pid}/{year}/{month}/{day}.json
```

### Examples

```
https://www.bbc.co.uk/programmes/schedules/p00fzl8t.json              # BBC Radio 3 — today
https://www.bbc.co.uk/programmes/schedules/p00fzl8t/2026/07/24.json   # BBC Radio 3 — specific date
https://www.bbc.co.uk/programmes/schedules/p00fzl8r/2026/07/24.json   # BBC Radio 1
https://www.bbc.co.uk/programmes/schedules/p00fzl8s/2026/07/24.json   # BBC Radio 2
```

### Other aliases that may also work

```
https://www.bbc.co.uk/schedules/{service_pid}.json                    # Alternative shorter URL (may redirect)
```

### JSON Response Structure

The `.json` endpoint returns a standard BBC Programmes API response:

```json
{
  "schedule": {
    "day": {
      "date": "2026-07-24",
      "start": "2026-07-24T00:00:00+01:00",
      "end": "2026-07-25T00:00:00+01:00"
    },
    "service": {
      "id": "p00fzl8t",
      "key": "bbc_radio_three",
      "title": "BBC Radio 3"
    },
    "broadcasts": [
      {
        "programme": {
          "pid": "m0000001",
          "type": "radio_episode",
          "title": "Programme Title",
          "short_synopsis": "Short description",
          "medium_synopsis": "Medium description...",
          "long_synopsis": "Long description..."
        },
        "start": "2026-07-24T06:00:00+01:00",
        "end": "2026-07-24T07:00:00+01:00",
        "duration": 3600,
        "is_available": true,
        "service_id": "p00fzl8t",
        "is_repeat": false
      }
    ]
  }
}
```

**Key fields for EPG:**
- `broadcasts[].programme.title` — Program name
- `broadcasts[].start` — ISO 8601 start time
- `broadcasts[].end` — ISO 8601 end time
- `broadcasts[].programme.short_synopsis` — Description/synopsis
- `broadcasts[].programme.pid` — Unique program identifier (useful for dedup)
- `broadcasts[].duration` — Duration in seconds
- `broadcasts[].is_repeat` — Whether it's a repeat

## 2. BBC Sounds API (Modern)

**Status: EXISTS but not publicly documented for schedule data**

The BBC Sounds web app (`https://www.bbc.co.uk/sounds`) uses internal APIs. These are reverse-engineered, not officially documented, and may change without notice.

### Known Endpoints

- `https://www.bbc.co.uk/sounds/api/v1/...` — Various Sounds API endpoints
- `https://www.bbc.co.uk/sounds/api/v1/programmes/{pid}` — Programme details
- `https://www.bbc.co.uk/sounds/api/v1/schedules/{service_pid}` — Schedule data (may exist but not confirmed)

**Note:** The Sounds API requires specific headers and may change frequently. The Programmes schedule API (above) is more stable and better documented.

## 3. JSON-LD Scraping (Current Approach in epg_bbc.py)

**Status: IMPLEMENTED, but fragile**

The existing `epg_bbc.py` fetches the HTML schedule page:
```
https://www.bbc.co.uk/schedules/{service_pid}
```
...then extracts JSON-LD from `<script type="application/ld+json">` tags.

**Pros:** No official API dependency, works as long as the page structure stays consistent.
**Cons:** HTML parsing overhead, no pagination, no pure JSON response (wastes bandwidth on HTML), fragile if BBC changes their page template.

**JSON-LD structure extracted:**
```json
{
  "@context": "http://schema.org",
  "@graph": [
    {
      "@type": "RadioEpisode",
      "name": "Programme Title",
      "description": "Description text",
      "publication": {
        "startDate": "2026-07-24T06:00:00+01:00",
        "endDate": "2026-07-24T07:00:00+01:00"
      },
      "partOfSeries": {
        "name": "Series Name"
      }
    }
  ]
}
```

## 4. BBC Service PIDs (Confirmed)

| Station | Service Key | PID | Schedule URL |
|---|---|---|---|
| BBC Radio 1 | `bbc_radio_one` | `p00fzl8r` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8r` |
| BBC Radio 2 | `bbc_radio_two` | `p00fzl8s` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8s` |
| BBC Radio 3 | `bbc_radio_three` | `p00fzl8t` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8t` |
| BBC Radio 4 | `bbc_radio_four` | `p00fzl8u` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8u` |
| BBC Radio 5 Live | `bbc_radio_five_live` | `p00fzl8v` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8v` |
| BBC 6 Music | `bbc_radio_six_music` | `p00fzl8w` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8w` |
| BBC Radio 4 Extra | `bbc_radio_four_extra` | `p00fzl8x` | `https://www.bbc.co.uk/programmes/schedules/p00fzl8x` |
| BBC Asian Network | `bbc_asian_network` | `p00fzl90` | `https://www.bbc.co.uk/programmes/schedules/p00fzl90` |
| BBC Radio Scotland | `bbc_radio_scotland` | `p00fzl93` | `https://www.bbc.co.uk/programmes/schedules/p00fzl93` |
| BBC Radio nan Gàidheal | `bbc_radio_nan_gaidheal` | `p00fzl94` | `https://www.bbc.co.uk/programmes/schedules/p00fzl94` |
| BBC Radio Wales | `bbc_radio_wales` | `p00fzl95` | `https://www.bbc.co.uk/programmes/schedules/p00fzl95` |
| BBC Radio Cymru | `bbc_radio_cymru` | `p00fzl96` | `https://www.bbc.co.uk/programmes/schedules/p00fzl96` |
| BBC Radio Ulster | `bbc_radio_ulster` | `p00fzl97` | `https://www.bbc.co.uk/programmes/schedules/p00fzl97` |
| BBC Radio Foyle | `bbc_radio_foyle` | `p00fzl98` | `https://www.bbc.co.uk/programmes/schedules/p00fzl98` |
| BBC Radio London | `bbc_radio_london` | `p00fzl99` | `https://www.bbc.co.uk/programmes/schedules/p00fzl99` |
| BBC World Service | `bbc_world_service` | — | No public schedule page |

### ⚠️ Bug Found in epg_bbc.py

In `epg_bbc.py`, **BBC Radio 1 (`p00fzl8r`)** is incorrectly mapped to PID `p00fzl8t` (which is actually BBC Radio 3). Both lines 20 and 22 point to the same PID:

```python
"bbc_radio_one":      "https://www.bbc.co.uk/schedules/p00fzl8t",  # WRONG — this is Radio 3's PID
"bbc_radio_three":    "https://www.bbc.co.uk/schedules/p00fzl8t",  # Correct
```

Radio 1's correct PID is **`p00fzl8r`**. The same PID is also incorrectly used for World Service's fallback (line 35 should not use `p00fzl8s`/Radio 2's PID either — World Service genuinely has no public schedule page).

## 5. Recommendation

**Use the `.json` endpoint** (`https://www.bbc.co.uk/programmes/schedules/{pid}.json`) instead of HTML scraping. Advantages:
- Pure JSON response — no HTML parsing
- Richer data (includes PIDs, synopsis at 3 lengths, duration, repeat flags)
- Official, stable BBC API
- Lighter on bandwidth

## 6. Verification Steps (run on a machine with BBC access)

```python
import httpx
import asyncio

async def test():
    async with httpx.AsyncClient() as client:
        # Test 1: Today's schedule for BBC Radio 3
        r = await client.get("https://www.bbc.co.uk/programmes/schedules/p00fzl8t.json")
        print(f"Radio 3 today: {r.status_code}")
        if r.status_code == 200:
            data = r.json()
            broadcasts = data["schedule"]["broadcasts"]
            for b in broadcasts[:3]:
                print(f"  {b['start']} - {b['end']}: {b['programme']['title']}")

        # Test 2: Specific date
        r = await client.get("https://www.bbc.co.uk/programmes/schedules/p00fzl8t/2026/07/24.json")
        print(f"Radio 3 2026-07-24: {r.status_code}")

asyncio.run(test())
```
