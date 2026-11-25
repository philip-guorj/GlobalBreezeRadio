# 项目长期约定（radio-pwa）

## 部署批准规则（2026-11-24 用户指定，覆盖 AGENTS.md 旧表述）

- **沙箱侧一律直接执行，不再询问用户**：`scripts/deploy_sandbox.py`（网站）、`scripts/build_sandbox_apk.py`（沙箱 APK 构建）。改完代码就直接构建/部署到沙箱自测，不要停下来问「要不要构建/部署」。
- **仍需逐次明确批准**：生产发放（`scripts/hot_update_only.py` 前端热更 / `scripts/publish_apk.py` APK）、生产 APK/AAB 构建、iOS 构建与 ASC 上传（`build_ipa.sh --upload`）、nginx / crontab / 数据库结构变更、生产服务重启。
  - 注：`deploy_www.py` / `deploy_all.py` **已不存在**，勿再引用（2026-11-25 校准）。
- 沙箱与生产共用版本号；「部署」=沙箱，「发放」=生产。

## 发放环境与路径（2026-11-25 实发 7.16.0 校准）

- 部署脚本一律用 `/usr/bin/python3`（自带 paramiko + dotenv）；PATH 里的 workbuddy python3 无 paramiko。heredoc 中须显式 `load_dotenv("/Users/mac/radio-pwa/.env")`。
- 生产 API `br-api`：`ExecStart=/usr/bin/python3 /home/ubuntu/api_server.py`，sudo 免密。后端最小发放 = SFTP 上传 `server/api_server.py` → md5 校验 → 远端 py_compile → `systemctl restart br-api`；**勿用** `deploy_api.py deploy()`（清 static / pip install / 改 systemd / 重生成 top100，副作用大）。发放前先做服务器侧 `cp` 备份并内置失败自动回滚。
- 前端发放 = `/usr/bin/python3 scripts/hot_update_only.py`（会把 `www/sw.js` CACHE_VERSION +1，属正常副作用）。
- 顺序：先后端、再前端（先关掉定价后门）。生产验证**不要 POST** `/api/v2/subtitle/submit`（旧实现会写库），用「整文件 md5 与本地一致 + 新端点源码在位」作决定性证据。
- 真机 CDP：`tcp:9223` = 生产包、`tcp:9480` = 沙箱包（用 `/json/version` 的 `Android-Package` 辨认）；WebView 后台冻结时 `am force-stop` + 重启 App + 按 `webview_devtools_remote_<PID>` 重建 forward。

## 含原生改动的发版信号约定（2026-11-25 事故校准）

- 含原生改动的版本，清单必须 `minApkCode=<本版code>` 且 `zipUrl=null`（不发热更包）——`publish_apk.py` 既有约定。否则客户端 `needHot` 会与 `needApk` 并行触发自动热更，热更完 native 仍落后 → 「热更完仍提示有更新」半残态。
- 沙箱两步发版必须**同值**传 `--min-apk-code`：
  1. `deploy_sandbox.py --skip-api --min-apk-code <code>`（站点同步第一步就写强制装包态）
  2. `build_sandbox_apk.py --stage all --min-apk-code <code>`
  只给第二步传，会在两步之间留下「`minApkCode=0` + `zipUrl`」的窗口；手机正好拉到就会自动下热更包（2026-11-25 实锤）。
- **客户端防呆已于 7.16.2 / 1763 完成**：`www/settings.js` 的 `needHot` 增加 `!forceApk`（`forceApk = minApkCode>0 && native<minApkCode`），即使清单漏配仍带 `zipUrl` 也不会自动热更；`tests/app-update.test.js` 7 个用例防回归。`index.html` 启动检查仍只看 `versionCode>meta` + 24h 缓存，但自动热更统一经 `resolveAppUpdate`，已被覆盖。与服务端 `zipUrl=null` 构成双兜底。
- 沙箱清单 `apkCode=1337` 是 `build_sandbox_apk.py` 用 `setdefault` 有意保留的旧值（避免每次构建都强制老设备下 APK），不是 bug；强制装包靠 `minApkCode` 撑。

## 生产发放范围边界（2026-11-25 校准，含 7.16.4 首个生产 APK）

- 「发放」默认指**前端热更**（`hot_update_only.py`，`minApkCode=0`、继承 `apkCode`）；「构建并发放生产 APK」是独立批准项，走 `build_android.sh` + `publish_apk.py`（`minApkCode=<code>` + `zipUrl=null` 强制装包）。
- **2026-11-25 已发首个生产 Release APK 1765 / 7.16.4**（13.5MB，md5 `1db9b6cb…`）：端侧字幕链路 + `DELAY_MS=5000` + 7.16.3 字幕修复均已上生产，生产清单 `minApkCode=1765 / zipUrl=null`。此前「生产 APK 长期停在 1686、端侧字幕未上生产」已失效。
- 生产 APK 构建：`scripts/build_android.sh`（`cap copy android` + `gradlew -p android assembleRelease`）。**必须**先 `export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`（脚本只查 `~/Library/Android/sdk`，真值在 `android/local.properties` 的 `sdk.dir`；`publish_apk.py` 的 aapt2 包名校验也依赖它），并从 `.env` 显式 `export BR_STORE_PASSWORD` / `BR_KEY_PASSWORD`（脚本硬性检查环境变量）。不传 `-PBR_APP_ID_SUFFIX` / `-PBR_UPDATE_HOST` 即正式包名 + 正式更新域。
- 纯前端热更发放前只读核对 `api_server.py` 生产/本地 md5：一致则不必重发后端/重启服务；后端 git diff 可能是历史累计未提交改动，别误判成本轮新增。
- `hot_update_only.py` 会把 `www/sw.js` CACHE_VERSION +1，`publish_apk.py` 不改；产物留档 `releases/`。CF 清缓存 `401`（`CF_API_TOKEN` 为空）靠全新 `?v=` 绕开，**同版本号二次发布前先修 token**；含原生改动建议升新 patch 版。
- **并发风险（2026-11-25 实锤）**：其他会话会同时改 `www/` 与版本真源（曾在盘点后把 1763→1764 并部署沙箱）。升版/发放前务必重新读 `android/version.properties` 与 `CHANGELOG.md` 顶部，别用旧快照。
