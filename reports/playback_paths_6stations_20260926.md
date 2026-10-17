# 6 个电台的播放路径与实测结果（2026-09-26 修订版）

> ⚠️ **修订说明**：初版结论基于「Python 单次 GET 取前 16KB」的出口可达性探测，**只等效于模拟 Web 直连**，
> 未覆盖 APP 端 ExoPlayer 通道，导致对「德云社网页端能否播」「清晨/怀集 APP 端能否播」判断有误。
> 本版以**用户两端实测现象为准**，并给出代码级根因。用户实测：
> **Web 端 6 台全可播；APP 端 凤凰 / CNR-1 / 民谣·蓝调 可播，清晨 / 怀集 / 德云社 不可播。**

---

## 一、用户实测 vs 初版检测对照

| 电台 | 用户实测 Web | 用户实测 APP | 初版检测结论 | 是否一致 |
|---|---|---|---|---|
| 清晨音乐台 | ✅ 可播 | ❌ 不可播 | 可播 | ✗ |
| 怀集音乐之声 | ✅ 可播 | ❌ 不可播 | 可播 | ✗ |
| 凤凰卫视资讯台 | ✅ 可播 | ✅ 可播 | 可播 | ✓ |
| CNR-1 中国之声 | ✅ 可播 | ✅ 可播 | 可播 | ✓ |
| 民谣·蓝调 | ✅ 可播 | ✅ 可播 | 可播（但误报"白等 8s"） | ✓（描述有误） |
| 德云社相声合集 | ✅ 可播 | ❌ 不可播 | 网页端"大概率播不出" | ✗ |

---

## 二、初版检测方法为何失效（四条硬伤）

| 缺陷 | 后果 |
|---|---|
| 只探测 HTTP 出口可达性（Python `aiohttp` 单次 GET、只读前 16KB） | **只等效于模拟 Web 直连**，完全没覆盖 APP 端 ExoPlayer 通道（`tencent://` / `needProxy`） |
| 单次请求取前 16KB | 判不了长连接可持续性 → `stream.zeno.fm` 慢启动被误判 `WEAK(513B)`、`stream3.hndt.com` 误判 `TIMEOUT` |
| 探测出口是我的开发机/云，不是用户设备网络 | `TIMEOUT` 是"我的路径不通"，≠ 用户播不了 |
| **url 基准选错** | 按内置清单（`qtfm.cn` mp3）推演，而用户两端实际生效的是启动 10s 后 API 下发的 url |

**核心认知**：「出口可达」≠「该端能播」。真正的断点在 **Java 侧出口决策 + 代理链路质量**，不在源站可达性。

---

## 三、根因一：Web 与 APP 是两套出口策略，且优先级相反

### 关键代码证据

`android/.../AudioInterface.java` 第 81-103 行 `needProxy()` 直连白名单：

```
neusoft.com / radio.cn / cri.cn / rthk.hk / ifeng.com / breezeradio.com.cn
/ qtfm.cn / goldfm.cn / cnr.cn / ximalaya.com / myalicdn.com
```

**不含 `qingting.fm`、不含 `zeno.fm`、不含 `hndt.com`**。

`buildUrl()`（第 120-221 行）两个入口行为完全不同：

```
direct://  → 调 needProxy() 二次裁决；needProxy=true 时走代理且 EXTRA_ORIGINAL_URL 存直连网址
             → RadioService 构建「直连 → 主代理」兜底链（有容灾）
tencent:// → 直接包主代理返回，不调 needProxy、不设兜底 → 单出口死胡同
```

### 两端路由对照表

| 电台 | 源 url（来源） | Web 端出口 | APP 端出口 | 结果 |
|---|---|---|---|---|
| 清晨音乐台 | `https://lhttp.qtfm.cn/live/4915/64k.mp3`(内置) / `https://ls.qingting.fm/live/4915/64k.m3u8`(API) | 内置→白名单**直连** / API→`_CORS_BAD`**代理** | 内置→`tencent://`**代理** / API→`direct://`**直连**(814 bug) | Web ✅ / APP ❌ |
| 怀集音乐之声 | 同上（`4804`） | 同上 | 同上 | Web ✅ / APP ❌ |
| 凤凰卫视资讯台 | `http://playtv-live.ifeng.com/live/06OLEEWQKN4_audio.m3u8`(内置) | `_CORS_BAD` → **代理** ✅ | `_isHls`→`direct://`→needProxy(ifeng)=false → **直连** ✅ | 两端均 ✅（出口相反） |
| CNR-1 中国之声 | `https://piccpndali.v.myalicdn.com/audio/cctv2_2.m3u8?`(内置) | 不在 CORS_BAD → **直连** ✅ | `direct://`→needProxy(myalicdn)=false → **直连** ✅ | 两端一致 ✅ |
| 民谣·蓝调 | `http://stream3.hndt.com/now/XWfN89gh/playlist.m3u8`(API id=140，**不在内置**) | 不在 CORS_BAD → **直连** ✅ | `direct://`→needProxy(hndt.com)=**true** → **代理** ✅ | 两端均 ✅（出口相反） |
| 德云社相声合集 | `https://stream.zeno.fm/yqawwmweq8mtv`(内置，`stream_type=generic`) | 非白名单海外源 → **直连** `<audio>` ✅ | 非 HLS + 不在白名单 → 默认 **`tencent://`** → 主代理、**零兜底** ❌ | Web ✅ / APP ❌ |

---

## 四、根因二：清晨/怀集 APP 端不能播 —— 两个历史 bug 叠加

### bug A：v5.37.2/code814 把 `qingting.fm` 误加进直连白名单
- 现象：API 阶段 url = `https://ls.qingting.fm/live/4915/64k.m3u8` → `needProxy()` 判"免代理"
  → `direct://` → **直连蜻蜓** → APP 直连该 host 不可达 → **无声**。
- Web 端同一 url 因 `station-hls.js` 的 `_CORS_BAD` 含 `ls.qingting.fm` → **强制走主代理** → 正常。
- **两端策略正好相反，即该 bug 根因。**（注释见 `AudioInterface.java:85-91`）
- 修法：从白名单移除 `qingting.fm`，恢复走代理。

### bug B：< v5.37.7/code819，非 HLS 国内源默认走 `tencent://`
- 现象：内置阶段 mp3（非 HLS）→ `_proxyExplicit=false` → 默认 `proxy='tencent'`
  → `exoplayer://tencent://https://lhttp.qtfm.cn/...mp3` → Java `tencent://` 分支
  → **绕开 needProxy、无兜底** → 实测该链路对 `lhttp.qtfm.cn` 头延迟 4.7~6.5s、
  **仅转发约 64KB 即断流** → **APP 静默无声**。
- Web 端同 url 命中 `qtfm.cn` 白名单 → 直连 0.39s 稳定 → 正常。
  （注释见 `station-manager.js:2266-2274`）
- 修法：非 HLS 的国内 9 个域改走 `direct://`，由 `needProxy()` 二次裁决 + RadioService 兜底。

> **结论：无论清晨/怀集走内置 mp3 还是 API m3u8，APP 端都会踩坑 —— 这正与用户现象吻合。**

---

## 五、根因三：德云社 APP 端不能播 —— 819 的修复范围漏掉了 zeno.fm

`station-manager.js:2276` 修复正则仅覆盖 9 个域：

```
neusoft\.com|radio\.cn|cri\.cn|rthk\.hk|ifeng\.com|qtfm\.cn|goldfm\.cn|cnr\.cn|ximalaya\.com|myalicdn\.com
```

**`zeno.fm` 不在其中**，于是链路为：

```
getAudioUrl(Web)      → 非白名单、非 http → "海外台"分支 → brShouldProxyDirect 无记录 → 直连 ✅
getAudioUrl(Native)   → 非 HLS + 不在白名单 → proxy 保持默认 'tencent'
                      → exoplayer://tencent://https://stream.zeno.fm/yqawwmweq8mtv
buildUrl()            → tencent:// 分支 → 直接包主代理（不走 needProxy）
RadioService:         → mainUrlIsDirect=false → fallbackProxyUrl 不构建 → 容灾链为空
主代理对 zeno.fm      → 实测仅回 513B → 全链路失败 → handleAllFallbacksFailed() → 静默无声 ❌
```

Web 端则靠浏览器 `<audio>` 直连（一直挂着等数据，容错远高于 ExoPlayer 的超时/watchdog），故能出声。

**处置建议（二选一）：**
1. 把 `zeno.fm` 加入 `station-manager.js:2276` 白名单 → 走 `direct://`，让 ExoPlayer 直连 + 主代理兜底；
2. 若确认主代理对 zeno.fm 确实不可用，则直接在库内换源。

---

## 六、根因四：版本错位（对我初版结论的补充解释）

- 我读取的是**工作区 819/5.37.7 的修复中代码**，用户测试的是**线上发布版**。
- 工作区 `AudioInterface.java` / `station-manager.js` 里的两段修复注释，**本身就是用户现象的直接答案**；
  我读到时没有把"注释记录的 bug"与"用户实测现象"对应起来 —— 这是初版分析的最大疏漏。

---

## 七、结论

| 电台 | Web | APP | 状态 |
|---|---|---|---|
| 清晨音乐台 | ✅ | ❌ | 已修（814 qingting 白名单 + 819 tencent 绕行），待发布验证 |
| 怀集音乐之声 | ✅ | ❌ | 同上 |
| 凤凰卫视资讯台 | ✅ | ✅ | 正常（两端出口相反但都可用） |
| CNR-1 中国之声 | ✅ | ✅ | 正常 |
| 民谣·蓝调 | ✅ | ✅ | 正常 |
| 德云社相声合集 | ✅ | ❌ | **未修**：`zeno.fm` 仍在 `tencent://` 无兜底通道，建议加白名单或换源 |

**一句话根因：** 网页端与 APP 端各自维护了一套出口决策（Web: 白名单直连/`_CORS_BAD` 代理 + `BR_FAILOVER` 全兜底；
APP: `tencent://` 强制代理无兜底 / `direct://` + `needProxy` 白名单），
两套策略**优先级相反且白名单独立演进**，于是同一个 url 在两端走向不同出口，
哪条出口对某个源站可用，直接决定该端能否出声。
