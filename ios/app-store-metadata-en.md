# 寰宇听风 · App Store Connect 英文本地化文案

> 用途：在 App Store Connect → App Store → 本地化 → 新增 **English (US)** 后，逐项粘贴。
> 目标：让英语区用户在搜索/商店页看到英文，提升 discoverability 与转化。
> 中文（主要语言）元数据保持不变，本文件只补英文版。

---

## 1. App 名称（Name，≤30 字符）
```
GlobalBreezeRadio
```
说明：17 字符，留有余量。这就是英文商店名，与应用内英文品牌、英文区桌面显示名（`CFBundleDisplayName`）保持一致。
可选变体（想加搜索词时用，仍 ≤30 字符）：
- `GlobalBreezeRadio: World Radio`（28 字符，兼顾 "world radio" 搜索词）
- `GlobalBreezeRadio 寰宇听风`（20 字符，中英双品牌露出）

## 2. 副标题（Subtitle，≤30 字符）
```
Listen to global radio live
```

## 3. 关键词（Keywords，≤100 字符，逗号分隔无空格）
```
radio,world radio,internet radio,music,live,streaming,podcast,fm,global stations,free radio
```
说明：这些词决定英语区搜索排名；中文关键词另在「主要语言(中文)」里维护，互不覆盖。

## 4. 推广文案（Promotional Text，≤170 字符，可选）
```
Discover and play thousands of live radio stations from around the world — with background playback and a smart proxy that just works.
```

## 5. 描述（Description）
```
GlobalBreezeRadio (寰宇听风) lets you listen to live radio stations from all over the world, right from your iPhone or iPad.

KEY FEATURES
• Global stations — stream thousands of internet radio stations across countries and genres.
• Background playback — keep listening with lock-screen and Control Center controls.
• Smart proxy — a built-in edge proxy reliably plays streams that are region-restricted or hard to reach, so fewer dead links.
• Favorites & history — save stations you love and pick up right where you left off.
• Auto language filtering — stations are sorted to Surface ones in your own language first.
• Submit stations — can't find your station? Submit it and we'll add it.
• Modern UI — clean dark theme, fast, and battery-friendly.

Whether you want news from home, music from another continent, or just something new in the background while you work — GlobalBreezeRadio brings the world's airwaves to your pocket.

Note: This app streams third-party radio content; availability of individual stations depends on the broadcaster.
```

## 6. 截图（Screenshots）
- 至少上传一套 **英文 UI 截图**（应用内 i18n 会自动随系统语言切英文，直接截英文界面即可）。
- 截：首页电台列表、播放页(锁屏/控制)、收藏页、设置/主题页。

## 7. 搜索可见性自检清单
- [ ] English (US) 本地化已添加，上述名称/副标题/关键词/描述已填
- [ ] 名称或副标题含 "GlobalBreezeRadio" / "radio"（英文可搜）
- [ ] 截图含英文界面
- [ ] 中文「主要语言」元数据未改动（中文用户无感）
- [ ] 应用内：英语区手机打开 UI 已自动为英文（i18n-manager.js 已支持，无需改代码）

---
### 附：桌面显示名本地化（Xcode，非 App Store Connect）
App Store 名称 ≠ 手机桌面上图标下方的名字。桌面名由 `CFBundleDisplayName` 决定，需 Xcode 本地化：

1. Xcode 打开 `ios/App/App.xcworkspace`
2. 选中 **App** target → **Info** → **Localizations** → 点 **+** → 添加 **English** 和 **Chinese, Simplified**
3. 确认 **InfoPlist.strings** 被勾选（Xcode 会自动在 `en.lproj` / `zh-Hans.lproj` 生成）
4. 编辑内容：
   - `en.lproj/InfoPlist.strings` → `"CFBundleDisplayName" = "GlobalBreezeRadio";`
   - `zh-Hans.lproj/InfoPlist.strings` → `"CFBundleDisplayName" = "寰宇听风";`
5. （务必两个都设；只加 en 会导致中文用户桌面也变英文）

> ⚠️ `cap sync` 一般不会删除手动添加的 `.lproj`，但曾遇到同步后需重新确认。每次 `cap sync` 后建议 Archive 前在 Xcode 里看一眼 Localizations 是否还在。
