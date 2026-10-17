# BR（寰宇听风环球收音机）迁移 Cloudflare 工作方案

> 版本：v1.3 ｜ 日期：2026-10-07
> 范围：将 BR 后端/前端从"腾讯云单机"迁移到「Cloudflare 免费边缘 + 家里服务器」混合架构。
> 说明：文中 Cloudflare 免费档具体额度（请求数/CPU/读写行数等）会随时间调整，落地前请以 Dashboard 当前数值为准。
> v1.1 变更：新增 §3.6 家用服务器形态与代码可移植性核查（Windows / F 盘部署、venv 重建、Windows 适配），并扩展阶段 4、新增风险 R12。
> v1.2 变更：核实 `.cn` 未备案，纠正原"已备案/接入注销"假设；域名策略改为"全面切 `.com` + `.cn` 仅做 CF 边缘 301 重定向"，同步更新 §2.2/§2.4/§3.1/§3.3/§3.5/阶段0/1/3/6、风险 R2/R3、决策记录 #1。
> v1.3 变更：新增 §9 回滚预案与失败概率评估（叠加式迁移、回滚=改 DNS、回滚步骤、补强建议）。

---

## 1. 文档目的与范围

目标：在**不（或极少）重写现有代码**的前提下，利用 Cloudflare 免费档承载边缘能力（DNS/SSL/CDN/静态托管/音频代理/边缘解析），把重计算（PostgreSQL、FastAPI、ffmpeg、定时任务、AI）留在**家里服务器**，通过 Cloudflare Tunnel 安全暴露；同时解决「家服务器关机时用户仍能播放收藏电台」这一核心可用性诉求。

本方案覆盖：现状分析、目标架构、迁移步骤、风险对策、工作量评估、回滚预案与失败概率、待确认事项。

---

## 2. 现状分析

### 2.1 系统组件（基于代码核查）

| 组件 | 位置 | 技术栈 | 关键依赖 |
|---|---|---|---|
| 前端 PWA | `www/` | 静态 HTML/JS/CSS，Service Worker | 后端地址 `breezeradio.com.cn`（可由 `window.API_BASE` / `window.RadioConfig.cloudProxyUrl` 覆盖） |
| 后端 API | 根目录 `api_server_v2.py` | FastAPI + psycopg2 | **PostgreSQL**（`radiobreeze`），35 个路由 |
| AI 服务 | `server/ai_service.py` | OpenAI 兼容多 Provider（Groq/DeepSeek/NVIDIA/Agnes） | 外部 HTTPS API |
| 音频代理 | `cf-worker/index.js`（已存在） | Cloudflare Worker（JS） | 直接 fetch 上游流地址 |
| 定时任务 | `server/` 下约 10 个脚本 | Python + crontab | 重 DB + 网络爬虫（拉站/抓图标/EPG/健康检测/geo 回填/质量分/用户偏好） |
| 音频分析 | `server/analyze_audio_content.py` | **ffmpeg + numpy 子进程** | 二进制 ffmpeg |
| 短链服务 | `server/short_url_service.py` | 内存字典（无 Redis，重启即失） | 无持久存储 |
| 管理后台 | `server/admin_server.py` + Jinja2 模板 | FastAPI/服务端渲染 | PostgreSQL |

### 2.2 当前部署拓扑（腾讯云）

```
用户/App ──HTTPS──> 腾讯云 CVM（nginx + FastAPI:8100 + PostgreSQL + ffmpeg + 定时脚本）
                     └─ breezeradio.com.cn / globalbreezeradio.com（DNSPod/腾讯云）
```

- 两个域名均在**腾讯云注册**；**`.cn` 未做 ICP 备案**（已核实，无备案约束，撤腾讯云不产生"注销接入"问题）。
- 前端静态、后端 API、数据库、ffmpeg、定时任务**全部堆在单机**。

### 2.3 已有 Cloudflare 资产

- `cf-worker/index.js`：**音频代理已用 JS Worker 实现**（含 HLS 重写、重定向跟随），可直接复用。
- 代码注释显示 Render 已挂起、代理已切到 CF Worker（美国出口）——证明 Worker 路线在生产可用。

### 2.4 关键技术约束

1. **PostgreSQL 专有语法**：`JSONB` 列、`tsvector+GIN` 全文索引、`ON CONFLICT ... DO UPDATE`、`RETURNING (xmax=0) AS is_insert` 等，与 SQLite/D1 不兼容。
2. **Python + 原生二进制**：ffmpeg 子进程在 Workers 上**完全无法运行**。
3. **`.cn` 无 ICP 备案（已核实）**：本域名从未备案，撤掉腾讯云服务器**不存在"注销接入备案"问题**；但反过来，未备案的 `.cn` 若指向海外 CF 在大陆反而更不稳，故决策**全面切到 `.com`**，`.cn` 仅作 CF 边缘 301 重定向（零服务器）。
4. **Cloudflare 免费档限制**：Workers Free 单请求 **CPU 10ms**、日请求 10 万；KV/D1 有每日读写上限；免费 Cron Triggers 触发频次极低。

---

## 3. 目标架构（未来的样子）

### 3.1 整体拓扑

```
用户/App
   │ HTTPS（CF 边缘，免费 SSL/CDN；大陆可达性见 R11 实测门槛，与域名备案无关）
   ▼
Cloudflare 免费档
   ├─ Pages / R2        → 前端静态（可选，省家宽上行）
   ├─ Worker(已有)      → 音频代理 /proxy/audio（播放只靠 url，不碰家服务器）
   ├─ Worker(新增)      → /resolve/{uuid} 边缘解析（读 KV 目录）
   ├─ KV                → 电台目录镜像 {uuid -> url_resolved}
   ├─ DNS + Tunnel      → api.globalbreezeradio.com 隧道到家服务器
   ▼ (cloudflared 出站，无需公网 IP / 不怕 CG-NAT / 不开端口)
家服务器（24h 开机）
   ├─ PostgreSQL(radiobreeze)   ← 原样
   ├─ FastAPI :8100             ← 原样
   ├─ ffmpeg 分析 / 定时脚本      ← 原样
   └─ AI 调用外部 Provider        ← 原样（不占 CF 请求预算）
腾讯云（迁移完成后释放）
   └─ 不再需要（`.cn` 未备案、无备案锚点需求；`.cn` 仅作 CF 301，不依赖任何服务器）
```

### 3.2 组件归属

| 能力 | 落地位置 | 是否需重写 |
|---|---|---|
| 前端静态 | CF Pages / R2（或留家 nginx 经 Tunnel） | 否 |
| 音频代理 | CF Worker（已有） | 否 |
| 边缘解析（id→url） | CF Worker + KV | 否（新增小模块） |
| 后端 API / DB | 家服务器（原样） | **否** |
| ffmpeg / 定时任务 | 家服务器（原样） | **否** |
| AI | 家服务器直连外部 API | 否 |
| 短链 / Geo | KV / CF 自带 `cf.country` | 少量改写 |
| 管理后台 | 家服务器（原样）或 Pages+少量 API | 否/少量 |

### 3.3 域名策略（已确认：全面切到 .com，`.cn` 仅作 301 重定向）

> 已核实：**`breezeradio.com.cn`（.cn）未做 ICP 备案**，因此无任何备案/接入约束，腾讯云实例彻底无需保留。决策：**功能域全面切到 `globalbreezeradio.com`（.com）**；`.cn` 不再承载业务，仅在 Cloudflare 做纯边缘 301 重定向到 `.com`（零计算、零服务器）。

- **`globalbreezeradio.com`（.com）**：无 ICP 要求，全迁 Cloudflare（Pages/Worker/Tunnel/KV），作为**唯一功能域**（含 `api.` / `admin.` 等子域）。
- **`breezeradio.com.cn`（.cn）**：未备案，指向海外 CF 在大陆反而更不稳，故**不作为功能域**。处置：在 CF 配一条边缘 301 重定向到 `globalbreezeradio.com`（纯 DNS/规则，不需任何服务器）；保留注册即可，待原生 App 发版覆盖用户后可停放/到期不续。
- 前端 `API_BASE` / `RadioConfig.cloudProxyUrl` 改为指向 `globalbreezeradio.com` 下各子域（`api.` / 代理 `/proxy/*` 等）。
- **原生 App 发版（唯一实质成本）**：Android `RadioService.java` / `RadioJSInterface.java` / `AudioInterface.java` 硬编码 `.cn`、`AndroidManifest.xml` App Links 仅 `.cn`——需改为域名可配置 + App Links 加 `.com` 并商店发版；发版前旧 App 经 `.cn` 301 仍可访问 API（仅 HLS `realUrl.contains("breezeradio.com.cn/proxy")` 主机判定会失配，个别 HLS 流异常）。
- **⚠️ Worker 必须绑定自有域名，禁用 `*.workers.dev`**：实测（中国移动网络，`loc=CN`）显示 `workers.dev` 返回 000（不可达），而自有域名经 CF 代理返回 200。因此音频代理、解析 Worker 等全部路由到 `globalbreezeradio.com` 下（如 `/proxy/*`、`/resolve/*`），**绝不使用默认的 `.workers.dev` 地址**。

### 3.4 家服务器关机时的可用性（核心诉求）

播放一首收藏电台，链路是：`本地收藏(url) → playStationByUrl → CF 音频代理 Worker → 上游流`。

- **同设备、曾收藏（本地有 url）**：`localStorage.radioFavorites` 已存完整 station 对象（含 `url`），**全程不碰家服务器，关机照播**。✅（代码已支持，无需改动）
- **云收藏仅有 id、需解析 url**：现状解析走家服务器 `/api/v1/stations/{uuid}`，关机即断。对策见第 4 阶段 2：**把目录镜像到 KV + 新增 CF 解析 Worker**，让"id→url"也在边缘完成。✅
- **全新设备 + 未登录 + 家服务器关机**：连"我收藏了哪些台"的列表都在家服务器 DB，无法获知——属可接受限制（详见风险表）。

### 3.5 用户影响与平滑迁移策略

**核心结论：采用"全面切 .com + `.cn` 边缘 301 + 库迁移"，用户经 301 平滑过渡；唯一需发版的是原生 App 的域名硬编码。**

#### 3.5.1 域名硬编码现状（决定影响面）
- **前端 / Web / PWA（`www/`）**：`API_BASE_URL`、`getApiUrl()`、`RadioConfig.cloudProxyUrl` 默认均指向 `breezeradio.com.cn`。
- **原生 Android（`android/...`）**：在 `RadioService.java`(203/248/446/1885)、`RadioJSInterface.java`(11)、`AudioInterface.java`(22/119/179) 多处**写死** `https://breezeradio.com.cn`，且 `AndroidManifest.xml`(32-33) 的 App Links 仅拦截 `.cn`。
- **原生 iOS**：本仓库仅 `ios/exportOptions.plist`，无原生源码；实际与 PWA 共用同一份 `www/`，依赖 JS 中写死的 `.cn`，影响面同 PWA。

#### 3.5.2 影响面（全面切 .com + .cn 301）
| 对象 | 影响 | 处理 |
|---|---|---|
| 前端 / Web / PWA | 默认指向 `.cn` 将 301 到 `.com`；已装 PWA（从 `.cn` 安装）origin 变化可能需重加主屏 | 配置改指向 `.com`；旧安装经 301 过渡 |
| 原生 Android/iOS App | 硬编码 `https://breezeradio.com.cn` + App Links 仅 `.cn` | **需发版**：域名可配置 + App Links 加 `.com` + 商店审核（全面切换唯一实质成本） |
| 账户数据 | 无影响 | `pg_dump` 迁库后全部保留，用户免重新登录 |
| 书签/外链 | 指向 `.cn` | `.cn` 在 CF 做 301 重定向，自动跳转 `.com` |

> 注：旧 App 在发版前经 `.cn` 301 仍可访问 API，但 `AudioInterface` 的 `realUrl.contains("breezeradio.com.cn/proxy")` HLS 主机判定会失配，个别 HLS 流表现异常——属过渡期已知问题，发版后消失。

#### 3.5.3 推荐执行
1. **加 zone + 配 301**：把 `globalbreezeradio.com` 与 `breezeradio.com.cn` 都加入 CF zone；`.com` 承载全部 Pages/Worker/Tunnel/KV，`.cn` 仅配一条边缘 301 重定向到 `.com`（零服务器）。
2. **先迁库再切 DNS**：低峰期 `pg_dump` 腾讯云 PostgreSQL(`radiobreeze`) → 恢复到家服务器；确认数据一致后再把 `.com` 的 DNS 切到 CF（家服经 Tunnel）。CF 代理平滑过渡，仅 DNS 传播期（分钟~小时）零星抖动。
3. **发原生 App 更新**：域名改为可配置 + App Links 加 `.com`，商店发版；覆盖用户后 `.cn` 可停放/到期不续。发版前旧 App 经 `.cn` 301 过渡（HLS 主机判定失配为已知过渡问题）。

#### 3.5.4 稳态行为变化（用户可感知，多为正面）
- API 延迟略增（客户端→CF→Tunnel→家服务器，+20~50ms，无感）。
- **家服务器关机**：登录 / 云端收藏同步 / 历史 / 推荐 / 搜索暂不可用，但**已收藏电台照常能播**。
- 短链更耐久（内存字典 → KV）。
- 地区识别改用 CF 自带 `cf.country`。

### 3.6 家用服务器形态与代码可移植性核查（支持 Windows / 任意盘，如 F:）

> 已确认家服务器为 **Windows** 主机，项目计划部署到 **F 盘**（如 `F:\radio-pwa`）。本小节核查现有代码是否"绑死"开发机路径（D 盘 / Linux 路径），结论：**运行时代码跨平台、可搬任意盘，仅少数开发工具脚本与 Linux-only 命令需留意。**

**代码可移植性核查（基于实际文件检索）**

- 运行时用相对路径：`api_server_v2.py:812` `Path(__file__).parent / "static" / "top100.json"`；`admin_server.py:193` `Path(__file__).parent / "admin_templates"`——均相对脚本自身，换盘/换机自动跟随。
- 配置走 `.env`（dotenv）：DB 用 `BR_DB_HOST/PORT/NAME/USER/PASSWORD` 连接串，不经过代码绝对路径；唯一定义绝对路径的是 `BR_SSH_REMOTE_DIR=/var/www/breezeradio`（部署用，可改/可弃）。
- 唯一写死 `D:\Working\Claw\radio-pwa` 的是 `check_*.py` 这批**开发诊断脚本**（`sys.path.insert(0, 'D:\\...')`）——它们是开发者 SSH 远程检查服务器的工具，**非运行服务**，搬家后可不部署或改路径。
- ffmpeg 未硬编码路径：`server/` 中无绝对 ffmpeg 路径，应为 `subprocess` 调 `ffmpeg`（走系统 PATH），装 `ffmpeg.exe` 并加入 PATH 即可。
- 数据库独立：PostgreSQL 经 host/port 连接，app 在不在 F: 与 DB 位置无关；迁库是独立步骤（阶段 0）。

**家用服务器（Windows / F 盘）部署清单**

1. 拷项目树到 `F:\radio-pwa\`，排除 `.venv/`、`__pycache__/`、`.env`（含真密码）、`node_modules/`。
2. **重建虚拟环境（关键）**：在 F: 上 `python -m venv venv` + `pip install -r requirements.txt`。
   > ⚠️ **不要从开发机直接复制 venv**——venv 的 shebang 内嵌绝对路径（指向 D: 的 python），换盘/换机必坏。务必在 F: 重新创建。
3. `.env` 配置：DB 连接不变（`BR_DB_HOST=127.0.0.1` 等）；部署相关项按新机调整（`BR_SSH_REMOTE_DIR` 等，若不再用旧 SSH 部署脚本可忽略）；AI Key/SMTP 照填。
4. PostgreSQL：家服安装 PG，app 经 `127.0.0.1:5432` 连；`pg_dump`（云）→ `pg_restore`（家）恢复 `radiobreeze`。
5. ffmpeg：装 `ffmpeg.exe` 并加入系统 PATH（音频分析脚本走 PATH 调用）。
6. 启动验证：`uvicorn api_server_v2:app --port 8100`，本地探活确认。

**Windows 特有适配（生产原为 Linux：nginx + crontab + top/free/df）**

- **定时任务（~10 个脚本）**：Linux `crontab` 在 Windows 不存在 → 改用 **任务计划程序（Task Scheduler）** 逐个建触发器，或跑一个 Python `schedule` 常驻进程统一调度。属于运维改动，非代码重写。
- **管理后台系统命令**：`admin_server.py:337-360` 用了 `top`/`free`/`df`/`uptime`/`cat /proc/loadavg` 这些 **Linux-only** 命令做服务器状态展示。Windows 上会报错 → 这几个管理面板端点会 500（**主电台 API 不受影响**）。需改 Windows 等价（`wmic`/`Get-Counter`/`systeminfo`）或加 `try/except` 跳过。
- **nginx（可省）**：旧 `_new_nginx.conf` 是 Linux nginx；用 Tunnel 后可直接省掉，Tunnel 指向 `localhost:8100`（uvicorn），家服不用管 HTTPS/证书（由 CF 终止）。如需本地反代再装 Windows 版 nginx。
- **部署脚本**：`deploy/` 下 `deploy-ssh.py`、`_deploy_*.py`、`upload_*.py` 走 paramiko + Linux 路径；家服若不再用这套 SSH 推送则无需处理，若保留则改 `BR_SSH_REMOTE_DIR` 与系统命令。

---

## 4. 迁移步骤（分阶段）

### 阶段 0：准备与盘点
- 核实 `breezeradio.com.cn` **未备案**（已确认），无需任何备案/接入处理，腾讯云可整体释放。
- 确认家服务器可 24h 开机、有稳定供电；记录上行带宽。
- 在 CF 建账号、**加两个域名的 zone**（`.com` 承载全部业务，`.cn` 仅配边缘 301 重定向到 `.com`，详见 3.3/3.5）。
- **数据库迁移准备**：计划 `pg_dump` 现有腾讯云 PostgreSQL(`radiobreeze`) → 恢复到家服务器，确保账户 / 收藏 / 历史 / token(365天) 不丢失、用户免重新登录。
- **大陆可达性与延迟实测（阶段 0 强制门槛）**：从大陆多网络（移动/电信/联通）执行：
  1. `curl https://www.cloudflare.com/cdn-cgi/trace` 观察 `loc` / `colo`（实测示例：移动网络 `loc=CN` 但 `colo=LAX`，即绕美国）；
  2. 确认 `globalbreezeradio.com` 经 CF 代理返回 200、而 `*.workers.dev` 返回 000（已被墙，禁用）；
  3. **真实音频流延迟测试**：用 CF Worker 代理实际电台流播放，测首帧/卡顿，而非仅 HTTP 200（LAX 回程可能引入明显延迟）。
  - 任一关键路径在目标用户主流 ISP 不可达，则暂停全量迁移，先保留国内入口（见 R11）。

### 阶段 1：边缘层（低风险、立竿见影）
- 前端静态上 **CF Pages**（或 R2）；Service Worker 作用域/Manifest 保持。
- 复用 `cf-worker` 音频代理；在 CF 配路由 `globalbreezeradio.com/proxy/* → Worker`（`.cn` 经 301 已统一到 `.com`）。
- 前端 `RadioConfig.cloudProxyUrl` / `getApiUrl` 改为指向 `globalbreezeradio.com`（阶段 3 Tunnel 同域）。

### 阶段 2：边缘解析（解决"关机播收藏"）
1. 新增 CF Worker `/resolve/{uuid}`：读 KV，返回 `{url_resolved}`；未命中返 404（前端退化到 radio-browser）。
2. 家服务器加脚本 `push_catalog_to_kv.py`：仅推送**活跃子集**（按已确认策略，非全量）——例如 `SELECT station_uuid, url_resolved FROM stations WHERE lastcheckok = true AND url_resolved IS NOT NULL`（或叠加"曾被收藏/近期播放"条件），→ `wrangler kv bulk put`（每天一次或增量）。子集远小于全量，KV 体积与推送耗时可控。
3. 前端 `player-core.js` 的 `_resolveStationFromServer` 把 base 改为 CF Worker 地址（`window.CF_RESOLVE_BASE`），radio-browser 作最后兜底。
- **本阶段完成后，家服务器关机也不影响收藏播放（同设备 + 云收藏 id 解析均走边缘）。**

### 阶段 3：家服务器接入（Tunnel）
- 家服务器装 `cloudflared`，建**命名 Tunnel**，将 `api.globalbreezeradio.com` 路由到 `localhost:8100`。
- 前端 `API_BASE` 指向 `https://api.globalbreezeradio.com`（Tunnel 终止在 CF 边缘，证书由 CF 管）。
- 验证：家服务器在线时 API 正常；关机时仅"需家服务器的功能"（登录/云端收藏列表/历史同步）降级，播放不受影响。

### 阶段 4：后端/DB/AI/定时/ffmpeg 平移（基本零改写）
- FastAPI、PostgreSQL、ffmpeg 脚本、约 10 个定时任务**原样保留在家服务器**，仅网络入口从"公网 IP + nginx"变为"Tunnel"。
- AI 仍由家服务器直连外部 Provider，不占 CF 请求预算。
- **家用服务器为 Windows、部署到 F 盘**：具体可移植性核查与部署清单见 **§3.6**。要点：运行时代码不绑盘（相对路径 + `.env`），F: 重建 venv（勿复制 D: 的 venv），装 `ffmpeg.exe` 入 PATH；并把 Linux 运维改为 Windows 等价——定时任务改"任务计划程序 / `schedule` 常驻"，`admin_server.py` 的 `top`/`free`/`df` 等 Linux 命令加 Windows 容错或跳过，nginx 可省（Tunnel 直连 uvicorn）。

### 阶段 5：管理后台 / 短链 / Geo / 收尾
- 管理后台（已确认：迁移）：`admin_server.py` + Jinja2 模板**原样保留在家服务器**，经 Tunnel 暴露为 `admin.globalbreezeradio.com`，无需重写为 JS/D1。若未来要彻底去家服务器，再做 Pages 静态 + 少量 API 的二次改造（超出本低改动方案范围）。
- 短链 `short_url_service.py`：内存字典→**KV** 几行改写（重启不丢）。
- Geo：`user-location.js` 的 `/geo/*` 改为直接使用 CF 请求自带的 `cf.country/region/city`，省去 Nominatim 回填。

### 阶段 6：腾讯云释放（已确认：无需保留实例）
- 因功能域全面切到 `.com`（`.cn` 未备案、无备案锚点需求），**腾讯云 CVM 可整体释放**。
- `.cn` 处置：已在 CF 配边缘 301 重定向到 `globalbreezeradio.com`（零服务器）；待原生 App 发版覆盖用户后，可停放/到期不续（因未备案，无需任何注销操作）。
- 释放前确认：所有流量（前端/API/代理/管理后台）均经 CF + 家服务器 Tunnel，无任何路径依赖腾讯云 IP。

---

## 5. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| R1 | 家宽断电/断网 | 全站（依赖家服务器的功能）不可用 | UPS + 路由监控；电台播放走 CF 代理不受影响；告知用户"维护窗口" |
| R2 | 大陆可达性 / 未备案 `.cn` | `*.workers.dev` 等被墙；且未备案 `.cn` 指向海外 CF 在大陆更不稳 | **全面切 `.com`**（无 ICP 要求、更干净）；`.cn` 仅作 CF 边缘 301 重定向，不承载业务；具体可达性以 R11 实测为准 |
| R3 | `.cn` 未备案 | 核实 `.cn` 从未备案，撤腾讯云无"注销接入"问题；但指向海外 CF 不稳 | 决策全面切 `.com`；`.cn` 仅 301 重定向，不承载业务，无合规阻塞 |
| R4 | Workers 免费 10ms CPU / 10万请求/日 | 带 AI 的重接口可能超时/超量 | 后端留在家服务器（绕开限制）；CF 上只放轻量代理/解析；必要时升 Workers Paid($5) |
| R5 | CG-NAT / 无公网 IP | 家服务器传统暴露失败 | Tunnel 是**出站连接**，天然适配，无需端口转发 |
| R6 | 家宽上行带宽 | 若音频经家服务器会爆带宽 | 音频代理已在 CF Worker，家服务器只跑 JSON API（几十 KB/请求） |
| R7 | 全新设备+未登录+家服务器关机 | 无法获知收藏列表 | 接受限制；已登录用户可借本地 token(365天) + KV 镜像收藏 id 列表做边缘重建（可选增强） |
| R8 | 数据一致性（KV 目录 vs PG） | 解析到陈旧/失效 url | 推送脚本加"仅 url_resolved 非空"过滤 + 合理 TTL；Worker 未命中回退 radio-browser |
| R9 | 安全面 | 家服务器存用户数据 | Tunnel 使家服务器不暴露端口；家服务器及时打补丁、最小权限账户运行 |
| R10 | 单点无冗余 | 家服务器故障即部分停服 | 当前规模可接受；后续可对 PG 做定时备份到 R2 |
| R11 | 大陆可达性 / 延迟 | CF 免费档无国内节点，流量绕 LAX，延迟高；`*.workers.dev` 实测被墙（000）；不同 ISP/时段波动 | ①Worker 一律绑自有域名 `globalbreezeradio.com`（禁用 `.workers.dev`）；②阶段 0 做多网实测门槛；③音频代理走自有域名（现有已如此）；④若主流 ISP 不可达，保留国内入口（最小腾讯云/国内主机作反代）而非纯 CF |
| R12 | Windows 家服适配 | 家服为 Windows、生产原 Linux：定时任务（`crontab` 缺失）、管理后台 `admin_server.py` 的 `top/free/df` 等 Linux 命令会报错 | 定时任务改"任务计划程序"/Python `schedule` 常驻；`admin_server.py` 加 Windows 容错或 `try/except` 跳过（主电台 API 不受影响）；nginx 可省（Tunnel 直连 uvicorn）；详见 §3.6 |

---

## 6. 工作量与难度评估

- **整体难度：低–中**（相比"纯免费 CF 全量重写"的高难度，引入家服务器后绝大部分代码原样保留）。
- **最大工作量**：阶段 2（新增 KV 镜像 + 解析 Worker + 前端改 base）与阶段 3（Tunnel 搭建）——均为胶水/联网工作，非业务重写。
- **几乎零改**：FastAPI、PostgreSQL、ffmpeg、定时任务、AI。
- **免重写红利**：彻底规避了"PostgreSQL→D1"、"Python→JS"、"ffmpeg 跑不了"三座大山。

---

## 7. 决策记录（已确认）

1. **域名备案**：**核实 `breezeradio.com.cn`（.cn）未做 ICP 备案** → 无任何备案/接入约束，腾讯云可整体释放，无需保留备案锚点。
2. **主域**：全部转到 `globalbreezeradio.com`（.com）。→ 腾讯云无需保留实例保备案。
3. **家服务器**：24h 开机，无 UPS，停电概率极低。→ 接受 R1 风险，必要时加监控/UPS。
4. **管理后台**：迁移（随家服务器经 Tunnel 暴露 `admin.globalbreezeradio.com`，不重写）。
5. **Workers Paid**：暂不上，保持免费档；重逻辑留在家服务器。
6. **KV 目录**：仅镜像**活跃子集**（lastcheckok 且 url_resolved 非空，可叠加"曾被收藏/近期播放"）。

> 以上决策已并入正文各节，原"待确认"项全部闭合。

---

## 8. 一句话结论

加一台家里服务器后，迁移从"高难度全量重写"变为"低–中难度联网胶水"：Cloudflare 免费档扛边缘（DNS/SSL/CDN/Pages/音频代理/边缘解析），家服务器原样扛计算与数据库，腾讯云在迁移完成后可整体释放（`.cn` 未备案、无备案锚点需求）。家服务器关机时，用户收藏电台仍可经"本地缓存 + CF 代理 + KV 边缘解析"正常播放。

---

## 9. 回滚预案与失败概率评估

### 9.1 失败概率评估

**整体"迁移后整体不可用"的概率：很低（约 <10%）**。本方案是**叠加式迁移**（旧系统始终保留、新系统并行搭建、最后才切 DNS），不是"推倒重来"。分风险看：

| 维度 | 性质 | 失败/出事概率 | 说明 |
|---|---|---|---|
| 大陆可达性 R11 | 门槛型（go/no-go） | 触发即"不达标别迁"，不算迁移失败 | 阶段 0 已设多网实测门槛，不达标暂停，不会硬上 |
| 数据迁移 | 技术型 | 低 | `pg_dump` 成熟，**源库不被删除**，失败可重来 |
| DNS / Tunnel 配置错误 | 配置型 | 中低 | 改配置即可，回滚分钟级 |
| Windows 适配 R12 | 运维型 | 低 | 不影响主电台 API，端点 500 可修 |
| 家宽可靠性 R1 | **运营型（非迁移成败）** | 长期存在 | 回滚解不了，靠 UPS/监控；播放走 CF 不受影响 |

> 真正决定"成败"的只有 **R11（大陆可达性）**，而它已被设计成**前置拦截**——达不到门槛就不迁，所以不会造成"迁了一半挂掉"。剩下的是上线后的运营风险，不是迁移失败。

### 9.2 回滚机制（已有设计支撑）

核心原因：**流量走向始终由 DNS 决定，旧腾讯云单机一直不碰，直到你主动切**。回滚 = 把 DNS 指回腾讯云。

- **§3.5.3「先迁库再切 DNS」**：切换前云库仍是实时写入方，家服 PG 仅为新副本；未切 DNS 前本就没有"迁移风险"。
- **数据库安全**：`pg_dump` 不删源库，即使切到家服后出事，云库数据完整，可再 `pg_dump` 回来。即便家服已成为写入方，回滚到云库最多丢失"切换后→回滚前"的少量写入（收藏/历史），可用**低峰 + 短暂只读窗口**消除双向写入冲突。
- **`.cn` / `.com` 双域 301（§3.3）**：回滚期间域名配置不受影响，用户无感。

### 9.3 回滚预案步骤

1. **并行期（阶段 0–3）**：腾讯云原样运行，家服 + CF 并行搭建/压测，互不影响——此时无迁移风险。
2. **切 DNS 前**：对云库做最终一致性 `pg_dump` 恢复到家服，验证数据一致。
3. **切换**：DNS 指向 CF（家服经 Tunnel）。**云机与云库不释放、保留作热备**。
4. **观察窗口（建议 24–48h）**：监控可达性 / 延迟 / 错误率（参考 R11 实测项）。
5. **出问题**：DNS 改回腾讯云 IP → 流量回旧系统，**分钟级恢复**（前提：切换前把 TTL 降到 60–300s）。家服期间若有新写入，可再 `pg_dump` 回云库合并。
6. **确认稳定后**才释放腾讯云（阶段 6）。

### 9.4 建议补强（让回滚更稳）

- 切换前把 DNS **TTL 调到 60–300s**，缩短回滚生效时间。
- 云机**延后释放**，作"热备"保留一段时间（与阶段 6 释放节奏错开）。
- 切 DNS 时设 **30 分钟只读维护窗口**，避免双向写入冲突。
- 家服 PostgreSQL **定时备份到 R2**（对应 R10），降低单点数据风险。

### 9.5 一句话

失败（整体不可用）概率很低，因为迁移是叠加式、旧系统始终保留、**回滚 = 改 DNS**；真正要防的是"大陆可达性不达标"（用阶段 0 门槛拦截，不达标就不迁），以及"家宽长期可靠性"（运营层，非回滚能解）。
