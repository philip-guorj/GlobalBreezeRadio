# Pages 依赖树（静态 PWA：无组件导入，按脚本职责组织）

## 首页 #pageHome
- index.html（DOM 骨架 + 底部 nav + 迷你栏）
- station-categories.js（推荐页栏目 builder：猜你喜欢/热播/场景歌单/附近电台；_setListSection 列表型栏目）
- station-categories-2.js（主台卡 builder + 探索结果网格 + 搜索执行）
- station-categories-1.js（探索页磁贴墙 + 下钻 + 重置）
- station-categories-3.js（主题/暗色/长按收藏手势/收藏页长按/我的页折叠）
- station-favorites.js（收藏数据 + _toggleStationFavorite + 分组渲染 _renderFavoritesPage）
- station-media.js（图标管线 _faviconImgTag / monogram 兜底 + 详情气泡）
- station-player-page.js（迷你栏 spp）
- i18n-manager.js（全量中英键）

## 探索页 #pageExplore
- 磁贴组（类型[含场景 23 枚]/地区 6 枚，手风琴默认收起）
- 关键词输入 + 搜索/重置 + AI 选项行（VIP 可见）
- 结果 = category-card 网格 + 加载更多（VIP 锁）

## 我的页 #pageMine
- 折叠卡 mine-card[data-mine-collapse]：账户/VIP/文字大小/主题/服务器状态/关于

## 纯收听模式（P3 规划中，未实现）
- 全屏单台收音机：大图 + 台名 + 大播放钮 + 音量（≤5 元素）
