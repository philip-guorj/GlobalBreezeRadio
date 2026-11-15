# 寰宇听风 · Google Play 订阅联调方案

> 配套文档：`Google_Play_订阅对接方案.md`（改造设计）。本文件只解决「如何验证链路真的通」。
> 状态：**方案阶段，未构建、未部署、未发放**。官方流程依据 Android Developers 文档（2026-11-15 核对），本地事实来自仓库代码。
> 生成日期：2026-11-15

---

## 一、结论：先补 L0，再走 L1/L2/L3

**用户 2026-11-15 明确：「应用已发布过一个含 Billing 库的版本到任意轨道」这一步尚未做。** 这是 L3 的硬前置，必须补。好消息是：仓库已有现成可用产物，不必重新构建（见第二节）。

| 层级 | 验什么 | 是否受 L0 缺失影响 | 能否先做 |
|---|---|---|---|
| **L0 激活结算功能** | 上传含 Billing 库的版本到任意轨道 | — | ⚠️ **必须最先，需你批准并在 Play Console 操作** |
| L1 服务端校验 | Developer API 查 token、发权益、防伪造 | ❌ 不受影响 | ✅ 可并行先做 |
| L2 RTDN 通知 | 续订/退款改写权益 | ⚠️ 部分受阻（Play Console 创收设置里的 RTDN 开关常要求结算功能已启用） | ✅ Pub/Sub 部分可先配 |
| L3 真实购买 | 客户端发起支付 → 校验 → 解锁 | ✅ **硬阻塞** | ⚠️ 最后，且需 L0 + 新构建 |

**两点纠正与澄清**：
- 官方明确「许可测试人员可绕过『应用必须签名并上传到 Google Play』的检查」，可旁加载调试包测试购买——这指的是**每次改代码后不必重新上传**。但「应用首次启用结算功能、配置商品」仍要求**发布过一个含 Billing 库的版本到任意轨道**。两者不矛盾：L0 是一次性的开关，不是每次迭代都要做。
- 我上一轮写「你已建好订阅商品，这步大概率已完成」属臆测，已作废。实际状态以用户说明为准：**L0 未做**。

### L0 · 最小补齐动作（推荐，不消耗版本号）

直接上传现有产物 `releases/寰宇听风-7.1.49-play.aab` 到 **内部测试轨道**。实测确认该 AAB：含 `com.android.vending.BILLING` 权限、dex 内含 billingclient 类、已注入 `BR_PLAY_BUILD`、包名 `com.globalbreeze.radio`、签名有效（CN=Philip/GlobalBreeze，与现有 keystore 同证书，有效期至 2053）。

选择理由：① 已含 Billing 库，足以启用结算功能；② 内部测试轨道生效快、通常无需审核；③ 无需重新构建，避免消耗版本号（当前 `1582 / 7.3.0`，旧包 versionCode 更低，Play 允许首次上传任意 code）。

> ⚠️ **该 AAB 不含 `iap-google.js`（实测），只用于激活结算功能，不能用来测购买**。L3 真机购买需等接入代码后用当前版本重新构建新包。
> ⚠️ 上传 Play Console 属**红线动作，需你明确批准**，且只能由你在后台操作。

---

## 二、本地条件（已核实）

| 项 | 结论 | 证据 |
|---|---|---|
| Play Billing 库版本 | `9.0.0`，满足 2026-08-31 起强制 v8+ 要求 | `plugin.xml:124`、`android/capacitor-cordova-android-plugins/build.gradle:49` |
| minSdk | `24`，满足 Billing 9 要求的 ≥23 | `android/variables.gradle`；`plugin.xml:123` 注释 |
| targetSdk | `36`，符合 Play 要求 | `android/variables.gradle` |
| 沙箱回调端点 | `https://dev.breezeradio.com.cn/api/v2/iap/google/notify` 公网可达、无 token 拦截，`/api/` 转发到 `127.0.0.1:8101` | `deploy/nginx/breezeradio-dev.conf:251-273`；:4 注释说明已放开鉴权 |
| 沙箱后端 | `br-api-dev`（:8101），代码在 `/home/ubuntu/dev`，`deploy_sandbox.py` 自动同步 | `scripts/deploy_sandbox.py` 文件头 |

> ⚠️ **最大坑（包名不一致）**：现有沙箱 APK 包名是 `com.globalbreeze.radio.sandbox`（`scripts/build_sandbox_apk.py:8-9` 用 `-PBR_APP_ID_SUFFIX=.sandbox`），而 Play Console 应用包名是 `com.globalbreeze.radio`。官方要求「受测应用软件包名称必须与 Play 中 configured 的一致」，**沙箱 APK 不能用于购买联调**。
> 解决：L3 要用**生产包名**的构建产物旁加载（不传 `BR_APP_ID_SUFFIX`），或上传 AAB 到内部测试轨道从 Play 安装。构建属红线，需单独批准。

---

## 三、Google 后台一次性配置（你操作，我给步骤）

1. **Google Cloud**：启用 **Google Play Developer API** 与 **Cloud Pub/Sub API**；建 **Service Account**，下载 JSON key。
2. **Play Console → API 权限**：关联该 Cloud 项目与服务账号，授予**「查看财务数据」**（必需，否则结算相关接口无权访问）。
3. **Pub/Sub**：
   - 建 Topic（如 `br-google-rtdn`）；
   - 给服务账号 `google-play-developer-notifications@system.gserviceaccount.com` 授 **Pub/Sub 发布商**角色；
   - 建**推送订阅**指向 `https://dev.breezeradio.com.cn/api/v2/iap/google/notify`（推模式比拉模式简单，官方推荐）；
4. **Play Console → 创收设置 → 实时开发者通知**：填完整主题名 `projects/{project_id}/topics/{topic_name}`，选「接收与订阅相关的通知」，点 **「发送测试消息」** 验证可达。
5. **许可测试人员**：Play Console → 应用许可 → 添加测试 Gmail 账号；测试设备登录该账号并设为设备主账号。
6. **凭据落服务器**：JSON key 放 `/home/ubuntu/dev` 下受保护路径，`.env` 只写路径（遵循 harden-service-env；不入库、不贴对话）。

---

## 四、L1 · 服务端校验联调

### 已完成（2026-11-15 23:30，本地开发 + 打桩自测，未部署）

| 交付 | 文件 |
|---|---|
| 独立校验/发放模块 | `server/google_play_iap.py`（新增） |
| HTTP 接口 | `server/api_server.py:7471-7540` → `POST /api/v2/iap/google/verify` |
| 打桩测试 | `server/test_google_play_iap.py`（新增，**43 项全通过**） |

实现要点：
- Service Account JWT（RS256）→ OAuth2 换 access_token → `purchases.subscriptionsv2.get` 查权威状态；**复用服务端已有的 `cryptography`**（Apple p8 签名在用），未引入任何新 Python 依赖。
- 状态判定：`ACTIVE` / `CANCELED`(未到期) / `IN_GRACE_PERIOD` 授予；`PENDING`/`ON_HOLD`/`PAUSED`/`EXPIRED`/`UNSPECIFIED` 拒绝；商品 ID 必须匹配 `breezeradio_yearly`；`expiryTime` 缺失或已过期拒绝。
- 安全：凭据未配置**绝不降级放行**；防 token 转播（一笔 token 只归属一个账号/设备）；重复校验幂等；`platform='android'`+`source='google_play'` 落库（无需改表）。
- 错误分类与 Apple 客户端约定一致：4xx（非 408/429）→ `definitive=True` 丢弃交易；5xx/网络/凭据暂缺 → `definitive=False` 保留重试。

### 仍待完成（需 Google 后台凭据就绪，属真机/后台联调）

1. **真实 token 校验**：从 Play Console 订单页或一次测试购买取真实 `purchaseToken`，用真实凭据跑通 `subscriptionsv2.get`，确认响应字段与打桩一致。
2. **凭据落服务器**：Service Account JSON 放 `/home/ubuntu/dev` 受保护路径，`.env` 配 `BR_GOOGLE_SA_JSON_PATH`（**不入库、不贴对话**）。
3. **沙箱部署验证**：`deploy_sandbox.py` 同步 `br-api-dev` 后，用 `curl` 打 `/api/v2/iap/google/verify` 确认路由、模块加载、凭据读取正常（**本轮尚未部署**）。
4. **RTDN 通知验签**：属 L2，本轮未实现 `/notify`——Google 侧必须校验 Pub/Sub 推送的 OIDC JWT，不能裸信 POST（对齐 Apple ASN 的 `verify_and_decode_jws`）。

**验收状态**：打桩层面已达成「有效 token → VIP 生效；无效/伪造 → 拒绝且无权益变更；重复提交 → 不重复发放」；真实链路验收仍待 1–3 项完成。

---

## 五、L2 · RTDN 通知联调（不依赖真机，官方提供测试入口）

1. Play Console 点 **「发送测试消息」** → 沙箱 `/notify` 应收到并正确解析（先只记日志，不改权益）。
2. 用测试购买产生的真实订阅，覆盖以下通知类型，逐条验证权益变化：

| 通知类型 | 期望权益动作 |
|---|---|
| `SUBSCRIPTION_PURCHASED` | 发放/确认 VIP |
| `SUBSCRIPTION_RENEWED` | 续期，不影响其他字段 |
| `SUBSCRIPTION_CANCELED` | 标记到期不续，权益保留到 `expiryTime` |
| `SUBSCRIPTION_EXPIRED` | 撤销 VIP |
| `SUBSCRIPTION_REVOKED` / 退款 | 立即撤销 |
| `SUBSCRIPTION_IN_GRACE_PERIOD` / `ON_HOLD` | 按策略暂停或保留（需先定策略） |
| `SUBSCRIPTION_RESTARTED` / `RECOVERED` | 恢复 VIP |

3. **关键**：RTDN 只告知「状态变了」，不含完整信息——收到通知后**必须**回调 `subscriptionsv2.get` 取真实状态再更新后端，不可直接信任通知内容。
4. **加速时钟可利用**：许可测试账号的年订阅在测试环境约 **30 分钟续订一次，最多 6 次**（正式 1 年），宽限期 5 分钟、账号保留 10 分钟、免费试用 3 分钟。一个下午能跑完续订/到期/宽限全链路。
5. 可用 **Play Billing Lab** 手动「加速订阅状态转换」直接跳到目标状态，省去等待（配置 2 小时过期）。

**验收**：每次通知后 `user_entitlements` 的 `expires_at` / `is_active` 与 Play 后台一致；重复通知幂等。

---

## 六、L3 · 真实购买联调（真机，最后做）

1. **准备包**：生产包名 `com.globalbreeze.radio` 的构建（旁加载 debug 包即可，或内部测试轨道从 Play 安装）。⚠️ 不能用现有 `.sandbox` 后缀包。
2. **设备**：Android 真机（需 Google Play 服务，模拟器通常不可用），登录许可测试账号，装最新版 Play 商店。
3. **支付方式**：选**「测试用支付方式，一律批准」**——不产生真实扣费、不计税费，购买框会显示测试提示。
4. **购买链路**：点开通会员 → Play 支付弹窗 → 付款 → 客户端 validator 拿 `purchaseToken` → POST `/api/v2/iap/google/verify` → 服务端查 Developer API → 发权益 → `finish()`（**必须 acknowledge，未确认的测试购买 3 分钟后自动退款**）→ `Entitlement.refresh()` 解锁。
5. **必测场景**：
   - 成功购买 → 立即解锁；
   - 「一律拒绝」测试卡 → 不发权益、无残留；
   - 「慢速卡几分钟后批准」→ 状态变 `PURCHASED` 后才发权益（**不能**在 PENDING 就发）；
   - 「批准后撤销扣款」→ 收到退款通知并撤销 VIP；
   - 未登录购买 → 设备级权益，登录后迁移到账号；
   - 恢复购买 → 换设备/清数据后能找回订阅；
   - 续订（等 30 分钟或用 Play Billing Lab 加速）→ 权益续期。

**验收**：与第六节「两端体验一致」清单一致，重点回归 **iOS Apple IAP 未被破坏** 与 **官网/国内版微信入口仍可用**。

---

## 七、测试与生产的差异（不要把测试逻辑写进代码）

- 测试订阅续订被压缩到分钟级，**代码中不得硬编码任何时长**，一律以 `subscriptionsv2.get` 返回的 `expiryTime` 为准。
- 测试订阅最多续订 6 次，之后自动到期；正式订阅不会。
- 许可测试账号的重新订阅/暂停功能始终启用，即使后台停用；重大变更后应用**非许可测试账号**再验一次，确认没依赖测试特有行为。
- 测试轨道中**非**许可测试人员的购买会产生真实费用；草稿/内部测试轨道有每日交易次数、单笔金额、每日总支出限额（24h 重置）。
- 未确认购买：测试环境 3 分钟退款（正式环境 3 天）。

---

## 八、执行顺序与批准边界（已按 L0 缺口重排）

| 序 | 动作 | 由谁 | 批准状态 |
|---|---|---|---|
| 0 | **L0**：上传 `releases/寰宇听风-7.1.49-play.aab` 到内部测试轨道，激活结算功能 | 你（Play Console） | **需明确批准**，尚未执行 |
| 1 | L1 服务端打桩 + 真实 token 校验 + 防伪造（`server/` 本地开发） | 我 | 本地开发 + commit 可自行做 |
| 2 | `deploy_sandbox.py` 部署沙箱前端 + 同步 `br-api-dev` | 我 | 项目规则允许，可自行做 |
| 3 | 第三节 Google 后台配置（Cloud / Pub/Sub / 许可测试人员 / SA 凭据） | 你 | 需你操作 |
| 4 | L2 RTDN 通知联调（Play Console 测试消息 + 加速时钟） | 双方 | 依赖 0 与 3 |
| 5 | 开发 `iap-google.js` 与挂载，构建**当前版本**生产包名 AAB/APK | 我 | **APP 构建需单独批准** |
| 6 | L3 真机购买联调（内部测试轨道从 Play 安装或旁加载） | 双方 | 依赖 0 与 5 |
| 7 | 生产发放 / 提审上架 | 我 | **需另行明确「发放」指令** |

> 联调全程只需沙箱 + Google 测试轨道，**不触碰生产**。L0 与 SA/Pub/Sub/许可测试账号就绪前，L1/L2 只能打桩，不能声称「联调通过」。

---

## 九、下一步建议（两条路可并行）

- **你那边**：先决定是否批准 L0——若同意，直接把 `releases/寰宇听风-7.1.49-play.aab` 传到内部测试轨道。这一步不依赖任何代码改动，做完就能解锁 Play Console 的结算功能与 RTDN 配置入口。
- **我这边**：与 L0 并行做 L1——写 `verify_google_purchase()` 骨架与打桩测试（`server/` 本地开发 + 沙箱验证，不碰生产、不构建、不发放）。

注意 L0 上传的是旧版 `7.1.49`，只作激活用途；正式测购买必须用接入代码后的当前版本新包。两步不要混为一谈。

要我开始写 L1 的服务端骨架吗？
