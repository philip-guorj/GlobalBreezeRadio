# Components（核心可复用组件 = JS builder 函数）

纯 JS 字符串拼接构建 DOM（无组件库）。设计稿需 1:1 对齐的结构：

## 1. 台卡 station-card（首页/分类/收藏，www/station-categories-2.js `_buildStationCard`）
```html
<div class="station-card [favorited] [playing]" data-url="…" data-station="{JSON完整电台}" data-station-id="…" data-favicon="…" data-delay-ms="…" data-countrycode="…">
  <img class="station-card-icon" src="{favicon 管线}" alt="">
  <div class="station-card-name">{台名}</div>
  <div class="station-card-meta">{仅收藏页：国旗 + 四段条 + 延迟点 + 收藏星}</div>
</div>
```
播放态：台名变主题色（.playing .station-card-name {color: var(--primary)}）；三柱均衡器已于 1353 下线。

## 2. 推荐卡 recommend-card（推荐页网格，station-categories.js `_buildRecommendCard`）
```html
<button class="recommend-card [favorited] [playing]" data-url="…" data-station="{JSON}" …>
  <img class="recommend-card-icon">
  <span class="recommend-card-label"><span class="recommend-card-name">{台名}</span><span class="recommend-card-meta"></span></span>
  <span class="card-ring"></span>
</button>
```
四列网格（--recommend-cols），卡片仅 台标+台名（1352 减法后）。

## 3. 探索磁贴 explore-tile（station-categories-1.js `_exploreTileBtn`）
```html
<button class="explore-tile" style="--tile-grad: linear-gradient(135deg, c0, c1)">
  <span class="explore-tile-icon">{emoji}</span>
  <span class="explore-tile-name">{标签}</span>
  <span class="explore-tile-badge">{N 台}</span>
</button>
```
组 = .explore-tiles-group（手风琴，默认收起；组头 .explore-tiles-group-title + ▾）。

## 4. 详情气泡 station-detail-tip（station-media.js `_showStationDetailTip`）
玻璃拟态：.station-detail-name + 行（国家/语言/质量/延迟），4s 自隐，z-index 高层，blur 背景。

## 5. 迷你播放栏 spp（station-player-page.js）
台标 + 台名/节目名 + ▶/⏸ + ★ + 定时 + 展开；播放中台标旋转/均衡器。
