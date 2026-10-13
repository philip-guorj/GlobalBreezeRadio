#!/usr/bin/env python3
"""
Backfill geo_lat/geo_long using Nominatim (OpenStreetMap) geocoding.

Strategy:
1. Get unique (countrycode, state) combos from stations needing geo
2. For combos with state: query Nominatim for "{state}, {country}"
3. For combos without state: use country centroid lookup
4. Update all stations matching that combo
5. Cache results in a JSON file to resume on restart

Rate limit: Nominatim allows 1 req/sec. ~2950 combos ≈ 49 min.
"""
import json
import logging
import os
import sys
import time

import psycopg2
import requests
from db_config import get_conn

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler("/tmp/geo_nominatim.log"),
    ],
)
logger = logging.getLogger("geo_nominatim")

CACHE_FILE = "/tmp/geo_nominatim_cache.json"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "BreezeRadio/1.0 (radio app; https://globalbreezeradio.com)"
REQ_DELAY = 1.1  # slightly over 1 sec to be safe

# Country centroids for when state is empty
# Source: https://gist.github.com/tadast/8827699
COUNTRY_CENTROIDS = {
    "AD": (42.546245, 1.601554), "AE": (23.424076, 53.847818), "AF": (33.93911, 67.709953),
    "AG": (17.060816, -61.796428), "AL": (41.153332, 20.168331), "AM": (40.069099, 45.038189),
    "AO": (-11.202692, 17.873887), "AR": (-38.416097, -63.616672), "AT": (47.516231, 14.550072),
    "AU": (-25.274398, 133.775136), "AZ": (40.143105, 47.576927), "BA": (43.915886, 17.679076),
    "BB": (13.193887, -59.543198), "BD": (23.684994, 90.356331), "BE": (50.503887, 4.469936),
    "BF": (12.238333, -1.561593), "BG": (42.733883, 25.48583), "BH": (25.930414, 50.637772),
    "BI": (-3.373056, 29.918886), "BJ": (9.30769, 2.315834), "BN": (4.535277, 114.727669),
    "BO": (-16.290154, -63.588653), "BR": (-14.235004, -51.92528), "BS": (25.03428, -77.39628),
    "BT": (27.514162, 90.433601), "BW": (-22.328474, 24.684866), "BY": (53.709807, 27.953389),
    "BZ": (17.189877, -88.49765), "CA": (56.130366, -106.346771), "CD": (-4.038333, 21.758664),
    "CF": (6.611111, 20.939444), "CG": (-0.228021, 15.827659), "CH": (46.818188, 8.227512),
    "CI": (7.539989, -5.54708), "CL": (-35.675147, -71.542969), "CM": (7.369722, 12.354722),
    "CN": (35.86166, 104.195397), "CO": (4.570868, -74.297333), "CR": (9.748917, -83.753428),
    "CU": (21.521757, -77.781167), "CV": (16.002082, -24.013197), "CY": (35.126413, 33.429859),
    "CZ": (49.817492, 15.472962), "DE": (51.165691, 10.451526), "DJ": (11.825138, 42.590275),
    "DK": (56.26392, 9.501785), "DM": (15.414999, -61.370976), "DO": (18.735693, -70.162651),
    "DZ": (28.033886, 1.659626), "EC": (-1.831239, -78.183406), "EE": (58.595272, 25.013607),
    "EG": (26.820553, 30.802498), "ER": (15.179384, 39.782334), "ES": (40.463667, -3.74922),
    "ET": (9.145, 40.489673), "FI": (61.92411, 25.748151), "FJ": (-17.713371, 178.065032),
    "FM": (7.425554, 150.550812), "FR": (46.227638, 2.213749), "GA": (-0.803689, 11.609444),
    "GB": (55.378051, -3.435973), "GD": (12.262776, -61.604171), "GE": (42.315407, 43.356892),
    "GH": (7.946527, -1.023194), "GM": (13.443182, -15.310139), "GN": (9.945587, -9.696645),
    "GQ": (1.650801, 10.267895), "GR": (39.074208, 21.824312), "GT": (15.783471, -90.230759),
    "GW": (11.803749, -15.180413), "GY": (4.860416, -58.93018), "HN": (15.199999, -86.241905),
    "HR": (45.1, 15.2), "HT": (18.971187, -72.285215), "HU": (47.162494, 19.503304),
    "ID": (-0.789275, 113.921327), "IE": (53.142367, -7.692054), "IL": (31.046051, 34.851612),
    "IN": (20.593684, 78.96288), "IQ": (33.223191, 43.679291), "IR": (32.427908, 53.688046),
    "IS": (64.963051, -19.020835), "IT": (41.87194, 12.56738), "JM": (18.109581, -77.297508),
    "JO": (30.585164, 36.238414), "JP": (36.204824, 138.252924), "KE": (-0.023559, 37.906193),
    "KG": (41.20438, 74.766098), "KH": (12.565679, 104.990963), "KI": (-3.370417, -168.734039),
    "KM": (-11.875001, 43.872219), "KN": (17.357822, -62.782998), "KP": (40.339852, 127.510093),
    "KR": (35.907757, 127.766922), "KW": (29.31166, 47.481766), "KZ": (48.019573, 66.923684),
    "LA": (19.85627, 102.495496), "LB": (33.854721, 35.862285), "LC": (13.909444, -60.978893),
    "LI": (47.166, 9.555373), "LK": (7.873054, 80.771797), "LR": (6.428055, -9.429499),
    "LS": (-29.609988, 28.233608), "LT": (55.169438, 23.881275), "LU": (49.815273, 6.129583),
    "LV": (56.879635, 24.603189), "LY": (26.3351, 17.228331), "MA": (31.791702, -7.09262),
    "MC": (43.750298, 7.412841), "MD": (47.411631, 28.369885), "ME": (42.708678, 19.37439),
    "MG": (-18.766947, 46.869107), "MK": (41.512219, 21.745275), "ML": (17.570692, -3.996166),
    "MM": (21.913965, 95.956223), "MN": (46.862496, 103.846656), "MR": (21.00789, -10.940835),
    "MT": (35.937496, 14.375416), "MU": (-20.348404, 57.552152), "MV": (3.202778, 73.22068),
    "MW": (-13.254308, 34.301525), "MX": (23.634501, -102.552784), "MY": (4.210484, 101.975766),
    "MZ": (-18.665695, 35.529562), "NA": (-22.95764, 18.49041), "NE": (17.607789, 8.081666),
    "NG": (9.081999, 8.675277), "NI": (12.865416, -85.207229), "NL": (52.132633, 5.291266),
    "NO": (60.472024, 8.468946), "NP": (28.394857, 84.124008), "NR": (-0.522778, 166.931503),
    "NZ": (-40.900557, 174.885971), "OM": (21.473533, 55.975413), "PA": (8.537981, -80.782127),
    "PE": (-9.189967, -75.015152), "PG": (-6.314993, 143.95555), "PH": (12.879721, 121.774017),
    "PK": (30.375321, 69.345116), "PL": (51.919438, 19.145136), "PS": (31.952162, 35.233154),
    "PT": (39.399872, -8.224454), "PW": (7.51498, 134.58252), "PY": (-23.442503, -58.443832),
    "QA": (25.354826, 51.183884), "RO": (45.943161, 24.96676), "RS": (44.016521, 21.005859),
    "RU": (61.52401, 105.318756), "RW": (-1.940278, 29.873888), "SA": (23.885942, 45.079162),
    "SB": (-9.64571, 160.156194), "SC": (-4.679574, 55.491977), "SD": (12.8628, 30.217636),
    "SE": (60.128161, 18.643501), "SG": (1.352083, 103.819836), "SI": (46.151241, 14.995463),
    "SK": (48.669026, 19.699024), "SL": (8.460555, -11.779889), "SN": (14.497401, -14.452362),
    "SO": (5.152149, 46.199646), "SR": (3.919305, -56.027783), "SS": (6.876991, 31.306978),
    "SV": (13.794185, -88.89653), "SY": (34.802075, 38.996815), "SZ": (-26.522503, 31.465866),
    "TD": (15.454166, 18.732207), "TG": (8.619543, 1.20795), "TH": (15.870032, 100.992541),
    "TJ": (38.861034, 71.276093), "TL": (-8.874217, 125.727539), "TM": (38.969719, 59.556278),
    "TN": (33.886917, 9.537499), "TO": (-21.178986, -175.198242), "TR": (38.963745, 35.243322),
    "TT": (10.691803, -61.222503), "TV": (-7.109535, 177.64933), "TW": (23.69781, 120.960515),
    "TZ": (-6.369028, 34.888822), "UA": (48.379433, 31.16558), "UG": (1.373333, 32.290275),
    "US": (37.09024, -95.712891), "UY": (-32.522779, -55.765835), "UZ": (41.377491, 64.585262),
    "VA": (41.902916, 12.453389), "VE": (6.42375, -66.58973), "VN": (14.058324, 108.277199),
    "VU": (-15.376706, 166.959158), "WS": (-13.759029, -172.104629), "YE": (15.552727, 48.516388),
    "ZA": (-30.559482, 22.937506), "ZM": (-13.133897, 28.638731), "ZW": (-19.015438, 29.154857),
    "XK": (42.602636, 20.902977),
}


def load_cache():
    if os.path.exists(CACHE_FILE):
        with open(CACHE_FILE, "r") as f:
            return json.load(f)
    return {}


def save_cache(cache):
    with open(CACHE_FILE, "w") as f:
        json.dump(cache, f)


def geocode_nominatim(query):
    """Query Nominatim for coordinates."""
    try:
        resp = requests.get(
            NOMINATIM_URL,
            params={"q": query, "format": "json", "limit": 1},
            headers={"User-Agent": USER_AGENT},
            timeout=15,
        )
        if resp.status_code == 200:
            data = resp.json()
            if data:
                return float(data[0]["lat"]), float(data[0]["lon"])
        logger.warning(f"  Nominatim returned {resp.status_code} for '{query}'")
    except Exception as e:
        logger.warning(f"  Nominatim error for '{query}': {e}")
    return None, None


def main():
    conn = get_conn()
    cache = load_cache()
    logger.info(f"Loaded cache with {len(cache)} entries")

    try:
        cur = conn.cursor()

        # Get unique (countrycode, state, country) combos
        cur.execute("""
            SELECT countrycode, state, country, count(*) as cnt
            FROM stations
            WHERE (geo_lat IS NULL OR geo_long IS NULL)
              AND countrycode != '' AND countrycode != 'XX'
            GROUP BY countrycode, state, country
            ORDER BY cnt DESC
        """)
        combos = cur.fetchall()
        logger.info(f"Found {len(combos)} unique location combos to geocode")

        total_updated = 0
        total_skipped = 0
        cached_hits = 0
        api_calls = 0

        for idx, (cc, state, country, cnt) in enumerate(combos, 1):
            cache_key = f"{cc}|{state}"

            # Check cache first
            if cache_key in cache:
                lat, lng = cache[cache_key]
                if lat is not None:
                    cached_hits += 1
                else:
                    total_skipped += cnt
                    continue
            else:
                # Determine geocoding strategy
                lat, lng = None, None

                if state and state.strip():
                    # Has state/city info - use Nominatim
                    query = f"{state}, {country}"
                    lat, lng = geocode_nominatim(query)
                    api_calls += 1
                    time.sleep(REQ_DELAY)

                    # If Nominatim failed, try just the state
                    if lat is None and state:
                        query2 = state
                        lat, lng = geocode_nominatim(query2)
                        api_calls += 1
                        time.sleep(REQ_DELAY)
                else:
                    # No state - use country centroid
                    lat, lng = COUNTRY_CENTROIDS.get(cc, (None, None))

                # Cache the result
                cache[cache_key] = [lat, lng]
                if idx % 50 == 0:
                    save_cache(cache)

                if lat is None:
                    total_skipped += cnt
                    if idx <= 10 or idx % 100 == 0:
                        logger.info(f"  [{idx}/{len(combos)}] {cc} {state}: NO RESULT, skip {cnt} stations")
                    continue

            # Update all stations matching this combo
            cur.execute(
                "UPDATE stations SET geo_lat=%s, geo_long=%s, updated_at=NOW() "
                "WHERE countrycode=%s AND (state=%s OR (state IS NULL AND %s = '')) "
                "AND (geo_lat IS NULL OR geo_long IS NULL)",
                (lat, lng, cc, state, state),
            )
            updated = cur.rowcount
            conn.commit()
            total_updated += updated

            if idx <= 10 or idx % 100 == 0:
                source = "CACHE" if cache_key in cache and api_calls == 0 else "API" if state and state.strip() else "CENTROID"
                logger.info(
                    f"  [{idx}/{len(combos)}] {cc} {state[:30]:30s} -> ({lat:.4f}, {lng:.4f}) "
                    f"updated={updated} ({source})"
                )

        # Final save cache
        save_cache(cache)

        # Final stats
        cur.execute("SELECT count(*) FROM stations WHERE geo_lat IS NOT NULL AND geo_long IS NOT NULL")
        has_geo = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM stations")
        total = cur.fetchone()[0]

        logger.info("=" * 60)
        logger.info(f"Backfill complete!")
        logger.info(f"  Updated: {total_updated} stations")
        logger.info(f"  Skipped: {total_skipped} stations")
        logger.info(f"  Cache hits: {cached_hits}")
        logger.info(f"  API calls: {api_calls}")
        logger.info(f"  Total with geo: {has_geo}/{total} ({has_geo/total*100:.1f}%)")

    finally:
        conn.close()


if __name__ == "__main__":
    main()
