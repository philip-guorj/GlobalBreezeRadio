# 版本记录（CHANGELOG）

本文件是项目的**唯一版本台账**，记录每一次版本变更。

- **唯一真源**：`android/version.properties`（`versionCode` + `versionName`）；
  `android/app/build.gradle` 直接读它决定 APK 版本。
- **派生副本**（由脚本同步，**禁止手改**）：`www/index.html`、`capacitor.config.json`、`package.json`
- **升版入口**：`python scripts/bump_version.py`（自增并记台账）
- **仅同步入口**：`python scripts/sync_version.py`（不改真源，构建 APK 前对齐副本）
- **一致性校验**：`python scripts/version_sync.py --check`
- **版本规则**：新功能/模块 → minor；bug fix/优化 → patch；`versionCode` 每次 +1
- **归档**：热更包 `releases/web-{versionCode}.zip`；APK/AAB 同样归档在 `releases/`
- **build 号备注（2026-11-03）**：iOS 签名链路测试 build 已占用 ASC 构建号 **1245**（6.17.5/1245，ASC VALID，新证书 537D31 签名）；下次发版 `versionCode` 从 **1246** 起。

> 任何代码改动（JS / Python / server / www）都必须先升版，否则会导致热更死锁：
> 老设备已标记旧 `versionCode`，只有检测到更新的版本号才会放行下载。

## 版本历史（最新在上）

| versionCode | versionName | 日期 | 类型 | 说明 |
| --- | --- | --- | --- | --- |
| 1308 | 6.19.22 | 2026-11-06 | patch | favicon 兜底率：候选扩充+单字 monogram 终级兜底+localStorage 记忆（不再逐台反复 404） |
| 1307 | 6.19.21 | 2026-11-06 | patch | 轮询治理：/stats 5→1、heartbeat 4→1、迷你条副标题 ICY/EPG 双写收口 |
| 1306 | 6.19.20 | 2026-11-06 | patch | a11y 补漏：探索/分类播放中卡片台名亮色模式加深（Lighthouse 复测发现第 4 处 4.49 不达标） |
| 1305 | 6.19.19 | 2026-11-06 | patch | a11y：<main> landmark + 对比度修复 + 结果行键盘可达（Lighthouse 92→目标 95+） |
| 1304 | 6.19.18 | 2026-11-06 | patch | robots.txt 标准行（Lighthouse SEO 判无效修复） |
| 1303 | 6.19.17 | 2026-11-06 | patch | 构建产物 minify（esbuild，JS+CSS，传输体积降 30%+）；CF 缓存策略方案文档 |
| 1302 | 6.19.16 | 2026-11-06 | patch | 重名归一补漏：/api/v1/stations 通用列表端点接入 display_name（preference_match + 默认排序两路径） |
| 1301 | 6.19.15 | 2026-11-06 | patch | 重名归一：跨国重名加国家后缀、同国同名列表合并（读路径，不碰数据） |
| 1300 | 6.19.14 | 2026-11-06 | patch | 推荐池按用户所在国+低延迟加权 |
| 1299 | 6.19.13 | 2026-11-05 | patch | P1-③ 播放器栏台名只收 DB 台名：剔除流 title/stationName 回退路径（防 Icecast title 覆盖台名） |
| 1298 | 6.19.12 | 2026-11-05 | patch | 搜索页空关键词拦截（无筛选时不发全量请求，聚焦输入框+内联温和提示）；结果头部改「显示 X / 共 N」（/explore 已回传 total），删 exploreTruncatedHint 死键 |
| 1297 | 6.19.11 | 2026-11-05 | patch | 历史页移出滑动切换列表（最后一个分类后不再滑入历史；历史页也不再左滑回主页，仅底部 tab 进出） |
| 1296 | 6.19.10 | 2026-11-05 | patch | 安卓全链失败后低频自愈（60s→600s 回退重放容灾链）；音频焦点丢失自动暂停同步通知/JS |
| 1295 | 6.19.9 | 2026-11-05 | patch | 搜索页语言磁贴/筛选 chip/语言下拉接入分类页语种特色图标（字符+渐变，30 语种）；ISO-2 码归一化（服务端 /languages 返回 en/es/zh 与分类页英文键不匹配致全退回 🗣 的修复）；希腊/荷兰/波兰/罗马尼亚/塞尔维亚显示名补齐（原 El/Nl/Pl/Ro/Sr） |
| 1294 | 6.19.8 | 2026-11-05 | patch | 同 1293 功能再部署：强制刷新 6.19.7 缓存（URL 版本号不变时浏览器不重取） |
| 1293 | 6.19.7 | 2026-11-05 | patch | 搜索页语言磁贴/筛选 chip：接入分类页语种特色图标（字符+渐变，category-tiles.js 导出 _CAT_LANG_TILES 复用） |
| 1292 | 6.19.6 | 2026-11-05 | patch | 迷你播放栏图标卡旧修复（bgkey 残留+监听器累积）；安卓音频焦点丢失自动暂停时同步通知/JS 暂停态（后台突然没声排查） |
| 1291 | 6.19.5 | 2026-11-05 | patch | 我的页「新台登记/版本更新」卡英文翻译补漏（applyTranslations 补 8 个静态元素 + 2 个新 key） |
| 1290 | 6.19.4 | 2026-11-05 | patch | 播放抗部署空窗：ExoPlayer/iOS 重试 5s/15s/30s + CF Worker 独立出口入容灾链（原生，需新包）；品牌暗色主题新色板（web 热更） |
| 1289 | 6.19.3 | 2026-11-05 | patch | 电台卡片底行：国家靠左端、延迟圆点靠右端 |
| 1288 | 6.19.2 | 2026-11-05 | patch | 电台卡片去语速标识（详情抽屉语速档位改数据推导，展示不变） |
| 1287 | 6.19.1 | 2026-11-05 | patch | 「我的」页界面语言切换去掉 toast 提示（直接生效不弹窗） |
| 1286 | 6.19.0 | 2026-11-05 | minor | 搜索页放宽至 200 台 + 截断提示（搜索到 N 个电台，本次显示 M 个） |
| 1285 | 6.18.8 | 2026-11-05 | patch | App Store 审核 5.2.3 合规：彻底移除第三方音频下载/缓存/离线功能（cache-system.js / recording-manager.js / export-data.js）；用户协议同步更新；登录页 VIP 特性列表移除离线下载条目；修复误删导致的播放失效（getPlaybackUrl 移回 stream-router.js）+ 起播失败自动重试（Exo 25s/40s 各一次、Web 解析失败 1.5s 一次，失败才弹提示） |
| 1284 | 6.18.7 | 2026-11-04 | patch | 1284 精致规格：首页/搜索页电台卡对齐分类面板观感（台标 84%×40px contain 留白、卡片 12px 圆角） |
| 1283 | 6.18.6 | 2026-11-04 | patch | APK 重建留档（构建脚本自动 bump）：web 含 1282 暗色 --card-surface 根因修复 + 004 Java 去锁 |
| 1282 | 6.18.5 | 2026-11-04 | patch | 暗色 card-surface 根因修复（探索页电台卡等白底根治） |
| 1281 | 6.18.4 | 2026-11-04 | patch | APK 重建：004 GainAudioProcessor 渲染线程去锁+日志降频首版上线（web 与 1280 同内容，纯原生包升级） |
| 1280 | 6.18.3 | 2026-11-04 | patch | 分类页层级字号+一级图标+暗色修复；探索页省州第三级下钻+逐级回退+去下拉；004 播放停顿 4 项修复收编 |
| 1279 | 6.18.2 | 2026-11-04 | patch | 搜索页布局：顶部操作提示 + 关键词输入框移至按钮行之上 |
| 1278 | 6.18.1 | 2026-11-04 | patch | 各页多行电台卡统一 4 列 + 间距 20px + 卡片缩小（参照用户截图） |
| 1277 | 6.18.0 | 2026-11-04 | minor | 003 探索页磁贴墙（大洲/类型/语言磁贴 + 大洲→国家下钻 + 组合筛选条）；服务端 4 统计端点；1277 字号批次（分类页台名 8px、搜索页除标题缩一档、5 列卡间距 22px + 台标 84%）；SW 指纹统一 |
| 1276 | 6.17.36 | 2026-11-04 | patch | 分类页卡片字号缩一档（台名10px/meta 8px，台标为主视觉）；spp 浮动播放页台标 96px 圆角方框（借鉴推荐卡语言）；SW 注册指纹随版本统一 |
| 1275 | 6.17.35 | 2026-11-04 | patch | ai_service chat() 成功 INFO 日志补 scene 字段（provider/model/scene），便于按模型统计调用量（spec 002，纯可观测性增强，www 零改动） |
| 1250 | 6.17.10 | 2026-11-03 | patch | 后台DB浏览页拆列头标签简化：时间·日期/时间·时间 → 日期/时间 |
| 1249 | 6.17.9 | 2026-11-03 | patch | 后台DB浏览页时间列拆分为日期/时间两列（admin_server.py + db_table.html，br-admin 单实例发放） |
| 1247 | 6.17.7 | 2026-11-03 | patch | 付款凭证增加「提交时登录账号快照」：登录提交按 uid 查 users 存 owner_name/owner_email 进 vip_payment_proofs（服务端查库不信任客户端自报）；后台凭证列表匿名行显示设备ID+「匿名（未登录）」，搜索支持 owner/设备/联系邮箱；前端 VIP 弹窗未登录时提示「仅本设备有效·先登录」并可一键跳登录，已登录显示「将开通到账号 <email>」并自动回填账号邮箱（zh/en 双语） |
| 1246 | 6.17.6 | 2026-11-03 | patch | 边缘缓存：只读参考 API（states/countries/stations top·builtin·new、匿名 stations）响应带 Cache-Control: public, max-age=60，供 Cloudflare 边缘缓存（server/api_server.py 中间件）；跳过已占用 ASC 构建号 1245 |
| 1244 | 6.17.5 | 2026-11-02 | patch | 国家下拉归并重复国家码（US/us等）：台数累加、显示名取主行 |
| 1243 | 6.17.4 | 2026-11-02 | patch | 移除语音搜索功能（录音按钮+ASR上传链路+相关文案/样式） |
| 1242 | 6.17.3 | 2026-11-02 | patch | 后台编辑电台报 invalid input syntax for type json：JSONB 列表单回填与写入规范化 |
| 1241 | 6.17.2 | 2026-11-02 | patch | 中文电台省市名归一：修正 LOVE Radio(328965) 的 state 与 geo_regions 别名表 |
| 1240 | 6.17.1 | 2026-11-02 | patch | 地区下拉：Top200国家/省州译名全覆盖，按电台数量排序，去掉??/其它兜底项 |
| 1239 | 6.17.0 | 2026-11-02 | minor | 搜索页地区按界面语言显示；中文搜索词本地译英文补充搜索（不出网、补充排名、可开关） |
| 1238 | 6.16.1 | 2026-11-02 | patch | 构建号/热更推进：热更包 web-1238.zip（本号无独立功能性代码改动，承接 1233–1237 前端/后台全量：我的页一行化、新台登记入口修复与人工审核链路、登记页版本一行化）；生产 minApkCode 保持 1232（1232 后无原生改动，不逼装新 APK），sw CACHE_VERSION 401→402 |
| 1237 | 6.16.0 | 2026-11-01 | minor | 新台登记审核后台设置：审核页「登记开关」（admin_settings 单库共享，API 30s 缓存，关闭后登记 503）+ 通过入库携带时区/播出时间字段 + 审核详情展示；管理后台收敛为单一 br-admin(:8300)：br-admin-dev 停用、dev 域 /admin/ 改指 8300，发放走 scripts/deploy_admin.py（自动备份/MD5 校验/健康自检回滚） |
| 1236 | 6.15.3 | 2026-11-01 | patch | 网页访客「版本更新」一行化：APK 下载入口并入标题行右侧动作（原独立下载行收起），与 App 内口径一致 |
| 1235 | 6.15.2 | 2026-11-01 | patch | fix(register): StationSubmission 补 timezone/broadcast_start/broadcast_end 缺失字段（登记接口 500 根因） |
| 1234 | 6.15.1 | 2026-11-01 | patch | 「我的」页一行化：新台登记/版本更新卡片默认单行；版本更新正文仅在有真实更新内容时撑开（sc3 MutationObserver 按子元素 display 态切 .mine-body-on；settings.js 热更进度/完成文案联动显隐） |
| 1233 | 6.15.0 | 2026-11-01 | minor | 修复『新台登记』点击无响应：IIFE 加载期立即调用 getUpdateHost(settings.js 后加载)抛错阻断 handler 注册，改为点击期懒解析；登记页 API 域名按构建/PWA 动态解析 |
| 1232 | 6.14.23 | 2026-11-01 | patch | 安卓生产 APK 完整发版（minApkCode=1232）：含 1226-1230 锁屏/通知栏电台图标切换全量修复（原生清图通道）+ 页面空 favicon 同源兜底；sw CACHE_VERSION 401 |
| 1230 | 6.14.21 | 2026-11-01 | patch | 页面空 favicon 台同源兜底候选（_faviconImgTag+station）；含 1226-1229 锁屏/通知栏图标切换全量修复 |
| 1229 | 6.14.20 | 2026-11-01 | patch | 锁屏/通知栏图标残留兜底加固：JS 图标候选级 8s 超时（代理挂起不再无限卡住清图信号；修复末位候选解码失败不清图）；原生 URL 通道取图全败有界(~20s)自动清旧台过渡图回落 App 图标 |
| 1228 | 6.14.19 | 2026-11-01 | patch | 锁屏/通知栏图标切换确定性修复：切台前 JS 预写本台图标归属（''=无图标线索），原生在 play() 内同步清旧台过渡图回落 App 图标（消除 6.14.17 事后清图通道的意图竞态与 stale 归属窗口） |
| 1227 | 6.14.18 | 2026-11-01 | patch | fix(card): 收藏星星继承圆点延迟色 |
| 1226 | 6.14.17 | 2026-11-01 | patch | 锁屏/通知栏电台图标切换修复：JS 候选全败通知原生清旧台过渡图回落 App 图标（双守卫）；URL 通道过期判定改 URL 匹配（代际快照在预加载先于播放的意图序下会误杀当前台任务） |
| 1225 | 6.14.16 | 2026-11-01 | patch | fix: 推荐页栏目标题细线对准主标题行 |
| 1224 | 6.14.15 | 2026-11-01 | patch | 主页 banner 与分类标签行之间加主题自适应发丝分割线(--on-primary-soft) |
| 1223 | 6.14.14 | 2026-11-01 | patch | 浅色模式顶栏背景跟随主题色(--primary)+自动对比文字色(--on-primary，按亮度深/浅)；暗色保持主题色 |
| 1222 | 6.14.13 | 2026-11-01 | patch | 搜索页 AI/语音按钮+新闻语种chips+首启CTA 改主题色(--primary)；配色方案卡补图标；暗色 card-view 电台卡白底改深面 |
| 1221 | 6.14.12 | 2026-11-01 | patch | 我的页新闻语种 chips 配色美化：蓝 #4f8cff 改卡片语言+暖橙 accent 选中态（含系统暗色/强制暗色适配） |
| 1220 | 6.14.11 | 2026-11-01 | patch | 搜索页按钮配色美化：智能搜索/语音胶囊蓝紫改暖橙 accent，按钮行/筛选 chips 对齐卡片语言（含暗色适配） |
| 1219 | 6.14.10 | 2026-11-01 | patch | iOS About 卡判定：iOS 端显示「App Store 更新」提示行；_checkUpdate 更新域名改走 getUpdateHost 桥（修 1206 遗留写死 dev 域） |
| 1218 | 6.14.9 | 2026-11-01 | patch | P2 质感收尾：我的页/播放条图标体系（accent 底片 SVG，去 emoji）+ 列表卡片 surface 对齐 + 底部导航 accent active + 暗色适配 |
| 1217 | 6.14.8 | 2026-11-01 | patch | P1 质感：切页过渡 + 底部播放条/播放键 accent 化 + 空状态线框图标 + 列表卡片骨架屏 |
| 1216 | 6.14.7 | 2026-11-01 | patch | fix(vip): 7天试用仅限Android原生，web/桌面/IOS一律不发，登录页非Android隐藏+7天VIP文案 |
| 1215 | 6.14.6 | 2026-11-01 | patch | 高级质感扩展到全页面：栏目标题统一 17px/700、accent 图标底片/发丝线/SVG 折叠箭头全通用、我的页卡片 surface 升级、独立标题 accent 竖条（暗色适配） |
| 1214 | 6.14.5 | 2026-11-01 | patch | feat(admin): 按登录邮箱延期 VIP + 邀请码入口下线 |
| 1213 | 6.14.4 | 2026-11-01 | patch | 首页推荐网格自动扩列（auto-fill 118px）+ 栏目标题质感升级（accent 图标底片/17px 标题/发丝线，暗色适配） |
| 1212 | 6.14.3 | 2026-11-01 | patch | 登录页第 3 步 iOS 端隐藏「+ 7天VIP」（3.1.1，iOS 走 IAP trial）；首页/推荐高级质感改造（磨砂玻璃顶栏+卡片质感+SVG 图标替换 emoji，仅 #pageHome 作用域） |
| 1211 | 6.14.2 | 2026-11-01 | patch | 登录页第 3 步「7天VIP」金色加粗高亮突出 |
| 1210 | 6.14.1 | 2026-11-01 | patch | 登录页第 3 步文案改为「畅听 + 7天VIP」，移除第 4 步 |
| 1209 | 6.14.0 | 2026-11-01 | minor | 登录页 1/2/3 步骤后新增第 4 步「试用 7 天 VIP」 |
| 1208 | 6.13.27 | 2026-10-31 | patch | 英文 CTA「Redeem」改「Claim」（i18n en：mineInviteRedeem/vipInviteLink/vipRedeeming，中文本就是「领取」） |
| 1207 | 6.13.26 | 2026-10-31 | patch | 补环：RUM 回传 /api/v1/rum/audio + 服务端最快出口写库 + 前端 seed 出口起点（audio_rum 建表迁移） |
| 1206 | 6.13.25 | 2026-10-31 | patch | fix(update/host): 修复跨端更新域名泄漏——生产侧误比沙箱清单，修复原生侧 getUpdateHost 桥与 web 侧 30+ 个更新 URL 全量切到本端域名。**发布状态**：沙箱 web+APK ✅、生产 web+APK ✅（`minApkCode=1206`，清单无 zip）；**iOS 未跟随**（待补：`ios/App/build_ipa.sh --upload` 推 ASC，另需补 About 卡 iOS 判定） |
| 1205 | 6.13.24 | 2026-10-31 | patch | 情景歌单副标题与主标题左端对齐、暗色模式衬线标题可读性修复（styles.css / station-categories.js / index.html / sw.js 缓存）；热更包 web-1205.zip。另：iOS 导出切 automatic 签名、build_ipa.sh 加 -allowProvisioningUpdates（构建基建，不占版本号） |
| 1204 | 6.13.23 | 2026-10-31 | patch | 构建号/热更推进：热更包 web-1204.zip（承接 1201 视觉改版后的缓存/指纹同步），无独立功能性代码改动 |
| 1203 | 6.13.22 | 2026-10-31 | patch | 构建号/热更推进：热更包 web-1203.zip（承接 1201 视觉改版后的缓存/指纹同步），无独立功能性代码改动 |
| 1202 | 6.13.21 | 2026-10-31 | patch | 构建号/热更推进（承接 1201 视觉改版；本号未单独出热更包 releases/），无独立功能性代码改动 |
| 1201 | 6.13.20 | 2026-10-31 | patch | 全局栏目标题统一衬线栈（探索/搜索/歌单/分类磁贴/我的页）；推荐页栏目副标题+我的页分组副标题（i18n 双语）；SW 缓存 393→394 |
| 1200 | 6.13.19 | 2026-10-31 | patch | 分类页第二层栏目标题(.cat-tile-panel-title)套上衬线栈，与第一层分组标题风格统一 |
| 1199 | 6.13.18 | 2026-10-31 | patch | 搜索/发现等栏目标题加衬线栈（设计统一） |
| 1198 | 6.13.17 | 2026-10-31 | patch | 宽屏(≥801px)铺满全屏：媒体查询移到文件末尾修级联顺序 |
| 1197 | 6.13.16 | 2026-10-31 | patch | 宽屏(平板/桌面≥801px)放开 800px 限宽：主内容柱/顶栏/底部播放条/导航条铺满全屏，手机端不变 |
| 1196 | 6.13.15 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1195 | 6.13.14 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1194 | 6.13.13 | 2026-10-31 | patch | TODO: 填写改动摘要 |
| 1193 | 6.13.12 | 2026-10-31 | patch | 修复 apkCode 差异阻断热更：meta>=server 时直接走热更 |
| 1192 | 6.13.11 | 2026-10-31 | patch | 修复更新检测：needHot 独立于 needApk |
| 1191 | 6.13.10 | 2026-10-31 | patch | 恢复sticky-header渐变背景，修复banner显示白色问题 |
| 1190 | 6.13.9 | 2026-10-31 | patch | 修复暗色模式顶部banner使用主题色纯色背景，去掉不支持的color-mix |
| 1189 | 6.13.8 | 2026-10-31 | patch | 修复探索页搜索/重置按钮在浅色和深色模式下文字不可见问题 |
| 1188 | 6.13.7 | 2026-10-31 | patch | 修复顶部APP名称文字在浅色/深色模式下不可见问题 |
| 1187 | 6.13.6 | 2026-10-31 | patch | 修复搜索页简单搜索/重置按钮在暗色模式下文字不可见问题 |
| 1186 | 6.13.5 | 2026-10-31 | patch | 启用 Android WebView 自动暗化，修复系统深色模式下 App 仍显示浅色主题的问题 |
| 1185 | 6.13.4 | 2026-10-31 | patch | 修复 --brand-red 变量缺失导致语音按钮变紫、芯片无红色高亮 |
| 1184 | 6.13.3 | 2026-10-31 | patch | 暗色模式触屏适配：卡片:active态增强（translateY+shadow） |
| 1183 | 6.13.2 | 2026-10-31 | patch | 暗色模式增强：卡片悬浮动效、筛选芯片胶囊形、语音按钮纯红 |
| 1182 | 6.13.1 | 2026-10-31 | patch | 视觉改版第一期+暗色主题增强（搜索页/推荐页卡片圆角、悬浮动效、筛选芯片胶囊形、语音按钮纯红、探索选择器深阴影） |
| 1181 | 6.13.0 | 2026-10-31 | minor | 视觉改版第一期：头部扁平化、卡片表面体系、分层暖影、衬线栏目标题+副语、细线箭头 |
| 1180 | 6.12.48 | 2026-10-31 | patch | 修正『已是最新』分支的误导文案：mineInstallClick 由『点击安装最新版本』改为『点击检查新版本』（zh）/『Tap to check for updates』（en），避免已是最新时仍显示『安装』；并在已是最新时于状态行展示当前版本号（v6.12.48），点卡片重新检查有明确反馈，消除『点了没反应』的观感。真·下载动作仍为下方『重新下载安装包』。 |
| 1179 | 6.12.47 | 2026-10-31 | patch | VIP成功页权益文案整改：vipB5 由「高音质·320kbps 无损流」改为「高品质·高码率流」（删除技术不成立的「无损」量化表述，规避 1.4/5.5 夸大宣传风险）；en 同步为 high-bitrate |
| 1178 | 6.12.46 | 2026-10-30 | patch | VIP成功页显示全部6条权益，新增高音质权益 |
| 1177 | 6.12.45 | 2026-10-30 | patch | 统一按钮样式，去掉语音按钮边框和亮斑 |
| 1176 | 6.12.44 | 2026-10-30 | patch | 三按钮并排布局 |
| 1175 | 6.12.43 | 2026-10-30 | patch | 修复重复AI按钮内容 |
| 1174 | 6.12.42 | 2026-10-30 | patch | 三按钮并排布局：搜索|智能搜索|重置，语音搜索独立一行 |
| 1173 | 6.12.41 | 2026-10-30 | patch | 修复缺失的exploreResults元素 |
| 1172 | 6.12.40 | 2026-10-30 | patch | 添加SEARCH CLICKED测试日志 |
| 1171 | 6.12.39 | 2026-10-30 | patch | 添加测试onclick验证按钮是否响应 |
| 1170 | 6.12.38 | 2026-10-30 | patch | 添加搜索按钮调试日志 |
| 1169 | 6.12.37 | 2026-10-30 | patch | 恢复原始按钮布局，排查点击问题 |
| 1168 | 6.12.36 | 2026-10-30 | patch | 添加调试日志排查智能搜索点击问题 |
| 1167 | 6.12.35 | 2026-10-30 | patch | 修复按钮touch-action和pointer-events |
| 1166 | 6.12.34 | 2026-10-30 | patch | 修复智能搜索按钮样式和点击问题 |
| 1165 | 6.12.33 | 2026-10-30 | patch | 统一探索页按钮样式，智能搜索功能修复 |
| 1164 | 6.12.32 | 2026-10-30 | patch | 预取+备用路径(audio-prefetch)正式版化：音频流预取+出口失败记驱动备用路径；同步www指纹 |
| 1163 | 6.12.31 | 2026-10-30 | patch | 三按钮并排：简单搜索|智能搜索|重置，语音单独一行 |
| 1162 | 6.12.30 | 2026-10-30 | patch | 语音按钮移至AI按钮下方，改为块级胶囊形 |
| 1161 | 6.12.29 | 2026-10-30 | patch | 预取+备用路径：新增 audio-prefetch.js（列表预取流地址 + TTFB 超阈记出口失败驱动备用路径），接入 playStation 与 displayStations |
| 1160 | 6.12.28 | 2026-10-30 | patch | 胶囊按钮加宽至260px，修复i18n缺逗号，去重复麦克风emoji |
| 1159 | 6.12.27 | 2026-10-30 | patch | 语音搜索按钮改为胶囊长条（图标+文字） |
| 1158 | 6.12.26 | 2026-10-30 | patch | 锁屏播放/暂停直控原生桥（修复按压两次才生效） |
| 1157 | 6.12.25 | 2026-10-30 | patch | 锁屏按钮直控原生桥（修复按压两次才生效） |
| 1156 | 6.12.24 | 2026-10-30 | patch | 锁屏按钮直控原生桥（修复按压两次才生效） |
| 1155 | 6.12.23 | 2026-10-30 | patch | 锁屏按钮改为直控原生桥（修复按压两次才生效） |
| 1154 | 6.12.22 | 2026-10-30 | patch | iOS 与 Android 版本对齐 6.12.20 / 1152 |
| 1153 | 6.12.21 | 2026-10-30 | patch | App Store 审查准备：P0 移除录音/MP3 导出；P1 邀请码改为官方赠送；P3 补位置 purpose；P4 购买页补隐私披露 |
| 1152 | 6.12.20 | 2026-10-30 | patch | 安卓通知栏图标切台不闪App图标（保留旧位图过渡） |
| 1151 | 6.12.19 | 2026-10-30 | patch | 服务器：推荐/收藏列表补充实测字段（lastchecktime/lastcheckok），修复卡片「上次实测：未测过」误显 |
| 1150 | 6.12.18 | 2026-10-30 | patch | 正式发版：锁屏 Now Playing 控制/封面链路修复 |
| 1149 | 6.12.17 | 2026-10-30 | patch | 修复无图标电台沿用上一台封面（favicon 与电台名绑定） |
| 1148 | 6.12.16 | 2026-10-30 | patch | 锁屏封面：缓存优先+1.5s宽限占位+启动预取，换台一次切换不闪 |
| 1147 | 6.12.15 | 2026-10-29 | patch | 锁屏封面：磁盘缓存+写入去重+NP 日志并入 rp.log |
| 1146 | 6.12.14 | 2026-10-29 | patch | 锁屏封面：换台即换图（App 图标占位 + 多出口取图 + 丢弃过期封面） |
| 1145 | 6.12.13 | 2026-10-29 | patch | 修复首播迷你条不亮（tcs→playing 未推状态）+ 换台锁屏封面不换（旧 artwork 未移除） |
| 1144 | 6.12.12 | 2026-10-29 | patch | 切台清除锁屏旧节目名；UI 状态链取证日志 |
| 1143 | 6.12.11 | 2026-10-29 | patch | NowPlaying 推送增加落盘取证 |
| 1142 | 6.12.10 | 2026-10-29 | patch | 锁屏控制：去掉 mixWithOthers；原生播放直供 Now Playing 元数据 |
| 1141 | 6.12.9 | 2026-10-29 | patch | 修复 JS→原生消息体为 JSON 字符串时被丢弃 |
| 1140 | 6.12.8 | 2026-10-29 | patch | 修复 jsShim 字符串混入 Swift 代码导致注入必失败 |
| 1139 | 6.12.7 | 2026-10-29 | patch | 加桥注入自检探针 |
| 1138 | 6.12.6 | 2026-10-29 | patch | 原生容器首播先等桥注入，避免解析成 Web 地址 |
| 1137 | 6.12.5 | 2026-10-29 | patch | 桥就绪时把已在 WebAudio 播放的电台迁到原生 AVPlayer |
| 1136 | 6.12.4 | 2026-10-29 | patch | 修复 UIScene 下 appDelegate.window=nil 导致 iOS 原生桥/锁屏控制全部失效 |
| 1135 | 6.12.3 | 2026-10-29 | patch | iOS 桥加落盘取证日志 + 生命周期/音频会话观测；前端打印原生接管日志 |
| 1134 | 6.12.2 | 2026-10-29 | patch | iOS 原生 AVPlayer 播放器桥（治本息屏后台暂停），真机验证中 |
| 1133 | 6.12.1 | 2026-10-27 | patch | 修复浮动播放页 AI 简介被静默丢弃（迷你条同步重写 _sppState.station 致 uuid 校验误判）；getLanguage 归一化遗留语言值；详情抽屉支持左右边缘滑动关闭 |
| 1132 | 6.12.0 | 2026-10-27 | minor | 修复 App Store 5.1.1(v)：购买会员不再强制注册（新增设备级权益 device_entitlements，未登录可直接购买，登录后可绑定到账号跨设备同步）；补充 5.2.3 内容来源与权利保护条款 |
| 1131 | 6.11.25 | 2026-10-26 | patch | feat(抽屉): 简介截断规则改为从第一个句号处截断（只展示第一句），无句号或首句超宽时兜底按宽度硬截（100 字符宽上限不变） |
| 1130 | 6.11.24 | 2026-10-26 | patch | feat(抽屉): 简介展示上限由 40 提升至 100 字符宽（≈50 个汉字），超长时优先从标点符号处截断再补省略号 |
| 1129 | 6.11.23 | 2026-10-26 | patch | feat(界面): 电台详情抽屉新增「简介」段——优先复用 ai_description，缺失时实时调 AI 生成（仅收 AI 源、语言校验、35s 超时），展示上限 40 字符宽（约 20 个汉字） |
| 1128 | 6.11.22 | 2026-10-26 | patch | 我的页：「数据与账号」栏目更名「收藏与下载」，「版本更新」移至「关于与支持」顶部；分类页磁贴网格自适应列数（auto-fill minmax(min(84px,100%),1fr)，修 box-sizing 缺失致 12px 横向溢出、卡片信息行可换行）
| 1125 | 6.11.19 | 2026-10-26 | patch | 品牌横幅修复：applyBrandTod 初始化笔误修正、brandLeft/brandRight 死代码清理、SW 预缓存补 station-drawer.js |
| 1124 | 6.11.18 | 2026-10-26 | patch | P2 电台详情抽屉：卡片延迟圆点/语速胶囊可点开 bottom-sheet，展示精确延迟+档位+上次实测、语速数值/语言/国家/热度；AI 推荐理由段仅当 ai_reason 存在（AI 大白话搜索结果）时出现；列表页 station-meta 由 5 个信号收敛为 3（圆点>国旗>AI荐>已缓存>语言，详情进抽屉）；新增 station-drawer.js 与双语键，入口与「点卡片播放/长按收藏」行为正交 |
| 1123 | 6.11.17 | 2026-10-25 | patch | 「我的」页改版（16 张卡 → 8 项）：账号改为头像头部；「常用」5 行（新闻语种/界面语言/配色方案/文字大小/收听历史，右侧显示当前值）；「更多」按播放设置/数据与账号/关于与支持分 3 组，默认收起；定时关闭移到迷你播放栏（按钮显示倒计时）；新闻类语言更名「新闻语种」 |
| 1122 | 6.11.16 | 2026-10-25 | patch | 主题色换为雕漆红（图片取色）：primary #b0472f / dark #8f3722 / light #d9806d / lightest #f3d8d1 / soft #e69a83 / warm #d9755c，白字对比 4.49→5.54 达标 AA |
| 1121 | 6.11.15 | 2026-10-25 | patch | 新增「我的→文字大小」：五档预设（极小/标准/大/更大/特大）全站缩放，点击即时生效（免费无门控） |
| 1120 | 6.11.14 | 2026-10-24 | patch | 播报类判定改为 tags 打分（播报词>音乐词才过滤）：修复 news+music 型新闻台漏滤、talk+音乐型音乐台误伤；扩充音乐词表 |
| 1119 | 6.11.13 | 2026-10-24 | patch | 分类页内容磁贴（新闻/谈话等播报类）接入新闻类语言过滤；语言磁贴显式浏览不过滤 |
| 1118 | 6.11.12 | 2026-10-24 | patch | 新闻类语言语种标签等宽网格：修正 chip 盒模型，长语种名省略不撑破格子 |
| 1117 | 6.11.11 | 2026-10-24 | patch | 新闻类语言语种标签改为等宽网格布局（我的卡片与首启引导均一致），长语种名自动省略 |
| 1116 | 6.11.10 | 2026-10-24 | patch | 修复新闻类语言选择后首页无变化：推荐页（全球热播/歌单/附近/猜你喜欢）与新闻页按偏好过滤（新增 filterListStrict）；偏好变更后重渲染分类页，非首页时回首页再刷新 |
| 1115 | 6.11.9 | 2026-10-24 | patch | 新闻类语言：语种仅显示原语种名（去掉中文翻译副标）；选中态改实心高亮+✓；新增「已选 N 个语种/未选择=不限」状态行；补 language-prefs 单元测试（30 语种独立乒乓） |
| 1114 | 6.11.8 | 2026-10-24 | patch | 新闻类语言：移除语种中文翻译副标（只显示原语种名称），确认「我的」卡片每语种独立乒乓选择 |
| 1113 | 6.11.7 | 2026-10-24 | patch | 自动播放：自定义模式未选台即关闭弹层时回退默认并提示；新闻类语言：「我的」卡片点选即时乒乓高亮（中文/英语等全部语种）；lpFewRelax 英文文案改 Show all stations |
| 1112 | 6.11.6 | 2026-10-24 | patch | 自动播放：修正自定义开机电台行文案重复（开机电台：xxx + 更换） |
| 1111 | 6.11.5 | 2026-10-24 | patch | 自动播放支持三种模式：默认/上次播放/自定义开机电台（收藏中选）；新增选台弹层与localStorage持久化 |
| 1110 | 6.11.4 | 2026-10-24 | patch | 新增「放宽限制」提示条：语言过滤后不足 3 台（含 0 台）时在主列表上方提示并可一键放宽本次会话；重新选择语言自动恢复过滤 |
| 1109 | 6.11.3 | 2026-10-24 | patch | 新闻类语言卡片 UI 重做：搜索框过滤、双语 chip（原生名+中文副标）、选中态高亮；引导页选中态改用 _pending 保持；偏好变更即时重滤主列表（保留原始镜像，可恢复被滤电台） |
| 1108 | 6.11.2 | 2026-10-24 | patch | 新闻类语言卡片 UI 重做：搜索框过滤、双行显示（原生名+副标）、选中态高亮描边；修复 chip 切换重复写入偏好 |
| 1107 | 6.11.1 | 2026-10-24 | patch | 改名「能听懂的语言」→「新闻类语言」（zh/en 文案、我的页卡片、首启引导）；补齐 60 秒内置电台服务器替换的偏好过滤缺口（station-data.js） |
| 1106 | 6.11.0 | 2026-10-24 | minor | 新增播听语言偏好功能：新建 language-prefs.js 模块（偏好读写、isSpeech/langMatch 判定、首启引导、「我的」页卡片 chips、br:audible-langs-changed 事件）；主列表内置电台/服务器更新/每日新台三处挂接过滤；新增「我的」页音频语言卡；sw.js 缓存清单加入新文件 |
| 1105 | 6.10.6 | 2026-10-24 | patch | 修复收藏页 AI 推荐理由小字块:渲染侧移除+入库剥离+历史数据清洗 |
| 1104 | 6.10.5 | 2026-10-23 | patch | 录音按钮与迷你播放条间距改为 10px |
| 1103 | 6.10.4 | 2026-10-23 | patch | 录音暂停播放兼容原生与网页两条链路 |
| 1102 | 6.10.3 | 2026-10-23 | patch | 语音按钮改实心不透明，光晕收紧 |
| 1101 | 6.10.2 | 2026-10-23 | patch | 语音录音时自动暂停电台播放，减少噪音 |
| 1100 | 6.10.1 | 2026-10-23 | patch | 语音搜索改为按住说话、松开发送 |
| 1099 | 6.10.0 | 2026-10-23 | minor | 安卓/iOS 补齐麦克风权限，App 内语音搜索可用 |
| 1098 | 6.9.23 | 2026-10-23 | patch | 语音按钮高光减弱、隆起收敛 |
| 1097 | 6.9.22 | 2026-10-23 | patch | 语音按钮改为凸起 3D 球冠面（顶面高光+均匀侧壁+光晕） |
| 1096 | 6.9.21 | 2026-10-23 | patch | 语音按钮增加多层光晕 |
| 1095 | 6.9.20 | 2026-10-23 | patch | 语音按钮改为垂直凸出（均匀侧壁，无倾斜） |
| 1094 | 6.9.19 | 2026-10-23 | patch | 3D 实体按钮并修复 styles.css 括号与误删样式 |
| 1093 | 6.9.18 | 2026-10-23 | patch | 修复 6.9.17 误删 explore 暗色样式导致的 CSS 结构损坏 |
| 1092 | 6.9.17 | 2026-10-23 | patch | 语音按钮改为 3D 实体按钮（非球体） |
| 1091 | 6.9.16 | 2026-10-23 | patch | 语音按钮改为 3D 球体并放大 |
| 1090 | 6.9.15 | 2026-10-23 | patch | 简单搜索按钮与重置按钮同色 |
| 1089 | 6.9.14 | 2026-10-23 | patch | 语音按钮避让底部播放条 |
| 1088 | 6.9.13 | 2026-10-23 | patch | 语音搜索按钮改为底部浮动大圆钮 |
| 1087 | 6.9.12 | 2026-10-23 | patch | 语音搜索 P2：前端录音上传（纯 Web，权限待 P3） |
| 1086 | 6.9.11 | 2026-10-23 | patch | AI 搜索增加意图回显与改词重搜 |
| 1085 | 6.9.10 | 2026-10-23 | patch | chore(backup): 异地备份体系上线——服务器每日 pg_dump 全库 + Mac 外接盘每日 03:00 拉取（db/www/代码），服务器同盘仅留 2 天兜底 |
| 1084 | 6.9.9 | 2026-10-23 | patch | chore(data): 统一 stations 国家名（2867 行按 countrycode 多数派归一，28 组写法合并）；同步脚本加 normalize_country 防复发 |
| 1083 | 6.9.8 | 2026-10-23 | patch | 搜索页按钮文案：简单搜索 |
| 1082 | 6.9.7 | 2026-10-23 | patch | 搜索页拆分简单搜索与 AI 大按钮；简单搜索 12 条/页、100 条上限 |
| 1081 | 6.9.6 | 2026-10-23 | patch | chore: 原生后台上报 source 统一为 Android（与 JS 端一致） |
| 1080 | 6.9.5 | 2026-10-23 | patch | 大白话搜索切新内核：探索页 _exploreAISearch 改走 /ai/semantic-search（向量召回+LLM精排），彻底移除老 /ai/search 端点（服务端删除，404）；清理 i18n 死键 aiSearchNoCredits/aiSearchin、顶栏 AI 搜索残留注释；保留 aiSearching 加载文案 |
| 1079 | 6.9.4 | 2026-10-23 | patch | fix(android): 原生后台上报补 client_version（此前安卓用户后台永远看不到版本） |
| 1078 | 6.9.3 | 2026-10-23 | patch | 清理顶栏搜索死代码:删除station-search.js模块及其script引用/sw.js预缓存项/updateAISearchButtonState初始化/topSearchInput本地化;清理station-media.js死分支与currentSearchQuery/searchOffset/_isAISearchMode死变量、station-data.js:688赋值点、station-renderer.js死过滤分支、station-share.js桥接getter(避免删声明后ReferenceError) |
| 1077 | 6.9.2 | 2026-10-23 | patch | fix(history): 修复服务端容错解析漏掉 client_version，导致登录用户收听记录永远不带客户端版本 |
| 1076 | 6.9.1 | 2026-10-23 | patch | 大白话搜索推荐理由升级:服务端/ai/search与/ai/semantic-search的LLM理由从10~12字放宽为14~28字一句话解释(说清电台为何契合用户预期,结合内容/语言/地区/氛围),max_tokens上调;前端探索页AI结果卡片渲染ai_reason理由行(💡,仅AI搜索数据带该字段),新增.station-ai-reason样式;沙箱后端(ai_service/semantic_search)已同步 |
| 1075 | 6.9.0 | 2026-10-23 | minor | IA合并：删除老搜索页（pageSearch），发现频道跳转改去探索页并预填关键词自动触发大白话搜索；修复VIP用户点击搜索按钮误弹购买引导的bug（/ai/search请求未携带Authorization token）；新增api-manager.js authApiFetch统一带登录态的AI接口请求封装 |
| 1074 | 6.8.13 | 2026-10-23 | patch | 探索页搜索按钮接入大白话搜索:_doExploreSearch 有关键词且AI开启时优先走/ai/search语义搜索(limit=24),关闭/402引导/失败/空结果降级原/explore关键词+筛选搜索;携探索页AI搜索+搜索页按钮接入 |
| 1073 | 6.8.12 | 2026-10-22 | patch | chore(ai): 清理 NVIDIA EOL 旧配置（健康检查 Provider、场景模型文档、调试脚本） |
| 1072 | 6.8.11 | 2026-10-22 | patch | 搜索页按钮接入大白话搜索:点「全库搜索」/空结果「搜索」按钮优先走 AI 语义搜索(/ai/search,limit=24,AI命中排前/本地模糊贴后),关闭/402引导/失败/空结果降级服务器关键词搜索 |
| 1071 | 6.8.10 | 2026-10-22 | minor | 语义搜索内核上线（pgvector 召回 + LLM 精排）；同时接入硅基流动 SiliconFlow 作为调度链第三层兜底（agnes→glm→siliconflow），并按需移除 DeepSeek Provider——搜索链路 LLM 改走 Qwen2.5-14B |
| 1070 | 6.8.9 | 2026-10-22 | patch | 存量电台去重清理:按 url_resolved 清除 136 组同流重复记录(每组保留点击量最高/最完整一条,其余置 is_active=FALSE);新增 server/dedupe_stations_by_url.py 清理脚本 |
| 1069 | 6.8.8 | 2026-10-22 | patch | 修复同流双卡片高亮：卡片播放态只按归一化流地址(url_resolved)精确匹配,移除原始url的跨记录误匹配比对；入库新增 url_resolved 去重,堵住 WHYU 89.1 这类同名不同UUID同流地址双记录的重复导入 |
| 1068 | 6.8.7 | 2026-10-22 | patch | feat(ai): 调度链重新加入免费 GLM-4-Flash 兜底(Agnes→Gemini→GLM→DeepSeek) |
| 1067 | 6.8.6 | 2026-10-22 | patch | 修复响度众包遥测上报 URL 双前缀 404（/api/v1 + /api/v2 叠加），改用 entitlement._v2Base 同规则拼 v2 端点；沙箱 br-api-dev 同步生产代码补 v2 路由 |
| 1066 | 6.8.5 | 2026-10-22 | patch | feat(ai): 电台简介闲时预热（每日03:30增量预热常听电台）+ 缓存TTL放宽至30天 + 修复分隔符残留泄漏 |
| 1065 | 6.8.4 | 2026-10-22 | patch | App预览封面英文版标题重叠Bug修复，品牌名统一 GlobalBreezeRadio、口号 Healthy Streams, Happier Ears；登录页英文副标题逗号改半角 |
| 1064 | 6.8.3 | 2026-10-22 | patch | feat(ai): 增加 deepseek provider 与自定义 provider 顺序支持 |
| 1063 | 6.8.2 | 2026-10-22 | patch | 导航结构优化：「历史」从顶部伪tab转正为底部一级tab(顶替下载)，下载管理入口移入「我的」页；顶部分类栏收窄为推荐/收藏/分类并补选中态下划线指示条(暗色模式孤儿规则一并对齐) |
| 1062 | 6.8.1 | 2026-10-22 | patch | 修复 iOS 冷启动自动播放时底部迷你播放条未同步更新 |
| 1061 | 6.8.0 | 2026-10-21 | minor | 收听过程响度遥测与众包自动校准飞轮 |
| 1060 | 6.7.26 | 2026-10-21 | patch | 音量稳定补齐：增益上限 4x→8x（+18dB）—— 全库 2790 个在播台的 gain_db 落在 12~18dB 被旧上限截断，导致这些台仍偏小；同时清洗响度数据（< -40dB 的死流/静音测量清空 gain_db，其余截到 +18dB） |
| 1059 | 6.7.25 | 2026-10-21 | patch | 断流自动续播：去掉看门狗「8次无进展就停止重连」的放弃逻辑，改为指数退避(5→30s)无限重试；离线时不空转，联网/回前台立即续播；HLS 多次恢复失败后整条 loadSource 重载 |
| 1058 | 6.7.24 | 2026-10-21 | patch | 音量稳定修复：①压缩器从 -50dB/20:1 砖墙改为 -3dB/12:1 安全限幅（这是'声音忽大忽小'的主因）②默认改为固定增益（按服务端 gain_db 一次定好），关闭实时 RMS 闭环（每100ms 拉增益会'呼吸'）③onplaying 不再把已算好的增益重置为 1.0（切台竞态导致有的台响有的台轻）④开关打开/刚开通 VIP 时立即生效（原先要等切台） |
| 1057 | 6.7.23 | 2026-10-21 | patch | 界面语言切换即时生效修复：「我的」页卡片文案(账号/音量稳定/同步等,innerHTML烘培的动态内容)此前要重新进页才更新,现在切语言立即重渲染 |
| 1056 | 6.7.22 | 2026-10-21 | patch | 订阅按钮试用枚举大小写修正(FreeTrial驼峰),试用价格说明可正确显示 |
| 1055 | 6.7.21 | 2026-10-21 | patch | iOS订阅按钮价格显示¥0修复:价格只从非免费阶段取;弹窗商品结构诊断上报 |
| 1054 | 6.7.20 | 2026-10-21 | patch | 收听记录新增客户端版本号 client_version（前端上报「版本名/versionCode」，user_history 与 listening_anon_log 落库，匿名记录并入账号时同步携带；老客户端不传为空，完全兼容） |
| 1053 | 6.7.19 | 2026-10-21 | patch | 长按收藏加触感反馈：接入 @capacitor/haptics（iOS 走原生 UIImpactFeedbackGenerator，安卓/浏览器回退 vibrate），长按识别即中震、收藏页长按删除中震、正在播放禁止删除轻震 |
| 1052 | 6.7.18 | 2026-10-21 | patch | 我的页·账号信息栏目标题补emoji图标(与其他卡片一致) |
| 1051 | 6.7.17 | 2026-10-21 | patch | 恢复 iOS 长按电台卡片切换收藏：①禁止 iOS 台标图片菜单/文字选择抢手势（touch-callout/user-select/pointer-events）②触摸抖动容差 10px（旧实现一有 touchmove 就取消，真机 500ms 走不完）③拦 contextmenu、touchcancel 复位 |
| 1050 | 6.7.16 | 2026-10-20 | patch | busy卡死保护上限(自动续购一次后如实提示)+apple ID已有订阅引导恢复已购 |
| 1049 | 6.7.15 | 2026-10-20 | patch | toast层级盖过购买弹窗;服务端拒绝原因直达用户;被拒交易不再无限重试;busy保护改为等待续购 |
| 1048 | 6.7.14 | 2026-10-20 | patch | 恢复已购全程状态反馈(恢复中/成功页/无可恢复/错误) |
| 1047 | 6.7.13 | 2026-10-20 | patch | iOS购买链路健壮化: purchasing 卡住14秒自动释放+越界提示 |
| 1046 | 6.7.12 | 2026-10-20 | patch | 修复购买入口: order 需传 Offer(非 Product), 否则报 discount 缺失 |
| 1045 | 6.7.11 | 2026-10-20 | patch | iOS 订阅: 价格按钮识别7天免费试用阶段并正确展示; 披露文案补试用说明(3.1.2) |
| 1044 | 6.7.10 | 2026-10-19 | patch | iOS 订阅合规：3.1.2 披露/管理订阅入口/pending 与取消处理/服务端对账兜底；产品 ID 更正为 BreezeRadio_VIP_Yearly |
| 1043 | 6.7.9 | 2026-10-19 | patch | Play 版 VIP 弹窗不再落到 Apple IAP 出口（改为提示不支持应用内购买） |
| 1042 | 6.7.8 | 2026-10-19 | patch | Play 合规构建：新增 build_play_aab.py（去 REQUEST_INSTALL_PACKAGES、隐藏微信充值/自更新入口），gating 由 BR_PLAY_BUILD 开关控制 |
| 1041 | 6.7.7 | 2026-10-19 | patch | TODO: 填写改动摘要 |
| 1040 | 6.7.6 | 2026-10-19 | patch | 收听历史来源统一为 iOS/Android/Web 三分（管理后台显示 iOS/安卓/网页） |
| 1039 | 6.7.5 | 2026-10-19 | patch | 修复 iOS 订阅产品 ID 与 App Store Connect 不一致（代码 BreezeRadio_Yearly → ASC 实际 BreezeRadio_VIP_Yearly），否则 StoreKit 拉不到订阅商品 |
| 1038 | 6.7.4 | 2026-10-18 | patch | 登录页英文邮箱占位符过长被输入框裁切，缩短为 Sync favorites & personalized picks |
| 1037 | 6.7.3 | 2026-10-18 | patch | 微信付款凭证页新增必填联系邮箱（带格式校验并记住上次填写），提交成功后自动发送开通确认邮件（自动开通/转人工两种文案）；凭证表新增 contact_email 列 |
| 1036 | 6.7.2 | 2026-10-18 | patch | 网页版「我的 → 版本更新」新增安卓 APK 下载入口（新用户直接下载安装包，iOS 浏览器不显示，原生 App 内仍走检查更新）；帮助第 33 问同步补充 |
| 1035 | 6.7.1 | 2026-10-18 | patch | 修复我的页「法律条款」栏目英文翻译缺失（用户协议/隐私政策两行硬编码中文改为 i18n 键 mineEula/mineEulaDesc/minePrivacy/minePrivacyDesc，中英双语补齐） |
| 1034 | 6.7.0 | 2026-10-18 | minor | iOS 锁屏/耳机支持上一台/下一台（原生注册远程命令并转发 JS，含同方向去重）；帮助内容对齐现状（分组 ＋/－/⋯、关于页检查更新、推荐栏目 CN/HK/MO 口径）；用户协议/隐私政策更新（品牌名 GlobalBreezeRadio、注销账号自助入口） |
| 1033 | 6.6.29 | 2026-10-18 | patch | 安卓不再向 WebView mediaSession 写元数据：避免与原生 MediaSession 形成双会话，ColorOS 锁屏/通知媒体分页出现同图标多份 |
| 1032 | 6.6.28 | 2026-10-18 | patch | SVG 台标（如 NPO Radio 1）：页面/迷你栏改走 /proxy/audio 栅格化通道（返回PNG），修复页面兜底图而通知栏正常的通道不一致 |
| 1031 | 6.6.27 | 2026-10-18 | patch | 修复点台不出声/声音留在旧台：6.6.15 图标重构误删安卓 ExoPlayer 分支的 RadioPlayer.play() 与 pushPlaylistToNative() 调用，已恢复 |
| 1030 | 6.6.26 | 2026-10-18 | patch | 「版本更新」恢复为独立栏目（关于卡片上方），检查更新/App Store 入口从关于卡片移出；关于卡仅保留版本号与联系方式 |
| 1029 | 6.6.25 | 2026-10-18 | patch | 大窗封面内容占比 90%→95%（用户观感微调，等比不变形） |
| 1028 | 6.6.24 | 2026-10-18 | patch | 大窗封面口径改为等比拉伸到画布90%（允许放大，宽高比不变不拉伸变形）：小源图标此前只占画布20%导致大窗显示成小窗大小 |
| 1027 | 6.6.23 | 2026-10-18 | patch | 通知栏大窗封面口径 256→384（部分机型按位图固有尺寸渲染，256 显得和小窗一样大；384=576KB 仍在 Binder 安全线内） |
| 1026 | 6.6.22 | 2026-10-18 | patch | 修复通知栏图标全部退回兜底APP图标：媒体封面上限512→256（512×512 ARGB恰好1MB撞Binder事务上限导致parcel失败），fitSquareCenter画布=内容方边并统一90%留边 |
| 1025 | 6.6.21 | 2026-10-18 | patch | 通知栏大窗图标内容缩至90%留边（SystemUI整张渲染贴边太满），JS canvas与原生fitSquareCenter同步 |
| 1024 | 6.6.20 | 2026-10-18 | patch | iOS 原生接管锁屏/耳机远程命令：AppDelegate 启动时调用 NowPlayingManager.activate()（此前从未被调用=死代码）——原生命令转发 JS + 系统「正在播放」信息；并把 nowPlayingInfo 改为合并写入、取不到电台信息时不再清零，避免与 WebKit mediaSession 双写互相抹掉卡片 |
| 1023 | 6.6.19 | 2026-10-18 | patch | 通知栏图标：favicon 为空的台按 homepage/流域名猜测 /favicon.ico 兜底（全库 38% 台无 favicon，此前通知栏永远只剩默认图） |
| 1022 | 6.6.18 | 2026-10-18 | patch | fix(iOS): 锁屏/控制中心封面根因修复——封面改走服务端 /proxy/icon 通道（原用原始 favicon，NBC 的 iscale.iheart.com 手机端不可达故无图）；另查明 iOS 锁屏卡片由 WebKit 内建 MediaSession 渲染，原生 NowPlayingManager 全仓库无人调用（死代码），此前几版改它无效 |
| 1021 | 6.6.17 | 2026-10-18 | patch | 通知栏封面链路全链 512px：JS canvas 图标产物 128→512（小图不放大防糊），原生接收端不再强制压回 128 |
| 1020 | 6.6.16 | 2026-10-18 | patch | 临时诊断版：iOS 锁屏封面链路留痕（localStorage br_diag_push/np/msg），用于定位 NBC 无封面；诊断留痕已于 6.6.18/1022 删除 |
| 1019 | 6.6.15 | 2026-10-18 | patch | fix(iOS): 锁屏/控制中心封面改为复用安卓同源 canvas dataURL 通道（playStation 经 nowPlayingBridge 下发给原生解码；同台刷新不再抹掉封面）——此前 iOS 自己直连原始 favicon，客户端不可达的台（如 NBC News Radio）一直无封面；⚠️ 实际未生效（改的是未被调用的原生代码），真正修复见 1022 |
| 1018 | 6.6.14 | 2026-10-18 | patch | 安卓通知大窗/媒体卡封面 128px→512px 高清正方形，修复 SystemUI 放大导致的拉伸失控 |
| 1017 | 6.6.13 | 2026-10-18 | patch | fix(iOS): 锁屏/通知栏封面改走服务端 /proxy/icon 栅格化——此前直连原始 favicon，客户端不可达/无扩展名/.ico/.svg 的台拿不到图标（如 NBC News Radio）；⚠️ 实际未生效（改的是未被调用的原生代码），真正修复见 1022 |
| 1016 | 6.6.12 | 2026-10-18 | patch | fix(通知栏): 台标等比补方——JS canvas 不再把非正方形台标硬拉成正方形；原生大图标/锁屏封面统一 fitSquareCenter，修复小窗正常、展开大窗拉伸/看不完整 |
| 1015 | 6.6.11 | 2026-10-18 | patch | fix(安卓): 通知栏图标兜底根因修复——setStationIconBitmap 缩放到 128x128 时若与原图同实例则误 recycle，导致 Can't parcel a recycled bitmap、图标永远落兜底 |
| 1014 | 6.6.10 | 2026-10-18 | patch | 换台遍历位置记忆：换台失败回滚置-1后从上次尝试位置继续环绕，不再从头重扫；未播放过的台可被轮到 |
| 1013 | 6.6.9 | 2026-10-18 | patch | fix(安卓): 修复通知栏图标永远兜底——setStationIconBitmap 误回收同实例 Bitmap（Can't parcel a recycled bitmap） |
| 1012 | 6.6.8 | 2026-10-18 | patch | 沙箱 6.6.8：重建 APK（含通知栏图标 /proxy/icon 原生修复）+ 同步当前前端热更 |
| 1011 | 6.6.7 | 2026-10-18 | patch | VIP 用户配色方案默认值改为秋香（仅未显式选择过时生效；过期自动回落品牌红，显式选择不被覆盖） |
| 1010 | 6.6.6 | 2026-10-18 | patch | iOS 原生接管锁屏/耳机上一台/下一台；JS 双通道换台去重兜底；⚠️ 实际未生效（NowPlayingManager 的 activate() 从未被调用），真正接上见 1024 |
| 1009 | 6.6.5 | 2026-10-18 | patch | 修边缘滑动关帮助层无反应：closeTopmostOverlay 不再盲调 closeAboutPanel（空操作吞掉关闭），改为直接关闭命中的弹窗元素；settings.js about 弹窗加 isConnected 自愈 |
| 1008 | 6.6.4 | 2026-10-18 | patch | 我的页使用帮助全面更新：分组 ＋/－/⋯ 菜单口径、推荐栏目中文地区口径说明、关于/同步/更新入口路径与现状对齐（zh/en 同步） |
| 1007 | 6.6.3 | 2026-10-18 | feat | 音量稳定标题+VIP🔒、去举报卡当前播放名、浮动播放页去举报入口；品牌名统一寰宇听风/GlobalBreezeRadio（用户协议/隐私政策/手册/商店文案） |
| 1006 | 6.6.2 | 2026-10-18 | patch | 修复通知栏图标降级：原生代码改用 /proxy/icon 专用端点 |
| 1005 | 6.6.1 | 2026-10-18 | feat | 关于卡检查更新丰富反馈（最新版/新 APK/新热更三态提示+即时下载）；法律条款/关于并入手风琴折叠；修安卓原生误隐检查更新 |
| 1004 | 6.6.0 | 2026-10-18 | minor | 我的页手风琴+隐私政策可单独打开+iOS App Store 更新入口 |
| 1003 | 6.5.3 | 2026-10-18 | feat | 举报闭环：联系邮箱必填、英文标题 Report Violation；admin 举报页六态流转+彩色徽标+状态筛选+反馈自动发邮件；DB 加 contact_email 列（服务端 br-api 强制校验本次暂缓部署） |
| 1002 | 6.5.2 | 2026-10-18 | patch | 我的页卡片顺序重构 + 举报UUID修复 + admin UUID JOIN修复 |
| 1001 | 6.5.1 | 2026-10-18 | patch | 短链前缀按Host区分沙箱/生产，修复分享链接死链 |
| 1000 | 6.5.0 | 2026-10-18 | minor | App Store 审核修补：自助注销账号(/me/delete-account)、电台举报渠道(/stations/report)、儿童分类成人词硬过滤、iOS 隐私清单、应用内用户协议 |
| 999 | 6.4.11 | 2026-10-18 | patch | 场景歌单也过中文台地区闸门（大陆+港澳，海外中文台不上榜） |
| 998 | 6.4.10 | 2026-10-18 | patch | 音量稳定英文统一为 Stable Volume（我的页/引导页/VIP 文案） |
| 997 | 6.4.9 | 2026-10-18 | patch | 附近电台占位文案改用 loadingFilter（避免 loading 自带省略号叠成 6 个点） |
| 996 | 6.4.8 | 2026-10-18 | patch | 本地兜底的附近电台补足 12 条（线上失败时才用） |
| 995 | 6.4.7 | 2026-10-18 | patch | 附近电台：不再用本地兜底铺首屏（先出占位，数据到货就地补齐）+ localStorage 冷启动缓存 |
| 994 | 6.4.6 | 2026-10-18 | patch | 推荐页场景歌单一栏总数上限 12（不再出现「显示更多」） |
| 993 | 6.4.5 | 2026-10-18 | patch | 探索/搜索页移除「使用说明」引导块（含样式与文案） |
| 992 | 6.4.4 | 2026-10-18 | patch | 分组选择面板勾选圈垂直居中（卡片两行标题时不偏移） |
| 991 | 6.4.3 | 2026-10-18 | patch | 分组选择面板改为单列一行列表（与收藏页卡片一致） |
| 990 | 6.4.2 | 2026-10-18 | patch | 分组头部改紧凑布局（＋/－/⋯），修复小屏组名被挤成两字 |
| 989 | 6.4.1 | 2026-10-18 | patch | 分组支持批量添加/移出电台（＋/－ 多选面板） |
| 988 | 6.4.0 | 2026-10-17 | minor | 收藏分组跨设备同步（多设备 token + 分组云同步 + 分组拖拽排序）；推荐页场景歌单/附近电台/新增电台改为列表网格（首屏 12 + 显示更多），删除 PeekCarousel 跑马灯 |
| 987 | 6.3.5 | 2026-10-17 | patch | 推荐页中文台按地区过滤（仅保留大陆/港澳）；修复页面顶部 76px 空白（headerPlaceholder 占位过高） |
| 986 | 6.3.4 | 2026-10-17 | patch | 标题层级统一(下载页 16px)；修复 SW 缓存导致部署不生效 |
| 984 | 6.3.2 | 2026-10-17 | patch | 补全主题色 VIP 🔒 锁标兜底路径（6.3.1 未生效）：上版 _onDomReady 误用 readyState==='loading' 判定，而 defer 脚本执行时解析已完成、readyState 已是 'interactive'（DOMContentLoaded 尚未触发），被误判为已就绪而提前执行，此刻 entitlement.js 还没跑，兜底形同虚设；改为仅 'complete' 时立即执行、否则挂 DOMContentLoaded。并补兜底广播：api.refresh() settle 后无条件调用 _notifyChanged()，覆盖「无缓存 + /me/entitlement 不可用」时 _apply() 不执行、无人通知的场景。A/B 实测（API 不可达、无缓存、loaded=false）：修复版 8 个锁标、基线版 0 个 |
| 983 | 6.3.1 | 2026-10-17 | patch | 修复「我的」页主题色 VIP 🔒 锁标不出现/迟到：station-categories-3.js（defer）先于 entitlement.js 执行，初始化时 window.Entitlement 未定义、_canUseTheme() 兜底判付费色为可用，锁标全部缺失；唯一补救的 br:entitlement-changed 事件又只在 vip 翻转时派发，/me/entitlement 请求失败时 _apply() 不执行则永不触发。改为 DOMContentLoaded 兜底刷新锁标（defer 按序执行完才触发，Entitlement 必然就绪，不依赖事件与加载顺序）；entitlement.js 通知改用 vip|enforced|loggedIn 组合键（门控强度变化也能触发）并移到全部 state 赋值之后（原在 state.enforced 赋值前调用，处理器读到过期门控值） |
| 982 | 6.3.0 | 2026-10-17 | minor | 主题颜色改为 VIP 门控：品牌红免费、其余古典/蓝系 9 色为会员专属（设置页加 VIP 🔒 锁标、点击弹升级引导、会员状态变化实时刷新，www/station-categories-3.js + styles.css + entitlement.js + i18n-manager.js）；非会员「加载更多」按钮直接显示 VIP 🔒 锁定态（category-tiles.js、station-categories-1/2/3.js）；VIP 价值页新增「登录 / 注册」出口并按登录态切换文案（entitlement.js）；后端新增 /proxy/icon 图标按需代理端点，含 SSRF 校验、未命中抓取转 PNG 落盘复用与防缓存击穿（server/api_server.py）；前端图标加载改走该代理（station-renderer.js：未命中本地缓存统一经 /proxy/icon 抓取+落盘，级联移除源站直连与 http 回退，proxy 态挂起阈值放宽至 15s）；帮助文案同步主题色会员说明 |
| 981 | 6.2.18 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 979 | 6.2.17 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 978 | 6.2.16 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 977 | 6.2.15 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 976 | 6.2.14 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 975 | 6.2.13 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 974 | 6.2.12 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 973 | 6.2.11 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 972 | 6.2.10 | 2026-10-17 | patch | TODO: 填写改动摘要 |
| 971 | 6.2.9 | 2026-10-17 | patch | 我的页新增隐私栏目（位于「关于」之上），点击打开隐私政策 breezeradio.com.cn/privacy/；新增 window.openPrivacyPolicy 按平台分支打开外链（www/index.html、i18n-manager.js、settings.js） |
| 969 | 6.2.7 | 2026-10-16 | patch | VIP 引导弹窗改造：价值页→登录前置→微信付费→开通祝贺（www/entitlement.js、vip-wechat.js、iap-apple.js、i18n-manager.js） |
| 968 | 6.2.6 | 2026-10-16 | patch | TODO: 填写改动摘要 |
| 944 | 5.46.28 | 2026-10-08 | patch | 设置面板开关与昵称输入无障碍修复（aria-label、autocomplete、焦点环） |
| 943 | 5.46.27 | 2026-10-08 | patch | 播放环覆盖层 z-index 由 2147483646 降为 90（高于卡片、低于所有浮层），修复环显示到浮动播放页 |
| 942 | 5.46.26 | 2026-10-08 | patch | 播放环加常驻 rAF 逐帧跟随，修复页面回弹期间环与卡片错位 |
| 941 | 5.46.25 | 2026-10-08 | patch | 播放环覆盖层改绝对定位文档坐标随内容原生滚动消除漂移，并停用卡片自带旧 card-ring 消除双环 |
| 940 | 5.46.24 | 2026-10-08 | patch | 播放环覆盖层收敛到当前活动页并监听切页重渲染，修复环跨页残留 |
| 939 | 5.46.23 | 2026-10-08 | patch | 播放环改用 body 级 fixed 覆盖层，彻底规避 WebView 相邻 button 批处理导致的右边框缺失 |
| 938 | 5.46.22 | 2026-10-08 | patch | 分类页/推荐页播放环改用 card-ring 子元素绘制，配合 will-change 独立合成层，修复 Android WebView 相邻按钮共享边优化导致的播放卡右边框缺失 |
| 937 | 5.46.21 | 2026-10-08 | patch | TODO: 填写改动摘要 |
| 936 | 5.46.20 | 2026-10-07 | patch | 分类页网格电台卡主题色环(右边框)被相邻播放卡遮挡：.recommend-card 补 box-sizing:border-box，边框收进单元格，四边环完整 |
| 935 | 5.46.19 | 2026-10-07 | patch | 分类页网格卡播放主题色环改用元素自身 border 绘制(.recommend-card 是 button，::after 伪元素易受按钮内部盒裁剪/相邻卡片遮挡导致右侧环缺失)，作用域 .category-content .recommend-grid，加 z-index 防御 |
| 934 | 5.46.18 | 2026-10-07 | patch | 分类页网格卡片缩小(minmax 85->76px, 图标 40->36px, padding 收紧) + 间距 gap 10->14px，作用域仅 .category-content .recommend-grid |
| 933 | 5.46.17 | 2026-10-07 | patch | Tier2-① 流事件驱动即时重连：为 audioPlayer 绑定 error/ended/waiting/playing 响应式监听器，audio 出错/直播断连(ended)即调用 _reconnectStream 立即重连(优先 BR_FAILOVER.trySwitch 旋转出口，无出口则复位容灾集重解析主出口)，把掉线恢复延迟从看门狗的 15-30s 降到近秒级；含 2.5s 防抖与切换锁/暂停护栏。 |
| 932 | 5.46.16 | 2026-10-07 | patch | P4 精确收尾：stations 镜像改为只读（getter-only），BRState.setStations 直接写全局词法 stations（station-media.js 顶层 let），灭 window.stations= 直写，三共享态（stations/favorites/_currentDisplayList）统一为只读镜像。新增 tests/brstate.test.js（9 项 vitest，锁死引用不断裂不变量，对应记忆 37265186/49952152/74676084）。 |
| 931 | 5.46.15 | 2026-10-07 | patch | 修复分类页网格卡播放主题色环右侧被遮挡：inset 阴影改 ::after 覆盖层 + 按钮卡加 appearance:none |
| 930 | 5.46.14 | 2026-10-07 | patch | 清理 _playlistLockedByClick 死标志（10 处 =true 写 + 1 处 =false 初始化，跨 6 文件全删；关联注释改写为'不卡旧栏目'设计意图）。该标志全仓零读取，纯去代码异味，无行为变化。 |
| 929 | 5.46.13 | 2026-10-07 | patch | P4 去 shim：favorites / _currentDisplayList 的 window 镜像改为只读 getter（剥除已死 setter，_currentDisplayList 的 pushDisplayListToNative 副作用已于 P3 迁至订阅）；stations 保留 setter（setStations 依赖其重赋值词法变量）。window.favorites=/window._currentDisplayList= 直写归零。 |
| 928 | 5.46.12 | 2026-10-07 | patch | P3 去隐式副作用：setDisplayList 内的 pushDisplayListToNative 硬编码副作用改为订阅 displaylist 事件（window.BRState.subscribe('displaylist', pushDisplayListToNative)），写操作与副作用解耦。 |
| 927 | 5.46.11 | 2026-10-07 | patch | P2 灭引用断裂：setFavorites/setDisplayList 改为原地调和（保留数组引用、就地改内容，v===cur 防自引用）；user-auth.js 两处裸 favorites.length=0+push.apply 手动变异收口到 BRState.setFavorites。灭记忆 37265186/49952152/74676084 类引用孤儿。 |
| 926 | 5.46.10 | 2026-10-07 | patch | 统一分类卡与推荐卡尺寸；移除 content_type 死面板(服务端) |
| 925 | 5.46.9 | 2026-10-07 | patch | 共享状态逻辑收权：BRState 升格为 stations/favorites/_currentDisplayList 唯一写入口+通知中枢（subscribe/_emit）；station-data.js 补 stations setter；12+2+9 处裸重赋值收口到 BRState.setX。零行为变化，为 P2 原地调和灭引用断裂打底。 |
| 924 | 5.46.8 | 2026-10-07 | patch | 架构深化 B/C：station-manager.js(8891行) 拆为 8 个 module（station-media/player-page/data/share/categories*），15 个 PlayerCore 透传薄层集中到 station-media.js |
| 923 | 5.46.7 | 2026-10-07 | patch | 前端架构深化 D/A/E-core：抽 isFavorite/resolveStreamUrl 灭~90处复制；显式 store(BRState) 取代 window.__BR eval 桥；_currentDisplayList 副作用经 pushDisplayListToNative 显式化 |
| 922 | 5.46.6 | 2026-10-07 | patch | 修复本地/全球热播排序：本地热播统一为本国口径（不再退化为他国语言台）；热播覆盖层异步刷新死分支改为检测打开的覆盖层实时重渲染 |
| 921 | 5.46.5 | 2026-10-07 | patch | 「我的-使用帮助」重写为 8 章 33 条，覆盖收藏分组/耳机换台/定时关闭/播放态标识/收听历史等升级，并补充 Google Play 下载方式 |
| 920 | 5.46.4 | 2026-10-07 | patch | fix(theme): 分类/推荐等卡片播放中主题色环被 connecting 呼吸动画覆盖导致不完整，将连接中/暂停态阴影限制在非播放态，确保 playing 始终显示完整实心环 |
| 919 | 5.46.3 | 2026-10-07 | patch | fix(theme): 分类/发现页卡片对齐推荐页基线（国旗 emoji 取代国家代码、延迟圆点改用 delay-* + ●、统一 station_name 兜底） |
| 918 | 5.46.2 | 2026-10-07 | patch | fix(theme): 收藏页全部电台播放中主题色环被 #favGrid 基础 box-shadow 优先级覆盖，提升环规则特异度修复 |
| 917 | 5.46.1 | 2026-10-06 | patch | fix(theme): 修复收藏页正在播放的电台无主题色内环——_buildStationCard 的播放态判定改用权威 playingStationRef()(原仅比对 window.stations[currentStationIndex]，导致从分类/API 收藏、经 playStationByUrl 播放的台在收藏页整页重绘后丢失 .playing)；同步惠及所有 .station-card 页面 |
| 916 | 5.46.0 | 2026-10-06 | minor | feat(theme): 分类/探索网格卡与搜索结果卡的播放中状态复用与推荐卡一致的主题色内环（box-shadow inset 0 0 0 2px var(--primary)），使各页面正在播放的电台卡片均以主题色清晰标识 |
| 915 | 5.45.2 | 2026-10-06 | patch | 修正累计收听时长排序：我的页收听历史Top10/我的收听Top5改按全时段累计时长降序（后端 top-stations 新增 mode=total），管理后台用户表累计时长列改按原始秒数排序且计数列首次点击默认降序 |
| 914 | 5.45.1 | 2026-10-06 | patch | 收藏页「全部电台」分组更名为「全部收藏」（英文 All Favorites），同步更新相关提示文案 |
| 913 | 5.45.0 | 2026-10-06 | minor | 收藏页分组按组切换：点分组内电台→耳机/通知栏换台范围变为该分组 |
| 912 | 5.44.13 | 2026-10-06 | patch | 修复推荐页各栏目里未点播过的电台耳机/蓝牙换台切过去没声音：URL 路由前缀只剥一层，getAudioUrl 的 exoplayer://tencent://https://… 被 playDirectUrl 原样存成 station.url，下次再拼前缀 → exoplayer://tencent://tencent://…，原生 AudioInterface.buildUrl 的 tencent:// 分支把 'tencent://https://…' 当真实地址拼代理 → 必然失败 → 静默无声（本地热播的台都在 window.stations 里故正常）。修复：统一剥净 exoplayer:// + direct:// / tencent:// —— player-core 的 _playDisplayEntryByUrl/_resolveStationUrlById/新增 _normalizeRoutePrefix（播放列表归一化），station-manager 的 playStationByUrl/playDirectUrl/getAudioUrl 入口治理（含已持久化脏 url 兜底） |
| 911 | 5.44.12 | 2026-10-06 | patch | 修复推荐页所有栏目耳机/蓝牙换台失效：displayStations 三处守卫误用 currentLanguage（恒为语言名）导致判定失效，推荐页点栏目电台后被全量列表覆盖换台范围；改为 _currentPage 判定，并将 _currentPage 初值置空以免冷启动首个 displayStations 被误跳过 |
| 910 | 5.44.11 | 2026-10-06 | patch | 修复未播放收藏经耳机/蓝牙换台切不到：_isActualFavorite 增加 url/uuid/name 语义兜底（云同步换对象致引用失配）；pushPlaylistToNative 不再强制「必须是收藏」才补解析；favorites-synced 后按最新 favorites 重建 _currentDisplayList |
| 909 | 5.44.10 | 2026-10-06 | patch | debug: 增强 [pl-debug] 诊断——逐条打印服务器解析的请求URL/HTTP状态/是否拿到url，以及 pending 命中数与 uuid |
| 908 | 5.44.9 | 2026-10-06 | patch | fix: 播放列表/点击/批量补解析均改走服务器数据库端点 /api/v1/stations/{uuid}，不再连 radio-browser |
| 907 | 5.44.8 | 2026-10-06 | patch | fix: pushPlaylistToNative 推前对 url-less 收藏异步补解析再 setPlaylist (方向B) + buildFavoritesDisplayList 纳入空壳 |
| 906 | 5.44.7 | 2026-10-06 | patch | debug: instrument pushPlaylistToNative/buildFavoritesDisplayList with [pl-debug] logs (temporary) |
| 905 | 5.44.6 | 2026-10-06 | patch | 收藏页点击分组内电台时，耳机/通知栏换台列表以该分组为单位在组内环绕 |
| 904 | 5.44.5 | 2026-10-06 | patch | 收藏页单行卡片左侧拖拽按钮预留 40px 内边距，避免与电台图标重叠 |
| 903 | 5.44.4 | 2026-10-06 | patch | 修复收藏分组卡片布局：与全部电台统一横向 flex 及信息顺序 |
| 902 | 5.44.3 | 2026-10-06 | patch | 分组数量徽标移至头部最右端，与全部电台对齐 |
| 901 | 5.44.2 | 2026-10-06 | patch | 移除收藏页电台筛选功能 |
| 900 | 5.44.1 | 2026-10-06 | patch | 自定义分组卡片布局与全部电台一致（单列flex） |
| 899 | 5.44.0 | 2026-10-06 | minor | 收藏分组：卡片改为行式+左侧拖拽钮；拖到全部电台移出本组、拖到其它组加入；去掉管理模式，保留重命名/解散；长按取消收藏并从所有分组消失 |
| 898 | 5.43.4 | 2026-10-06 | patch | 收藏页三项优化：1)筛选栏移入「全部电台」分组下(网格之后)；2)全部电台长按切换电台收藏状态(toggle)；3)拖拽电台到视口顶/底边缘时自动滚动容器以露出被遮挡的分组 |
| 897 | 5.43.3 | 2026-10-06 | patch | user-auth.js 跳过登录标记读取逻辑与 index.html 对齐（'1' 升级为时间戳+3天TTL），修复访客每次启动重复弹登录卡 |
| 896 | 5.43.2 | 2026-10-06 | patch | 收藏页筛选栏仅在「全部电台」展开时显示：筛选针对的是收藏全集、结果也只被「全部电台」网格消费，展开自定义分组时该网格已折叠，筛选栏点了没有任何可见变化（死控件），故不再渲染；筛选状态本身保留，回到「全部电台」时选中态与结果照旧 |
| 895 | 5.43.1 | 2026-10-06 | patch | 分组内移出电台改为「管理模式」：去掉卡片右上常驻的黑色 × 圆钮（4 列小方块网格里最扎眼且易误触），改为点分组头部「编辑」进入管理模式后整块方块即移出热点；重命名/解散同步收进管理模式，平时头部更简洁 |
| 894 | 5.43.0 | 2026-10-06 | minor | 收藏页分组重构：「全部电台」纳入同一手风琴可折叠；分组列表上移至「全部电台」之上（＋新建分组同处区块头），便于拖拽入组；修复点击分组名称无法展开（头部缺 data-group-id，委托取到 null）；拖拽入组后保持「全部电台」展开便于连续操作 |
| 893 | 5.42.1 | 2026-10-06 | patch | 修复收藏页滚动被拖拽抢占：改为长按350ms才进入拖拽，普通滑动完全放行；「＋ 新建分组」按钮常驻并右端显示 |
| 892 | 5.42.0 | 2026-10-06 | minor | 新增收藏页电台分组功能（本地 localStorage，支持新建/重命名/解散/触摸拖拽入组，可多组归属） |
| 891 | 5.41.18 | 2026-10-06 | patch | 定时关闭倒计时框移至播放栏上方屏幕左侧(纯前端热更,APK仍890) |
| 890 | 5.41.17 | 2026-10-06 | patch | 定时关闭失效修复:原生侧增加setSleepTimer兜底,熄屏后由前台音频服务真正停止播放 |
| 889 | 5.41.16 | 2026-10-05 | patch | 收藏页未播放的云收藏耳机:通知栏切不到:改用App自有后端/me/favorites回填url-less收藏的播放地址 |
| 888 | 5.41.15 | 2026-10-05 | patch | TODO: 填写改动摘要 |
| 887 | 5.41.14 | 2026-10-05 | patch | fix: 收藏页耳机/蓝牙换台不全——upload 自动同步上传后回拉云端完整(s.* 含url)并合并回填本地 url-less 收藏；收藏同步后若在收藏页立即重推完整列表给原生(原生 skip 跳过 url 空台) |
| 886 | 5.41.13 | 2026-10-05 | patch | fix: 修复收藏页播放列表只含部分台——云端收藏同步时按 id/name/station_uuid 回填服务端完整数据(含url)；byuuid 解析优先用 station_uuid 并改用UUID格式校验；next/prev 落到无url条目时按 station_uuid 现解析再播放 |
| 885 | 5.41.12 | 2026-10-05 | patch | fix: 云同步收藏(仅id无url)按radio-browser byuuid解析播放地址，补全后纳入播放队列/可耳机换台 |
| 884 | 5.41.11 | 2026-10-05 | patch | 修复云端收藏(id 形态, 无 url)未进入耳机换台播放列表: enrichFavorites/buildFavoritesDisplayList/_findBuiltinFavMatch 原按 station_uuid/id 精确匹配，但云端收藏用 id、内置台用 station_uuid 字段名不一致，导致反查全落空。新增 _uuidMatch 把 id/station_uuid/stationuuid/station_id 视为同一标识双向匹配，并让 _getBuiltinFavIndex 双向建索引，使云收藏 id=X 与内置台 station_uuid=X 也能命中补全 url |
| 883 | 5.41.10 | 2026-10-05 | patch | 修复云端同步收藏(仅 station_uuid、无 url)不进入耳机换台播放列表：enrichFavorites 不再跳过无 url 收藏并按 station_uuid/id 反查 window.stations 补全地址；buildFavoritesDisplayList 对无 url 收藏按 station_uuid/id 反查补全，使收藏页所有可播放电台均进入播放列表 |
| 882 | 5.41.9 | 2026-10-04 | patch | 收藏页真正入口修复：switchCategory 在 category==='favorites' 时无条件把播放列表锁为整份收藏，覆盖分类标签点击/手势/自动跳转(此前只改了 showFavorites 与点击 handler，漏掉最常用的标签入口) |
| 881 | 5.41.8 | 2026-10-04 | patch | 收藏卡片点击：重排收藏后再刷新播放列表，使正在播放的台排第0位、播放列表顺序与视觉一致(cur=0) |
| 880 | 5.41.7 | 2026-10-04 | patch | 收藏页加固：showFavorites 进入收藏页无条件锁定播放列表为整份收藏(不受粘性锁影响)；收藏卡片点击在早退前先设好列表，杜绝边角 case 漏设 |
| 879 | 5.41.6 | 2026-10-04 | patch | 收藏页修复：buildFavoritesDisplayList 不再按内置 stations 成员资格过滤，全部可播放收藏均进入播放列表/耳机换台 |
| 878 | 5.41.5 | 2026-10-04 | patch | 耳机/蓝牙换台健壮性：播放开始即再同步原生播放列表；playNext/Prev 的 displayIdx<0 兜底分支补 _playDisplayEntryByUrl 覆盖非内置台 |
| 877 | 5.41.4 | 2026-10-04 | patch | 修复各栏目播放后未写入播放队列导致耳机/蓝牙换台失效：收藏页移除锁定守卫，新增栏目注册表优先写入全量列表 |
| 876 | 5.41.3 | 2026-10-04 | patch | 合并收藏页重复实现：旧 showFavorites/displayFavoritesList/playFavorite 委托到活跃 _renderFavoritesPage |
| 875 | 5.41.2 | 2026-10-04 | patch | 修复收藏页播放未写入播放列表导致切换/换台无效 |
| 874 | 5.41.1 | 2026-10-04 | patch | 收藏筛选栏暗色柔和配色 + 语言归一到 ISO 639-1 标准名 |
| 873 | 5.41.0 | 2026-10-04 | minor | 收藏页分类筛选：音频类型(综合/音乐/新闻访谈)+动态前5语种 |
| 872 | 5.40.25 | 2026-10-03 | patch | 修复浮动播放页(SPP)下滑收起失效：v5.40.3 引入的 grabber 手势 clamp(if dy>0 dy=0) 把下滑位移强制归零，而 SPP 是底部抽屉、下滑才是自然收起方向，导致下滑收起失效。现移除 clamp 恢复 grabber 下滑/上滑收起；body 区域扩展为 顶部下滑 或 底部上滑 皆可收起，并记录激活方向避免内容一屏时 atTop/atBottom 同时成立误退出 |
| 871 | 5.40.24 | 2026-10-03 | patch | 修复推荐栏目(全球热播/猜你喜欢等)耳机换台跳过外语台：播放列表自包含——推原生时外语台直接采用自身电台对象(url/name/favicon)而非依赖 window.stations(仅含当前语言全部电台)，避免变空壳被跳过；web/原生换台对外语台回退 playStationByUrl 按对象播放 |
| 870 | 5.40.23 | 2026-10-03 | patch | 换台列表改称播放列表：播放列表=栏目完整列表（仅剔不可用，不做语言/搜索/收藏筛选）；列表视图点击取该栏目完整源而非渲染筛选子集；收藏页整体一个列表(点击收藏→全量收藏)；推荐板块仍用完整_peekStations；保留仅点击更新机制 |
| 869 | 5.40.22 | 2026-10-03 | patch | 新增点击锁定：换台列表仅在用户主动点击栏目电台后写入，浏览/数据刷新(列表渲染、收藏页)不再覆盖已锁定列表；列表/搜索/收藏等扁平列表点击兜底为当前可见列表 |
| 868 | 5.40.21 | 2026-10-03 | patch | 换台列表不再做语言筛选：移除 station-renderer 中写入 _currentDisplayList 前的语言过滤，直接复制当前栏目(显示列表)电台 |
| 867 | 5.40.20 | 2026-10-03 | patch | 修复推荐网格板块(如猜你喜欢)点击不更新换台列表：该板块不经_mountPeek挂载、无_peekStations，现回退取板块内卡片 |
| 866 | 5.40.19 | 2026-10-03 | patch | 换台列表改为仅点击栏目内电台才更新：移除浏览时自动聚合各栏目并集，仅点击某栏目电台才把换台列表替换为该栏目 |
| 865 | 5.40.18 | 2026-10-03 | patch | 换台列表按栏目聚合：点栏目内电台即替换换台列表为该栏目；推荐页浏览态聚合各栏目并集 |
| 864 | 5.40.17 | 2026-10-03 | patch | 登录用户开机自动播放恢复 + 冷启动等待事件驱动优化 |
| 863 | 5.40.16 | 2026-10-03 | patch | 修复冷启动自动播放后播放栏与浮动播放页不联动：移除 playStation 中 exoplayer 图标分支误加的 return（它跳过了 _startExoPlaybackCheck，导致迷你条/SPP 不更新） |
| 862 | 5.40.15 | 2026-10-03 | patch | 修复冷启动自动播放：playStation 对 exoplayer:// 目标耐心等待 RadioPlayer bridge 注入(超时5s->15s)，超时不降级 Web Audio 分支(原生 WebView 无法播网络电台致静默失败) |
| 861 | 5.40.14 | 2026-10-03 | patch | 彻底移除 RadioService.play 的同URL幂等 return（恢复5.39.0行为），确定性修复冷启动自动播放被静默吞掉；废弃脆弱的静态标记换台窗口守卫方案 |
| 860 | 5.40.13 | 2026-10-03 | patch | 修复5.40.x原生play()同URL幂等短路吞掉自动播放：play()幂等加换台短窗口守卫，仅换台二次play跳过重建，自动播放/点击同URL正常播放 |
| 859 | 5.40.12 | 2026-10-03 | patch | TODO: 填写改动摘要 |
| 858 | 5.40.11 | 2026-10-03 | patch | TODO: 填写改动摘要 |
| 853 | 5.40.6 | 2026-10-02 | patch | 修复换台列表不跟随当前列表：window 与 BR(window.__BR) 两套 _currentDisplayList 从未打通，导致原生蓝牙/通知栏换台及 WebView 上下首始终停在首播旧列表 |
| 852 | 5.40.5 | 2026-10-02 | patch | TODO: 填写改动摘要 |
| 851 | 5.40.4 | 2026-10-02 | patch | TODO: 填写改动摘要 |
| 850 | 5.40.3 | 2026-10-02 | patch | 原生换台回调走完整playStation流程(修复断链);换台列表1:1对齐;RadioService同URL幂等防双播;清理工作树未提交改动一并部署 |
| 848 | 5.40.1 | 2026-10-02 | patch | 原生换台: 黑屏蓝牙 next/prev 即时生效（持有视图列表直控 ExoPlayer） |
| 847 | 5.40.0 | 2026-10-01 | minor | feat(theme): 暗色模式下顶栏/底栏随主题色变化（color-mix 派生主色混入深色基底），其他主题也能像国庆红金一样染色顶栏；底栏顶部高光改用主题色 |
| 846 | 5.39.0 | 2026-10-01 | minor | feat(theme): 新增国庆红金主题(guoqing) + 10/1-10/7 自动启用（节后还原、可手动覆盖）；头部红→金渐变、灯笼点缀、金边播放态 |
| 845 | 5.38.19 | 2026-09-29 | patch | fix(auth): 修复已登录老用户打开 App 时自动播放不触发（认证成功/超时/网络异常三分支遗漏 _autoFilterByLocale 调用） |
| 844 | 5.38.18 | 2026-09-29 | patch | fix(fetch): 修复新增判定查询 uuid=text 类型错误导致事务中止、新电台写入全失败；upsert 用 savepoint 隔离单行失败并不再误计为新增 |
| 843 | 5.38.17 | 2026-09-28 | patch | minSdkVersion 22->24 以满足 Google Play 自动保护功能要求 |
| 842 | 5.38.16 | 2026-09-28 | patch | 主页与浮动页淡底纹统一改为跟随主题变量 --primary-rgb |
| 841 | 5.38.15 | 2026-09-28 | patch | 浮动页即将播放小标题橙色改品牌红(含暗色) |
| 840 | 5.38.14 | 2026-09-28 | patch | 浮动页即将播放时间标签橙色改品牌红(含暗色) |
| 839 | 5.38.13 | 2026-09-28 | patch | 修正浮动页动作按钮浅色基样式(去背景+品牌红) |
| 838 | 5.38.12 | 2026-09-28 | patch | 底部播放条右端箭头对齐收起按钮品牌红样式 |
| 837 | 5.38.11 | 2026-09-28 | patch | 浮动播放页主题色对齐主页品牌红+去5按钮背景 |
| 836 | 5.38.10 | 2026-09-28 | patch | 播放条宽度不超页面(box-sizing)+播放按钮去圆形背景 |
| 835 | 5.38.9 | 2026-09-28 | patch | 播放条边缘改为模糊光晕(去除硬描边) |
| 834 | 5.38.8 | 2026-09-28 | patch | 播放条背景改为浅灰绿(亮)/深灰绿(暗) |
| 833 | 5.38.7 | 2026-09-28 | patch | 播放条图标左间距+展开箭头向上+通知栏图标对齐本地固化 |
| 832 | 5.38.6 | 2026-09-28 | patch | 移除克莱因蓝主题选项 |
| 831 | 5.38.5 | 2026-09-28 | patch | 底部播放条+SPP从底滑入 |
| 830 | 5.38.4 | 2026-09-27 | patch | SKIP_KEY 3天冷却：跳过后3天内不弹登录卡，到期重新引导；旧 brLoginSkipped='1' 标记永久有效 |
| 829 | 5.38.3 | 2026-09-27 | patch | 猜你喜欢历史电台口径改为近7天累计时长Top6（单次封顶2h），前端匿名兜底同步 |
| 828 | 5.38.2 | 2026-09-27 | patch | 修复热更半残态：新增minApkCode门禁；含原生发版不发zip且禁用热更；apkCode显式字段同源 |
| 827 | 5.38.1 | 2026-09-27 | patch | merge-device: 过滤孤儿电台行避免外键冲突导致并入整笔失败; 设备兜底常听排除无主电台 |
| 826 | 5.38.0 | 2026-09-27 | minor | 常听口径对齐 recommendation.py（近一年+时长对数+30天半衰期衰减），并新增 /me/history/merge-device 把设备匿名收听历史幂等并入账号，修复老用户「常听」不匹配 |
| 825 | 5.37.13 | 2026-09-27 | patch | Web 出口链改为 CF 优先（CF Worker → 主代理 → 直连 → 明文），可用 BR_EXIT_PRIORITY 一键回滚 |
| 824 | 5.37.12 | 2026-09-27 | patch | fix(native): RadioService 的 MIME 声明改为在 play() 之前赋值——原先 play() 内部读到的是上一个台的 MIME，media3 在 MIME 非空时只按 MIME 判定（不看 URL 后缀），导致 HLS 台→非HLS 台切台时把 mp3 字节当 playlist 解析而失败（实测凤凰卫视→德云社标红） |
| 823 | 5.37.11 | 2026-09-27 | patch | Web端国内直连白名单统一走 stream-router 单一真源(window.isDomesticDirectUrl)，消除 station-manager/proxy-config 残留内联正则；补齐 http 音频直连失败学习表盲区(brShouldProxyDirect) |
| 822 | 5.37.10 | 2026-09-27 | patch | 修复 CF Worker 出口地址：code821 包内仍为未绑定的 cfproxy.breezeradio.com.cn（实测必然失败），改为已绑定并实测可用的 proxy.breezeradio.com.cn（200 台真实电台实测 96.0% 可达） |
| 821 | 5.37.9 | 2026-09-27 | patch | 国内电台直连白名单收敛为单一真源：Java 端新增 AudioInterface.DOMESTIC_DIRECT_HOSTS，JS 端新增 stream-router.js 的 DOMESTIC_DIRECT_HOSTS/window.isDomesticDirectUrl，RadioService 与 station-manager.js 改为直接委托，消除四处副本漂移（814/816/819 三次同源事故的根因）；并重建 APK，首次把 815~820 全部改动打进安装包（此前线上 APK 仍是 817/5.37.5，原生改动从未进包）。 |
| 820 | 5.37.8 | 2026-09-27 | patch | 代理 /proxy/audio 实时透传：去掉 httpx chunk_size=65536 的 64KB 累积（64kbps 无限流实测每 8.1s 才转发一坨 64KB），修复卡顿/无声/读超时 |
| 819 | 5.37.7 | 2026-09-26 | patch | 修复APP端国内非HLS电台被默认强制走主代理导致无声：https+国内白名单源改走直连（与网页端一致） |
| 818 | 5.37.6 | 2026-09-26 | patch | 备用电台换源：RTL2 / RTL France / 100% NL / Amor CDMX 四台失效源站地址正式换源（数据库+builtin_stations.json+stations_data.js 三处同步，URL_FIXES 保留作老客户端兜底） |
| 817 | 5.37.5 | 2026-09-26 | patch | 原生容灾链重构：直连优先必带主代理兜底（放宽兜底构建条件，国内台直连失败不再静默死）+ 新增直连失败主机表 DirectFailHosts（对齐 Web br_direct_fail_hosts，被墙 host 下次直接走主代理）+ CF Worker 从 App 降级链摘除 |
| 816 | 5.37.4 | 2026-09-26 | patch | 修复APP端蜻蜓FM系(qingting.fm)电台无法播放：移除814加入 needProxy/isDomesticStreamUrl 的 qingting.fm 直连白名单，恢复走代理（Web端因CORS受限本就强制走代理，两端策略统一；qtfm.cn 保留直连） |
| 815 | 5.37.3 | 2026-09-26 | patch | BBC World Service 直连白名单：stream.live.vc.bbcmedia.co.uk 加入 FOREIGN_HLS_HOSTS（AudioInterface.java / RadioService.java / www/stream-router.js 三处同步） |
| 814 | 5.37.2 | 2026-09-26 | patch | 清晨/怀集等 qingting http 电台 Mixed Content 修复：WebView getAudioUrl 白名单http音频走主代理/非白名单升https；原生 AudioInterface buildUrl 与 RadioService 容灾 http→https 升级；两端白名单统一补 qingting.fm |
| 813 | 5.37.1 | 2026-09-26 | patch | 修复CF Worker死出口(降链尾)与HLS出口容灾缺口(全HLS台生效+新增CORS域) |
| 812 | 5.37.0 | 2026-09-25 | minor | 白名单国外 HLS 台出口链由「CF Worker 优先」改为「直连优先→CF Worker→主代理」（腾讯云实测 6 个 host 直连 6/6 可用且多数最快）；HLS(MSE) 新增起播出口容灾（8s 看门狗 + 致命 networkError 逐级换出口）；修复原生 RadioService.play() 清空 fallbackProxyUrl/fallbackCfWorkerUrl 导致容灾链失效的 bug |
| 811 | 5.36.11 | 2026-09-25 | patch | FOREIGN_HLS_HOSTS 国外 HLS 源站白名单 → CF Worker 首选出口 + Web/Native 双端 3 级容灾链（CF Worker→主代理→直连） |
| 810 | 5.36.10 | 2026-09-25 | patch | Web端海外台直连优先(BBC等直连0.8s，省去代理20s+耗时)；新增启动看门狗与卡顿切换容灾出口 |
| 809 | 5.36.9 | 2026-09-25 | patch | 备用CF Worker地址从死链修复为真实workers.dev地址 |
| 808 | 5.36.8 | 2026-09-24 | patch | 修复历史页面无法通过滑动进入的问题 |
| 807 | 5.36.7 | 2026-09-24 | patch | 新增4个蓝色主题：信任蓝/克莱因蓝/电光蓝/皇家蓝 |
| 806 | 5.36.6 | 2026-09-24 | patch | 摘除已停用的 Render 备用代理出口（www/服务端/Android 同步） |
| 805 | 5.36.5 | 2026-09-24 | patch | 猜你喜欢改为「常听 6 个 + AI 推荐 6 个」（原 8+4），并升缓存版本废弃旧缓存 |
| 804 | 5.36.4 | 2026-09-24 | patch | ①补齐 803 半成品热更（站点根目录 station-history.js/sw.js 未同步、清单未写），并以新版本号强制刷新 CDN 缓存键；②上线服务端 api_server.py：旧客户端非法 JSON body 兜底中间件 + played_at 补时区偏移；③构建并发布含 RadioService 原生修复的 APK |
| 803 | 5.36.3 | 2026-09-24 | patch | 修复APP端收听历史上报全部422导致历史记录缺失：原生body引号转义错误；服务端增加旧客户端非法JSON兜底；历史时间补时区偏移 |
| 802 | 5.36.2 | 2026-09-23 | patch | 导航重排：顶部改为 推荐/收藏/分类/历史（历史页复用顶栏并高亮），底部改为 主页/搜索/下载/我的；原顶部"搜索"改为底部独立探索页（新增 #pageExplore 容器，保留语言/地区/分类筛选），分类磁贴"查看更多"同步跳转；修复历史页/探索页与主页内容叠加、下拉刷新与后台刷新误渲染主页等问题 |
| 801 | 5.36.1 | 2026-09-22 | patch | 修复 8ecc881 引入的启动图标损坏：前景层被替换为纯白圆盘/背景变玄色，回退 25 个 mipmap launcher 资源至 5.34.6 基线（品牌红自适应图标） |
| 800 | 5.36.0 | 2026-09-21 | minor | 新增可选配色方案：天水碧/朱砂/竹青/秋香/玄色 |
| 799 | 5.35.0 | 2026-09-21 | minor | 新增可选配色方案：天水碧/朱砂/竹青/秋香/玄色 |
| 798 | 5.34.6 | 2026-09-21 | patch | 修复 APK 已是最新时「下载 APK」入口整卡消失：版本更新卡新增常驻「重新下载安装包」入口 |
| 797 | 5.34.5 | 2026-09-21 | patch | 修复 APP 内点「下载安卓 App / 版本更新」完全无反应：window.open 在 Capacitor WebView 下静默失败，改为优先调用原生下载桥 RadioPlayer.download（DownloadManager，通知栏可见进度），无桥时降级为 <a> 导航触发 Bridge.launchIntent 打开系统浏览器；nginx 为 .apk 补 default_type application/vnd.android.package-archive 与 Content-Disposition；原生 DownloadManager 显式 setMimeType 包 MIME；下载文件名改纯 ASCII（DownloadManager 对非 ASCII subPath 的 percent-encode 行为跨 ROM 不一致且失败静默） |
| 796 | 5.34.4 | 2026-09-21 | patch | 修复APP内下载APK无反应(window.open在Capacitor WebView静默失败):改为原生DownloadManager下载+导航兜底,nginx补APK MIME |
| 795 | 5.34.3 | 2026-09-21 | patch | 修复圆形图标内容被裁切（内容缩到官方安全区33dp，零裁切） |
| 794 | 5.34.2 | 2026-09-20 | patch | 图标抓取：_ascii_url 去掉 ASCII 快路径，路径/查询一律 percent-encode（修 10 条含空格/引号 URL 漏记账）；_http_get 显式捕获 http.client.HTTPException（InvalidURL 既非 OSError 也非 ValueError，此前逃逸致台账少行） |
| 793 | 5.34.1 | 2026-09-20 | patch | 图标抓取判定修复：终态证据跨三出口累积，消除 render 502 掩盖源站 4xx 导致的 2633 条误判可重试；URL 非 ASCII 规范化，修复整条任务崩溃 |
| 792 | 5.34.0 | 2026-09-19 | minor | TODO: 填写改动摘要 |
| 791 | 5.33.3 | 2026-09-19 | patch | 推荐页初访默认展开栏目由「猜你喜欢」改为「本地热播」：_buildRecommendSection 新增 defaultExpand 参数输出 data-default-expand=1，本地热播栏目带上该标记；推荐页折叠状态存储键由 brRecommendCollapsedV2 升为 V3，使已访问过的老用户不再被旧折叠状态遮蔽新默认项；本地热播因无数据未渲染时，_enableAccordion 自动回退到 DOM 首个栏目，不会出现全折叠空屏 |
| 790 | 5.33.2 | 2026-09-19 | patch | 收听时长口径二次收紧与原生侧治本：单会话硬上限由 6h 统一为 2h（Web MAX_LISTEN_SESSION_SEC、server MAX_LISTEN_DURATION_SEC），「还在收听吗」二次确认阈值由 4h 提前到 1h；Android 原生上报彻底改为媒体口径（ExoPlayer onIsPlayingChanged 按播放片段累加 playedMs，取代 System.currentTimeMillis()-playStartTime 挂钟计时），暂停即结算上报、恢复即重开会话、单会话 2h 封顶 |
| 789 | 5.33.1 | 2026-09-19 | patch | 收听时长虚高修复：客户端改按媒体时钟(timeupdate)累加真实播放时长+单会话6h硬上限，ExoPlayer 由原生上报不再双写；新增4h「还在收听吗」二次确认（无响应180s自动停播）与流失效连续重连超限自动停止；服务端 /api/v2/me/history 与 /listen/log 兜底截断 >6h 时长；历史脏数据已按6h截断并重算用户累计 |
| 788 | 5.33.0 | 2026-09-19 | minor | 分类页音乐组新增「高清无损」磁贴并置顶（后端 /explore 支持 category=lossless 音质筛选） |
| 787 | 5.32.12 | 2026-09-19 | patch | 分类页所有栏目默认折叠（含原首组场景组），点击栏目标题按手风琴规则展开，一次只展开一组，再点收起 |
| 786 | 5.32.11 | 2026-09-19 | patch | favicon 兜底修复：currentSrc 在响应头到达前恒为空，改为可见性判定计时基准，修复挂起源（CF 边缘挂起）永不回退 |
| 785 | 5.32.10 | 2026-09-19 | patch | 修复匿名猜你喜欢出现无名无信息幽灵电台：历史补 url/favicon/countrycode、反查失败丢弃、卡片渲染硬校验、兴趣标签字段修正 |
| 784 | 5.32.9 | 2026-09-19 | patch | 推荐页栏目顺序调整：猜你喜欢/本地热播/全球热播/场景歌单/附近电台/新增电台；猜你喜欢、本地热播、全球热播改为卡片网格（每栏 12 个），场景歌单/附近电台/新增电台保持走马灯。**注：783 未单独发布，其 favicon 兜底改动随本版一并热更上线（web-784.zip）** |
| 783 | 5.32.8 | 2026-09-19 | patch | favicon 兜底增强：全站图标统一走 _faviconImgTag，CF 挑战/请求挂起源自动回退 app-icon.png，失败源域名 24h 内不再重复请求 |
| 782 | 5.32.7 | 2026-09-19 | patch | 通知栏图标根治修复：图标代际作废在途任务 + base64 通道归属校验 + 图标获取三级出口（手机直连→腾讯云→Render 美国出口）+ 跟随 http→https 跳转 + 浏览器 UA/Accept + 按尺寸下采样解码（1533px 大图不再 OOM）+ 代理对图片请求补 Referer/Sec-Fetch 头 + 锁屏封面兜底策略（快速连续切台不再显示上一电台图标/图标延迟，海外源 favicon 出图率修复） |
| 781 | 5.32.6 | 2026-09-19 | patch | 浮动播放页相似推荐恢复原电台卡片样式，修复切台后旧重试链覆盖推荐 |
| 780 | 5.32.5 | 2026-09-19 | patch | 修复浮动播放页相似推荐永久停留在“正在加载电台列表”：加载/空态改用独立状态节点，渲染前惰性重建跑马灯骨架 |
| 779 | 5.32.4 | 2026-09-19 | patch | 推荐页跑马灯：点击非焦点电台起播后按最短路径把该卡转到焦点中心 |
| 778 | 5.32.3 | 2026-09-19 | patch | 修复推荐页跑马灯播放态被 updateStationHighlight 抹除；播放态收敛到 setCardPlayState 单一写入点；乐观 connecting 反馈；走马灯 applyActive 降为 O(1)、reflow 去强制布局、拖动手势轴锁定+吸附；轮询 500ms→200ms |
| 777 | 5.32.2 | 2026-09-19 | patch | 修复推荐页「新增电台」栏目偶尔整栏消失（整栏看不见）：重渲染后请求响应写进已卸载的旧 section 节点，新节点一直 display:none；改为响应回调内取当前节点，并复用已加载列表避免请求风暴 |
| 776 | 5.32.1 | 2026-09-19 | patch | 推荐页栏目优化：1) 全站「活动卡」配色统一为 --primary(#4b7fb3)——相似电台卡边框/光晕/播放条、计数器数字（原 #4f8ef7/#a855f7 紫蓝混色）全部收敛到导航/按钮同色系，收藏星保持 #f59e0b；2) 猜你喜欢固定展示 12 个；3) 附近电台/新电台「更多」按钮移到跑马灯下方最右端（胶囊按钮+计数），移除原「查看全部 ▸」跳搜索页入口；4) 附近电台加载上限 90（30 起步、30 步进） |
| 775 | 5.32.0 | 2026-09-19 | minor | 推荐页「猜你喜欢」栏目改造：网格替换为居中聚焦无限循环跑马灯（新组件 peek-carousel.js + ‹/›按钮/滑动/计数器/焦点卡放大），取消分页；重渲染后保持焦点位 |
| 774 | 5.31.26 | 2026-09-19 | patch | notification icon scaleToFit deformed fix |
| 773 | 5.31.25 | 2026-09-19 | patch | Web修复SW裸条目回退导致老用户拿到旧JS(国内电台无法播放)；Android移除通知栏图标旋转 |
| 772 | 5.31.24 | 2026-09-18 | patch | 附近电台定位修复：定位改用高精度卫星定位(enableHighAccuracy=true)，修复国内网络定位不可用导致 App 内约79%定位失败、退化成 IP 兜底被判到外省；IP 兜底增加跨省复核(历史GPS更新鲜时不采纳跨省IP判定)；失败退避5min到1min、APK内拒绝授权退避24h到30min、超时预算8s到12s；位置与附近电台刷新频率10min到60s(位置未变也重新拉取) |
| 771 | 5.31.23 | 2026-09-18 | patch | 附近电台定位实时化：修复 GPS 结果被写入手动区后永久钉死（异地往返不更新）；GPS 缓存取消，每次启动/回前台重新定位、定位请求 maximumAge=0；历史 from=gps 记录自动作废 |
| 770 | 5.31.22 | 2026-09-17 | patch | 修复网页端 CORS 受限 HLS 电台（凤凰卫视/CNR）代理套代理导致分片 404 无法播放 |
| 769 | 5.31.21 | 2026-09-15 | patch | 通知栏图标播放中持续旋转（帧率放宽到 2s/帧、36°/帧），不再出声即停；App 兜底图标改为解码缓存复用 |
| 768 | 5.31.20 | 2026-09-15 | patch | 修复通知栏图标不及时更新：旋转图标改为当前电台图标（原为App图标每秒覆盖）、补 PRELOAD_ICON/play 的图标URL同步、同URL图标下载去重、图标通道改 startForegroundService |
| 767 | 5.31.19 | 2026-09-15 | patch | 分享页 /live/{uuid} 播放修复：直连不可达主机(BBC)改走服务端代理；修正 Proxy Loader 对已重写 m3u8 的二次套娃；修正 hls.js 传 loader:undefined 导致直连 HLS 静默不请求（新增 scripts/test_live_page_playback.py 回归 4/4 通过） |
| 766 | 5.31.18 | 2026-09-15 | patch | 原生播放全链路失败回调补齐提示与标红；等待超时 15s->25s；autoplay 被拒独立提示 |
| 765 | 5.31.17 | 2026-09-15 | patch | 修复 DEAD_HLS_HOSTS 全局重复声明导致 station-manager.js 整份不执行（首页电台为空） |
| 764 | 5.31.16 | 2026-09-15 | patch | BBC Radio 1 等直连不可达的 HLS 源改走服务端代理播放 |
| 763 | 5.31.15 | 2026-09-15 | patch | 备用电台成功率优化：音频代理瞬时失败重试+上游状态分流(不再统一502)+每源站并发额度；新增失效源站地址修正表(RTL2/RTL France/100%NL/talkSPORT/Amor CDMX)；实测脚本首字节读取窗口改为累计20s，消除慢启动电台被误判 empty_stream。已部署并实测：通过率 89.5%→98.0%(196/200) |
| 760 | 5.31.12 | 2026-09-12 | — | 国内电台播放修复：/proxy/audio 增加 HLS m3u8 分片重写；重建 APK 使 myalicdn 白名单生效 |
| 761 | 5.31.13 | 2026-09-14 | — | — |
| 762 | 5.31.14 | 2026-09-14 | — | — |
| — | 5.31.11 | 2026-09-12 | — | 扩展国内电台直连白名单，新增 myalicdn.com（央视/央广 CDN）修复 CNR-1/CCTV-13 无法播放 |
| — | 5.31.3 | 2026-09-11 | — | — |
| — | 5.31.2 | 2026-09-11 | — | — |
| — | 5.31.0 | 2026-09-11 | — | — |
| — | 5.30.12 | 2026-09-09 | — | — |
| — | 5.30.0 | 2026-09-08 | — | — |
| — | 5.26.4 | 2026-09-07 | — | — |
| — | 5.25.0 | 2026-09-06 | — | — |
| — | 5.24.23 | 2026-09-06 | — | nav: History tab left of Downloads; hot update web-711 |
| — | 5.24.22 | 2026-09-06 | — | nav: move History tab left of Downloads; drop test screenshots |
| — | 5.24.21 | 2026-09-06 | — | — |
| — | 5.24.18 | 2026-09-06 | — | — |
| — | 5.24.17 | 2026-09-05 | — | — |
| — | 5.24.6 | 2026-09-03 | — | — |
| — | 5.24.5 | 2026-09-03 | — | — |
| — | 5.24.1 | 2026-09-02 | — | — |
| — | 5.24.0 | 2026-09-02 | — | — |
| — | 5.22.0 | 2026-09-01 | — | — |
| — | 5.13.4 | 2026-08-11 | — | fix: remove workflow file to fix push |
| — | 5.13.3 | 2026-08-11 | — | fix: remove workflow file |
| — | 5.13.2 | 2026-08-11 | — | — |
| — | 5.11.2 | 2026-08-02 | — | — |
| — | 5.6.5 | 2026-07-28 | — | 补丁版本升级（P0/P1 稳定重构 + 性能优化） |
| — | 5.6.4 | 2026-07-27 | — | P0/P1: 稳定重构 + 性能优化 |
| — | 5.4.4 | 2026-07-27 | — | — |
| — | 5.4.3 | 2026-07-27 | — | — |
| — | 5.4.2 | 2026-07-27 | — | — |
| — | 5.3.6 | 2026-07-26 | — | — |
| — | 5.3.5 | 2026-07-26 | — | — |
| — | 5.3.4 | 2026-07-26 | — | — |
| — | 5.3.3 | 2026-07-26 | — | — |
| — | 5.3.2 | 2026-07-26 | — | — |
| — | 5.3.1 | 2026-07-26 | — | fix: /proxy/audio for FOX News Radio download |
| — | 5.3.0 | 2026-07-26 | — | recording, cache, i18n, styles updates |
| — | 5.1.0 | 2026-07-25 | — | — |
| — | 4.6.0 | 2026-07-24 | — | — |
| — | 4.5.26 | 2026-07-23 | — | 401 auto-login, fix downloadFavorites error handling, add console.error for sync |
| — | 4.5.25 | 2026-07-23 | — | Remove long-press, fix _t missing in mineSyncFavorites |
| — | 4.5.24 | 2026-07-23 | — | pointer-events:none on toast overlay, single document touch handlers |
| — | 4.5.23 | 2026-07-23 | — | Decouple favorite toggle from full re-render, single card DOM removal |
| — | 4.5.22 | 2026-07-23 | — | Long-press moved to document-level delegation |
| — | 4.5.21 | 2026-07-23 | — | Defer displayFavoritesList to rAF to prevent WebView touch corruption on long-press |
| — | 4.5.20 | 2026-07-23 | — | Simplify long-press logic - lpFired marker, no global flags |
| — | 4.5.19 | 2026-07-23 | — | Fix long-press click handler variable mismatch and touchend flag race |
| — | 4.5.18 | 2026-07-23 | — | Element-level long-press fix, remove global _clickBlocked flag |
| — | 4.5.17 | 2026-07-23 | — | Fix WebView long-press lock, _currentPage refactor, favorites flat list |
| — | 4.5.16 | 2026-07-23 | — | Refactor _currentPage separate from currentLanguage, fix long-press lock & favorites page regression |
| — | 4.5.15 | 2026-07-23 | — | Long-press fix, EPG updates, server improvements, i18n tweaks |
| — | 4.5.7 | 2026-07-21 | — | Explore page refinements, i18n fixes, syntax fix, local/global hot renaming |
| — | 4.4.39 | 2026-07-21 | — | Explore page - country+state+category filter replaces others/discover tabs |
| — | 4.4.32 | 2026-07-20 | — | help overlay class fix, network test card, music page lang filter, data refresh mechanism |
| — | 3.43.1 | 2026-07-13 | — | 用户延迟上报、AI描述增强、电台加载优化 |
| — | 3.42.0 | 2026-07-12 | — | — |
| — | 3.39.5 | 2026-07-09 | — | — |
| — | 3.39.4 | 2026-07-09 | — | — |
| — | 3.39.3 | 2026-07-09 | — | — |
| — | 3.39.1 | 2026-07-09 | — | — |
| — | 3.39.0 | 2026-07-09 | — | — |
| — | 3.38.1 | 2026-07-09 | — | — |
| — | 3.38.0 | 2026-07-09 | — | — |
| — | 3.37.0 | 2026-07-09 | — | — |
| — | 3.35.4 | 2026-06-22 | — | — |
| — | 3.35.3 | 2026-06-22 | — | — |
| — | 3.33.0 | 2026-06-07 | — | — |
| — | 3.32.8 | 2026-06-07 | — | — |
| — | 3.32.3 | 2026-06-07 | — | — |
| — | 3.25.0 | 2026-06-05 | — | 更新版本号为 3.25.0 |
| — | 3.24.0 | 2026-06-05 | — | 修复 App 内短链接无法调用服务器 API 的问题 |
| — | 3.22.0 | 2026-06-05 | — | 修复短链接在微信/浏览器中点击无法打开 App 的问题 |
| — | 3.21.1 | 2026-06-05 | — | 优化分享功能，添加分享文字前缀 |
| — | 3.20.0 | 2026-06-05 | — | feat: v3.20.0 login acceleration - verify token before showing main UI |
| — | 3.15.1 | 2026-06-03 | — | 底部按钮改版：收藏/推荐/下载/电台登记 + i18n 翻译修复 + 推荐英文 Suggestion |
| — | 3.5.4 | 2026-05-28 | — | 备份 v3.5.4：AGC 自动增益、首页按钮、信息栏精简、无限滚动修复 |
| — | 3.2.57 | 2026-05-27 | — | 备份 v3.2.57：含字幕翻译功能（含 SubtitleBridge、Whisper 转录、设置开关等） |
| — | 3.2.51 | 2026-05-24 | — | 修复播放异常 + 移除诊断面板和语音搜索 |
| — | 3.2.37 | 2026-05-24 | — | 修复字幕翻译切换不及时 |
| — | 3.2.36 | 2026-05-24 | — | 修复'我的'页面播放后列表不刷新：playStation() 末尾统一刷新 displayFavoritesList() |
| — | 3.2.35 | 2026-05-24 | — | 字幕 Now Playing 更换：中文'倾听世界：'，英文'HEAR THE WORLD: ' |
| — | 3.2.34 | 2026-05-24 | — | 降低 HLS 分段超时：fragLoadingTimeOut 20s->5s，manifest/level 20s->10s，弱网快速跳过坏分段 |
| — | 3.2.33 | 2026-05-24 | — | 彻底修复'我的'页面列表缩短：displayStations()入口加全局守卫(currentLanguage===favorites时直接return)，修复setViewMode()在收藏页面调用displayFavoritesList() |
| — | 3.2.32 | 2026-05-24 | — | 修复天籁之音 HLS 卡顿：改进 HLS.js 错误重试逻辑，网络错误时自动刷新电台 URL（获取新 token），增加指数退避重试 |
| — | 3.2.31 | 2026-05-24 | — | 修复'我的'页面收藏列表缩短问题 (v3.2.31) |
| — | 3.2.29 | 2026-05-24 | — | fix(play): 修复播放中断+HLSError恢复+API重试+file协议manifest处理（v3.2.29） |
| — | 3.2.28 | 2026-05-24 | — | i18n: 修复下载弹窗及缓存管理中的硬编码中文（v3.2.28） |
| — | 3.2.27 | 2026-05-24 | — | i18n: 消除所有硬编码中文字符串（v3.2.27） |
| — | 3.2.22 | 2026-05-24 | — | fix(hls-cache): 修复 HLS 直播流下载停不下来的问题 (v3.2.22) |
| — | 3.2.21 | 2026-05-24 | — | 语言栏右侧加「下载管理」按钮，统一管理缓存音频 |
| — | 3.2.20 | 2026-05-24 | — | fix(web): 修复「我的」页面收藏列表计数不一致；loadFavorites 清理无效条目；displayFavorites 加 null 检查；enrichFavorites 放宽补全条件；版本号升 v3.2.20 |
| — | 3.2.19 | 2026-05-24 | — | fix(web): 语言栏「更多」按钮文字改为「更多语言」；版本号升 v3.2.19 |
| — | 3.2.18 | 2026-05-24 | — | fix(web): 列表/卡片按钮改为固定文字「列表/卡片」，不再动态切换；版本号升 v3.2.18 |
| — | 3.2.17 | 2026-05-24 | — | fix(web): 列表/卡片切换按钮改为文字版「列表/卡片」；版本号升 v3.2.17 |
| — | 3.2.16 | 2026-05-24 | — | fix(web): 缓存播放菜单根据播放状态动态显示暂停/恢复按钮；playCacheStation 支持 forceRestart 参数；版本号升 v3.2.16 |
| — | 3.2.15 | 2026-05-24 | — | fix(web): 去掉电台列表连接状态绿点；收藏星星缩小1/3（20px→13px，卡片16px→11px）；版本号升 v3.2.15 |
| — | 3.2.13 | 2026-05-24 | — | chore: 版本号升 v3.2.13 强制刷新缓存 |
| — | 3.2.12 | 2026-05-24 | — | chore: 版本号升 v3.2.12 强制刷新缓存 |
| — | 3.2.11 | 2026-05-24 | — | fix(web): 恢复 index.html UTF-8 编码 + 版本号升 v3.2.11 |
| — | 3.2.10 | 2026-05-24 | — | chore: 版本号升 v3.2.10 强制刷新缓存 |
| — | 3.2.9 | 2026-05-24 | — | chore: 版本号升 v3.2.9 强制刷新缓存 |
| — | 3.2.8 | 2026-05-24 | — | fix(web): 收藏横幅始终显示，版本号升 v3.2.8 强制刷新缓存 |
| — | 3.1.9 | 2026-05-23 | — | feat(web): CORS 受限域名 HLS 代理 + 版本号升级 v3.1.9 |

> 回填说明：2026-09-14 及以前的记录由 git 提交历史尽力回填。当时未记录 `versionCode`、
> 升级类型与发布方式（热更 / APK），故标记为 `—`；提交信息本身无描述或属早期 GBK 乱码
> 无法还原的，也记为 `—`。此后每条记录由 `bump_version.py` 自动插入，请补全"说明"列。

