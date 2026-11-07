# Routes / 页面结构

| 页面 | DOM id | 说明 |
| --- | --- | --- |
| 首页 | #pageHome | 顶部三视图：推荐（猜你喜欢/本地热播/全球热播/睡前放松/附近电台 手风琴栏目）/ 收藏（分组台卡）/ 历史 |
| 探索 | #pageExplore | 磁贴墙（类型[含场景]/地区 手风琴组 + 地区→国家两级下钻）+ 关键词框 + 搜索/重置两键 + AI「大白话」选项（VIP）+ 结果网格 |
| 我的 | #pageMine | 账户/VIP/文字大小/主题/服务器状态/关于 折叠卡 |
| 录音 | #pageRecording | 录音列表 |
| 电台详情 | 无独立 page（气泡 + 播放器页） | 长按/右键台卡弹 .station-detail-tip 玻璃气泡 |

底部 nav：主页 / 探索 / 我的（nav-item，active 态主题色）。
路由：page-router.js `switchPage(name)` → 显示对应 .page-container 并触发各页 JS 渲染钩子。
