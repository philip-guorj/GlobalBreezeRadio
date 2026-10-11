# breezeradio iOS (Capacitor) 配置与构建指南

## 前置条件（必须在 Mac 上操作）
- macOS 15+ / Xcode 16+
- Node 20+ ，全局安装 Capacitor CLI: `npm install -g @capacitor/cli`
- Apple 开发者账号 $99/年

## 步骤
1. 把本目录（含 capacitor.config.ts、www/ 前端、package.json）同步到 Mac
2. 安装依赖：
   npm install
3. 添加 iOS 平台：
   npx cap add ios
4. 注入原生配置：
   - 用 AppDelegate.swift 覆盖 ios/App/App/AppDelegate.swift
   - 把 Info.plist-additions.xml 的内容合并进 ios/App/App/Info.plist
5. 开启 Xcode 能力（见下方清单）
6. 同步 web 资源：
   npx cap sync ios
7. 打开 Xcode：
   npx cap open ios
8. 选 Team 签名 → 真机运行 / Archive 上架

## Xcode 能力勾选清单（Signing & Capabilities）
- [x] Background Modes → 勾选：
        [x] Audio, AirPlay, and Picture in Picture
- [x] Push Notifications（若用推送，需再配 cert）
- [ ] CarPlay（WebView 不支持，需额外原生开发，本期不做）

## 后台播放要点
- AppDelegate 已在启动时把 AVAudioSession 设为 .playback，
  这样锁屏/切后台电台流不会停。
- 前端点击播放必须是用户手势触发（iOS 要求），
  现有网页点击播放已满足。
- 锁屏/控制中心信息用 Web 的 navigator.mediaSession 展示
  （iOS 15+ WKWebView 支持）。

## 已知限制
- CarPlay 需原生 Swift 开发，本期未包含。
- HTTP 电台流已通过 ATS 例外放行。
