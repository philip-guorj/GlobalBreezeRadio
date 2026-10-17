# iOS Build Guide

> **本仓库不使用 GitHub Actions。** `build-ios.yml` 在 v5.13.3 加入、v5.13.4（2026-08-11，「fix: remove workflow file to fix push」）删除；`android-build.yml` 也已于 2026-10-17 删除。别再新增 workflow —— 仓库默认分支是 `main`、实际开发在 `master`，加回来只会让每次推 master 收到 `No jobs were run` 的失败通知。
> 构建与发版全部在本地 Mac 上完成。

## 一、真机调试

```bash
npx cap sync ios      # 把 www/ 同步进 ios/App/app/public（Xcode 构建前 ios/sync-www.sh 也会自动做）
npx cap open ios      # Xcode → 选真机 → Run
```

模拟器只适合验 UI；后台音频、锁屏控制、真实网络**只有真机能测**。

## 二、出可上架的 IPA

```bash
cd ios/App
./build_ipa.sh             # 归档 + 导出 → build/ipa/App.ipa（store 签名）
./build_ipa.sh --upload    # 同上，并用 App Store Connect API Key 自动上传（无需 2FA）
```

- 签名：target 已设为 Manual 签名 + 手动管理的描述文件（BreezeRadio Store Manual），归档即 store 签名；导出方式由 `ios/App/exportOptions.plist` 决定。
- 上传凭据：优先读仓库根 `.env` 的 `BR_APPLE_KEY_ID` / `BR_APPLE_ISSUER_ID` / `BR_APPLE_PRIVATE_KEY_PATH`，`.p8` 必须已放在该路径。
- `--upload` 只把 build 推到 App Store Connect，**不会**自动提交审核；仍需在 ASC 后台选 build、补元数据、提交。
- `CFBundleVersion` 用过就不能重传同名 build → 发版前先升版：`npm run bump`（版本号会同时写进 `project.pbxproj` 的 `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`）。

## 三、测试与上架

```
本地构建 → 装真机 → TestFlight 测试 → 提交 App Store
```

1. 装测试包：Xcode Run 到真机，或把 `build/ipa/*.ipa` 用 TestFlight / Diawi 分发
2. 上架：App Store Connect 建应用 → 上传 build（`build_ipa.sh --upload`，或 Xcode Organizer / Transporter）→ 填应用信息（截图、描述、隐私政策）→ 提交审核

## 四、App Store Connect API Key

1. 登录 [Apple Developer](https://developer.apple.com/account) → **Keys** → **Create a Key**
2. 勾选 **App Store Connect API**，下载 `.p8`（只能下载一次），记录 **Key ID** 与 **Issuer ID**
3. 写进本地 `.env`（不入库）：

```bash
BR_APPLE_KEY_ID=XXXXXXXXXX
BR_APPLE_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
BR_APPLE_PRIVATE_KEY_PATH=/path/to/AuthKey_XXXXXXXXXX.p8
```

4. 需要 Apple Developer 账号（$99/年）才能测试 TestFlight 与上架。
