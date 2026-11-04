# 送审包 v6.18.8（构建号 1285）

整理时间：2026-11-05
Bundle ID：`BreezeRadio` ｜ SKU：`BREEZERADIO` ｜ Team：5DX9379DLV
版本：营销版 6.18.8 / 构建号 1285
位置：`docs/截图1104/最终提交包/`（原始截图同目录 `docs/截图1104/`）

## 目录说明

```
docs/截图1104/最终提交包/
├── screenshots/            成品提交图（10 张以内，1125×2436）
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

## 二、审查答复文案

| 文件 | 内容 |
|---|---|
| `release-review-notes.md` | 主答复（Notes for Review，直接粘贴到 ASC） |
| `resubmission-6.18.8.md` | 重新提交说明（含整改清单、版本表、Demo 账号、附件清单） |
| `evidence-6.18.8.txt` | 代码级 grep 证据（下载链 0 命中、第三方内容授权、原生化） |
| `rights-attestation-CN.md` / `rights-attestation-EN.md` | 正式权利声明（中英） |
| `lawyer-opinion-draft.md` | 律师法律意见书（待签字） |

## 三、状态（2026-11-05 更新）

✅ **已完成**
1. **Demo 账号**：`demo2@apple.pass` / 昵称 `appletest2` 已在生产库创建（user_id=561），含过期 apple_iap 订阅（expires_at=2026-11-01，is_active=false）；登录接口实测返回 `vip:false, logged_in:true`。
2. **Web 生产已发放**：`hot_update_only.py` 完成（v6.18.8/1285），线上 `user-agreement.html` 已是新条款（「本应用不提供第三方音频的下载或保存功能」），热更包公网 200 可下载。
3. **iOS 构建 1285 + ASC 上传**：`ios/App/build_ipa.sh --upload` 执行中。

⏳ **提交前仍需处理**
4. **律师法律意见书**：`lawyer-opinion-draft.md` 需执业律师审阅签字 + 律所公章后作为附件。
5. **用户协议截图**（§2 新条款版）+ **锁屏 Now Playing 截图**：build 上传后在 ASC 后台补附件；现包内暂用 1030 版（§3 权利保护未变，§2 截图待换新）。
6. **ASC 后台操作**：rejection 恢复（Resume）→ App Review Information 粘贴 `release-review-notes.md` + Demo 账号（demo2@apple.pass / appletest2，无密码）→ 上传附件 → 版本改 6.18.8 → 提交审核。

⚠️ **Extended Review 警告**：Apple 已警告重复提交将导致延长审核 / 账号移除。本次 5.2.3 下载链 0 命中 + 权利声明 + 律师意见书一次打足，不得再犯。

## 四、Demo 账号

- 邮箱：`demo2@apple.pass`
- 昵称：`appletest2`
- 登录方式：邮箱 + 昵称，无密码
- VIP 状态：已过期（expires_at = 2026-11-01），用于验证自动续订订阅购买流程