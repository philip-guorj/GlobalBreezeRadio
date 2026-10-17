# BR 迁移执行清单（Runbook）

> 关联方案：`docs/BR迁移CF工作方案.md`（v1.3）
> 原则：叠加式迁移，**旧腾讯云单机全程保留到主动切 DNS**；回滚 = 改 DNS 指回腾讯云（先降 TTL）。
> 标注「⚙️ 我来做」= 可在开发机直接改代码；「🔧 你来做」= 需你在 Cloudflare / 腾讯云 / 家服上操作。

---

## 阶段 0：准备与门槛（go/no-go）

- [ ] 🔧 确认家服务器：Windows、24h 开机、上行带宽、稳定供电（UPS 可选）。
- [ ] 🔧 **大陆可达性实测（必须过，否则暂停）**：
  - 从移动 / 电信 / 联通分别 `curl https://www.cloudflare.com/cdn-cgi/trace`，看 `loc` / `colo`（注意是否绕 LAX）。
  - 确认 `globalbreezeradio.com` 经 CF 代理返回 200；`*.workers.dev` 返回 000（禁用）。
  - 用 CF Worker 代理**真实电台流**测首帧 / 卡顿，而非仅 HTTP 200。
  - 任一主流 ISP 不可达 → 暂停全量迁移，保留国内入口。
- [ ] 🔧 Cloudflare：注册 / 登录，添加 zone `globalbreezeradio.com` 与 `breezeradio.com.cn`。
- [ ] 🔧 在 CF 给 `.cn` 配**边缘 301 重定向**到 `.com`（零服务器，不需腾讯云）。

---

## 阶段 1：边缘层（低风险、立竿见影）

- [ ] 🔧 前端静态上 **CF Pages**（或 R2）；Service Worker 作用域 / Manifest 保持。
- [ ] 🔧 部署 `cf-worker` 音频代理，路由 `globalbreezeradio.com/proxy/* → Worker`（`.cn` 经 301 已统一）。
- [ ] 🔧 前端 `RadioConfig.cloudProxyUrl` / `getApiUrl` 改为指向 `globalbreezeradio.com`。

---

## 阶段 2：边缘解析（解决"关机播收藏"）✅ 代码已就绪

- [x] ⚙️ CF Worker 新增 `/resolve/{uuid}` 端点读 KV（`cf-worker/index.js`，未配置/未命中返回 404，前端自动回退）。
- [x] ⚙️ 前端 `player-core.js` 的 `_resolveStationFromServer` 改为**边缘 KV 优先、家服 API 回退**（`proxy-config.js` 新增 `cfResolveBase`）。
- [x] ⚙️ 家服脚本 `server/push_catalog_to_kv.py`：推送活跃子集（`lastcheckok AND url_resolved IS NOT NULL`）→ 生成 `kv_bulk.json`。
- [ ] 🔧 在 CF Dashboard 建 KV 命名空间，把 ID 填进 `wrangler.toml` 的 `STATION_KV.id`。
- [ ] 🔧 Dashboard → Workers → Routes 添加**路径路由** `globalbreezeradio.com/resolve/* → radio-proxy-cf`（勿路由整个域名）。
- [ ] 🔧 `npx wrangler deploy`；家服跑 `python server/push_catalog_to_kv.py`（或设 `BR_KV_PUSH=1` 直写），定期重跑。

---

## 阶段 3：家服接入（Tunnel）

- [ ] 🔧 家服装 `cloudflared`，建**命名 Tunnel**，`api.globalbreezeradio.com → localhost:8100`。
- [ ] 🔧 前端 `API_BASE` 指向 `https://api.globalbreezeradio.com`。
- [ ] 🔧 验证：家服在线时 API 正常；关机时仅"需家服的功能"降级，播放不受影响。

---

## 家服 Windows / F 盘部署（方案 §3.6）

- [ ] 🔧 拷项目到 `F:\radio-pwa\`（排除 `.venv/` `__pycache__/` `.env` `node_modules/`）。
- [ ] 🔧 F: 重建 venv：`python -m venv venv` + `pip install -r requirements.txt`（**勿复制 D: 的 venv**）。
- [ ] 🔧 `.env` 配置（DB / AI / SMTP）。
- [ ] 🔧 安装 PostgreSQL + `ffmpeg.exe`（入系统 PATH）。
- [ ] 🔧 `pg_dump`（腾讯云）→ `pg_restore`（家服）恢复 `radiobreeze`。
- [ ] 🔧 定时任务改 **Windows 任务计划程序**（或 Python `schedule` 常驻）；`admin_server.py` 已做 Windows 容错（本次已改）。

---

## 阶段 5 / 6：收尾与释放

- [ ] ⚙️ 管理后台 `admin.globalbreezeradio.com`；短链 → KV；Geo → `cf.country`。
- [ ] ⚙️ **发原生 App 更新**：Android `RadioService.java`(203/248/446/1885)、`RadioJSInterface.java`(11)、`AudioInterface.java`(22/119/179) 硬编码 `breezeradio.com.cn` + `AndroidManifest.xml` App Links 仅 `.cn` → 改为域名可配置 + App Links 加 `.com`。
- [ ] 🔧 稳定后释放腾讯云；`.cn` 停放 / 到期不续。

---

## 回滚（方案 §9）

- 任何阶段出问题：DNS 改回腾讯云 IP（**切前先把 TTL 降到 60–300s**），分钟级恢复；云库数据完整（`pg_dump` 不删源）。
- 切换时设 30min 只读维护窗口，避免双向写入冲突。
- 家服 PG 定时备份到 R2（R10）。

---

## 已完成的代码准备

- ✅ `server/admin_server.py` `get_server_stats()` 改为跨平台（Linux 不变 / Windows `wmic` best-effort），消除 R12 阻塞。
- ✅ `docs/BR迁移CF工作方案.md`（v1.3）：含目标架构、域名策略（全面切 .com + .cn 301）、家服 Windows/F 盘部署、分期步骤、风险 R1–R12、决策记录、回滚与失败概率。
