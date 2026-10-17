# 备用电台多出口扫描报告（版本 5.37.9 / code821）

- 日期：2026-09-27 02:18:38
- 样本：`www/stations_data.js` BUILTIN_STATIONS（200 台）
- 执行环境：中国大陆本地家宽（真实客户端视角）
- 出口：e0 直连 / e1 主代理腾讯云 / e2 CF Worker 自定义域名 / e3 明文 http
- 并发：e1=3，其他=8；主扫单出口超时 10s；失败台复核 已开启（并发 2 / 超时 8s）
- 总耗时：236s

---

## 0. 结论

- **CF Worker 自定义域名在中国大陆已可用**：e2 实测成功率 **96.0%**（192/200）；同批样本下旧 `workers.dev` 域名对照组 **0/6 全超时**，DNS 被污染到 128.242.250.157。
- **性能不劣于主代理**：e2 TTFB 中位 **1905ms**，e1 为 2390ms。
- **具备独立兜底价值**：3 台仅 CF 出口可达（Blues Radio、96.3 Beat Fm、国际新闻）。
- 主口径可播率 **98.0%**（196/200），平均链长 1.25，160 台首出口即命中。

---

## 1. 结论摘要

| 指标 | 数值 |
| --- | --- |
| 可播台数 | **196 / 200（98.0%）** |
| 成功出口分布 | e0 直连(https) 146，e1 主代理 49，e2 CF Worker 0，e3 明文(http) 1 |
| 平均出口尝试次数 | 1.25 |
| 一次命中（首出口即成功） | 160 台 |
| 试满 4 个出口 | 4 台 |

### 出口对照矩阵（每台独立实测，与主口径无关）

| 出口 | 实测台数 | 成功 | 成功率 | TTFB 中位/最小/最大 (ms) |
| --- | --- | --- | --- | --- |
| e0 直连(https) | 186 | 146 | **78.5%** | 2062 / 94 / 8219 |
| e1 主代理 | 200 | 193 | **96.5%** | 2390 / 844 / 7155 |
| e2 CF Worker | 200 | 192 | **96.0%** | 1905 / 671 / 5312 |
| e3 明文(http) | 5 | 1 | **20.0%** | 765 / 765 / 765 |

### CF Worker(e2) 与主代理(e1) 互补性（同源对照）

| 组合 | 台数 |
| --- | --- |
| 两者都成功 | 189 |
| **仅 CF Worker 成功** | **3** |
| 仅主代理成功 | 4 |
| 两者都失败 | 4 |

- 仅 CF 能救的台：Blues Radio、96.3 Beat Fm、国际新闻
- 仅主代理能救的台（前 20）：FM 80 FUNKY MUSIC、Radio 105、sham fm、Radio Mirchi masti

---

## 2. DNS 解析对照（本地）

| 域名 | 解析 IP |
| --- | --- |
| e1-main（breezeradio.com.cn） | 104.21.12.155 |
| e2-cf-custom（proxy.breezeradio.com.cn） | 172.67.132.46 |
| e2-cf-old（radio-proxy-cf.philip-guorj.workers.dev） | 128.242.250.157 |

### 旧 workers.dev 对照组（抽样 6 台，预期不可达）

| 电台 | 结果 | 原因 | 耗时 ms |
| --- | --- | --- | --- |
| 102.7 KIIS FM | ❌ | timeout | 3609 |
| Dance Wave! | ❌ | timeout | 3609 |
| Classic Vinyl HD | ❌ | timeout | 3592 |
| BBC World Service | ❌ | timeout | 3609 |
| CAPITAL FM | ❌ | timeout | 3609 |
| 101 SMOOTH JAZZ | ❌ | timeout | 3608 |

> 对照组成功率 **0/6**。

---

## 3. 按入口分类

| 入口原因 | 台数 | 可播 | 可播率 |
| --- | --- | --- | --- |
| overseas-direct-first | 91 | 89 | 97.8% |
| http→https 升级 | 68 | 66 | 97.1% |
| hls-direct | 22 | 22 | 100.0% |
| hls-dead-host(代理优先) | 8 | 8 | 100.0% |
| domestic-direct | 5 | 5 | 100.0% |
| hls-cors-bad(代理优先) | 4 | 4 | 100.0% |
| http-cn-whitelist→代理 | 2 | 2 | 100.0% |

---

## 4. 不可播电台（4 台）

| 电台 | host | 入口 | HLS | 各出口结果 |
| --- | --- | --- | --- | --- |
| Deep House Lounge | 198.15.94.34 | http→https 升级 |  | e0 直连(https)=timeout；e1 主代理=timeout；e2 CF Worker=http_502；e3 明文(http)=timeout |
| m2o originals radio | stream.zeno.fm | http→https 升级 |  | e0 直连(https)=timeout；e1 主代理=http_403；e2 CF Worker=http_502；e3 明文(http)=timeout |
| radiobaingan | stream.zeno.fm | overseas-direct-first |  | e0 直连(https)=timeout；e1 主代理=http_403；e2 CF Worker=http_502；e3 明文(http)=timeout |
| Red FM 93.5 | stream-174.zeno.fm | overseas-direct-first |  | e0 直连(https)=timeout；e1 主代理=http_403；e2 CF Worker=http_502；e3 明文(http)=timeout |

### 失败原因分布

| 原因 | 台数 |
| --- | --- |
| http_502 | 4 |
