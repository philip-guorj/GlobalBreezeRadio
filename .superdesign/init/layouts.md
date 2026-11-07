# Layouts（app shell，www/index.html）

单页 PWA：page-container 切换（page-router.js switchPage）。外壳 = 顶部品牌头 + 顶部 tab（推荐/收藏/历史，home 内三视图）+ 底部 nav（主页/探索/我的）+ 常驻迷你播放栏（#stationPlayerPage/.spp）。

## 顶部 + 底部导航（index.html 原文节选）
```html
(header 未匹配)

<nav class="bottom-nav" id="bottomNav">
    <button class="nav-item active" id="navHome" onclick="switchPage('home')">
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
        <span class="nav-label">主页</span>
    </button>
    <button class="nav-item" id="navSearch" onclick="switchPage('explore')">
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <span class="nav-label" data-i18n="navSearch">探索</span>
    </button>
    <button class="nav-item" id="navMine" onclick="switchPage('mine')">
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 
```

## 迷你播放栏（结构）
- #stationPlayerPage.spp：台标图 + 台名/节目名 + 播放暂停 + 收藏星 + 定时 + 展开
- 播放态 .spp.open.playing 显示均衡器 .spp-equalizer
