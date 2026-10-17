# 寰宇听风 iOS 开发行动列表

> 版本：v1.0 ｜ 日期：2026-10-10
> 适用工程：`F:\radio-pwa`（Capacitor 包装现有 H5，与安卓/网页一致）
> 目标：本地 Mac 启动 iOS 开发 → 真机验证 → 上架 App Store
> 说明：`ios/` 目录当前为空（未生成过 iOS 壳）；iOS 原生配置（后台音频 / ATS / Info.plist）在服务器 `/var/www/breezeradio/ios-native/`，需先取回 Mac。

---

## 一、前置（Mac 一次性安装）

- [ ] 安装 Xcode（App Store；首次 ≥10GB）
- [ ] `xcode-select --install`（命令行工具）
- [ ] `sudo xcodebuild -license accept`（接受 Xcode 许可）
- [ ] `brew install node`（Node 18+，Capacitor 依赖；建议 20+）
- [ ] `brew install cocoapods`（iOS 构建需要）
- [ ] Xcode → Settings → Accounts → 登录你的 Apple ID（后续签名用）
- [ ] 注册免费 Apple ID（appleid.apple.com，若尚未有）
- [ ] **立即申请 Apple Developer Program（$99/年，个人账号最快 1–3 天激活）** ← 硬等待，尽早启动

---

## 二、把工程与原生配置弄到 Mac

- [ ] 确认 `F:\radio-pwa` 已拷到 Mac（当前 `F:\radio-pwa` 未含 `node_modules`）
- [ ] 从服务器 `/var/www/breezeradio/ios-native/` 取回原生配置到工程：
  - `AppDelegate.swift`（后台音频 AVAudioSession）
  - `Info.plist` 补丁（ATS 例外 / 后台模式 / 锁屏）
  - `sync-web.sh`（前端同步脚本）
- [ ] 确认根目录 `capacitor.config.json` 在位（appId `com.globalbreeze.radio`、webDir `www`、CapacitorCookies 启用）

---

## 三、工程搭建（P1，本地跑通）

- [ ] `cd radio-pwa && npm install`（必做，node_modules 已排除）
- [ ] `npx cap add ios`（生成 `ios/` Xcode 工程）
- [ ] 用 `ios-native/AppDelegate.swift` 覆盖生成的 `ios/App/App/AppDelegate.swift`
- [ ] 合并 `ios-native` 的 `Info.plist` 补丁到 `ios/App/App/Info.plist`（ATS + 后台音频 + 锁屏）
- [ ] Xcode → Signing & Capabilities：勾 `Background Modes → Audio, AirPlay, and Picture in Picture`；选开发者 Team（Automatic）
- [ ] `bash sync-web.sh`（同步最新前端到 `www/`，防 R7 打旧包）
- [ ] `npx cap sync ios`（把 web 资源打进 iOS 壳）
- [ ] `npx cap open ios` → 选 iOS 模拟器 → Run（验证页面加载、电台可播）

---

## 四、真机验证（P2，重点）

- [ ] 用免费 Apple ID 先签名跑真机（1 台设备，证书 7 天续期，不等 $99）
- [ ] 锁屏后电台是否继续播放（AVAudioSession `.playback`）
- [ ] 锁屏 Now Playing 信息（前端 `navigator.mediaSession`）
- [ ] HTTP 电台流能否播放（ATS 例外 `NSAllowsArbitraryLoadsForMedia` + `InWebContent`）
- [ ] 修复闪退 / 布局 / 后台音频问题

> 模拟器只测 UI；后台音频、锁屏控制、真机网络**只有真机能测**，上架前必跑真机。

---

## 五、商店准备（P3）

- [ ] App 名称、副标题、关键词、描述（见 `docs/AppStore上架文案.md`，已定稿付费下载 + 高音质）
- [ ] 截图（iPhone 6.5"/6.7"，突出「高音质电台」筛选页）
- [ ] 隐私营养标签（Privacy Nutrition Label）
- [ ] 隐私政策 URL：`https://breezeradio.com.cn/privacy/`（已上线，HTTPS 直连 200）
- [ ] 年龄分级（电台聚合通常 4+）、版权 / 第三方内容声明
- [ ] 若有 UGC（`/api/v1/stations/register` 用户注册电台）：准备内容审核机制说明 + 举报入口（苹果 1.2 / 3.2）
- [ ] 定价：App Store Connect 设为 **Paid，Tier 1（约 ¥6 / $0.99）**（付费下载，无 IAP）

---

## 六、提交上架（P4）

- [ ] Xcode → Product → Archive（选真机/Any iOS Device）
- [ ] Distribute App → App Store Connect → 上传
- [ ] App Store Connect 网页端填元数据 + 价格档位 + 提交审核
- [ ] **填写税务信息（W-8BEN）+ 银行信息（SWIFT）** ← 不填则苹果不打款
- [ ] 跟进审核（通常 24–48h）；若被拒（"网页套壳" 4.2 / UGC 1.2）按邮件整改重提

---

## 七、宣传红线（务必遵守）

- [ ] 只用「高音质 / 高码率电台（≥320kbps，约 2,900+ 个）」——真实库存
- [ ] **严禁写「无损」**：全库真无损（FLAC/ALAC/WAV）仅 2 个，写了属虚假宣传、易被拒
- [ ] 不贴「AI 赋能」空口号；有 AI 能力时描述具体好处（如自然语言搜台），别卖词

---

## 八、风险速查

| 风险 | 对策 |
|------|------|
| R1 无 Mac / 采购延迟 | 二手 M1 Mac mini（¥2500–3500）或云 Mac 兜底（AWS 东京 / MacinCloud） |
| R3 HTTP 电台被 ATS 拦截 | 已加 ATS 例外；真机专项验证 |
| R4 后台/锁屏音频失效 | AppDelegate 设 `.playback`；P2 必测 |
| R5 拒审（4.2/1.2 套壳） | 强调原生增值（后台播放/锁屏/推送）；UGC 备审核说明 |
| R6 版本不兼容 | 锁定 Capacitor + Xcode 16 + 与安卓同版本 |
| R7 打旧前端包 | 每次构建前 `bash sync-web.sh` |

---

## 九、CI（已停用）

- **本仓库不使用 GitHub Actions**：`build-ios.yml` 在 v5.13.3 加入、v5.13.4（2026-08-11）删除；`android-build.yml` 于 2026-10-17 删除。仓库默认分支是 `main`、实际开发在 `master`，重新加 workflow 只会得到 `No jobs were run` 的失败通知。
- 构建与发版全部在本地 Mac 完成，见 `docs/iOS-BUILD-GUIDE.md`。
