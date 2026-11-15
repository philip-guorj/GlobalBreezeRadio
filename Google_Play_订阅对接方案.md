# 寰宇听风 · Google Play 订阅收费对接方案

> 目标：在 Google Play 已建好订阅商品的前提下，让 Android 端 App 能发起购买、服务端校验并发放 VIP 权益。
> 状态：**方案与代码查证已完成，未改任何产品代码、未构建、未发放**。所有结论来自当前仓库代码核对；仅剩"需真机/后台联调"项见第八节。
> ⚠️ **新发现的前置缺口（用户 2026-11-15 确认）**：应用尚未在 Play Console 发布过含 Billing 库的版本到任意轨道，结算功能未激活，L3 真实购买被硬阻塞。补齐路径见配套文档 `Google_Play_订阅联调方案.md` 第一节 L0。
> 生成日期：2026-11-15（22:53 完成三项查证）

---

## 一、结论摘要

| 项 | 结论 |
|---|---|
| 订阅商品 ID | `breezeradio_yearly`（用户已定） |
| 客户端插件 | **无需更换**。`cordova-plugin-purchase ^13.18.0`（package.json:31）原生支持 Google Play，store.js 内含 `GOOGLE_PLAY`(20处)、`PAID_SUBSCRIPTION`(31处)、`APPLE_APPSTORE`(30处) 枚举 |
| 现有 Apple 链路 | 完整可复用为模板：`www/iap-apple.js`（客户端）→ `POST /api/v2/iap/apple/verify`（服务端）→ `server/entitlement.py` 发放账号级/设备级权益 |
| 服务端 | **需新增 Google 分支**：无任何 Google Play 凭据或校验代码（`BR_AI_GOOGLE_API_KEY` 是 Gemini 的，与 Play 无关） |
| 数据库 | **无需改表**（已核实）：`migrate_entitlement.sql` 的 `source` 注释已预留 `google_play`，唯一索引 `uq_entitlement(user_id,platform,source,original_transaction_id)` 支持 `platform='android'+source='google_play'` 直接落库 |
| 构建 | 仓库**已有** `scripts/build_play_aab.py`（Play 合规 AAB，注入 `BR_PLAY_BUILD` 开关）——无需新建，接 Google 支付后微调即可 |
| 微信支付 | **Play 版必须去掉（政策要求数字内容走 Play Billing），官网/国内渠道版保留**；现有 `BR_PLAY_BUILD` 已实现该隔离，本次复用不新增 |
| 工作量 | 客户端 1 个新文件 + 2 处挂载；服务端 3 个接口 + 1 个模块；后台凭据与测试轨道配置；AAB 脚本微调（非新建） |

---

## 二、现状盘点（证据）

1. **客户端**：`www/index.html:206` 仅引入 `iap-apple.js`，产品 ID `BreezeRadio_VIP_Yearly`（`iap-apple.js:28`）。全仓无任何 Google 购买脚本。
2. **插件能力**：`cordova-plugin-purchase` 的 `src/ts/platforms/google-play/` 目录完整（adapter / bridge / publisher-api 等），且 `googleplay-publisher-api.ts` 定义了 `SubscriptionPurchase_API`（含 `expiryTimeMillis`、`linkedPurchaseToken`、`orderId`、`paymentState` 等字段）——服务端校验所需字段模型插件已自带。
3. **服务端架构**：`server/entitlement.py` 的 Apple 实现极其完整，含 ①收据校验 ②ASN V2 通知验签（防伪造）③App Store Server API 主动查 ④账号级/设备级权益 ⑤退款撤销 ⑥防收据转播绑定。Google 应对齐这套，不可只做"客户端说成功就发会员"。
4. **平台字段**：`entitlement.py` 中发放函数把 `platform` 硬编码为 `'ios'`（如 690、717、1153、1178、1622 行），Google 需新增 `platform='android'` 的独立分支，**不能直接复用 Apple 函数**。
5. **门控**：`EXEMPT_PLATFORMS = set()`（`entitlement.py:52`），Android 已在全平台门控内；客户端购买成功后 `Entitlement.refresh()` 即可解锁，无需改门控逻辑。
6. **Play 合规构建已存在**：`scripts/build_play_aab.py` 产出 `releases/寰宇听风-<version>-play.aab`，注入 `BR_PLAY_BUILD=true`，并去除 `REQUEST_INSTALL_PACKAGES` 权限。该开关当前作用：`vip-wechat.js:31` 隐藏微信入口、`vip-wechat.js:297-303` 把购买出口改为"不支持应用内购买"提示、`settings.js:416` 禁自动热更、`station-categories-3.js:2044` 隐藏版本更新卡。
7. **微信支付现状**：`vip-wechat.js` 支持 Android+Web（iOS 不渲染），走收款码+上传截图+服务端 OCR 发权益（文件头 1-11 行）。Play 版已被 `BR_PLAY_BUILD` 禁用；官网/国内渠道版保留。三端权益通用，微信购买的会员在 Play 版登录同样生效。

---

## 三、对接全景（购买与发放链路）

```
[Android 用户点"开通会员"]
        │
        ▼
Entitlement.onUpgrade → 新 iap-google.js（平台=GOOGLE_PLAY，类型=PAID_SUBSCRIPTION）
        │  store.order() → Google Play 系统支付弹窗
        ▼
approved → validator 拿到 Google 回执(purchase token + 订单签名)
        │  POST /api/v2/iap/google/verify  { token, signature, device_id, product_id }
        ▼
服务端：用 Google Play Developer API 校验 token（查真实订阅状态）
        │  有效 → 发放权益
        ▼
user_entitlements / device_entitlements  (platform='android', source='google_play')
        │
        ├─ 续订/退款/过期 → Google Play RTDN(实时开发者通知) → /iap/google/notify → 续期或撤销
        └─ 对账兜底 → 服务端定时用 Developer API 主动查 token 状态校正
```

**关键原则（沿用 Apple 教训）**：权益只由服务端发放，客户端不自行判定；必须有服务端通知 + 主动对账，否则会出现"退款后仍是会员""续费后掉会员"。

---

## 四、改动清单

### A. 客户端（`www/`，热更可达）
1. **新建 `www/iap-google.js`**（镜像 iap-apple.js 的 739 行结构，复用其弹窗 UI）
   - 平台常量 `CdvPurchase.Platform.GOOGLE_PLAY`，类型 `CdvPurchase.ProductType.PAID_SUBSCRIPTION`；
   - **产品 ID = `breezeradio_yearly`**（已定）；
   - **validator 字段已核实**（`store.d.ts:6527-6540` `ApiValidatorBodyTransactionGoogle`）：`body.transaction.type === 'android-playstore'`，取 `tx.purchaseToken`（核心校验凭据）、`tx.receipt`（JSON 字符串）、`tx.signature`、`tx.id`（= orderId）。**与 Apple 的 `tx.appStoreReceipt` 不同，不能照抄 `iap-apple.js:116` 的取值逻辑**；
   - POST `/api/v2/iap/google/verify`，body 建议 `{ purchase_token, receipt, signature, order_id, product_id, device_id }`；
   - 成功后 `finish()`（Google 必须 acknowledge，否则 3 天后自动退款）+ `Entitlement.refresh()`；
   - 实现 `restore()` 与 `showPurchase()`，保持与 Apple 端同构（见第六节）；
   - 复用 Apple 的 device_id 匿名购买 + 登录后 attach 迁移机制。
2. **挂载**：`www/index.html` 在 `vip-wechat.js` **之后**引入 `iap-google.js`；仅在 android + Play 构建时覆盖 `onUpgrade`，并让 `BR_PLAY_BUILD` 分支改走 Google 购买（详见第六节挂载改造）。此为最高风险点，需重点回归 iOS。
3. **i18n**：购买弹窗/错误提示若新增文案，同步 `www/i18n-manager.js` 的 zh/en 键。

### B. 服务端（`server/`，属"发放"红线，需明确指令）
1. `server/entitlement.py` 新增：
   - `verify_google_purchase(token, ...)` —— 调 Google Play Developer API `purchases.subscriptionsv2.get` 查状态（**凭据走 service account JSON，不入库**）；
   - `grant_from_google(...)` / `grant_device_from_google(...)` —— 发放账号级/设备级权益，`platform='android'`、`source='google_play'`，`original_transaction_id` 用首次购买 token（续订 token 用 `linkedPurchaseToken` 归一）；
   - RTDN 通知处理（续订/退款/过期/撤销），幂等落库；
   - 主动对账（定时按 token 查状态校正）。
2. `server/api_server.py` 新增 3 个接口（仿 Apple 7412-7524 行）：
   - `POST /api/v2/iap/google/verify`
   - `POST /api/v2/iap/google/attach`（设备级→账号级迁移）
   - `POST /api/v2/iap/google/notify`（RTDN 回调）
3. 数据库：**无需改表结构**（已核实）。`server/migrate_entitlement.sql` 中 `user_entitlements.source` 注释已预留 `google_play`；唯一索引 `uq_entitlement (user_id, platform, source, original_transaction_id)` 允许 `platform='android' + source='google_play'` 直接落库。Google 侧 `original_transaction_id` 用**首次购买的 purchaseToken**，续订 token 经 `linkedPurchaseToken` 归一后走 UPDATE（与 Apple 重复校验同语义）。`iap_transactions` 同理可复用。

### C. Google 后台配置（需你在 Google Play Console / Google Cloud 操作）
1. Play Console：订阅商品已建（你已完成）＝`breezeradio_yearly`；应用包名 `com.globalbreeze.radio`（capacitor.config.json:2）。
2. Google Cloud：启用 **Google Play Android Developer API** → 建 **Service Account** → 下载 JSON key → 在 Play Console「API 权限」里关联并授权该账号（含订阅读取权限）。
3. 配置 **RTDN**：建 Pub/Sub topic + 订阅，指向服务端 `/iap/google/notify`（或用 HTTP webhook）。
4. 添加**测试账号 / 封闭测试轨道**用于联调。

### D. 构建与上架（红线，需逐项批准）
1. **复用** `scripts/build_play_aab.py`（已产出 Play 合规 AAB，注入 `BR_PLAY_BUILD`、去 `REQUEST_INSTALL_PACKAGES`、共用现有签名与 versionCode），无需新建脚本。
2. **签名配置已核实**（`android/app/build.gradle`）：keystore = `android/globalbreeze-radio-key.keystore`，别名 `globalbreeze-radio`，密码走 `BR_STORE_PASSWORD` / `BR_KEY_PASSWORD` 环境变量（不硬编码）。`bundleRelease` 自动套用 release 签名，脚本自带 `keytool -printcert` 签名有效性自检 + 包名/versionCode/targetSdk/权限/BR_PLAY_BUILD 五项校验。
3. 该脚本当前把 Play 版购买出口导向"不支持应用内购买"提示；接入 Google 支付后仅需确认 `iap-google.js` 在 AAB 内被正确打入并由 `BR_PLAY_BUILD` 启用（`verify_aab()` 90-91 行现有自检只查 `BR_PLAY_BUILD` 与 `vip-wechat` 字符串，建议补一条 `iap-google.js` 存在性检查，避免漏打）。
4. 任何 APP 构建、上传 Google Play、AAB 生成均需你明确批准（遵 AGENTS.md「部署与构建批准规则」）。

---

## 五、四点推荐（已决策，用户授权）

> 商品 ID 已定：`breezeradio_yearly`。以下三点为我方推荐，目标是**苹果与谷歌端体验尽量一致**。

### 决策 1 · 匿名购买：沿用"设备级权益 + 登录后迁移"（推荐：是，两端一致）
- 理由：Apple 实现已支持未登录购买（`iap-apple.js verifyOnServer` 带 device_id，`/iap/apple/attach` 迁移）。Google Play 同样不允许强制登录才能购买。
- 两端行为一致：任一平台未登录购买 → 权益挂当前设备 → 登录后自动迁移到账号 → 多设备同步。`vip-wechat.js:277-280` 已有"本设备有效"提示，可直接复用。

### 决策 2 · 服务端凭据：我方产出配置步骤与校验脚本，凭据由你放到服务器 `.env`（推荐）
- 分工：我写 service account 启用步骤文档 + `verify_google_purchase()` 代码（读环境变量里的 key 路径）；你在 Google Cloud/Play Console 完成授权，把 JSON key 放服务器受保护路径，`.env` 里只写路径。
- 红线：key **不入库、不贴对话**，与现有 `BR_APPLE_*`、`BR_DB_*` 同一管理规范（遵循 harden-service-env 规则）。

### 决策 3 · 执行顺序：服务端先行、客户端跟进、沙箱闭环、构建与上架最后（推荐）
1. 服务端 Google 校验 + 发放接口（可先用假 token 打桩自测）
2. 客户端 `iap-google.js` + 挂载改造（本地 + 沙箱）
3. 沙箱端到端联调（需 Google 测试轨道账号）
4. AAB 构建（**单独批准**）
5. Google Play 封闭测试 → 提审（**单独批准**）

### 决策 4 · 微信支付去留：按渠道分版本，Play 版必须去掉（结论，非可选项）
- **Google Play 版：必须去掉微信支付入口**。Google Play 政策要求数字内容/会员订阅只能走 Play Billing，应用内不得提供外部支付渠道（微信收款码属外部支付）。保留会导致审核被拒/下架。
- **官网 APK / 国内渠道版：微信支付照常保留**，不受本次改造影响。
- **iOS：一直是 Apple IAP**，微信入口本就不渲染。
- **权益通用性不变**：微信买的会员在 Play 版登录同样生效（服务端统一发放），这是"支付渠道隔离、权益打通"，无需改代码。
- **实现现状已具备**：`build_play_aab.py` 注入的 `BR_PLAY_BUILD` 已让 Play 版隐藏微信入口；本次改造只需把该标志下"不支持应用内购买"的提示出口（`vip-wechat.js:301-303`）替换为 Google 购买出口即可——**不是新增隔离，是复用既有隔离**。

---

## 六、如何让苹果 / 谷歌端体验一致（核心设计）

用户不关心底层是哪家商店，只关心"我点开通会员→付款→立马能用→换设备还在→续费/退款正确"。两端在这条链路上的**可见体验必须一致**，差异只藏在实现层。

| 体验维度 | Apple 端（现状） | Google 端（目标） | 一致手段 |
|---|---|---|---|
| 购买入口 | 「开通会员」按钮 → `showPurchase()` 弹窗 | 同一按钮、同一弹窗 | 复用 iap-apple.js 的弹窗 UI，只替换底层平台调用；不新做界面 |
| 商品/价格呈现 | App Store 本地化价格 | Play 本地化价格 | 同一"年会员 ¥X/年"文案，价格由商店本地化（**价格数字两端可能不同，属商店差异，无法强求一致**） |
| 购买流程 | 系统支付弹窗 → 校验 → 解锁 | 同构流程 | Google 用 `CdvPurchase.Platform.GOOGLE_PLAY` + `PAID_SUBSCRIPTION`，validator 走我方服务端 |
| 未登录购买 | 设备级权益 + 登录迁移 | 完全同构 | 共用 attach 语义 |
| 恢复购买 | `IapApple.restore()` 查历史补发 | 需实现 `IapGoogle.restore()` | 两者都"查历史 token → 有效则补发 → refresh()"，暴露同样的入口文案 |
| 权益判定 | `isVip()` / 剩余天数 / 门控 | 完全相同 | 服务端统一发 VIP，门控逻辑一行不动；`source` 仅后台区分，用户无感 |
| 续订 / 退款 | ASN 通知 + 主动查 | RTDN 通知 + 主动查 | 两端都"服务端被动通知 + 定时对账"，行为一致 |

### 挂载改造（关键，当前机制已查清）
加载顺序：`entitlement.js` → `iap-apple.js`（727 行**无条件**注册 Apple 出口）→ `vip-wechat.js`（294-305 行覆盖）。
- 现状：非 iOS 端 `vip-wechat.js` 把出口覆盖为微信扫码；`BR_PLAY_BUILD` 时覆盖为"不支持应用内购买"提示。
- 改造：新增 `iap-google.js`，**仅当 `Entitlement.platform() === 'android'` 且为 Google Play 构建**时，把 `onUpgrade` 覆盖为 Google 版的 `showPurchase()`；`BR_PLAY_BUILD` 分支从"提示不支持"改为"走 Google 购买"。
- 注意覆盖顺序：`iap-google.js` 必须在 `vip-wechat.js` **之后**加载才能最终生效；同时必须做平台判断，**绝不能覆盖 iOS 的 Apple 出口**（否则苹果端被带到 Google 流程，等于破坏现有线上支付）。这是最高风险的改动点。
- 微信扫码入口在 Play 版**已经**由 `BR_PLAY_BUILD` 隐藏（见决策 4），改造时不得放开；官网/国内版维持微信支付不变。

### 三渠道支付矩阵（改造后应保持）
| 渠道 | 支付方式 | 微信入口 | Apple IAP | Google Billing |
|---|---|---|---|---|
| iOS App Store | Apple IAP | 不渲染 | ✅ | ❌ |
| Google Play (`BR_PLAY_BUILD=true`) | Play Billing | 隐藏 | ❌ | ✅（本次新增） |
| 官网 APK / 国内渠道 / Web | 微信扫码 | ✅ | ❌ | ❌ |

> 三者权益均由服务端统一发放、全端通用，互不影响。

### 一致性验证清单（沙箱 + 真机）
- [ ] 两端购买弹窗视觉/文案一致
- [ ] 两端未登录购买 → 登录后权益都保留且迁移
- [ ] 两端「恢复购买」都能找回有效订阅
- [ ] 两端退款后权益都被撤销（服务端通知生效）
- [ ] 两端换设备登录后 VIP 状态一致
- [ ] iOS 端回归：接入 Google 后 Apple 购买未被破坏（重点回归项）
- [ ] 官网/国内版回归：微信扫码入口仍可用，未被 `iap-google.js` 误覆盖
- [ ] Play 版回归：微信入口确实隐藏，且不出现任何外部支付引导文案

---

## 七、风险与红线

- **合规**：数字内容订阅在 Google Play 必须走 Play Billing（本方案符合）；但此前讨论的"闲鱼卖账号/外部账号直登"与 Google 订阅是两条独立路径，不要混用——外部卖号若涉及在 App 内解锁 VIP，会与 Google/Apple 的支付政策冲突。
- **安全底线**：token 必须服务端校验，通知必须验签/鉴权，否则任何人可伪造请求刷会员（Apple 实现里对此有专门防御，Google 必须对齐）。
- **AAB 签名**：换签名密钥会导致老用户无法更新，务必用现有 keystore。
- **不说"已对接"**：Google 侧凭据、测试轨道、订阅 ID 未就绪前，链路无法端到端验证，任何环节声称"完成"都是不实陈述。

---

## 八、查证结论（2026-11-15 已全部完成）

| # | 待查项 | 结论 | 证据 |
|---|---|---|---|
| 1 | 购买入口挂载 | `iap-apple.js:727` 无条件设 Apple 出口，`vip-wechat.js:294-305` 覆盖 | 第六节 |
| 2 | Google 回执字段 | `ApiValidatorBodyTransactionGoogle`：`type='android-playstore'`、`purchaseToken`、`receipt`(JSON)、`signature`、`id`(=orderId)。**与 Apple 的 `appStoreReceipt` 不同** | `store.d.ts:6527-6540`；`googleplay-adapter.ts:43-94,302-313` |
| 3 | 数据库唯一索引 | **无需改表**。`source` 注释已预留 `google_play`；`uq_entitlement(user_id,platform,source,original_transaction_id)` 支持直接落库 | `server/migrate_entitlement.sql` |
| 4 | AAB 签名 | keystore `android/globalbreeze-radio-key.keystore`，别名 `globalbreeze-radio`，密码走 `BR_STORE_PASSWORD`/`BR_KEY_PASSWORD`；`bundleRelease` 自动签名 + 脚本自检 | `android/app/build.gradle`；`scripts/build_play_aab.py` |
| 5 | `BR_PLAY_BUILD` 注入 | `scripts/build_play_aab.py:45` 注入，Play 版置位、官网/国内版不置位 | 同上 |

**仍需真机/后台联调才能确认的（不属于代码查证）**：Service Account 授权是否生效、RTDN 通知是否到达、Play 测试轨道购买回调、iOS 与官网版回归结果。

---

## 九、下一步

代码查证已全部完成，按此顺序执行（每步先沙箱验证，再申请发放）：
1. ~~补齐待核实项~~ —— **已完成（第八节）**；
2. 开发服务端 Google 校验/发放/通知（沙箱 API 联调）；
3. 开发客户端 `iap-google.js` 与挂载（本地 + 沙箱），重点回归 iOS；
4. 沙箱端到端联调（需 Google 测试轨道账号与 service account 凭据）；
5. 复用 `build_play_aab.py` 构建（先补一条 `iap-google.js` 存在性自检，**需单独批准**）；
6. Google Play 封闭测试验证 → 提交审核（**需单独批准**）。
