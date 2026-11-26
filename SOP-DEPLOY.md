# 部署 SOP — 别再犯傻了

## 术语：两端同步 / 三端同步 / 四端同步

**两端** = 安卓 APP 沙箱版 + 沙箱网站。

**两端同步**（纯前端改动，最常见）：
- 只跑 `python scripts/deploy_sandbox.py`（发热更包，不重建 APK）。
- 理由：客户端 `needApk` 优先于 `needHot`（`www/settings.js:239-240`），清单里 `apkCode` 一旦高于已装 APK 的 versionCode，所有旧设备都会被强制下载 APK，热更就白做了。

**三端** = iOS APP、安卓 APP 沙箱版、沙箱网站。

**三端同步**（三端同步 = 三个动作）：

| # | 动作 | 现状对应 |
| --- | --- | --- |
| 1 | **升版构建** | `python scripts/bump_version.py`（唯一升版入口；等价 `npm run bump`） |
| 2 | **iOS APP 推送到手机** | Xcode 运行到真机（`npx cap open ios` → 选真机 → Run） |
| 3 | **更新安卓 APP 沙箱版 + 沙箱网站** | 纯前端：只跑 `python scripts/deploy_sandbox.py`（发热更包，不重建 APK）；有原生改动才加 `python scripts/build_sandbox_apk.py` |

**四端同步** = 三端同步 + **更新生产**：

| # | 动作 | 现状对应 |
| --- | --- | --- |
| 4 | **生产网站** | `python deploy_all.py` |
| 5 | **安卓 APP 生产版** | `npm run build:apk` → `python scripts/publish_apk.py` |

> 口径沿用 `deploy_sandbox.py` 的约定：**「部署」= 沙箱，「发放」= 生产**。
> 沙箱与生产共用同一份版本号（`android/version.properties`），沙箱靠 nginx 头/token 区分。
> iOS 无热更桥，前端改动仍需重新构建装真机（三端之一）。

---

## 核心原则（刻在脑门上）

|  错误   |  正确路径   |
| --- | --- |
| ❌ `/var/www/breezeradio/www/xxx.js` | ✅ `/var/www/breezeradio/xxx.js` |
| ❌ 临时写脚本在 `tmp/` 瞎部署 | ✅ 用 `deploy_www.py` 或 `deploy_all.py` |

因为 `nginx root = /var/www/breezeradio`，没有 `www` 子目录。

---

## 一、部署单个/多个 JS/HTML 文件

```bash
python deploy_www.py www/recording-manager.js
python deploy_www.py www/index.html www/styles.css
```

脚本会自动：
1. 把 `www/xxx` → `/var/www/breezeradio/xxx`（路径写死了，不可能错）
2. 上传后做 `sftp.stat` 检查大小
3. 再 HTTP 请求回来比对 MD5，确保线上读到的就是刚上传的文件
4. 如果有问题会直接报 ❌

---

## 二、部署全部前端 + 后端

```bash
python deploy_all.py
```

`deploy_all.py` 内置了：
- JS 语法检查 ✅
- 版本号一致性检查 ✅
- 自动更新 Service Worker 版本号 (sw.js?v=) ✅
- 增量上传（只传有变化的文件）✅
- 部署后健康检查（首页 / API / 服务状态）✅

---

## 三、上传 APK 到服务器供下载

```bash
python deploy_all.py
```
`deploy_all.py` 会自动从 `android/app/build/outputs/apk/release/` 找到最新的 APK 上传，并更新 `app-version.json`。

---

## 四、强制浏览器更新

部署后，必须通知用户**强制刷新页面**（Ctrl+F5 / Cmd+Shift+R）。因为 Service Worker 缓存优先，普通刷新拿不到新文件。

如果 SW 缓存太顽固，可以在 `index.html` 更新 `sw.js?v=` 参数（`deploy_all.py` 会自动做）。

---

## 四点五、端侧字幕模型（发放前必做）

端侧字幕模型**不进 APK**，App 首次点 CC 时从 `UPDATE_HOST/models/` 按需下载。
发生产前必须先把模型传到生产静态目录，否则字幕会报「模型下载失败」：

```bash
# Moonshine Streaming Tiny（当前默认引擎，7 个文件 ~17MB）
python3 scripts/upload_litert_model.py --model moonshine --target prod
# Whisper-Tiny 兜底引擎（40MB，仅在需要保留旧引擎时）
python3 scripts/upload_litert_model.py --model whisper --target prod
```

脚本默认只写沙箱；`--target prod` 必须显式指定（脚本内置路径强校验 + md5/HTTP 双校验）。

---

## 五、常见翻车点

```
❌ 在 tmp/ 下写临时部署脚本
   → 每次重新发明轮子，迟早用错路径
   → ✅ 用 deploy_www.py，路径已经是正确答案

❌ 部署完不自测
   → 以为部署成功了实际上网站读的还是旧文件
   → ✅ deploy_www.py 会自动 HTTP 验证
   → ✅ deploy_all.py 会自动健康检查

❌ 忘了更新 cache-buster 版本号
   → 浏览器加载旧版 JS
   → ✅ deploy_all.py 自动更新 sw.js?v=
```

---

## 六、一句话总结

```
改 JS/HTML → python deploy_www.py www/xxx.js
改后端    → python deploy_all.py
构建 APK  → python build_apk.py（等用户确认后执行）
```

别再手写临时部署脚本了，用 `deploy_www.py`。
