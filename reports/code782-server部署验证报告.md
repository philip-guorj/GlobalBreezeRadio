# code782（5.32.7）server 侧部署与全链路验证报告

时间：2026-09-19　目标：`breezeradio.com.cn` / `br-api@<SERVER_IP>`

---

## 一、本次部署（server 侧）—— 已完成 ✅

| 项 | 实测值 |
|---|---|
| 文件 | `/home/ubuntu/api_server.py`，218539B |
| md5 | `cced7ce1fa7d9a9c988640aac2c77681`（与本地一致）|
| 备份 | `/home/ubuntu/api_server.py.bak.20260919175741` |
| 服务 | `br-api` = active，`ActiveEnterTimestamp = 17:57:58` ＞ 文件 mtime `17:57:44` |
| 结论 | 新代码已加载生效（替换后 14 秒重启）|

改动内容：`api_server.py:3872-3880`，**仅当请求 `Accept` 含 `image/*`** 时，向上游补发
`Accept / Referer / Sec-Fetch-Dest / Sec-Fetch-Mode / Sec-Fetch-Site`。音频请求路径不进入该分支。

---

## 二、782 发布状态（线上与本地一致性）

| 文件 / 项 | 线上 | 本地 | 结论 |
|---|---|---|---|
| `index.html` | 69276B `32cf5200` | 69276B `32cf5200` | 逐字节一致 ✅ |
| `modules/player-core.js` | 46854B `cec1fce3` | 同 | 一致 ✅（含 `setStationIconBitmapFor` ×4）|
| `station-manager.js` | 429180B `741f2140` | 同 | 一致 ✅ |
| `sw.js` / `styles.css` | `01d3007c` / `4421ba53` | 同 | 一致 ✅ |
| `web-782.zip` | md5 `b3e2e025…` | — | 与 `app-version.json.zipMd5` 匹配 ✅ |
| 版本 meta | `5.32.7` / `782` | 同 | 一致 ✅ |
| APK | 4260066B `50420a07…` | — | 内置 `assets/public/index.html` = `32cf5200`（同本地）✅ |
| APK dex | `classes.dex` 4517924B | — | 含 `setStationIconBitmapFor` ×1、`setStationIconBitmap` ×6 ✅ |

---

## 三、回归验证（服务器侧发起，绕开本地网络抖动）

| 项目 | 结果 |
|---|---|
| MP3 经代理（Range 0-64KB）| 200，数据持续传输正常 ✅ |
| 上游 MP3 直连对照 | 200 ✅ |
| HLS master → 子 playlist 重写 | 子 playlist 被改写为 `/proxy/audio?url=…`（相对本代理）✅ |
| HLS 分片回取 | 200，`ct=application/vnd.apple.mpegurl`，首字节 `23 45 58 54`（`#EXT`）✅ |
| 数据库真实 HLS 电台 | 同样 200 + 重写成功 ✅ |

---

## 四、关键发现（需决策）⚠️

**补头对 `cdn.onlineradiobox.com` 无效，该站 403 与请求头无关。**

判别实验（服务器侧 curl，取自数据库 3 个真实图标 URL + 6 种头部变体）：

| 变体 | 结果 |
|---|---|
| 1) 仅 UA | 403 |
| 2) UA + `Accept: image/*` | 403 |
| 3) + `Referer: https://cdn.onlineradiobox.com/` | 403 |
| 4) + `Referer: https://onlineradiobox.com/`（主域）| 403 |
| 5) 主域 Referer + Sec-Fetch 全套 | 403 |
| 6) 完整浏览器头组 | 403 |
| 根路径 `cdn.onlineradiobox.com/` | 403 |
| 根路径 `onlineradiobox.com/` | 403 |

响应头含 `cf-mitigated: challenge`、`server: cloudflare`，页面标题 `Just a moment...`
→ 属 **Cloudflare 人机挑战 / IP 级拦截**，不是 Referer 防盗链，改请求头无法绕过。
代理返回的 `403/29B` 是上游拒绝的既定透传语义（`api_server.py:3661`），代理本身无故障。

**不影响 782 的图标方案**：code782 的图标主路径是
`JS canvas 渲染 → base64 → bridge(setStationIconBitmapFor)`（`AudioInterface.java:263-271`），
本就是为了绕开"原生端直接网络加载图标"这条会被 CF 挑战挡住的路径。
补头只是顺带的旁路尝试，无效可作为已知结论归档。

---

## 五、遗留事项

1. **本地 `www/app-version.json` 过期**：本地为 `761 / 5.31.13`（205B），线上为 `782 / 5.32.7`（203B）。
   当前不影响线上，但下次部署若复用本地文件，存在把 `apkUrl` 写回旧版本的风险，建议同步。
2. **CF 挑战类图标源**（onlineradiobox 等）在服务端仍会 403；若产品上要求图标必然可见，
   需在服务端加 favicon 缓存/占位兜底，或在前端 `onerror` 时回退默认图标（属新改动，待确认）。
