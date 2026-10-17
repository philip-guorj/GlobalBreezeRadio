# 寰宇听风 · VIP 会员功能差异（方案 B）

> 本文件记录 VIP / 免费用户的权益差异、平台策略与当前落地状态。
> 代码已实现，但**服务端总开关关闭时全部不生效**（见末尾「上线状态」）。

---

## 一、VIP 额外功能（共 8 项）

| # | 功能 | 免费用户 | VIP 用户 | 代码落点 |
|---|------|---------|---------|---------|
| 1 | 音频下载 / 录制 | ❌ | ✅ 离线收听 | `www/station-player-page.js` → `sppRecordBtn` |
| 2 | 收藏云同步 | 仅本地 | ✅ 跨端同步（iOS/Web/Android） | 服务端 `/api/v2/me/favorites/sync`（非 VIP 返回 402） |
| 3 | AI 智能推荐 | 降级为热门 | ✅ 服务端相似推荐 | `/api/v2/ai/recommendations`（非 VIP 走降级） |
| 4 | AI 自然语言搜索 | ❌（iOS/Web）；每日 5 次（Android） | ✅ 不限 | `/api/v1/ai/search`（非 VIP 返回 402 / 配额） |
| 5 | 高音质筛选（≥320kbps） | ❌ | ✅ | `www/quality-tiers.js` + `renderHqBadge` |
| 6 | 分类 / 搜索「更多」深挖 | 受上限（搜索 20、分类 12） | ✅ 突破上限 | `www/entitlement.js` → `canLoadMore()` |
| 7 | 完整浮动播放页 | 弹升级引导（迷你条仍免费） | ✅ 全屏 now-playing | `www/station-player-page.js` → `openStationPlayerPage` 入口门控 |
| 8 | 主题颜色（专属配色） | 仅「品牌红」免费 | ✅ 全部 9 种配色可选 | `www/station-categories-3.js` → `setColorTheme` 门控 + `colorThemeGrid` 锁标 |

> 浮动播放页指全屏 modal（`stationPlayerPage`：大封面、简介、相似推荐、下载、分享）。
> 底部**迷你条**（`sppMini`：播放/暂停/切台/收藏）对所有用户免费，不在门控范围内。

---

## 二、免费用户仍可使用（不锁）

- 收听**全部**电台（底部迷你条基础播放控制）
- 搜索前 **20** 条、分类 / 探索前 **12** 项结果
- 收藏（**本地**保存，不同步）
- AI **每日 5 次**（仅 Android 按设备配额；iOS/Web 免费用户不可用，需升级）
- `BR_VIP_GATE_ENABLED` 关闭时，所有人都能打开完整浮动播放页

---

## 三、平台差异化策略（方案 B）

| 平台 | 门控范围 |
|------|---------|
| iOS | 完整门控（功能 1–8 均锁免费用户） |
| Web | 完整门控（功能 1–8 均锁免费用户） |
| Android | **豁免**搜索/分类/云同步/下载/高音质/深挖；仅 **AI 每日 5 次配额** 仍生效 |
| VIP（任意平台） | 功能 1–7 全开，AI 不限次 |

- 权益绑定账号：iOS 购买的会员，在 Web / Android 同样有效（服务端 `user_entitlements` 表）。
- Android 豁免通过 `EXEMPT_PLATFORMS = {"android"}` 实现，前端 `isEnforced()` 对安卓恒为 `false`。

---

## 四、门控架构

### 前端（`www/entitlement.js`）
- `Entitlement.isVip()` → 是否会员（`state.vip`，来自服务端）
- `Entitlement.isEnforced()` → 该平台是否执行门控（`state.enforced`，来自服务端，受总开关联动）
- `Entitlement.canLoadMore()` → `isVip() || !isEnforced()`（分类/搜索深挖用）
- `Entitlement.showVipPrompt(feature)` → 弹升级引导（内置轻量 modal，`onUpgrade` 可接真实 IAP）
- 完整浮动播放页门控写法：`isEnforced() && !isVip()`（**必须同时判 enforced**，否则总开关关闭时会误锁所有人）

### 服务端（`server/entitlement.py`）
- `vip_gate_enabled()` → 读取 `BR_VIP_GATE_ENABLED`（默认关闭）
- `is_enforced(platform)` → `vip_gate_enabled() and platform not in EXEMPT_PLATFORMS`
- `has_vip(uid)` → 查 `user_entitlements`（30s 缓存）
- `/api/v2/me/entitlement` 返回 `{ vip, enforced, free_limits, ... }`，前端据此初始化

---

## 五、上线状态 / TODO

- [ ] 服务端总开关 **`BR_VIP_GATE_ENABLED` 仍关闭** → 门控全部未生效，线上不误锁
- [ ] 前端门控代码已写好但**尚未部署**（`station-player-page.js` 浮动页门控在本地提交，未 push）
- [ ] 升级引导「开通会员」按钮暂走内置弹窗，`onUpgrade` **未接真实 IAP**（缺真实订阅 Product ID）
- [ ] 待办：真实订阅 Product ID、App Store 链接（`BR_IOS_STORE_URL`）、App Store Connect 付费协议 / 共享密钥 / Server Notification

### 生效步骤
1. 去 App Store Connect 取到真实订阅 **Product ID**，填入 `www/iap-apple.js`
2. 拿到商店链接，填 `BR_IOS_STORE_URL`（环境变量 / `app-version.json.iosStoreUrl`）
3. 部署前端 `www`（`scripts/deploy_entitlement.py --www`）
4. 沙盒自测 IAP：收据经 `/api/v2/iap/apple/verify` 正常兑换
5. 打开 `BR_VIP_GATE_ENABLED=1`（务必在付费出口就绪后再开，否则属线上事故）
