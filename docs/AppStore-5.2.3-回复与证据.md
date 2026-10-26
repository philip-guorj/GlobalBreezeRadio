# App Store 审核回复：Guideline 5.2.3（第三方内容授权）与 5.1.1(v)（强制注册）

> 提交版本：6.7.26 (1060) → 修复版本 **6.7.27 (1061)**
> Submission ID：`35338704-9765-49ba-a4e8-053723898c27`
> 审核日期：2026-10-26 ｜ 审核设备：iPad Air 11-inch (M3)
> 本文档两部分：**A. 5.2.3 回复信 + 附件说明**（直接粘进 ASC「App 审核信息」备注），**B. 5.1.1(v) 代码改动说明**。
> 事实依据均来自仓库代码/线上行为，服务器 IP 一律用 `<SERVER_IP>` 占位。

---

## A. Guideline 5.2.3 — 回复信（可直接粘贴）

### A.1 中文版

> 尊敬的审核团队：
>
> 感谢指出 Guideline 5.2.3 的问题。我们就「寰宇听风」提供的内容与服务来源作如下说明，并附上可核验的证据。
>
> **一、我们提供的是什么**
> 「寰宇听风」是一款**网络电台收听工具**，不是音视频点播或流媒体内容平台。它主要做三件事：
> 1. 展示电台的**公开元数据**（台名、台标、国家、语种、码率、节目单）；
> 2. 在用户点击时，让系统播放器**直接连接该电台自己对外公开的直播流地址**；
> 3. （可选）允许用户把**正在直播**的广播录制/缓存到**自己的设备**，用于个人离线收听。
>
> **二、音频不由我们托管**
> - 所有音频由**电台运营方自己的服务器**实时播出。我们的服务器只做**流式转发**：不写入磁盘、不留存音频文件、不建立内容库、不提供任何点播目录。
> - 我们**不提供**受版权保护的音乐点播、专辑、歌词、影视内容，也不做任何 DRM 绕过。
> - 关于「下载」：本应用包含一个**用户主动触发**的「下载 / 录音」功能，允许用户把**正在直播**的公开广播流录制/缓存到**其本人设备本地**（可选 30 分钟 / 1 小时 / 2 小时），用于个人离线收听，并可导出为音频文件保存在本机。
>   - 该功能不访问任何受 DRM 保护的内容，不提供内容目录或点播库；
>   - 录制文件**仅存在于用户自己的设备**（App 内 IndexedDB / 本机文件），我们**不上传、不收集、不托管、不做任何形式的再分发**；
>   - 服务端对该请求同样是流式转发，**不落盘**；
>   - 用户协议明确约定：录制内容仅供个人使用，不得再分发或用于商业用途。
> - App 内的「代理」用于解决部分地区的 HTTP/HTTPS 混合内容与跨域播放限制，属于**技术转发**，音频数据仍来自原电台服务器。
>
> **三、目录数据来源（可公开核验）**
> - 电台目录来自 **Radio Browser**（`https://www.radio-browser.info`），一个**开源、社区维护的全球电台公开目录**，其数据接口公开且免费提供（无需密钥、无商业授权门槛）。我们按照该项目的公开接口规范拉取数据，并在应用内注明来源。
> - 电台元数据（台名/台标/节目单）的权利归各电台或原权利人所有，我们在用户协议中已明确声明这一点，不做任何权利主张。
> - 我们自己的服务器只做**元数据索引与检索**（搜索/分类/推荐），不对音频内容做二次加工或再分发。
>
> **四、公开广播的可收听性**
> 这些电台流本身即为面向公众的广播（public broadcast / internet radio），电台方主动对外公开其直播地址，任何浏览器访问同一 URL 均可收听。我们自身的行为与用户在 Safari 中打开该电台官网收听一致，**不构成对第三方受版权保护作品的复制或再传播**。若用户使用「录音」功能，复制行为发生在**其个人设备上**、仅用于个人离线收听，我们既不参与也不汇集该复制件。
>
> **五、权利保护与下架机制（已上线）**
> - App 内提供「举报电台」入口（播放页 → 举报，可选原因含「版权问题」），匿名可用；
> - 权利人亦可通过 `feedback@globalbreezeradio.com` 提出下架请求；
> - 我们承诺**收到有效通知后 24 小时内下架相关电台**，并在服务端标记屏蔽（`station_submissions` / 黑名单），后续巡检也不会重新上架；
> - 用户提交新电台须经关键词过滤 + 流地址可播性验证 + 人工审核，才会入库展示。
>
> **六、随信附上的证据（见 A.3 附件清单）**
> 我们理解 App Review 需要「书面证据」。由于本 App 使用的是**公开广播流 + 开源公开目录**，并不存在「与某家内容方签署的授权合同」这类文件；因此我们提供的是**来源合法性与合规机制的证明**：Radio Browser 的公开接口条款页截图、App 内用户协议的「内容来源与免责 / 权利保护」章节、以及流地址为电台官方公开端点的示例。
>
> 如审核团队认为仍需补充特定形式的文件，请告知具体要求，我们会积极配合提供。
>
> 顺祝审核顺利。

### A.2 English version

> Dear App Review Team,
>
> Thank you for the feedback regarding Guideline 5.2.3. Please find below a description of what our app provides and how the content is sourced, together with verifiable evidence.
>
> **1. What the app is**
> GlobalBreezeRadio is an **internet radio listening tool**, not an on-demand audio/video streaming or catalog service. It mainly does three things:
> 1. Displays **public metadata** about radio stations (name, logo, country, language, bitrate, schedule);
> 2. When the user taps a station, the system player **connects directly to the stream URL that the station itself publishes publicly**;
> 3. Optionally, lets the user record/cache an **ongoing live broadcast onto their own device** for personal offline listening.
>
> **2. The audio is not hosted by us**
> - All audio is broadcast in real time **by the station operators' own servers**. Our servers only perform **streaming relay**: nothing is written to disk, no audio files are retained, no content library is built, and no on-demand catalog is offered.
> - We do **not** offer copyrighted on-demand music, albums, lyrics or video content, and we do **not** circumvent any DRM.
> - About "download": the app includes a **user-initiated** "Download / Record" feature that lets a user record or cache an **ongoing live public broadcast** onto **their own device** (30 min / 1 h / 2 h options) for personal offline listening, and optionally export it as an audio file stored locally.
>   - It does not access DRM-protected content and provides no content catalog or on-demand library;
>   - Recordings exist **only on the user's own device** (in-app IndexedDB / local files). We do **not** upload, collect, host or redistribute them in any form;
>   - The server side of this request is likewise a streaming relay with **no disk persistence**;
>   - The User Agreement explicitly requires that recordings be for personal use only, and not redistributed or used commercially.
> - The in-app "proxy" exists only to work around mixed-content/CORS playback restrictions in some regions. It is a **pure technical relay**, and audio still originates from the station's own server.
>
> **3. Catalog data source (publicly verifiable)**
> - The station directory comes from **Radio Browser** (`https://www.radio-browser.info`), an **open-source, community-maintained public directory of radio stations** whose data API is public, free and requires no commercial license. We consume it through its documented public API and attribute the source in the app.
> - Rights in station metadata (name/logo/schedule) belong to each station or its respective owners; our User Agreement states this explicitly and we claim no rights over it.
> - Our own servers only provide **metadata indexing and search** (search/categories/recommendations); we do not process or redistribute audio content.
>
> **4. Public broadcast nature**
> These streams are public broadcasts (public/internet radio) that the stations publish for public listening. Any browser opening the same URL can listen. Our own behavior is equivalent to a user opening that station's website in Safari, and does **not constitute reproduction or re-transmission of third-party copyrighted works**. If a user uses the "Record" feature, any copy is made **on that user's own device** for personal offline listening; we neither participate in nor aggregate such copies.
>
> **5. Rights protection and takedown (already live)**
> - An in-app "Report station" entry (player page → Report, with a "Copyright" reason) is available, even without an account;
> - Rights holders may also file takedown requests at `feedback@globalbreezeradio.com`;
> - We commit to **removing the station within 24 hours** of a valid notice, blocking it server-side so it is not re-listed by our crawlers;
> - User-submitted stations must pass keyword filtering, stream reachability verification and human review before being listed.
>
> **6. Evidence attached (see A.3)**
> We understand App Review needs documentary evidence. Because the app uses **publicly broadcast streams and an open public directory**, there is no "license agreement with a content provider" of the kind that exists for licensed catalogs. We therefore provide proof of **lawful sourcing and compliance mechanisms**: screenshots of Radio Browser's public API terms, the in-app User Agreement sections on Content Source & Disclaimer / Rights Protection, and examples showing that stream URLs are the stations' own public endpoints.
>
> If the review team requires a specific additional document format, please let us know and we will provide it promptly.

### A.3 附件清单（App Review Information → Notes / 附件）

| # | 附件 | 说明 / 获取方式 |
|---|---|---|
| 1 | `radio-browser-api-terms.png` | Radio Browser 官网 API 页面截图（`https://www.radio-browser.info`），显示其目录为开源社区项目、接口公开免费 |
| 2 | `user-agreement-source-disclaimer.png` | App 内「我的 → 法律条款 → 用户协议」第 2 节「内容来源与免责」界面截图 |
| 3 | `user-agreement-rights.png` | 用户协议「权利保护与下架」章节截图 |
| 4 | `stream-url-examples.txt` | 3–5 个电台流的公开地址示例（均为电台官方端点，可在浏览器直接打开验证） |
| 5 | `app-report-station.png` | App 内「举报电台」弹层截图（含「版权问题」选项） |
| 6 | `radio-browser-attribution.png` | App 内展示数据来源（Radio Browser）的位置截图 |

> ⚠️ 提交前请自行补图：截图需在真机/模拟器上实拍，仓库无法生成。可用下列命令快速取流地址示例：
> ```bash
> curl -s "https://breezeradio.com.cn/api/v1/stations?limit=3&status=online" | python3 -m json.tool
> ```

### A.4 ASC「App 审核信息」备注建议（精简版，字段有字数限制时用）

```
Guideline 5.2.3 – content sourcing:
1) The app is an internet-radio player. Our servers do NOT host, retain or redistribute audio — they only relay the stream published by each station (public internet radio). The app also offers a user-initiated "Download/Record" feature that saves an ongoing live broadcast to the user's OWN device (in-app storage / local file, optional export) for personal offline listening; recordings are never uploaded, collected or redistributed by us, and the server side remains a no-disk streaming relay. User Agreement requires personal use only.
2) Station metadata comes from Radio Browser (https://www.radio-browser.info), an open-source community directory with a free public API. No licensed catalog (music on demand/albums/lyrics) is included.
3) Rights protection: in-app "Report station" (incl. copyright reason) + feedback@globalbreezeradio.com; valid takedown requests are actioned within 24 hours and the station is blocked server-side.
4) Attached: Radio Browser API terms screenshot, in-app User Agreement "Content Source & Disclaimer / Rights Protection" sections, and sample public stream URLs (openable in any browser).
If a specific document format is required, please advise and we will provide it.
```

### A.5 事实依据（供自查，不提交）

| 声明 | 代码/配置依据 |
|---|---|
| 目录来自 Radio Browser | `server/fetch_stations.py:1-15,65-71`、`deploy/crontab.txt:11-20` |
| 服务端不存储/不录制音频 | 音频代理为 `StreamingResponse` 流式转发（`server/api_server.py:4706`），不落盘；`server/verify_audio.py` 仅解码 8–15 秒判活，不保留音频 |
| 客户端「下载/录音」仅存本机 | `www/cache-system.js`（IndexedDB `BreezeRadioCache`，30min/1h/2h）、`www/recording-manager.js`（管理/导出），不上传、不做服务端同步 |
| 代理仅技术转发 | `www/station-data.js:154-256`、`server` 音频代理路由；无落盘 |
| 举报入口（含版权原因） | `www/station-player-page.js:1245-1251,1261-1371`、`server/api_server.py:5289-5324` |
| 用户提交需审核 | `www/station-register.html`、`server/api_server.py:5390-5499`、`station_submissions` 表 |
| 协议声明 | `www/user-agreement.html:24-32`（内容来源与免责）、`:34-42`（举报） |

---

## B. Guideline 5.1.1(v) — 强制注册问题（已修改）

### B.1 问题定位

Apple 指出：购买非账号型 IAP 时**不得**强制用户注册个人信息。审核版本 6.7.26 的实际情况是「双保险强制」：

| 位置 | 原行为 |
|---|---|
| `www/entitlement.js` `_proceedToPurchase()` | 未登录 → 记录购买意图 → `showLogin()` 强拉登录页，**不进入支付** |
| `www/entitlement.js` `isVip()` | 未登录一律视为非会员（即使已付款） |
| `server/api_server.py` `apple_verify` | `get_user_id()` 无 token 直接 401 → 客户端把交易判为「明确拒绝」并 `finish()` 丢弃（用户可能已扣款却拿不到权益） |
| `server/api_server.py` `vip_wechat_submit` | 同样要求登录 |

### B.2 修改内容（版本 6.7.27）

**核心：购买与注册解耦。先买、后用，注册仅为「跨设备同步」的可选动作。**

1. **DB**：新增 `device_entitlements` 表（`server/migrate_device_entitlements.sql`），设备级权益与账号级并列；`vip_payment_proofs.user_id` 改为可空并新增 `device_id`。
2. **服务端**
   - `POST /api/v2/iap/apple/verify`：**无 token 也可调用**，按 `device_id` 发放设备级权益；有 token 时仍走账号级。
   - `POST /api/v2/iap/apple/attach`（新增）：登录后把设备级权益迁移到账号 → 多设备同步。
   - `POST /api/v2/iap/apple/reconcile`：支持匿名（`?device_id=`）对账。
   - `GET /api/v2/me/entitlement`：支持 `?device_id=`，未登录也能返回设备级会员状态（`device_level: true`）。
   - `POST /api/v2/vip/wechat/submit`：**不要求登录**，按 `device_id` 发放；邮箱仅用于发送开通确认，不创建账号。
   - App Store Server Notifications：续订/退款同步作用于设备级权益（不会出现「设备级权益不随退款撤销」的漏洞）。
3. **客户端**
   - `www/entitlement.js`：`_proceedToPurchase()` **删除登录拦截**；`isVip()` 接受设备级权益；购买页/祝贺页把「登录/注册」降级为**可选**按钮（文案：登录仅用于跨设备同步）。
   - `www/iap-apple.js`：价目页新增说明「无需注册即可购买」；未登录可对账；购买成功后弹「绑定账号以跨设备同步」可选入口。
   - `www/vip-wechat.js`：同上，付款不要求登录，附带 `device_id`。
   - i18n 中英双语同步新增文案（`vipValueSubGuest` / `vipBindAccount` / `iapNoRegNeeded` 等）。

### B.3 审核复现路径（新版）

1. 冷启动 → 登录卡选「跳过登录」（游客）
2. 任意 VIP 门控点（如「查看更多电台」）→ 出现订阅价目页
3. 点订阅 → **直接进系统支付面板**（不再要求登录）
4. 购买成功 → 「恭喜成为 VIP」页，**主按钮为「开始畅听」**；次要按钮「登录 / 注册，跨设备同步」为**可选**
5. 不登录也可继续使用已购功能

### B.4 兼容与回滚

- 老客户端（6.7.26 及更早）仍携带 token 调 verify → 走账号级路径，行为不变。
- 新建表 + 可空列均为**幂等增量**，无需数据回填；不回滚也可安全共存。
- 若需回滚客户端：还原 `www/entitlement.js` / `www/iap-apple.js` / `www/vip-wechat.js` 三个文件即可（服务端保留 device 能力不影响旧客户端）。

### B.5 部署与自测结果（沙箱已验证）

```bash
# 1) 数据库迁移（已在服务器执行，幂等）
cd /home/ubuntu/dev && python3 apply_device_entitlement_sql.py
#   → ✅ 建表脚本执行完成 / 表校验 1/1 存在
#   → 校验：device_entitlements 存在、vip_payment_proofs.user_id 可空、device_id 列已加

# 2) 沙箱部署（前端 + /home/ubuntu/dev 后端 + br-api-dev 重启）
python scripts/deploy_sandbox.py
#   → ✅ 6.12.0 (code=1132)，站点 https://dev.breezeradio.com.cn/?sb=<token>
```

沙箱接口实测（:`8101` 直连）：

| 用例 | 结果 | 判定 |
|---|---|---|
| `GET /me/entitlement?platform=ios&device_id=X`（无权益） | 200，`vip:false, device_level:false` | ✅ 不报 401 |
| `POST /iap/apple/reconcile?device_id=X`（无购买记录） | 404 | ✅ 不再要求登录 |
| `POST /iap/apple/verify`（匿名 + 假收据） | 400（Apple 校验失败） | ✅ **不再 401，购买无需登录** |
| `POST /iap/apple/attach`（未登录） | 401 | ✅ 绑定动作需登录（符合预期） |
| `POST /vip/wechat/submit`（匿名，无文件） | 422 | ✅ 不再 401 |
| 设备级权益读取（DB 造一条 30 天权益） | `vip:true, device_level:true` | ✅ 匿名会员生效 |
| `GET /api/v1/stations?offset=40&limit=50` 游客 | 0 条 | ✅ 免费额度 20 生效 |
| 同上 + `device_id`（设备级会员） | 50 条 | ✅ 付费用户解除限额 |

生产侧检查（只读）：`br-api` 服务 `active`，`/api/v1/stations` 200，`/api/v2/me/entitlement` 200 —— DDL 为纯增量，未影响线上旧版本。

### B.6 生产发放结果（2026-10-27，已执行）

```bash
node scripts/py.mjs deploy_all.py     # 前端 www/ + 后端 server/（含 /home/ubuntu 运行目录）+ 重启 br-api/br-auth/br-admin
#   → 版本 6.12.0 (code=1132)；本次未上传新 APK，清单继承 apkUrl?v=1120 / apkCode=1120
#   → 热更包 web-1132.zip 已发布；健康检查全部通过
```

生产接口复核（`https://breezeradio.com.cn`）：

| 用例 | 结果 |
|---|---|
| `POST /api/v2/iap/apple/verify`（匿名 + 假收据） | **400**（不再 401 → 购买无需登录） |
| `POST /api/v2/iap/apple/reconcile?device_id=`（匿名） | 404（无记录） |
| `POST /api/v2/iap/apple/attach`（未登录） | 401（绑定需登录） |
| `GET /api/v2/me/entitlement?...&device_id=` | 200，含 `device_level` 字段 |
| 前端 `entitlement.js` | 含 `isDeviceLevel` |
| 用户协议页 | 含「下载 / 录音」如实条款 |

服务状态：`br-api` / `br-auth` / `br-admin` 均 active，重启后 5 分钟内无 error/traceback。

> ⚠️ 生产发放（`deploy_all.py` / `hot_update_only.py` / iOS 重新构建）需用户明确指令后执行（见 `AGENTS.md` 生产写入红线）。
