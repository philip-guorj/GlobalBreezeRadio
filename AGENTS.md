# AGENTS.md

寰宇听风 (GlobalBreezeRadio / BreezeRadio) —— 全球网络电台 PWA + Capacitor 原生壳（iOS/Android）。中文交流，commit message 用中文。

## 生产写入红线（最高优先级）

「部署」= 沙箱，「发放」= 生产。**没有用户明确说出「发放 / 发生产 / 上线生产」，禁止任何生产写入**——「修 bug」「顺手验证」「代码已经改好了」都不是理由。

**禁止自行执行（必须等明确指令）**：

- 往 `/var/www/breezeradio/` 上传或覆盖任何文件，包括只改 `?v=` 缓存键
- 覆盖 `/home/ubuntu/*.py`（`api_server.py` / `semantic_search.py` / `embedding_service.py` 等）
- `sudo systemctl restart br-api`（`br-auth` / `br-admin` 同理）
- 生成或上传 `app-version.json`、热更包、APK；改 nginx / crontab / 数据库结构

**始终允许**：

- 只读诊断：看日志、查数据库、`curl` 探测、SSH 读文件
- 沙箱写入与重启：`/var/www/breezeradio-dev`、`/home/ubuntu/dev`、`br-api-dev`
- 本地改代码 + commit（**提交 ≠ 部署**）

**被要求修生产问题时的流程**：先在沙箱复现并修复 → 报告改动范围与影响 → 等「发放」。
即使被明确要求动生产，也要先说明「将改哪些文件、是否重启服务」，再执行。

> 事故记录 2026-10-23：修复「大白话搜索失效」时，未经确认直接覆盖了生产 4 个前端文件、
> 改 `index.html` 的 `?v=` 并重启 `br-api`。用户完全失去对线上版本的控制，最后只能
> 从 Cloudflare 边缘缓存把旧版本捞回来回滚。别重演。

## 部署与构建批准规则（用户 2026-11-01 指定，优先于下文其他表述）

- **可直接执行（无需批准）**：
  - `scripts/deploy_sandbox.py` 沙箱网站部署（含内置 API 同步与 `br-api-dev` 重启）；
  - **沙箱 APP 构建** `scripts/build_sandbox_apk.py`（2026-11-24 用户指定：改完代码直接构建沙箱验证，不要再问）。
- **必须先取得用户明确批准**：
  - 其它一切部署/发放：`deploy_www.py` / `deploy_all.py` / `hot_update_only.py` / `publish_apk.py`、生产 `app-version.json` / 热更包 / APK 上传、nginx / crontab / 数据库结构变更、生产服务重启；
  - **生产** APP 构建：`build_apk.py` / AAB、iOS `build_ipa.sh`（含 `--upload` 推 ASC）。沙箱构建已放行，见上。
  - **ASC 上传逐次单独批准（2026-11-01 用户指定）**：`build_ipa.sh --upload` / altool 推 ASC / 提审，
    每次都要用户明确说"传 ASC / 上 TestFlight"；「发放」「苹果真机」等指令**不**自动包含 ASC 上传——
    只构建本地 IPA 是可批的，上传必须另问。

## 标准流程：先沙箱验证，再申请发放

所有改动一律走这条路，不许跳步：

1. **本地改代码**（`www/` 或 `server/`）→ commit
2. **自行部署到沙箱并自测**：`python scripts/deploy_sandbox.py`（已内置 API 同步与自检）
   - 网站：`https://dev.breezeradio.com.cn/?sb=<token>`（token 见 `scripts/deploy_sandbox.py`）
   - 沙箱 API：`br-api-dev`（:8101）、代码目录 `/home/ubuntu/dev`
3. **向用户报告**：改了什么、沙箱实测结果、影响范围与回滚方式
4. **等用户下「发放」指令**，才动生产（`deploy_www.py` / `deploy_all.py` /
   `hot_update_only.py` / `publish_apk.py`）
5. 生产发布后回报健康检查结果

要点：

- 沙箱可以自行部署、自行重启；**生产不行**。
- 沙箱与生产**共用版本号**，靠域名/`?sb=` token 区分，不需要为沙箱单独升版。
- 用户说「验证后」= 用户在沙箱上确认可用；没确认前不要催、也不要「顺手」发生产。
- 改动如果只涉及后端（`server/`），同样先同步沙箱 API 验证，再申请发放。

## 唯一真源：`www/`（不要改生成目录）

所有前端改动只落在 `www/`。`ios/App/app/public/` 与 `android/app/src/main/assets/public/` 是 Capacitor 构建自动生成的镜像，**手改会被覆盖**——需要 `npx cap sync ios/android`（iOS 还可走 `ios/sync-www.sh`）。

**结构速览**：`www/` 是无框架原生 JS 多文件 SPA（`index.html` 按序 defer 加载，`page-router.js` 路由）；所有界面文案的双语键在 `www/i18n-manager.js`，改 UI 必须同步补 zh/en；`server/` 是 Python 后端（`api_server.py` 为 br-api 入口）；`proxy-server/` 是 **git submodule**，克隆后需 `git submodule update --init`。

## 版本号纪律（最容易踩的坑）

- 唯一真源 `android/version.properties`（versionCode + versionName）；派生副本 `www/index.html`、`capacitor.config.json`、`package.json`、iOS `project.pbxproj` **由脚本同步，禁止手改**。
- 升版唯一入口：`npm run bump`（= `node scripts/py.mjs scripts/bump_version.py`，可用 `--minor` / `--dry-run` / `--note "说明"`）。新功能 → minor，修复 → patch，versionCode 每次 +1，并在 `CHANGELOG.md` 顶部记一行。
- **任何代码改动都必须先升版**：老设备只认更大的 versionCode，不升版热更会死锁。
- 校验一致性：`node scripts/py.mjs scripts/version_sync.py --check`。

## 常用命令

```bash
npm run dev          # 本地开发：node dev-server.js 8080（静态 www + /proxy/audio、/proxy/hls）
npm test             # npx vitest run（jsdom；单文件：npx vitest run tests/i18n.test.js）
npm run build        # = build:apk：prebuild 自动 bump patch → python build_apk.py → 产物拷到 releases/
npm run deploy       # bash deploy.sh（rsync www/ → 生产；服务器/密钥硬编码，慎用）
python deploy_www.py www/index.html       # 热更单个文件（自动 HTTP 验证 MD5）
python deploy_www.py                      # 整个 www/ 目录
python deploy_all.py                      # 全量：前端+server+api+APK上传+健康检查（先做语法/版本检查）
```

- `npm run build` 会**自动 patch 升版**（prebuild:android）——只是想试试构建也会吃掉一个版本号。
- ⚠️ `npm run deploy` / `deploy_www.py` / `deploy_all.py` / `hot_update_only.py` / `publish_apk.py` 全是**生产发放**，执行前必须拿到用户明确指令（见开头「生产写入红线」）。沙箱对应 `scripts/deploy_sandbox.py`、`scripts/build_sandbox_apk.py`。
- 跨平台 Python 入口一律走 `node scripts/py.mjs <script.py>`（自动探测 python3/python，可 `BR_PYTHON=` 覆盖），npm scripts 里不要写死 `python`。
- iOS：Xcode 构建；推送真机用 `npx cap open ios` → 选真机 Run；出 IPA 用 `cd ios/App && ./build_ipa.sh [--upload]`（ASC 凭据读 `.env` 的 `BR_APPLE_*`）。
- **iOS store 签名回退（2026-11-03 起）**：本机 Xcode 无 Apple 账号，`build_ipa.sh` 的 automatic 导出会失败并自动回退 `scripts/asc_profile_sign.py`（本机最新 BreezeRadio App Store 描述文件 + 其 pin 证书手动重签）。描述文件只能在 ASC 网页版新建/下载——证书轮转或新建 profile 后，跑一次 `python3 scripts/install_asc_profile.py <下载的.mobileprovision>` 安装，回退会自动选到它。上传 ASC 仍逐次单独批准（见「部署与构建批准规则」）。

## 部署要点

- 生产 nginx root 是 `/var/www/breezeradio`，**没有 www 子目录**；`www/xxx.js` 上传到 `/var/www/breezeradio/xxx.js`，URL 不带 `/www/`。
- 工作区经常有用户未提交的改动（nginx conf、styles.css 等），可能是用户正在做的事——别回退、别顺手提交别人的文件。
- `deploy_all.py` 不能手写临时脚本替代：它负责增量上传（`.deploy_cache.json` MD5 缓存）+ 自动更新 `index.html` 的 `sw.js?v=`（Service Worker cache-buster）+ 生成 `app-version.json`（线上清单**只能**由 deploy_all.py / publish_apk.py / hot_update_only.py 生成，手写会断热更链）。
- 后端是 systemd 服务 `br-api` / `br-auth` / `br-admin`（入口 `server/api_server.py`，uvicorn，WorkingDirectory=/home/ubuntu）。改 `server/` 里的文件后**必须重启对应服务才生效**；但生产 `br-api` 的重启属于「发放」，须用户明确指令后再做（`deploy_all.py` 会自动处理）。沙箱对应 `br-api-dev`，可自行重启。
- 沙箱（测试环境）：网站 `https://dev.breezeradio.com.cn/?sb=<token>`，部署 `python scripts/deploy_sandbox.py`（`--dry-run` 可只看计划）；沙箱 APK `python scripts/build_sandbox_apk.py`。沙箱与生产共用版本号，「部署」= 沙箱、「发放」= 生产；「两端同步」= 仅更新沙箱网站+沙箱版APK；「三端同步」= 两端 + iOS真机；「四端同步」= 三端 + 生产；完整定义见 `SOP-DEPLOY.md`。
- **安卓优先热更，别滥发 APK**：纯 `www/` 前端改动 → 升版后**只**发热更包（沙箱 `deploy_sandbox.py`，生产 `hot_update_only.py`），**不要**重建 APK。只有原生改动（插件/权限/原生代码/依赖/gradle 配置）才走 `build_sandbox_apk.py` / `publish_apk.py`。原因：客户端 `needApk` 优先于 `needHot`（`www/settings.js:239-240`），清单里 `apkCode` 一旦高于已装 APK 的 versionCode，所有旧设备都会被强制下载 APK，热更就白做了。iOS 无热更桥，前端改动仍需重新构建装真机。
- 数据库 PostgreSQL 在服务器本机（127.0.0.1:5432，库名 `radiobreeze`，账号 `br_admin`），连接配置读 `server/db_config.py` → `.env` 的 `BR_DB_*`。
- 构建（生产 `build_apk.py` / 沙箱 `build_sandbox_apk.py`）有互斥锁（`scripts/build_lock.py`）：沙箱构建会**临时把仓库 `www/` 换成沙箱版**再跑 `cap sync`、构建完还原。构建期间别改 `www/`、别并发跑两个构建，否则沙箱前端会被打进生产包。
- **本仓库不使用 GitHub Actions**（`.github/workflows/` 已删空）：不要再加 workflow——仓库默认分支是 `main`、实际开发在 `master`，加回来只会让每次推 master 收到 `No jobs were run` 的失败通知。构建/发版全走本地脚本。

## 服务器 & 环境变量

- 所有 SSH/部署凭据走 `.env`（`BR_SSH_SERVER` / `BR_SSH_USER` / `BR_SSH_PASSWORD` / `BR_APPLE_*` / `BR_DB_*` / `BR_SMTP_*` 等），模板见 `.env.example`。**真实 IP/密码不入库**，文档里用 `<SERVER_IP>` 等占位符。SSH 脚本统一走 `scripts/ssh_client.py`（`get_ssh_client` / `run`）。
- 线上文档：`SOP-DEPLOY.md`（部署 SOP，最常用）、`DEPLOYMENT.md`（详细流程）、`CHANGELOG.md`（版本台账 + 版本号纪律）。

## 开发状态保存/恢复：「开工 / 收工」
- **开工**（会话开始时）：用户说「开工」→ 运行 `bash scripts/kaigong.sh`：先 `git pull` 同步远端，再输出 context 简报（git 状态 / 未推送提交 / stash / 当前版本 / 最近提交 / 进行中 TODO / 沙箱 URL）。pull 只拉代码，不改本地逻辑；pull 失败则提示并继续。
- **收工**（离开前）：用户说「收工」= 提交并推送所有改动 → 运行 `bash scripts/shougong.sh`，保存状态：全部改动（含未跟踪文件，`git add -A`）存为 `WIP(shougong)` 提交 + push 到 remote 做备份 + 打印交接摘要。支持 `--no-commit` / `--no-push`。
- **push = 代码备份到 remote，不是生产发放**。收工之后要动生产仍须用户明确下「发放」指令（见文首「生产写入红线」）。
- 回来续某个具体任务直接说（例如「继续查锁屏图标切换」），结合 `git log` / 进行中 TODO 即可定位。

## 设计原则（用户 2026-11-09 指定）

- **奥卡姆剃刀**：能用一种交互/一个元素解决的，不加第二种。按钮更少、路径更短、层级更浅。
- **简洁 + 高级**：延续极简页「单色朴素」方向——无装饰、无冗余状态、无花哨动效；高级感来自克制（间距/留白/动效幅度），不来自堆料。
- 多个实现方案并存时，选最简单、最少新代码、最不易错的那个；确需「更多」时先问用户。

## 模型自动切换与重试策略（用户 2026-11-04 指定）

- Codex 会话出现 `exceeded retry limit`：**不要立即中断或当失败处理**——等待 30 秒后自动重试当前任务（已配置模型自动切换，切换后即可用）。
- 连续 3 次重试仍报同一错误，才停止并向用户报告。
