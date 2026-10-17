# 备用电台播放成功率测试分析报告

- 日期：2026-09-14
- 对象：内置备用电台（`www/stations_data.js` 的 `BUILTIN_STATIONS`，共 200 个）
- 测试脚本：`scripts/test_backup_playback.py`（本报告配套）
- 数据来源：`reports/backup_playback_report_20260914_21*.json`

---

## 一、测试方法（与线上一致）

关键修正：线上播放器 `www/modules/player-core.js` 实际调用的是 **`station-manager.js` 的 `getAudioUrl()`**，
而不是 `stream-router.js` 的 `StreamRouter`（后者仅供 cache-system 使用）。二者 Web 端策略**不同**：

| 分支 | 条件 | 结果 |
|---|---|---|
| a | URL 含 `.m3u8` | **直连**（HTTP→HTTPS 升级），不走代理 |
| b | 命中国内域名白名单（neusoft/radio.cn/cri.cn/rthk/ifeng/qtfm/cnr/ximalaya/qingting/myalicdn…） | **直连** |
| c | 其余（**绝大多数境外电台**） | **走代理** `https://breezeradio.com.cn/proxy/audio?url=` |

→ 按此逻辑，200 个备用电台中 **159 个（79.5%）走后端代理**，34 个 HLS 直连，7 个国内域名直连。

测试环境：本机对 `breezeradio.com.cn` 代理发起真实请求，读到 ≥1 个音频块 / m3u8 清单即判成功；直连失败时再测代理（模拟容灾）。

---

## 二、测试结果

| 轮次 | 并发 / 超时 | 直连成功 | 代理救回 | **最终成功率** |
|---|---|---|---|---|
| R1 | 25 / 12s | 180 | 7/8 | **187/200 = 93.5%** |
| R2 | 25 / 12s | 176 | — | **183/200 = 91.5%** |
| R3 | 12 / 30s | — | — | 101/200 = 50.5%（**压测失真**） |

按真实路由拆分（R1）：

| Handler | 成功/总数 | 成功率 |
|---|---|---|
| proxy（走代理） | 147 / 159 | 92.5% |
| hls（直连） | 33 / 34 | 97.1% |
| direct-cn（直连） | 7 / 7 | 100% |

> R3 失真说明：并发 + 长连接（30s）会让 **单一代理出口 IP 对同源站点发起大量并发连接**被源站限流，
> 502 从 ~12 个暴增到 79 个。这不是用户真实场景（用户一次只播 1 台），但暴露了**代理出口的单点/限流风险**。

---

## 三、失败根因

两轮共同失败（**硬失败 9 个，全部在代理路径**）：

| 电台 | 原始 URL 特征 | 直连（本机） | 代理 | 根因 |
|---|---|---|---|---|
| RTL2 | streamer-02.rtl.fr | 404 | 502 | **URL 已失效**（源站 404） |
| RTL France | streaming.radio.rtl.fr | 404 | 502 | **URL 已失效** |
| 100% NL | streamtheworld.com | 403 | 502 | **源站封锁数据中心/代理 IP** |
| Amor CDMX | streamtheworld.com | 403 | 502 | 同上 |
| m2o originals | stream.zeno.fm | timeout | 502 | **源站限流代理出口 IP** |
| radiobaingan | stream.zeno.fm | timeout | 502 | 同上 |
| Red FM 93.5 | stream-174.zeno.fm | timeout | 502 | 同上 |
| Deep House Lounge | 198.15.94.34:8006 | timeout | 502 | 源站不可达/仅特定网络 |
| talkSPORT | http://radio.talksport.com | **https 可播** | 502 | http 路径失效，需改 https |

抖动失败（12 个实例，仅某一轮失败）：超时/空流，属代理首包慢 + 探测超时差异。

---

## 四、根因定位（代码级）

`server/api_server.py` → `/proxy/audio`：

```python
_get_proxy_client(): timeout = httpx.Timeout(connect=8.0, read=30.0, write=10.0, pool=10.0)
_PROXY_LIMITS = httpx.Limits(max_keepalive_connections=20, max_connections=50)
```

- `resp.status_code >= 400 → HTTPException(502)`：上游 403/404 一律转成 502，前端无法区分"源站失效"与"代理故障"。
- 连接失败 → 502 `连接上游失败`；已有 https→http 一次降级（`_proxy_send_with_http_fallback`），但**无重试**。
- **read=30s 过长**：首包卡住时，前端要等 30s 才触发容灾切换，体感"点了没反应"。
- **无每源站并发限制**：单一出口 IP 对同源突发 → 源站限流 → 大面积 502（R3 已复现）。

前端容灾链 `www/proxy-config.js` → `BR_FAILOVER`：云代理 → Render 备代理 → 源站直连(https) → http 降级。
实测可救回部分（约 5/13），但 Render 免费版冷启动慢、且同样受出口 IP 限制。

---

## 五、优化提升方案

### P0 — 代理层（解决 502，收益最大）

1. **502 分流 + 自动重试**
   - 上游 404/403：立即判定该源不可用，返回明确状态（不再占用 30s），前端直接跳下一出口。
   - 上游 5xx/429/连接中断：**换连接重试 1 次**（短退避），仍失败才 502。
2. **出口 IP 池**：zeno.fm / streamtheworld 是对"单一出口 IP"限流/封禁。
   接入 2~3 个代理出口（腾讯云 + Render + 新增节点）轮换，可解掉 zeno(3) + streamtheworld(2) 共 5 台硬失败。
3. **streamtheworld 专项**：除 minimal UA 外，补 `Referer/Origin`；若仍 403，走出口 IP 轮换。

### P0 — 数据层（最快见效）

4. **刷新失效 URL**：RTL2 / RTL France 上游 404，用 Radio Browser API 拉最新 stream URL 回写。
5. **修正协议**：talkSPORT 改 `https://`（实测 https 可播，http 502）。
6. 定期用 Radio Browser 有效性巡检，**剔除长期不可达电台并替换**，保持 200 个备用源全绿。

### P1 — 代理性能/超时

7. `read` 超时 **30s → 10~12s**（音频首包足够），`connect` **8s → 5s**，让容灾切换更快、体感更好。
8. **增加每源站并发信号量**（按 host 限流，如 2~4/源），配合 `max_connections` 上调（50 → 200），
   避免单出口对同源突发被限流（此即 R3 大量 502 的成因）。

### P1 — 前端路由与容灾

9. 降低对单一代理的依赖：对**本机可直连**的源（尤其 HLS，实测 97~100%）优先直连，代理作兜底。
   （注意 Web 端 CORS/混合内容限制，境外 http 源仍需代理，重点是把代理做稳。）
10. 容灾链优化：**预热备出口**（Render 冷启动 30~50s，易被误判不可用）、缩短首包判定时间、
    把"出口记忆"(`br_route_mem_v1`) 的 TTL 与命中率纳入监控。

### P2 — 监控

11. 把本脚本接入定时巡检（每 1~6 小时跑一次），成功率跌破阈值（如 92%）即告警，
    并把新出现的 502 源站自动记录，形成"待修复源站清单"。

---

## 六、预期收益

| 措施 | 预估提升 |
|---|---|
| 修复 9 个硬失败中的 ~7 个（URL 刷新 + 出口 IP + https 修正） | +3.5% |
| 抖动失败（12 实例）经超时/重试优化消除大半 | +2~3% |
| **合计：93.5% → 约 97%+** | |

---

## 附：复现命令

```bash
python scripts/test_backup_playback.py --concurrency 25 --timeout 12        # 基线复测
python scripts/diag_failover.py                                            # 失败电台容灾诊断
```
