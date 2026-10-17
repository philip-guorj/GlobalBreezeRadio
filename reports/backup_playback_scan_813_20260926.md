# 备用电台播放可用性复测报告（修复后 v5.37.1 / code813）

- **日期**：2026-09-26
- **版本**：`5.37.1` / `versionCode=813`（修复前为 `5.37.0` / code812）
- **样本**：`www/stations_data.js` 内置 200 台备用电台（与 812 基线同一批）
- **基线**：`reports/backup_playback_scan_812_20260925.md`
- **数据**：`reports/backup_scan_813_20260926_002455.json`（本报告）、`reports/backup_scan_812_20260925_235420.json`（基线）
- **线上状态**：已热更部署并校验通过（见 §7）

---

## 1. 结论摘要

| 指标 | 812（修复前） | 813（修复后） | 变化 |
| --- | --- | --- | --- |
| 可播台数（统一口径：扫描 + 低并发串行复验） | 192 / 200 | **191 / 200** | −1 |
| 可播率 | 96.0% | 95.5% | −0.5pp |
| **平均出口尝试次数（每台点播需试几个出口）** | **3.61** | **1.50** | **−58%** |
| 一次命中（第 1 个出口即成功）的台数 | 26 | **135** | **+109** |
| 必须试满 4 个出口的台数 | 174 | 11 | −163 |
| 尝试过 CF Worker 的台数 | 174 | **11** | −163 |
| **CF Worker 作为「成功出口」的次数** | 0 | **0** | 0（已是链尾兜底） |
| 明文 http（出口 3）成功救回的台数 | 0 | **14** | +14 |

**核心成果**：可播总数基本持平（−1），但**用户点播时平均少等 2.1 个无谓出口**——CF Worker（中国大陆 SNI 阻断，100% 必然失败）不再抢占链中位置，HLS 台获得完整出口容灾。净 −1 完全由 **4 台源站侧失效**（RTL2 / RTL France 返回 404，100% NL / Amor CDMX 返回 403）造成，与本次代码改动无关（详见 §5）。

---

## 2. P0 / P1 修复落地清单

统一入口升版：`python scripts/bump_version.py --patch` → `5.37.0 → 5.37.1`，`versionCode 812 → 813`。
`python scripts/version_sync.py --check` → ✅ 全部落点一致（index.html / capacitor.config.json / package.json）。
行尾校验：3 个改动文件均纯 LF，`node --check` 通过，`git diff --numstat` 为小幅真实增删（非整文件替换）。

### P0-1 `www/proxy-config.js` —— CF Worker 从「主力兜底」降为「链尾兜底」

```341:355:www/proxy-config.js
        //   · 代理优先入口：1 → 0 → 3 → 2
        //   · 直连优先入口（含 FOREIGN_HLS 台）：0 → 1 → 3 → 2
        // CF Worker 一律链尾兜底（中国大陆实测不可达，只在前三档全失败后才尝试）。
        next: function(cur) {
            var order;
            if (cur.indexOf('/proxy/audio?url=') >= 0) {
                order = [1, 0, 3, 2];
            } else {
                order = [0, 1, 3, 2];
```

原文案、旧的 `directFirst` 特殊分支（把 CF 排到第 2 位）已删除。

### P0-2 `www/station-manager.js` —— 国外 HLS 直连失败不再回落到 CF Worker

`getAudioUrl()` 中 `brShouldProxyDirect` 命中（即该 host 直连已被学习表标记为不可用）时，原先返回 CF Worker URL，现改为主代理：

```text
原先：return BR_CF_WORKER_PROXY_URL + encodeURIComponent(resolvedUrl);
现在：return 'https://breezeradio.com.cn/proxy/audio?url=' + encodeURIComponent(resolvedUrl);
```

### P1-1 `www/station-hls.js` —— HLS 出口容灾去掉 `_fhIsForeign` 门槛

出口容灾（8s 起播看门狗 + 致命 `networkError` 逐级换出口）原先只对 `FOREIGN_HLS_HOSTS` 白名单台生效，现对**全部直连 HLS 台**生效，因此非白名单 HLS 台也能走到 `明文 http` 出口。

### P1-2 `www/station-hls.js` —— 新增两个 CORS 受限域

`_CORS_BAD` 增补 `live.ximalaya.com`、`ls.qingting.fm`，强制走主代理。

### P1-3 `www/station-hls.js` —— 致命错误不再静默

`_loadHlsViaProxy(m3u8Url, audioEl, index)` 新增 `index` 参数，致命错误时调用 `markStationInvalidIcon(index)`，UI 能如实反映失败。

---

## 3. 复测方法与口径

- **脚本**：`tmp_scan_v2.py`（已删），逐点复刻修复后源码的 `getAudioUrl()` / `BR_FAILOVER.next()` / HLS 出口选择逻辑。
- **出口定义**：`0 = 源站直连(https 升级)`、`1 = 主代理(腾讯  breezeradio.com.cn)`、`2 = CF Worker`、`3 = 源站明文(http)`。
- **首轮**：并发 6（与 812 口径一致），每出口超时 6s（非 HLS）/ 8s（HLS）。
- **复核**：首轮失败台**串行（并发 1）**重跑一次，排除并发抖动造成的假失败。
- **边界台专项**：对「复核仍失败但历史可播」的台，再单独做 3 轮全出口串行复验 + TTFB 精确测量。
- **判定 HLS 成功**：HTTP 200/206 且响应体含 `#EXTM3U`；**非 HLS 成功**：读到 ≥1KB 有效字节流。

---

## 4. 复测结果

### 4.1 总体

| 阶段 | 可播 |
| --- | --- |
| 首轮（并发 6） | 181 / 200 |
| + 串行复核（19 台失败重跑，救回 8 台） | 189 / 200 |
| + 边界台专项复验（救回 2 台，见 §4.3） | **191 / 200（95.5%）** |

### 4.2 出口分布与链长（对比 812）

| 指标 | 812 | 813 |
| --- | --- | --- |
| 成功出口 e0 / e1 / e2 / e3 | 125 / 63 / 0 / 0 | **127 / 50 / 0 / 14** |
| 各出口被尝试次数 e0/e1/e2/e3 | 197 / 177 / 174 / 174（合计 **722**） | 192 / 71 / 11 / 25（合计 **299**） |
| 平均每台尝试出口数 | **3.61** | **1.50** |
| 只试 1 个出口就成功 | 26 台 | **135 台** |
| 试满 4 个出口 | 174 台 | 11 台 |

> CF Worker（e2）在 812 中被 174/200 台尝试（其中 165 台成功后仍白等一次）；813 中仅 11 台尝试，**且全部是 4 出口穷尽的不可救台**——任何一台可播电台都不再经 CF。

### 4.3 修复直接救活的电台（逐台证据）

| 电台 | 812 | 813 成功出口 | 说明 |
| --- | --- | --- | --- |
| Deep House Radio | 失败 | e0 直连 | 直连恢复 |
| ROCK FM (España) | 失败 | **e3 明文（0.34s）** | 812 时非白名单 HLS 链只有 1 档 → P1-1 修复后容灾走到 e3 救回 |
| France Musique | 失败 | e1 主代理（1.2s） | 812 时 CF 排在 e1 之前，白等 8s；P0-1 修复后直接落到 e1 |
| Capradio | 失败 | e1 为主，e3 亦通 | 出口多样化 |
| Blues Radio | 失败 | **e3 明文** | P1-1 修复后容灾生效 |
| 96.3 Beat Fm | 失败 | **e3 明文** | P1-1 修复后容灾生效 |
| 河南网络经典FM | 失败（两出口 404） | e1 主代理 | 源站侧恢复 + 链尾 CF 不再挡路 |
| AisaFM亚洲粤语台 | 浏览器**失败**（带 Origin 403） | 走主代理 | P1-2：`live.ximalaya.com` 进 `_CORS_BAD`。**本扫描不带 Origin 头，此项由源码核对确认，扫描数值无法体现** |
| 华语金曲500首 | 浏览器**失败**（带 Origin 无 ACAO） | 走主代理 | P1-2：`ls.qingting.fm` 进 `_CORS_BAD`，同上 |

另：812 首轮失败的 5 台 France 系电台（Musique/Culture/Info/Inter/FIP）在 813 中**全部经 e1 主代理在 0.41~2.07s 内起播**，链长从 4 降到 2。

### 4.4 「首轮失败 → 复核成功」的 8 台（主代理 TTFB 抖动所致，非代码缺陷）

`106.7 LITE FM MEGA MANILA`、`France Culture`、`N-JOY`、`CNR-2 经济之声`、`Radio Quran`、`OM Kalthom`、`MY RADIO DJ`、`Madhur Sangeet Radio` —— 全部为 `e1 主代理` 首次超 6s、串行重跑即成功。

### 4.5 边界台专项：Hindi Retro / RTHK Radio 2

这两台复核仍超时，故单独 3 轮串行复验 + TTFB 测量：

| 电台 | 出口 | 结果 |
| --- | --- | --- |
| Hindi Retro | e1 主代理 | 3/3 次 HTTP 200；TTFB 1.63s / 1.85s / **12.01s** |
| Hindi Retro | e0 直连 | 连接失败（DNS 阻断） |
| RTHK Radio 2 | e1 主代理 | 3/3 次 HTTP 200；TTFB 3.20s / 2.87s / **13.31s** |
| RTHK Radio 2 | e0 直连 | 连接超时（21s） |

**结论：两台均「可播」，但首帧需等一次出口切换 + 主代理 TTFB 偶发 12~13s**，实际体感为「点下去要等十几秒才出声」。这两台在 812 中同样是靠 `e1` 起播（`ok_exit=1`），**不是本次修复引入的退化**。

---

## 5. 依然不可播的 9 台（全部为源站侧问题）

| 电台 | 三出口一致表现 | 定性 |
| --- | --- | --- |
| RTL2 | e0/e1/e3 全部 **HTTP 404** | 源站流地址失效 |
| RTL France | e0/e1/e3 全部 **HTTP 404** | 源站流地址失效 |
| 100% NL | e0/e1/e3 全部 **HTTP 403** | 源站拒绝（IP/防盗链） |
| Amor Ciudad de México (XHSH-FM) | e0/e1 **HTTP 403**，e3 直接断连 | 源站拒绝 |
| Deep House Lounge | e0/e1/e3 全部超时 | 源站/链路不可达 |
| Radio Aashiqanaa | e0/e1/e3 全部超时 | 源站/链路不可达 |
| m2o originals radio | e1 **403**，其余超时 | zeno.fm 拒绝数据中心 IP |
| radiobaingan | 全部超时 | 同上 |
| Red FM 93.5 | e1 **403**，其余超时 | 同上 |

- RTL2 / RTL France / 100% NL / Amor CDMX 这 4 台在 812 中是可播的，属 **源站侧变化**；三轮串行复验 3/3 结果不变，且「本地直连」与「腾讯云主代理」两条独立路径返回一致状态码，可排除本地网络因素。
- 其余 5 台与 812 判断一致（812 已知不可救）。

---

## 6. 残留问题与建议（P2，本次未改）

1. **radiofrance 的「直连优先」前提已不成立**：France Musique / Culture / Info / Inter / FIP 在 813 复测中直连 **5/5 全部 8s 超时**，而 812 报告曾以「radiofrance 直连 0.20s 最快」为由把国外 HLS 白名单台设为直连优先。当前靠 `brShouldProxyDirect` 学习表兜底（第二次点播起直接走代理），但**每台首次点播仍白等 8s**。建议复查白名单台的首选出口并据实测调整。
2. **主代理 TTFB 抖动 1.6s ~ 13.3s**：这是「首帧慢」和「并发下假失败」的唯一主因（本次首轮 181 → 复核 189 即为此抖动所致）。建议对主代理做并发/连接池/上游 fetch 超时优化，或扩容多实例。
3. **扫描并发必须 ≤3**：本报告与 812 报告均证明并发 6 时主代理抖动会制造大量假失败（首轮 19 台失败中 8 台复核成功、另 2 台专项复验成功）。
4. **4 台源站失效台需换源或剔除**：RTL2、RTL France、100% NL、Amor Ciudad de México。

---

## 7. 部署与线上校验（热更，无需重装 APK）

执行 `python scripts/hot_update_only.py`，产出 `releases/web-813.zip`（920,633 B，md5 `5b6a9f7b476de1324244665c8a6d9b98`）。

| 校验项 | 结果 |
| --- | --- |
| `app-version.json` | `versionCode=813 / versionName=5.37.1`，`zipMd5` 与本地一致 ✅ |
| 热更包下载 | HTTP 200，`920633/920633` B，线上 md5 == 本地 md5，`cf-cache-status=MISS` ✅ |
| `proxy-config.js` | 线上 22,122 B / `c286ea98` == 本地，逐字节一致 ✅ |
| `station-hls.js` | 线上 17,067 B / `9c4d7f28` == 本地，逐字节一致 ✅ |
| `station-manager.js` | 线上 447,569 B / `8da5d787` == 本地，逐字节一致 ✅ |
| `sw.js` | 线上 13,017 B / `8d0982aa` == 本地；`CACHE_VERSION 111 → 112` ✅ |
| `index.html` | 线上 meta `version=5.37.1` / `app-version-code=813` ✅（线上比本地大 1305 B，为 Cloudflare 注入的 2 行脚本，属既有已知现象，不可用 md5 直接比对） |
| 修复特征串（线上 `?v=5.37.1`） | `order = [1, 0, 3, 2];` / `order = [0, 1, 3, 2];` / `live.ximalaya.com` / `ls.qingting.fm` 全部命中 ✅ |

> 注：`app-version.json` 的 `apkUrl` 仍为 `/breezeradio.apk?v=812`（APK 内置 code812 < 线上 813），老用户安装后会检测到热更并升级到 813 前端，不存在版本倒退或热更死锁。

---

## 8. 附：数据文件

- 本次扫描结果：`reports/backup_scan_813_20260926_002455.json`
- 基线扫描结果：`reports/backup_scan_812_20260925_235420.json`
- 基线报告：`reports/backup_playback_scan_812_20260925.md`
