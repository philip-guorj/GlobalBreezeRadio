# 备用电台播放可用性扫描报告（200 台）

- 扫描对象：`www/stations_data.js` 的 `BUILTIN_STATIONS`，共 **200** 台（API `/stations/builtin` 失败时的降级数据源）
- 扫描逻辑：**1:1 复刻线上 5.37.0 / code812 的 Web 端真实播放逻辑**（`station-manager.js:getAudioUrl()` → `proxy-config.js` 出口链 → `station-hls.js` 加载/容灾）
- 执行环境：中国大陆家宽（本机），**以真实客户端视角判定**（与服务器侧探测结论对照）
- 扫描时间：2026-09-25
- 原始数据：`reports/backup_scan_812_20260925_235420.json`
- 本次为**只读扫描**，未修改任何项目代码

---

## 一、结论速览

| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 服务器侧可播放（任意出口可达） | **192 / 200（96.0%）** | 已叠加低并发复核修正 |
| 浏览器侧实际可播放 | **190 / 200（95.0%）** | 再扣掉 2 台跨域/防盗链失败 |
| 不可播放 | **10 台** | 其中**不可救 6 台**、**有可用出口却因路由逻辑缺口失败 4 台** |
| HLS 台 | 34 台 | 其中**单出口（无容灾）26 台** |
| 出口 2（CF Worker）成功率 | **0%（尝试 13 次，全部超时）** | 即本次扫描中最严重的逻辑缺陷（见发现 1） |

> 浏览器侧比服务器侧少 2 台：`AisaFM亚洲粤语台`、`华语金曲500首` 在**带 `Origin`** 的真实浏览器请求下被判失败（403 防盗链 / 无 ACAO），而服务器侧无 `Origin` 探测会高估。

**一句话结论**：96% 的备用电台可用，成绩尚可；但**唯一的“新增出口”CF Worker 在国内是死路**，且被放在容灾链**主代理之前**，正在持续制造“每次点播白等 8 秒”的体验退化。

---

## 二、分类统计（按浏览器侧实际可播性，五类互斥，合计 200）

| 分类 | 台数 | 占比 | 说明 |
| --- | --- | --- | --- |
| 直连即可播放（出口 0） | 123 | 61.5% | 服务器侧直连可达 125 台，其中 2 台浏览器跨域被拦（见下行） |
| 直连失败 → 主代理救回（出口 1） | 65 | 32.5% | 含复核修正的 `Capradio`、`France Musique` |
| 直连失败 → 明文 http 救回（出口 3） | 2 | 1.0% | `96.3 Beat Fm`、`Blues Radio`（首轮 24 并发误判） |
| 有可用出口，但因路由逻辑缺口失败 | 4 | 2.0% | 见第三节 B 组 |
| 不可救（源站失效 / 被墙） | 6 | 3.0% | 见第三节 A 组 |
| **合计** | **200** | **100%** | |

**最终成功出口分布（服务器侧口径，含复核修正）**

| 出口 | 含义 | 成功台数 |
| --- | --- | --- |
| e0 | 源站直连（https 升级） | 125 |
| e1 | 主代理（腾讯云 `breezeradio.com.cn/proxy/audio`） | 65 |
| e2 | CF Worker（`radio-proxy-cf.philip-guorj.workers.dev`） | **0** |
| e3 | 源站明文 http | 2 |

> 口径说明：本表为**服务器侧**（不带 `Origin`）统计，合计 192；其中 e0 含 2 台浏览器侧跨域失败的台，故**浏览器侧口径下 e0 = 123**（合计 190），与上一张表一致。
>
> 关键含义：**32.5% 的备用电台在国内网络下直连不可达，全靠主代理（e1）救回。主代理是刚需。** 而本次唯一“新增”的 e2 一次都没成功。

---

## 三、不可播放明细与归因（共 10 台）

### A. 源站失效 / 被墙且代理也拉不动 —— 不可救（6 台）

| 电台 | host | 实测证据 | 判定 |
| --- | --- | --- | --- |
| 河南网络经典FM | `stream3.hndt.com` | http/https 直连与主代理**均 404**（47–78ms 快速返回） | 源站 playlist 路径已失效，需换源或剔除 |
| m2o originals radio | `stream.zeno.fm` | 直连超时；主代理 **403**（1.3s） | zeno.fm 拒绝数据中心 IP，无出口可救 |
| radiobaingan | `stream.zeno.fm` | 直连超时；主代理 **403**（2.2s） | 同上 |
| Red FM 93.5 | `stream-174.zeno.fm` | 直连超时；主代理 **403**（1.6s） | 同上 |
| Deep House Lounge | `198.15.94.34` | 四个出口全部超时（10–11s） | 源站在国内链路完全不通，代理亦不可达 |
| Radio Aashiqanaa | `sonic.onlineaudience.co.uk` | 四个出口全部超时（10–11s） | 同上 |

### B. 有可用出口，但当前路由逻辑救不回 —— **本次最有价值发现（4 台）**

| 电台 | 失败原因（浏览器侧） | 已实测存在的可用出口 | 逻辑缺口 |
| --- | --- | --- | --- |
| Deep House Radio | HLS 台，`https://home.radionrg.com/...` 直连超时 | **明文 http 直连 200 + `#EXTM3U` + `ACAO:*`（1.14s）**；主代理 200（1.72s） | 非白名单 HLS 出口链长度只有 1，**永不尝试 e3 明文 / e1 代理** |
| ROCK FM (España) | HLS 台，源站证书校验失败（浏览器同样拒绝） | **主代理 200 + `#EXTM3U`（1.63s）**（服务端拉取不校验证书） | 同上，HLS 无出口容灾 |
| AisaFM亚洲粤语台 | `live.ximalaya.com`，带 `Origin` 返回 **403**（防盗链） | 主代理 200（1.23s） | 不在 `_CORS_BAD`，未强制走代理；HLS 无出口容灾 |
| 华语金曲500首 | `ls.qingting.fm`，带 `Origin` 返回 200 但**无 ACAO** → 浏览器跨域被拦 | 主代理 200（0.83s） | 同上 |

> 这 4 台**不需要换源**，只需修正路由逻辑即可救回，可播率 95.0% → **97.0%**。

---

## 四、三个关键发现（均含实测证据）

### 发现 1：出口 2（CF Worker）对中国大陆客户端不可用，且被放在容灾链的错误位置

**证据链**

1. 扫描中出口 2 被尝试 **13 次，0 次成功，全部为 15s 级超时**；另用 CF Worker 单独直测 11 个不同源站，7/7 超时。
2. 本机 DNS 解析 `radio-proxy-cf.philip-guorj.workers.dev` → **`31.13.67.41`**（属 Facebook IP 段，典型 GFW DNS 污染）；换 AliDNS(223.5.5.5) 解析 → `128.242.240.253`，同样**不是 Cloudflare**。
3. 绕过本机 DNS、把域名直连到**真实 Cloudflare IP**（`104.21.8.175` / `172.67.130.143`，SNI 保持 `workers.dev`）→ **281–359ms 即失败**；而**同一 Cloudflare 段的 `breezeradio.com.cn` 裸 TCP 234ms 成功、HTTPS 200** → 排除“整段 IP 被封”，确证是对 **`workers.dev` 的 SNI 阻断**。
4. 对照实验：**腾讯云服务器（43.159.51.5）** 解析到真实 CF IP，TCP 2ms、TLS 23ms **完全可达** —— 即 **CF Worker 服务本身健康，问题只在中国大陆出口**。

**根因**：`workers.dev` 在国内遭 DNS 污染 + SNI 阻断双重封锁。

> **决策偏差根源**：09-25 把出口链改成「直连优先、CF Worker 兜底」（见 `station-manager.js:2279-2283` 注释），依据是**服务器侧**三出口实测 TTFB。但服务器（腾讯云）能到 `workers.dev`，**中国大陆客户端到不了** —— **服务器侧数据不能代表客户端**。

**已造成的实际损害（不只是无效，而是有害）**

`station-manager.js:2292-2307`：FOREIGN_HLS_HOSTS 白名单台若命中「直连失败表」，**直接返回 CF Worker URL 作为首选出口**，完全跳过可用的主代理：

```js
// station-manager.js:2296-2302
if (typeof window.brShouldProxyDirect === 'function' && window.brShouldProxyDirect(_fhHost)) {
    var cfBase = ... || 'https://radio-proxy-cf.philip-guorj.workers.dev/proxy/audio?url=';
    return cfBase + encodeURIComponent(url);   // ← 国内必死出口，且不看学习表、不看主代理
}
```

时序后果（以 `France Musique` 实测为例）：

- 第 1 次点播：直连超时（看门狗 8s）→ 记入直连失败表 → CF Worker 超时（8s）→ 主代理成功 ✅ **已白等约 16s**
- 第 2 次点播起：`getAudioUrl` 命中失败表 → **直接返回 CF Worker** → 白等 8s → 才降级主代理
- `br_direct_fail_hosts` TTL **7 天**（`station-hls.js:258` 注释确认），期间该台**每次点播都先白等约 8 秒**

另外，FOREIGN_HLS 的容灾链 `0→2→1→3`（`proxy-config.js` `BR_FAILOVER.next`）把死出口排在主代理**之前**，每次切换都多耗 8s。

**受影响面**：`FOREIGN_HLS_HOSTS` 白名单共 11 域，本次扫描命中 7 台（BBC Radio 4/5 Live、France Info/Inter/Culture/Musique、FIP）。

### 发现 2：非白名单 HLS 台没有任何出口容灾 —— 直连一失败就整台不可播

`station-hls.js:247-249`：

```js
function _fhSwitchExit(reason) {
    if (!_fhIsForeign || _fhReady) return false;   // ← 出口切换只对 FOREIGN_HLS 白名单生效
```

本次 **26 台 HLS 台属于单出口**（其中普通 HLS 23 台、CORS 强制代理 3 台），它们的出口链长度为 1：

- 直连失败时**既不试主代理、也不试明文 http**，hls.js 同出口重试耗尽后直接标记失效
- 这直接造成 B 组中 2 台（`Deep House Radio` 明文可用、`ROCK FM` 代理可用）**本可播放却判死**
- 其中 `凤凰卫视中文台` / `凤凰卫视资讯台` / `CNR-2 经济之声` 走 `_loadHlsViaProxy`，其致命错误处理**只 `console.error`**（`station-hls.js:141-143`），同样无降级

### 发现 3：「缺 CORS」分类必须带 `Origin` 复测，否则误判

首轮 4 台被判「缺 CORS」，带 `Origin` 复测后结论需分两类：

| 电台 | 无 Origin | 带 `Origin: https://breezeradio.com.cn` | 正确判定 |
| --- | --- | --- | --- |
| VRT Radio 1 | 无 ACAO | **ACAO = https://breezeradio.com.cn** | ✅ 可播（按 Origin 反射），首轮误判 |
| Aljazeera Arabic | 无 ACAO | **ACAO = https://breezeradio.com.cn** | ✅ 可播，首轮误判 |
| AisaFM亚洲粤语台 | 无 ACAO | **HTTP 403** | ❌ 浏览器必失败（防盗链） |
| 华语金曲500首 | 无 ACAO | 200 但仍无 ACAO | ❌ 浏览器必失败（跨域被拦） |

**方法论含义**：探测 CORS 必须带 `Origin` 头，且要区分「服务端拒绝（403）」与「仅缺 ACAO」——前者加代理可救，后者加代理也可救，但判定依据不同。

---

## 五、方法论修正：首轮 24 并发压垮了主代理，导致 4 台误判

低并发（3）复核 12 台失败台，**4 台实际可播**：

| 电台 | 首轮判定 | 复核结果 | 差异原因 |
| --- | --- | --- | --- |
| 96.3 Beat Fm | 全出口失败 | ✅ e3 明文 http（766ms） | 首轮 e3 误判为「返回 HTML」 |
| Blues Radio | 全出口失败 | ✅ e3 明文 http（906ms） | 首轮 e3 误判为「返回 HTML」 |
| Capradio | 全出口失败 | ✅ e1 主代理（1640ms） | 首轮 e1 超时 = 24 并发压力所致 |
| France Musique | 全出口失败 | ✅ e1 主代理（1297ms） | 同上 |

→ 服务器侧可播率由 188/200 修正为 **192/200**。

**教训：并发压测会污染主代理结论，复测失败台必须低并发或串行。**

---

## 六、建议（按性价比排序）

| 优先级 | 动作 | 理由 / 预期收益 |
| --- | --- | --- |
| **P0** | **把 CF Worker 从首选/容灾链中摘除**，或至少降到链尾（直连与主代理都失败后才试） | 对国内客户端不可达，排在主代理之前只会**每次多耗 8s** |
| **P0** | **修正 `station-manager.js:2296-2302`**：FOREIGN_HLS 直连失败后**优先回落主代理**，不要直奔 CF Worker | 消除「每次点播白等 8s」的 7 天级体验退化 |
| **P1** | **给非白名单 HLS 台加出口容灾**（至少 `e0 → e1 主代理 → e3 明文 http`） | 直接救回 `Deep House Radio`、`ROCK FM`，可播率 +1% |
| **P1** | 把实测确证无 ACAO / 防盗链的 HLS 域（`live.ximalaya.com`、`ls.qingting.fm`）加入 `_CORS_BAD` 强制走代理 | 救回 `AisaFM亚洲粤语台`、`华语金曲500首`，可播率再 +1% |
| **P2** | `stream.zeno.fm`（3 台）、`stream3.hndt.com`（1 台）、`198.15.94.34`（1 台）、`sonic.onlineaudience.co.uk`（1 台）**换源或从备用电台剔除** | 源站本身 403 / 404 / 链路不通，任何出口都救不回，留着只会让用户点到必然失败 |
| **P2** | 出口链决策必须用**中国大陆客户端**实测数据，服务器侧数据只作参考 | 本次偏差的根因 |

---

## 七、复现方式（方法说明）

本次扫描由一次性临时脚本完成（扫描结束后已清理），方法要点如下：

1. **出口链复刻**：从 `www/proxy-config.js` 读取 `BR_FAILOVER.next` 与出口定义，按真实顺序逐出口实探——普通台/海外非 HLS 为 `0→1→2→3`，`FOREIGN_HLS_HOSTS` 为 `0→2→1→3`，`DEAD_HLS_HOSTS` 与 `_CORS_BAD` 台从 1 号入口起。
2. **超时设定**：与 `player-core.js` 看门狗一致（HLS 出口 8s、直连启动 6s、卡顿 15s/30s）；非 HLS 以「累计读到 1KB」判定起播，避免慢流误判。
3. **并发纪律**：失败台必须**低并发（≤3）或串行**复核，首轮高并发结果仅作初筛。
4. **CORS 判定**：必须带 `Origin: https://breezeradio.com.cn` 复测，并区分「403 拒绝」与「仅缺 ACAO」。
5. **DNS/SNI 判定**：用 DoH（AliDNS 223.5.5.5）对比本机解析，再用「绕过本机 DNS 直连真实 CF IP 并保持原 SNI」区分 **DNS 污染**与 **SNI 阻断**。
6. **服务器侧对照**：同一批源站在腾讯云（43.159.51.5）复测，用于判断“源站问题”还是“出口链路问题”。

> 本次为只读扫描，未修改任何项目代码；原始结果保留在 `reports/backup_scan_812_20260925_235420.json`。
