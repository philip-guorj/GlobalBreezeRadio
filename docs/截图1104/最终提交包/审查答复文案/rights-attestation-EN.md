# Content Sourcing & Rights Attestation

> Submission version: v6.18.8 (build 1285) ｜ Date: 2026-11-05 ｜ Submitter: GlobalBreezeRadio

## 1. What the app is

GlobalBreezeRadio is an **internet radio listening tool**, not an on-demand audio/video streaming or catalog service. Core capabilities:

1. Displays **public metadata** about radio stations (name, logo, country, language, bitrate, schedule);
2. When the user taps a station, the system player **connects directly to the stream URL that the station itself publishes publicly**;
3. Provides search, categories, favorites, schedule display and personalized recommendations.

**This app does not provide, and has never provided, any download, caching, recording or saving of third-party audio.** Audio is transmitted only as a live stream during playback; nothing is written to device storage, no offline cache is created and no audio files are generated.

## 2. The audio is not hosted by us

- All audio is broadcast in real time **by the station operators' own servers**. Our servers only perform **streaming relay**: nothing is written to disk, no audio files are retained, no content library is built, and no on-demand catalog is offered.
- We do **not** offer copyrighted on-demand music, albums, lyrics or video content, and we do **not** circumvent any DRM.
- The in-app "proxy" exists only to work around mixed-content/CORS playback restrictions in some regions. It is a **pure technical relay**, and audio still originates from the station's own server.

## 3. Catalog data source (publicly verifiable)

- The station directory comes from **Radio Browser** (`https://www.radio-browser.info`), an **open-source, community-maintained public directory of radio stations** whose data API is public, free and requires no commercial license. We consume it through its documented public API and attribute the source in the app.
- Rights in station metadata (name/logo/schedule) belong to each station or its respective owners; our User Agreement states this explicitly and we claim no rights over it.
- Our own servers only provide **metadata indexing and search** (search/categories/recommendations); we do not process or redistribute audio content.

## 4. Public broadcast nature

These streams are public broadcasts (public/internet radio) that the stations publish for public listening. Any browser opening the same URL can listen. Our own behavior is equivalent to a user opening that station's website in Safari, and does **not constitute reproduction or re-transmission of third-party copyrighted works**.

## 5. Rights protection and takedown (already live)

- An in-app "Report station" entry (player page → Report, with a "Copyright" reason) is available, even without an account;
- Rights holders may also file takedown requests at `feedback@globalbreezeradio.com`;
- We commit to **removing the station within 24 hours** of a valid notice, blocking it server-side so it is not re-listed by our crawlers;
- User-submitted stations must pass keyword filtering, stream reachability verification and human review before being listed.

## 6. Evidence attached

| # | Attachment | Description |
|---|---|---|
| 1 | `radio-browser-api-terms.png` | Screenshot of Radio Browser's public API terms page |
| 2 | `user-agreement-source-disclaimer.png` | In-app User Agreement §2 "Content Source & Disclaimer" (updated: download clause removed) |
| 3 | `user-agreement-rights.png` | User Agreement "Rights Protection & Takedown" section |
| 4 | `stream-url-examples.txt` | 3-5 sample public stream URLs (openable in any browser) |
| 5 | `app-report-station.png` | In-app "Report station" modal (incl. "Copyright" reason) |
| 6 | `radio-browser-attribution.png` | In-app attribution of the Radio Browser data source |
| 7 | `ios-lockscreen-nowplaying.png` | iOS lock-screen Now Playing (Guideline 4.2 direct evidence) |
| 8 | `purchase-privacy-card.png` | Purchase-page privacy disclosure card |

## 7. Declaration

As the developer/operator of this app, I solemnly declare that:

1. This app does not host, retain, transcode or redistribute any third-party audio content;
2. This app does not provide any download, caching, recording or saving of third-party audio;
3. The station directory used by this app comes from a public open-source community directory (Radio Browser), whose API is public and free;
4. This app has a takedown mechanism that responds to valid notices within 24 hours;
5. If the review team requires any additional document format, we will provide it promptly.

Developer signature: ____________________  Date: 2026-11-05