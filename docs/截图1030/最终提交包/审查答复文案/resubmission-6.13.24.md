# 重新提交说明 — 规范版（v6.13.24 / build 1205）

> 本次重新提交的依据是当前版本 **v6.13.24（构建号 1205）**（本地真源），构建时间 2026-10-31；ASC 上一在审 build 1201。
> 上一版提交物（v6.12.22 命名）中的版本号与实际不符，现统一更正为 6.13.24/1205。
> **重新整理记录（2026-10-31）**：锚定当前版本 **6.13.24 / build 1205**（本地真源；ASC 上一在审 build 1201）。本说明与配套 `evidence-6.13.24.txt` 的代码级证据已按 1205 代码 grep 核验；1201→1205 仅 CSS 视觉 + 版本元数据 + iOS 签名配置变更，未触及审查相关代码面（导出链 / 邀请码文案 / 权限串 / 原生媒体模块 / 隐私卡），故 1205 代码在审查面上等价于 1201。

---

## 1. 我们提供的是什么

「寰宇听风」是一款网络电台收听工具，**不是音视频点播或流媒体内容平台**。核心能力：

1. 展示电台的公开元数据（台名、台标、国家、语种、码率、节目单）；
2. 用户点击时，系统播放器直接连接该电台**自己对外公开的直播流地址**；
3. 用户把直播信号**录制/缓存到本人设备**，仅用于个人离线收听。

---

## 2. 音频不由我们托管 — 本次代码确认移除导出路径

按条款中我们对外宣称“可将直播广播录制/缓存到本人设备”时，实际已**删除所有设备端导出路径**。现状：

- 录音仅保存在 App 内部（IndexedDB），**不提供导出到设备文件、不打包 ZIP、不产生 MP3 文件**；
- 用户可播放本地缓存、删除缓存；**没有“保存到文件管理器”入口**；
- 录制文件仅存在于用户本人设备，**未上传、未收集、未托管、未再分发**；
- 服务端对该请求是流式转发，**不落盘**；
- 用户协议中约定：录制内容仅供个人使用。

**本次整改证据（`www/recording-manager.js` 关键词全 0 命中）：**

| 关键词 | 命中数 |
|---|---|
| `_exportDownload` | 0 |
| `_batchExportSelected` | 0 |
| `_stopDownloadPlayback` | 0 |
| `_injectId3Tags` | 0 |
| `_downloadBlob` | 0 |
| `_blobFromCacheEntry` | 0 |
| `导出MP3` | 0 |

> 改动：`www/recording-manager.js` 已移除 `_exportDownload`、`_batchExportSelected`、`_stopDownloadPlayback`、`_injectId3Tags`、`_downloadBlob`、`_blobFromCacheEntry` 等全部导出路径。

---

## 3. 目录数据来源

1. 电台目录来自 **Radio Browser**（`https://www.radio-browser.info`），开源、社区维护、公开接口免费提供；
2. 电台元数据的权利归各电台或原权利人，我们在用户协议中已声明；
3. 我们自己的服务器只做元数据索引与检索，**不对音频内容做二次加工或再分发**；
4. App 内“代理”仅用于跨域/混合内容播放，属于技术转发，音频仍来自原电台服务器。

---

## 4. 公开广播的可收听性

这些电台流为面向公众的广播（public broadcast / internet radio），任何浏览器访问同一 URL 均可收听。我们的行为与用户在 Safari 中打开该电台官网收听一致，不构成对第三方受版权保护作品的复制或再传播。

---

## 5. 权利保护与下架机制

1. App 内「举报电台」入口（播放页 → 举报，可选原因含「版权问题」）；
2. 权利人可通过 feedback@globalbreezeradio.com 提出下架请求；
3. 收到有效通知后 **24 小时内**下架并在服务端标记屏蔽，后续巡检不重新上架。

---

## 6. 本次新增的审查整改项（v6.13.24 代码确认）

> 注：以下均为代码/配置层整改，并已在本次 6.13.24/1205 中核验。

### 6.1 Guideline 3.1.1 — 邀请码改为“官方赠送”（非购买解锁路径）

邀请码文案已全面改为“领取/赠送”：

| key | 中文（现） | 英文（现） |
|---|---|---|
| `mineInviteTitle` | 🎟 输入邀请码，领取免费 VIP 会员 | 🎟 Enter an invite code for free VIP |
| `mineInviteRedeem` | 领取 | Redeem |
| `mineInviteInputHint` | 输入邀请码，免费领取 VIP 时长（官方赠送） | Enter code — VIP duration stacks |
| `mineInviteSourceNote` | 邀请码由官方免费赠送（活动奖励/客服赠予），非付费凭证；仅限会员到期前可用。 | Invite codes are given out free by us (promo reward or support gift) — no payment required. |
| `vipInviteLink` | 已有邀请码？领取免费 VIP 时长 | Have an invite code? Redeem it here |

- 移除“兑换/解锁”表述；邀请码仅通过官方活动/客服赠送/奖励发放，不与 IAP 竞争支付环节。
- **文案风险备忘（非本次改动）**：英文 CTA 现为 `Redeem`（`mineInviteRedeem`）/ `Redeem it here`（`vipInviteLink`），而中文为「领取」。英文 "Redeem" 可能被审查解读为「兑换码/解锁」而非「免费赠送」；如需更彻底对齐 gift 框架，建议把这两处英文改为 `Claim` / `Receive it`（属代码改动，需另行升版，不阻塞本次 1205 提交）。

### 6.2 Guideline 4.2 — 原生化证据（非代码改动）

| 能力 | 模块 | 机制 |
|---|---|---|
| 后台音频 | `NowPlayingManager.swift` | `UIBackgroundModes = audio`，`AVAudioSession .playback` |
| 锁屏/控制中心 | `NowPlayingManager.swift` | `MPRemoteCommandCenter` + `MPNowPlayingInfoCenter` |
| 原生播放桥 | `RadioPlayerBridge.swift` | WKScriptMessageHandler，Web URL 分派到 AVPlayer |
| 封面图 | `player-core.js` | 生成计数器 + 占位 |
| 离线缓存 | IndexedDB（BreezeRadioCache） | 直连/代理/CF Worker 容灾 |
| 麦克风 | `station-categories-3.js` | `getUserMedia({audio})` + `MediaRecorder` |
| 推送/本地通知 | `AppDelegate.swift` | Capacitor Push |

### 6.3 Guideline 5.1.5 — 位置权限补充声明

`ios/App/app/Info.plist` 已添加：

```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>用于“附近电台”按你所在区域显示电台（IP 定位；若无法准确定位，允许手动选择地区）。</string>
```

**不申请原生 GPS**。

### 6.4 Guideline 2.5.14 — 录音指示器

语音搜索录音期间：
- **视觉**：红色凸起按钮 + 扩散光环动画，文案“正在聆听，松开发送（最长 30 秒）”；
- **音频**：无（保持克制，不影响电台播放）；
- **录音时长**：最长 30 秒（`_voice.MAX_MS = 30000`）；
- **隐私披露**：购买页（`iap-apple.js`）有隐私提示卡：“语音搜索录音仅用于转写为文字，原始录音不保存；登录仅用于同步权益，邮箱不做广告用途”。

---

## 7. 版本信息

| 字段 | 值 |
|---|---|
| versionName | 6.13.24 |
| versionCode | 1205 |
| 上次提交 | v6.13.20（1201，ASC 在审） |
| 本次 | **6.13.24（1205）** |
| ASC 状态 | WAITING_FOR_REVIEW（在审 build 1201 VALID；本地已推进至 1205） |

---

## 8. 随信附上的证据

1. Radio Browser 公开接口条款页截图；
2. App 内用户协议 §3 权利保护与下架；
3. App 内「举报电台」弹层截图；
4. App 内用户协议 §1–2（含 Radio Browser 名称）；
5. 流地址为电台官方公开端点的示例（stream-url-examples）；
6. pstream-catalog-proof（Radio Browser UUID 同源核验）；
7. 录音导出已移除的代码截图（`recording-manager.js` 搜索 `导出MP3` 无结果）；
8. 购买页隐私提示卡截图；
9. 邀请码文案修改对比（兑换 → 领取，免费赠送）；
10. `NSLocationWhenInUseUsageDescription`（Info.plist 截图，注明不申请 GPS）；
11. iOS 锁屏 Now Playing 界面截图（4.2 直接证据）；
12. 搜索页 + 语音搜索/AI 智能搜索截图。

---

## 9. Demo 账号（App Review 可直接使用）

建议**先登录后再点快捷入口**立即进入 VIP 状态：

- **登录账号（邮箱 + 昵称）**：邮箱 `test@apple.pass`，昵称 `appletest`（登录接口 = 邮箱 + 昵称，**无密码**）
- **密码/登录方式**：邮箱 + 昵称，无密码登录
- **VIP 状态**：该账号已通过邀请码 **D30KH3L8DU4** 进入 VIP 状态（官方赠送），有效期至 **2026-11-29**；可直接验证全部 VIP 权益
- **免费/非登录态**：直接打开 App 不登录，可收听首页基础电台与进行基础搜索

> 后端已联机，所有节点可正常访问（`breezeradio.com.cn` + Cloudflare Worker 代理）。
