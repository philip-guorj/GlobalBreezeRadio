# Cloudflare 缓存规则方案（breezeradio.com.cn / dev.breezeradio.com.cn）

> 状态：**已实施**（2026-11-06，老 Page Rules API 代建 3 条规则并验证通过，见 §4 实施记录）。
> 原方案给两条落地路径：A) 控制台手工；B) API 代建 —— 最终走 B（Free 套餐下老 Page Rules API 可用，新 cache_rules API 仍 404）。
> nginx 未动；规则全部落在 CF 层。

## 1. 现状盘点（2026-11-06 实测，只读探测）

| URL | 源站响应头 | CF 行为 | 问题 |
|---|---|---|---|
| `/index.html` | `public, max-age=3600` | `cf-cache-status: DYNAMIC`（不回源缓存） | **矛盾点①**：CF 不缓存 → 每个首屏请求都走 CF→广州源站全链路（TTFB 1.3–2.7s 的主要来源之一）；同时浏览器侧 max-age=3600 让用户 1 小时内甚至不回源校验入口页 |
| `/sw.js`（生产实测） | `max-age=14400` | 边缘会缓存（EXPIRED/MISS） | **矛盾点②**：与仓库 nginx conf 里 `no-cache` 的意图不一致（线上 nginx 与仓库配置漂移，或 CF 侧另有 TTL 设置）。SW 脚本被钉 4 小时 → 新版本 SW 最坏 4h 后才被检查到 |
| `/styles.css` 等 .js/.css | `public, max-age=86400` | `cf-cache-status: HIT`（已边缘缓存） | 正常。资源带 `?v=<版本>` 缓存键，天然按版本失效 |
| `/app-version.json` | `no-cache` | `cf-cache-status: DYNAMIC` | 正常（热更清单必须新鲜） |
| `/web-updates/*.zip` | 落 `location /` 的 `max-age=3600` | 依赖 `?h=<md5前8>` 指纹防错版 | **风险点③**：热更包若被边缘长缓存，同 versionCode 重发时可能下发旧包；目前靠 URL 指纹兜底，规则上应显式 bypass 或 ≤5min |
| `/api/`、`/auth/` | 动态代理 | bypass（未缓存） | 保持 |
| 沙箱 `dev.breezeradio.com.cn/styles.css` | `public, max-age=86400` | 无 cf-cache-status（未边缘缓存） | 沙箱流量小，可随规则覆盖或单独 bypass，无性能诉求 |

体检报告基线：Lighthouse 首屏 TTFB 1.3–2.7s、完整 load 19.3s；源站本机 `/health` 30ms、API 4–96ms → 耗时几乎全在 CF→广州链路。**P1-① 的 minify（JS+CSS 源码 -35%）解决「传多少」，本方案解决「从哪传、存多久」。**

## 2. 推荐 Cache Rules（控制台照做版）

入口：CF 控制台 → 对应 Zone → **Rules → Cache Rules**（新版；旧版 Page Rules 等价，注意 Page Rules 数量配额）。

**两域名各建一份，规则从上到下按优先级匹配（首条命中即生效）：**

| # | 匹配条件（Expression） | 动作 | 说明 |
|---|---|---|---|
| 1 | `http.host in {"breezeradio.com.cn","www.breezeradio.com.cn","dev.breezeradio.com.cn"} and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/auth/") or starts_with(http.request.uri.path, "/proxy/"))` | **Cache Eligibility: Bypass** | 动态接口 + 电台流代理（`/proxy/` 是 streaming，绝不能边缘缓存） |
| 2 | `http.host in {...} and http.request.uri.path eq "/app-version.json"` | **Cache Eligibility: Bypass** | 热更清单：版本回滚/热更依赖它，必须每次新鲜 |
| 3 | `http.host in {...} and starts_with(http.request.uri.path, "/web-updates/")` | **Cache Eligibility: Bypass**（保守）或 **Edge TTL: 5 minutes**（折中） | 热更包走 `?h=md5` 指纹 URL，bypass 最稳；选 5min 需确认部署脚本始终带 `?h=`（当前是） |
| 4 | `http.host in {...} and (ends_with(http.request.uri.path, ".js") or ends_with(http.request.uri.path, ".mjs") or ends_with(http.request.uri.path, ".css") or ends_with(http.request.uri.path, ".png") or ends_with(http.request.uri.path, ".svg") or ends_with(http.request.uri.path, ".ico") or ends_with(http.request.uri.path, ".webmanifest") or ends_with(http.request.uri.path, ".woff2"))` | **Cache Eligibility: Cache Everything; Edge TTL: Override origin, 30 days; Query String: Ignore nothing（保留全部查询串入缓存键）** | 静态资源。`?v=<版本>` 入缓存键 → 每版新键、互不污染；`?sb=<token>`（沙箱）同样天然分键。30 天 = 热更包 zip 内文件兜底 |
| 5 | `http.host in {...} and (ends_with(http.request.uri.path, ".html") or http.request.uri.path eq "/" or ends_with(http.request.uri.path, "/sw.js") or ends_with(http.request.uri.path, "/service-worker.js"))` | **Cache Eligibility: Cache Everything; Edge TTL: 60 seconds** | 入口页短缓存：首屏 TTFB 从「全链路回源」降到「边缘命中」，且 60s 后自动换新版本（配合 `_sync_cache_busting` 的 `?v=` 与 SW CACHE_VERSION 双保险） |
| 6 | （默认兜底，无需建规则）其余路径 | 保持现状 bypass | CF 默认对未命中规则且源站无缓存头的请求不回源缓存 |

**关键语义说明：**

- **查询串入缓存键（Ignore nothing）**：必须保留。我们的版本失效机制全靠 `?v=6.19.x`；若「Ignore all」会把新旧版本混在一个缓存键上 → 用户拿到跨版本的 HTML+JS 组合。
- **sw.js 放 60s 而非 30d**：SW 是浏览器检查更新的入口，长 TTL 会把新版本 SW 的检查推迟（现状矛盾点②即此问题）。60s 对更新延迟无感，对 TTFB 无损失。
- **Edge TTL Override 优先于源站头**：CF「Override origin」后，源站的 `max-age=86400`/`3600` 不再影响边缘 TTL（浏览器侧 TTL 仍按源站头，除非同时改 Browser TTL —— 本方案不动浏览器头，避免扩大影响面）。

## 3. 配置后验证清单

1. `curl -sI "https://breezeradio.com.cn/index.html"` → `cf-cache-status: HIT`（二次请求）、`cache-control` 仍为源站值。
2. `curl -sI "https://breezeradio.com.cn/sw.js?v=<当前版本>"` ×2 → 第二次 `HIT`；发布新版后 60s 内 `MISS`。
3. `curl -sI "https://breezeradio.com.cn/styles.css?v=<当前版本>"` → `HIT`（现状已 HIT，应不变）。
4. `curl -sI "https://breezeradio.com.cn/app-version.json"` → 无 cf-cache-status 或 `DYNAMIC/BYPASS`。
5. Lighthouse 跑一次首屏：TTFB 应从 1.3–2.7s 显著下降（边缘命中时通常 <0.5s，视 CF 节点到广州回源基线）。
6. 热更回归：执行一次沙箱部署后 `curl -sI "https://breezeradio.com.cn/web-updates/web-<vc>.zip?h=<md5>"` → `DYNAMIC/BYPASS`（bypass 规则生效）。
7. 回滚演练：临时禁用规则 5 → `index.html` 恢复 DYNAMIC，确认分钟级可回退。

## 4. 实施记录（2026-11-06 已落地，全部 API 操作）

**结论：老 Page Rules API 在 Free 套餐可用，3 条规则已建好并验证；新 `cache_rules` API 在 Free 上仍是 404（10404）。**

### 4.1 关键实证发现（当日逐条实测，均已固化进 `scripts/deploy_cf_cache_rules.py` 注释）

- 老 API 的 POST body 必须用**老格式**（`targets`/`actions` 数组）；新 expression 格式一律 400/1003 "Unable to parse page rule"——此前"无法创建"的结论是用新格式试的，误判。
- Free 套餐硬约束（逐条验证过）：
  - 上限 3 条；每条规则 `targets` **恰好 1 个** url（多条 → 400 `.targets: This collection should contain exactly 1 element`）
  - `edge_cache_ttl` 最小 **7200 秒**（报错 `.settings[1].value: Your plan allows for a minimum TTL of 7200`）→ 原设计 60s / 600s 不可实现
  - action 白名单：`cache_level` / `edge_cache_ttl` 可用；`browser_ttl` 被拒（1005 "Missing or unconfigured setting"）
  - 新建规则默认 **disabled** → 必须 `PATCH status=active` 才生效
- **查询串计入缓存键**（实测：不同 `?v=` 各建独立缓存条目，无查询串是另一条）→ `?v=<versionName>` 版本键与 `&sb=<token>` 沙箱键天然分键，长 TTL 下 `?v=` 版本化与沙箱隔离均安全。
- **Free 套餐实际 TTL 下限为 14400 秒（4 小时），源站指定值与规则指定值都受抬升**（实测：① 源站 `public, max-age=60` → CF 响应被改写为 `max-age=14400` 并缓存；② 规则值 7200s 的首页条目实测存活 >126 分钟——7200s 必过期、14400s 自洽 → 规则值校验下限 7200s 只是语法下限，**条目实际最小 TTL = 14400s，首页规则实际窗口 = 4h 非 2h**）。影响：`/api/v1/stations`（源站 `api_server.py` 显式 60s）实际被边缘缓存 4h——**既有行为**（早于本记录的规则存在），各查询串变体独立缓存。电台列表因此最长 4h 不刷新（客户端对死台有降级处理，可接受；若要恒新鲜需源站改 no-cache，代价是源站压力）。
- 通配 `*breezeradio.com.cn/*` 按官方文档可覆盖子域；但沙箱 `dev.breezeradio.com.cn` 本就不走 CF 边缘缓存（响应无 cf-cache-status，既有状态）→ 规则对沙箱无影响，沙箱直连源站恒最新。
- 根路径 `/` 自然状态下是 **DYNAMIC**（源站 public 3600 却不被边缘缓存，原因未深究）→ 要边缘缓存必须 `cache_level=cache_everything` 强制。
- `sw.js` 源站头 `no-cache` → 即使被 `*.js` 规则命中，每次访问都回源再验证（REVALIDATED）= 恒最新，对 SW 更新流程是理想行为。

### 4.2 最终规则（3 条，均 active）

| priority | target（每规则 1 条） | 动作 | 说明 |
|---|---|---|---|
| 1 | `*breezeradio.com.cn/*.js` | Cache Everything + edge TTL **30 天** | 覆盖全部 JS 含 sw.js（?v= 分键，安全） |
| 2 | `*breezeradio.com.cn/*.css` | Cache Everything + edge TTL **30 天** | CSS |
| 3 | `*breezeradio.com.cn/` | Cache Everything + edge TTL 规则值 7200s（**实际窗口 4h**，Free 条目下限 14400s） | 首页（SPA 单入口）TTFB |

- 相对 §2 原设计的降级与取舍：
  - "8 种静态扩展名一条规则"不可行（每规则 1 target）→ 按字节量选 js / css 两条 + 首页一条；png/jpg/webmanifest/ico/woff2/mjs 回落源站自然缓存（1h/1d）。
  - "入口 60s"不可行（min 7200s）→ 首页规则 7200s（实际 4h，优于自然 DYNAMIC；**发放后用一次 `POST /zones/{id}/purge_cache` 清零窗口**，建议写入发放流程）。
  - "热更包 10min"不可行 → `/web-updates/` 回落源站自然 1h + `?h=md5` 指纹双保险（维持现状，不占规则名额）。
- 无需规则（源站头实测安全）：`/auth/` `/proxy/` 无缓存头 → DYNAMIC；`/app-version.json` 源站 `no-cache` → DYNAMIC；`/health` → DYNAMIC。**例外**：`/api/` 中显式带缓存头的端点（如 `/api/v1/stations` 源站 `public, max-age=60`）会被边缘缓存，且 Free 下限把 TTL 抬到 4h（见 4.1，既有行为）。

### 4.3 事故处理（当日）：来路不明的「全量缓存 31 天」旧规则

- 发现 zone 内已存在 1 条旧格式规则（created 2026-11-06 12:10 北京时间，来源不明）：`breezeradio.com.cn/*` + cache_everything + 31 天——**它实际在边缘缓存 `/api/`**（cf-cache-status: EXPIRED，且响应被注入 cache-control），Page Rules 缓存键对查询串参数不隔离 → 存在接口数据跨参数错配风险。**已立即删除**，站点回到安全基线后重建 3 条。

### 4.4 验证结果（2026-11-06 实测；脚本 `--verify` 可随时复跑）

- 首页 `/`：HIT / HIT（边缘缓存生效，此前为 DYNAMIC）
- `i18n-manager.js?v=<ver>`：MISS→HIT；`styles.css?v=<ver>`：MISS→HIT（30 天键）
- `sw.js?v=<ver>`：REVALIDATED（源站 no-cache 每次再验证，恒最新 ✓）
- `/app-version.json`、`/health`：DYNAMIC / DYNAMIC ✓
- 浏览器侧 cache-control 不被规则改写（仍为源站值，如 css `public, max-age=86400`）

### 4.5 升级路径

套餐升级后：新 `cache_rules` API（§2 五规则目标态：api/auth/proxy + app-version.json 显式 bypass、入口 60s、热更 10min）可用；届时退役本记录 3 条 Page Rules，切 §2。

### 4.6 生产发放记录（2026-11-06）

- 发放 **6.19.38/1324**（`deploy_all.py`：前端 www + 后端 server + 管理后台 /opt/br-admin + 重启 br-api/br-auth/br-admin + 热更包 web-1324.zip 1105KB + 清单 app-version.json）；部署后健康检查全绿（首页 200 / API 可用 / 服务 active）。
- 发放后发现的两个缓存事实（均已归档进 4.1/4.2/§5）：
  1. 首页规则缓存了发放前的旧壳（6.19.3 代），token 无 purge 权限；Free 实际 TTL 下限 4h → 旧壳窗口约 4h 自然过期（当日约 17:10 清零）；新访客旧壳数分钟内经 SW→app-version.json 热更自愈，已装用户不受影响。
  2. `/api/v1/stations` 被 Free TTL 下限抬到 4h 边缘缓存（既有行为，早于本次规则）。
- 后续建议：给发放流程配一个带 Cache:Purge 的 token（或发放时手动点一次控制台 Purge），消除 4h 旧壳窗口。


## 5. 回滚

每条规则 `PATCH /zones/{zid}/pagerules/{id} {"status":"disabled"}`（或 DELETE）单独回退（id 见脚本 `--dry-run` 输出或 CF 控制台 → Rules → Page Rules）；全部回退后首页回到 DYNAMIC、js/css 回到源站自然缓存（1d）。无需动源站/nginx。

**生产发放须知（2026-11-06 发放 1324 时实证）**：首页缓存窗口（规则值 7200s，实际被抬到 4h）在每次发放后需要**真实 purge**（token 带 Cache:Purge 权限调 `POST /zones/{id}/purge_cache`，或控制台 Cache → Configuration → Purge everything）。**规则 disable/enable 切换不能清既有缓存条目**（实测：重新启用后旧条目按原 TTL 继续服务，TTL 不重置）。若发放时 token 无 purge 权限，旧首页最长 4h 才自然过期（期间新访客首屏为旧壳，但旧壳 SW 会立即热更到新版、数分钟内自愈；已装用户不受影响）。

## 6. 两条落地路径

**A. 控制台人工**：按 §2 表格逐条建规则（两 zone 各 5 条，共 10 条；Page Rules 旧版则 5×2 条，注意免费档 3 条配额 —— 必须用 Cache Rules（无配额限制），不要用 Page Rules）。

**B. API 代建（2026-11-06 已落地，Free 套餐实际走的路径）**：token 权限 `Zone:Read + Page Rules:Edit`（pagerules scope，限定本 zone）即可；`scripts/deploy_cf_cache_rules.py` 用**老格式**幂等创建（同 target 跳过 / 不一致 PATCH / 新建后自动启用），支持 `--dry-run` 与 `--verify`。token 经 `CF_API_TOKEN` 环境变量传入不落盘。新 `cache_rules` API 在 Free 套餐仍 404，升级后可切 §2 五规则态。

## 7. 与 P1-① minify 的关系

minify（1303+）后 .js/.css 源体积 -35%（zip 包 -23%），CF 边缘缓存的字节数同步变小 → §2 规则 4 的 30 天边缘缓存命中时下行体积直接变小。两者叠加：边缘 HIT + 更小体积 + 首页 4h / 静态 30d 边缘缓存，首屏链路三段（CF→广州 TTFB、资源下载、JS 解析执行）同时受益。
