# 送审包 v6.12.47（构建号 1179）

整理时间：2026-10-31
Bundle ID：`BreezeRadio` ｜ SKU：`BREEZERADIO` ｜ Team：5DX9379DLV
版本：营销版 6.12.47 / 构建号 1179

位置：`docs/截图1030/最终提交包/`（原始截图同目录 `docs/截图1030/`）

## 目录说明

```
docs/截图1030/最终提交包/
├── screenshots/            成品提交图（8 张，1125×2436，App Store 单尺寸上限 10）
├── 审查答复文案/            提交给 App Review 的说明与证据清单
└── README.md
```

## 一、成品图与建议上传顺序

| 顺序 | 文件 | 用途 |
|---|---|---|
| 1 | `01-主页推荐.png` | 主页推荐流 |
| 2 | `02-推荐热播.png` | 推荐/热播 |
| 3 | `03-分类入口.png` | 分类入口 |
| 4 | `08-搜索页.png` | AI 语义搜索 + 语音搜索入口 |
| 5 | `04-收听历史.png` | 收听历史 |
| 6 | `05-个人中心.png` | 个人中心 |
| 7 | `07-VIP购买页.png` | VIP 购买页（隐私提示卡） |

`06-锁屏NowPlaying.png` 建议**不放进商店展示图**，改作 App Review 附件（Guideline 4.2 原生化直接证据：`MPNowPlayingInfoCenter` + `MPRemoteCommandCenter` + `UIBackgroundModes=audio` + `AVPlayer`）。

## 二、原始截图（存于上级目录 `docs/截图1030/`）

| 文件 | 处理 |
|---|---|
| `搜索页-最终.png` | ✅ 已采用 → `screenshots/08-搜索页.png` |
| `锁屏NowPlaying.png` | ✅ 已采用 → 作审核附件（`screenshots/06-锁屏NowPlaying.png`） |
| `VIP 开通成功弹窗` 截图 | ⛔ 不采用：有效期显示 2026年10月31日，与 Demo 账号 11-29 不符（原图如需备查请从 Hermes 缓存取回） |
| 带「与服务器的连接：缓慢」的搜索页若干张 | ❌ 弃用：与 4.2 流畅可用的主张相冲突 |

> 原始截图一律保留、仅做采用/不采用标记；只有 `screenshots/` 里的 8 张会实际上传。

## 三、待确认风险

1. **VIP 有效期**：早前有一张「VIP 开通成功弹窗」显示「有效期至 2026年10月31日」，与 Demo 账号应至 **2026-11-29** 不符——此图已弃用不收录。若要再提交 VIP 成功页，须先把 Demo 账号有效期拉长后重截。
2. **连接状态**：所有带「与服务器的连接：缓慢」的截图一律不进包——与 4.2 流畅可用的主张相冲突。
3. **私有账号**：`test@qq.com` / `test` 等私有账号截图不得随包提交。

## 四、审查答复文案

| 文件 | 内容 |
|---|---|
| `updated-review-notes-v6.12.22.md` | 主答复（含 12 条证据清单、Demo 账号、逐条 Guideline 论述） |
| `release-review-notes.md` | 发版说明 |
| `evidence-v6.12.21.txt` | 证据摘录 |

Demo 账号：`appletest` / 密码 `test@apple.pass`（先登录再进快捷入口即得 VIP）
邀请码：`D30KH3L8DU4`
