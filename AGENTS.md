# AGENTS.md

寰宇听风 (GlobalBreezeRadio / BreezeRadio) —— 全球网络电台 PWA + Capacitor 原生壳（iOS/Android）。中文交流，commit message 用中文。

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
- 跨平台 Python 入口一律走 `node scripts/py.mjs <script.py>`（自动探测 python3/python，可 `BR_PYTHON=` 覆盖），npm scripts 里不要写死 `python`。
- iOS：Xcode 构建；推送真机用 `npx cap open ios` → 选真机 Run；出 IPA 用 `cd ios/App && ./build_ipa.sh [--upload]`（ASC 凭据读 `.env` 的 `BR_APPLE_*`）。

## 部署要点

- 生产 nginx root 是 `/var/www/breezeradio`，**没有 www 子目录**；`www/xxx.js` 上传到 `/var/www/breezeradio/xxx.js`，URL 不带 `/www/`。
- 工作区经常有用户未提交的改动（nginx conf、styles.css 等），可能是用户正在做的事——别回退、别顺手提交别人的文件。
- `deploy_all.py` 不能手写临时脚本替代：它负责增量上传（`.deploy_cache.json` MD5 缓存）+ 自动更新 `index.html` 的 `sw.js?v=`（Service Worker cache-buster）+ 生成 `app-version.json`（线上清单**只能**由 deploy_all.py / publish_apk.py / hot_update_only.py 生成，手写会断热更链）。
- 后端是 systemd 服务 `br-api` / `br-auth` / `br-admin`（入口 `server/api_server.py`，uvicorn，WorkingDirectory=/home/ubuntu）。改 `server/` 里的文件后**必须重启**：`sudo systemctl restart br-api`（deploy_all.py 自动做）。
- 沙箱（测试环境）：网站 `https://dev.breezeradio.com.cn/?sb=<token>`，部署 `python scripts/deploy_sandbox.py`（`--dry-run` 可只看计划）；沙箱 APK `python scripts/build_sandbox_apk.py`。沙箱与生产共用版本号，「部署」= 沙箱、「发放」= 生产；「两端同步」= 仅更新沙箱网站+沙箱版APK；「三端同步」= 两端 + iOS真机；「四端同步」= 三端 + 生产；完整定义见 `SOP-DEPLOY.md`。
- **安卓优先热更，别滥发 APK**：纯 `www/` 前端改动 → 升版后**只**发热更包（沙箱 `deploy_sandbox.py`，生产 `hot_update_only.py`），**不要**重建 APK。只有原生改动（插件/权限/原生代码/依赖/gradle 配置）才走 `build_sandbox_apk.py` / `publish_apk.py`。原因：客户端 `needApk` 优先于 `needHot`（`www/settings.js:239-240`），清单里 `apkCode` 一旦高于已装 APK 的 versionCode，所有旧设备都会被强制下载 APK，热更就白做了。iOS 无热更桥，前端改动仍需重新构建装真机。
- 数据库 PostgreSQL 在服务器本机（127.0.0.1:5432，库名 `radiobreeze`，账号 `br_admin`），连接配置读 `server/db_config.py` → `.env` 的 `BR_DB_*`。
- 构建（生产 `build_apk.py` / 沙箱 `build_sandbox_apk.py`）有互斥锁（`scripts/build_lock.py`）：沙箱构建会**临时把仓库 `www/` 换成沙箱版**再跑 `cap sync`、构建完还原。构建期间别改 `www/`、别并发跑两个构建，否则沙箱前端会被打进生产包。
- **本仓库不使用 GitHub Actions**（`.github/workflows/` 已删空）：不要再加 workflow——仓库默认分支是 `main`、实际开发在 `master`，加回来只会让每次推 master 收到 `No jobs were run` 的失败通知。构建/发版全走本地脚本。

## 服务器 & 环境变量

- 所有 SSH/部署凭据走 `.env`（`BR_SSH_SERVER` / `BR_SSH_USER` / `BR_SSH_PASSWORD` / `BR_APPLE_*` / `BR_DB_*` / `BR_SMTP_*` 等），模板见 `.env.example`。**真实 IP/密码不入库**，文档里用 `<SERVER_IP>` 等占位符。SSH 脚本统一走 `scripts/ssh_client.py`（`get_ssh_client` / `run`）。
- 线上文档：`SOP-DEPLOY.md`（部署 SOP，最常用）、`DEPLOYMENT.md`（详细流程）、`CHANGELOG.md`（版本台账 + 版本号纪律）。
