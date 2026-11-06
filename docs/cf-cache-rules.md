# Cloudflare 缓存规则方案（breezeradio.com.cn / dev.breezeradio.com.cn）

> 状态：**方案文档，未改任何 CF 配置**（2026-11-06，P1-① minify+CF 项）。
> 本文给两套落地路径：A) 人工在 CF 控制台照做；B) 提供 CF API token 后由脚本/API 代建。
> 前置说明：nginx 变更属用户明确指令范围，本文不改 nginx；规则全部落在 CF 层。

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

## 4. 实施记录（2026-11-06）

- 实测 breezeradio.com.cn 为 **Free 套餐**：新版 `cache_rules` API 对该套餐不存在（HTTP 404 / 10404）；
  老 Page Rules API 可 list 但**拒绝一切创建**（含文档原版示例体，400 / 1003 "Unable to parse page rule"）。
  → 两 API 通道均不可用，落地改走**控制台手工建规则**。
- Free 套餐配额：Cache Rules（新 UI）可用；Page Rules 老 UI 上限 3 条。
- 源站头已天然安全、不占规则名额（2026-11-06 实测）：
  - `/api/` `/auth/` `/proxy/`：无缓存头 → CF DYNAMIC，不边缘缓存
  - `/app-version.json`：源站 `no-cache` → DYNAMIC
- **Free 三规则版（控制台照建）**：
  1. 静态资源：`File extension is one of` js, mjs, css, png, svg, ico, webmanifest, woff2 → Cache Everything + Edge TTL Override origin **30 days**
  2. 入口+SW：自定义表达式 `(http.request.uri.path eq "/" or ends_with(http.request.uri.path, ".html") or ends_with(http.request.uri.path, "/sw.js") or ends_with(http.request.uri.path, "/service-worker.js"))` → Cache Everything + Edge TTL Override origin **60 seconds**
  3. 热更包：`URI path starts with` `/web-updates/` → Edge TTL Override origin **10 minutes**（eligibility 不动）
  - 优先级从上到下 1→2→3；查询串保持默认（全部入缓存键，`?v=` 版本分键）。
  - §2 的 5 规则版为套餐升级后的目标态（bypass 两条可显式化）。
- 验证：建完跑 `CF_API_TOKEN=... python3 scripts/deploy_cf_cache_rules.py --verify`（该脚本的创建路径在套餐升级后可直接启用，幂等）。


## 4. 回滚

每条 Cache Rule 在控制台单独 Disable 即回退该条；全部禁用后恢复现状（静态 .css 回到 86400 自然缓存，HTML 回到 DYNAMIC）。无需动源站/nginx。

## 5. 两条落地路径

**A. 控制台人工**：按 §2 表格逐条建规则（两 zone 各 5 条，共 10 条；Page Rules 旧版则 5×2 条，注意免费档 3 条配额 —— 必须用 Cache Rules（无配额限制），不要用 Page Rules）。

**B. API 代建**：提供一个 CF API token（权限 `Zone: Cache Rules: Edit`，可限定这两个 zone）给我，我写 `scripts/cf_cache_rules_apply.py` 调 `/zones/{id}/cache/rules` 批量创建，先 `DRY_RUN` 打印 payload 再 `APPLY` 执行，并在 `.env` 里只存 token 的文件名引用不落明文（或你自行托管）。CF API 文档：`POST /zones/{zone_id}/cache/rules`。

## 6. 与 P1-① minify 的关系

minify（1303+）后 .js/.css 源体积 -35%（zip 包 -23%），CF 边缘缓存的字节数同步变小 → §2 规则 4 的 30 天边缘缓存命中时下行体积直接变小。两者叠加：边缘 HIT + 更小体积 + 60s 入口缓存，首屏链路三段（CF→广州 TTFB、资源下载、JS 解析执行）同时受益。
