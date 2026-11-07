# Extractable Components

本项目为静态 JS 字符串拼接，无可直接抽取的组件文件。可复用「组件」= 以下 builder 函数（建议设计稿用独立 HTML 复刻其结构供对比）：
- `_buildStationCard` (www/station-categories-2.js) → station-card
- `_buildRecommendCard` (www/station-categories.js) → recommend-card
- `_exploreTileBtn` (www/station-categories-1.js) → explore-tile
- `_showStationDetailTip` (www/station-media.js) → station-detail-tip
- spp 迷你栏 (www/station-player-page.js)

props 等效于 station JSON 字段：name / favicon / url / countrycode / language / delay_ms / codec / bitrate / stream_type。
