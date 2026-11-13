# PLAN：iPhone Duo 双屏手机适配

日期：2026-11-12 · 状态：**待批（P0 未实施，仅方案成文）/ P1 待硬件 / P2 待批**（遵循「设计方向先看方案再拍板」先例；P2 未获批准前不写原生代码）

## 0. 背景与目标

- iPhone Duo = Apple 双屏手机（两块显示），官方规格与 iOS 双显示行为均未确认；本方案按「设备类别」设计（手机机身 + 双显示），不押注具体参数。
- 目标：
  - **G1 主屏**：Duo 主屏上全功能可用，表现等同现有 iPhone（布局不裂、不被遮罩切、无横滚）。
  - **G2 副屏**：默认行为可控——系统镜像或留黑都不算故障；不崩、不花屏。
  - **G3（可选）副屏增值**：副屏放互补内容（极简播放页类）。**需 P1 探针结果 + 用户拍板，默认不做。**
- 非目标：iPad 多任务、可折叠大画幅独立版式、Android 双屏。

## 0.1 术语与口径（统一定义 · 2026-11-12 补充）

- **主屏 / 副屏 = 功能角色，不是物理位置。** 主屏 = 应用跑全功能那块屏（G1，等同现有 iPhone）；副屏 = 另一块屏（系统默认镜像/黑屏=G2，或独立承载内容=G3）。二者**不绑定**「外屏/内屏」等物理位置。
- **严禁把「主屏/副屏」写成或当成「外屏/内屏」。** iPhone Duo 官方规格（形态、哪块是 primary、外/内如何划分）截至本文档**未确认**；且翻盖/折叠类设备常规约定是内屏为主显示、外屏为副，若按直觉套「主屏=外屏」很可能反向。
- **硬件拓扑待 P1 探针回填。** 由 `UIScreen.screens` + 场景观察明确哪块是 primary/secondary 后，再决定是否引入「外屏/内屏」术语及其对应，并标注「待核实」。代码里禁止写死副屏=某块具体物理屏。

## 1. 假设与验证门

| # | 假设 | 验证手段 | 不成立时 |
|---|------|---------|---------|
| A1 | Duo 属手机 device class（非 iPad 类） | 模拟器/真机 UIDevice.userInterfaceIdiom | P2 重新评估 |
| A2 | 两屏各自竖屏，无需横屏版式 | P1 探针（PWA manifest portrait 锁，安装后始终竖屏） | 补横屏断点（预计不会） |
| A3 | iOS 默认副屏行为 = 镜像或应用不可见 | P1 探针：UIScreen.screens.count + 场景观察 | P2 才有意义 |

## 2. 现状盘点（代码证据）

- 方向：PWA manifest.json 声明 portrait 锁；iOS Info.plist 手机竖屏+双横屏、iPad 全向。安装 PWA 后始终竖屏。
  - ⚠️ **勘误（见 §8.3）**：「始终竖屏」只对安装后的 PWA 成立；**iOS 原生壳 Info.plist 允许手机横屏**，横屏是真实存在的姿态，A2 假设不成立。
- 宽屏基础已具备：.app-container / .sticky-header max-width:800px 居中；≥768px 卡片化规则；页高全用 100dvh；viewport meta 已带 viewport-fit=cover。
- Safe-area 已全覆盖：env(safe-area-inset-*) 共 20 处，极简页所有浮层（pl-panel/pl-src/pl-dots/pl-close/pl-hint）与底栏均已计入。
  - ⚠️ **勘误（见 §8.1）**：这 20 处**全部是 `-top`/`-bottom`，左右方向零覆盖**；应更正为「仅上下方向已覆盖」。横屏/挖孔屏右上角会因此被状态栏与摄像头开口遮挡。
- 缺口：
  1. apple-touch-startup-image 是 7 条精确设备 media query（360×780…428×926），**新设备不命中时无匹配启动图**（iOS 退化为纯背景色启动）。
  2. 双屏两层行为无任何数据（Capacitor 单 UIScene、PWA 单窗）。
  3. 极高屏（>926 逻辑高度）无回归记录。

## 3. 分期方案（最小优先）

### P0 主屏不劣化基线（待批后执行 · 纯 www/ · 热更通道）

- **P0.1 启动图兜底**：在 index.html 精确匹配组**之前**插一行不带 media query 的通用兜底（对全部 iPhone 匹配，置于精确组之前；Apple 规则「多个匹配取靠后者」保证精确设备仍用精确图），复用 428×926@3x 的 splash-1284x2778.png（比例 0.4622，与 iPhone 全系 0.461–0.462 同簇，拉伸可忽略）。语义：命中精确项的设备用精确项（靠后的匹配链接优先），未列设备（Duo 等）落兜底。零新资源。
- **P0.2 高屏护网**：探针发现问题才加 @media (min-aspect-ratio: 95/16) 一档，否则 **0 行**（奥卡姆）。
- **P0.3 回归矩阵**：Web 沙箱 390/430/480/768 宽 × 780/844/926/1100 高，主页/探索/极简页：无横滚、浮层不切、无 JS 报错。
- **P0.4（规格公布后）**：补 Duo 精确启动图条目 + patch 升版，M1 收尾。

### P1 双屏行为探针（需硬件 · 零代码）

- Duo 上跑探针脚本，出**一页探针报告**：屏幕数、场景分布、副屏渲染（截图 + 关键值）。报告即 P2 决策输入。

### P2 副屏增值（待批 · 默认不推荐）

- **方向 A（推荐，零新代码）**：接受系统默认（镜像/副屏不可用）。注视主要在一块屏上，双屏同显同一 UI 天然成立；对收听型 App，「双屏互补」边际价值低。
- **方向 B（仅当 P1 探到副屏独立可用 且 用户点名要）**：原生 multi-scene + JS 桥，副屏承载极简播放页（现在播放/节目单/控制）；原生改动，需重建 IPA（build_ipa.sh，--upload 另批）。
- **决策门**：P1 探针报告 → 用户拍板 A/B。

## 4. 里程碑与版本

| M | 内容 | 版本 | 通道 | 批准 |
|---|------|------|------|------|
| M1 | P0.1 兜底启动图 + P0.3 探针（P0.2 视探针结果 0/1 行） | patch +1 | scripts/deploy_sandbox.py（沙箱） | 待用户批准（沙箱通道） |
| M2 | P1 探针报告 | 不升版 | 本地 | 需硬件 |
| M3 | P2 方向 B（若批） | minor | iOS 原生重建 | **用户明确批准** |

## 5. 风险与回滚

- 假设不成立（Duo 实为折叠单屏/iPad 类）：P0 不受影响（本身就是基线护网），P1 探针后改假设与 P2。
- P0 纯前端：回滚 = 上一版热更包，不动原生。
- 双屏 API 未公布（截至本文档）：**不预写任何猜测性原生代码**，增值全部后置到探针之后。
- 主屏/副屏 ≠ 外屏/内屏（2026-11-12 补充）：Duo 硬件拓扑未公布，禁止将功能角色（主/副屏）映射为物理外/内屏或写死具体 screen；对应关系须等 P1 探针用 `UIScreen.screens` 确认后再定，并标注「待核实」。

## 6. 验收口径

- M1 完成：768 宽/1100 高模拟与 390×844 基线三页全部无横滚、无切层、无 JS 报错；未列设备启动出兜底启动图。
- G1/G2 最终验收：Duo 真机全流程（M2 后）。

## 7. 执行记录

- 2026-11-12 M1（用户批「批M1」）：版本 1503/7.1.50，已随 deploy_sandbox 上沙箱（热更 zip web-1503-sandbox，apkCode 1337 不变，旧 APK 热更即可）。
- P0.1 落地：`www/index.html` 启动图组前插入 1 行无 media 兜底（复用 splash-1284x2778.png，零新资源）+ 注释说明「多匹配取靠后者」。
- P0.3 落地：playwright 16 组合矩阵（390/430/480/768 宽 × 780/844/926/1100 高 × 主页/探索/极简页），横滚差全 0、极简页浮层无越界、零 JS 报错；原始证据 `docs/PROBE-iphone-duo-p0-1503.log`。
- P0.2 结论：探针未发现高屏问题，按奥卡姆剃刀 0 行，不预置 media 断点。
- 待办：P0.4 待官方规格（补 Duo 精确启动图）；P1 待硬件探针；P2 仍待批。

- P0.3 落地：playwright 16 组合矩阵（390/430/480/768 宽 × 780/844/926/1100 高 × 主页/探索/极简页），横滚差全 0、极简页浮层无越界、零 JS 报错；原始证据 `docs/PROBE-iphone-duo-p0-1503.log`。
- P0.3 落地：playwright 16 组合矩阵（390/430/480/768 宽 × 780/844/926/1100 高 × 主页/探索/极简页），横滚差全 0、极简页浮层无越界、零 JS 报错；原始证据 `docs/PROBE-iphone-duo-p0-1503.txt`。

## 8. 用户实测显示问题与根因（2026-11-12 晚 · 已诊断 + 已实施修复 + 已本地复测）

### 8.0 口径与数据边界

- 现象来自**用户实测观察**（设备姿态描述为「外屏单显」「横屏状态」）。按 §0.1 口径，这里只记现象，**不把「外屏/内屏」映射为主屏/副屏**；硬件拓扑仍待 P1 探针。
- 复现环境：本地静态服务 + Playwright/Chromium，**桌面 Chromium 的 `env(safe-area-inset-*)` 恒为 0**，故本次只能验证**布局几何**，不能验证 iOS 真机挖孔/状态栏的真实 inset 值 → **标注「待 P1 真机核实」**。
- 原始证据：`docs/PROBE-iphone-duo-landscape-1505.txt`；可复现脚本：`scripts/probe_iphone_duo_landscape.mjs`（4 组视口，mock VIP 打开极简页）。

### 8.1 问题① 单屏显示时右上角被摄像头开口与状态栏信息遮挡

**代码证据（根因）**：
1. `www/index.html:24` `viewport-fit=cover` + `:26` `apple-mobile-web-app-status-bar-style=black-translucent` → 页面内容从 `y=0` 起绘制，状态栏（WIFI/电量/时间）透明浮在内容之上，必须由 CSS 自行避让。
2. **全站 CSS 零处使用 `env(safe-area-inset-left/right)`**（`www/styles.css` 全部 20 处 inset 均为 `-top`/`-bottom`；`www/` 全局检索同结论）。`.sticky-header`（`styles.css:153-172`）只有 `padding-top`，顶栏右侧 `.brand-right` 一直延伸到屏幕右缘。
3. `styles.css:7633-7638`（2026-11-10 A/B 收敛）把顶栏顶部兜底限定在 `@media (max-width: 800px)`；**横屏宽度 844/926 不命中**，回落 `:171` 的裸 `env(safe-area-inset-top)`。实测 `padTop=0px`、`headerH=34`、`brandRight.y=6` → 顶栏内容贴屏幕顶，正好落在状态栏/挖孔带。

**实测**（`landscape-844`）：`padTop=0px padLeft=0px padRight=0px`，`brandRight=(258,6)`，视口 844×390；竖屏 390×844 对照为 `padTop=8px headerH=42 brandRight=(258,14)`。

**结论**：不是 Duo 专属缺陷，是「`black-translucent` + 只避让上下、不避让左右」的**通用横屏/挖孔屏缺陷**，普通 iPhone 横屏同样会触发。§2 写的「Safe-area 已全覆盖」表述不精确，应更正为「仅上下方向」。

### 8.2 问题② 横屏时「我的收藏」横条浮起、遮住电台图标，播放控制键不可见

「我的收藏」所在的横条 = 极简播放页的**切台序列源横条 `.pl-src`**（`pure-listen.js:41,88,504`；`SRC_DEFAULT='recommend-favorites'`，且排序把它固定放第一位）。

**代码证据（根因）**：
1. `.pl-src`（`styles.css:7310`）是 `position:absolute; bottom: calc(env(safe-area-inset-bottom)+72px)`，**脱离文档流**；横屏矮屏时它上浮到内容区中部。
2. `.pl-panel`（`styles.css:7267`）为 `display:flex; flex-direction:column; justify-content:center`，`.pl-viewport`（`:7265`）`overflow:hidden`；竖屏设计高度（`.pl-hero` 300px + `margin-top 52px` + `.pl-ctrls` 78px + `margin-top 40px`）约 470px，**超过横屏视口高 360~428px**，溢出部分被直接裁掉。
3. 全站**无任何横屏 media query**（`www/` 检索 `orientation|landscape` 无命中）；Info.plist 允许手机横屏（见 8.3），因此横屏不是异常态。

**实测**（极简页激活，`plActive=true`）：

| 视口 | `.pl-src` y | 台标 `.pl-dial` | 重叠量 | 播放键 `.pl-ctrls` |
|---|---|---|---|---|
| 390×844 竖屏 | 718 | y=71 h=250 | 0 | y=412 `ok` |
| 844×390 横屏 | 264 | y=72 h=250 | **54px** | y=412 **`CLIPPED`** |
| 926×428 横屏 | 302 | y=77 h=250 | **35px** | y=412 **`CLIPPED`** |
| 780×360 横屏 | 234 | y=72 h=250 | **54px** | y=412 **`CLIPPED`** |

三种横屏尺寸下 `.pl-play` 一律 `CLIPPED`；`.pl-src` 与台标纵向重叠 35~54px。与用户描述逐字吻合。零 JS 报错，属纯布局问题。

### 8.3 对既有假设的冲击（验证门触发）

- `www/manifest.json:7` `"orientation": "portrait"` 只对**安装后的 PWA** 生效；**iOS 原生壳 `ios/App/app/Info.plist:65-70` 手机方向明确包含 `LandscapeLeft` + `LandscapeRight`**。
- 即 **A2「两屏各自竖屏，无需横屏版式」在原生壳上不成立**，§1 验证门已触发，处置栏写的是「补横屏断点」。§2「安装 PWA 后始终竖屏」漏了原生壳分支，需更正。
- 这也解释了为什么 M1 的 P0.3 矩阵（只测 780/844/926/1100 **高**的竖屏）没暴露问题：**矩阵未含任何宽>高的横屏组合**，是回归覆盖缺口。

### 8.4 修复方向（已拍板：方向 1 + 方向 A）

两处方向都有取舍，按「设计方向先看方案再拍板」先给方案，不自行决定；**用户已拍板「保留横屏，纯 `www/` 修复」**，即下列方向 1 + 方向 A（不锁死竖屏、不改 Info.plist / manifest.json、不写原生代码）：

- **问题①**：`方向 1（最小，纯 CSS）` 顶栏/底栏/右上角浮层补 `env(safe-area-inset-left/right)`，并给 >800px 宽补顶部兜底；`方向 2` 改 `apple-mobile-web-app-status-bar-style` 为 `default`（状态栏不透明、内容不再延伸）——但会改变全站状态栏观感。取方向 1。
- **问题②**：`方向 A（最小，纯 CSS）` 新增一条 `@media (orientation: landscape) and (max-height: 500px)`，把 `.pl-src` 改回文档流 + 压缩竖屏尺寸，保证播放键可见；`方向 B` 把 Info.plist 手机横屏去掉、与 manifest 对齐（原生配置改动，需重建 IPA，且等于放弃横屏姿态）；`方向 C` 做真正的横屏双栏版式（新代码最多，违背奥卡姆）。取方向 A。
- 任何选型落地都按 SOP：升版 → 只改 `www/` → 沙箱自测 → 报告 → 等「发放」，**不动生产**。

### 8.5 实施结果（Duo CSS 修复 1507/7.1.54 · 已随 1508/7.1.55 部署沙箱）

**版本**：诊断时真源为 1505/7.1.52；实施前发现工作区已升到 **1506/7.1.53**，但 CHANGELOG 登记的是另一项独立改动「极简播放页系统返回键关闭回主页」（`www/gesture-handler.js`），非本轮产物 → 本次修复独立升 **1507/7.1.54 [patch]**，不复用 1506。`version_sync.py --check` 全部落点一致。

**改动范围（纯 `www/`）**
- 升版派生：`www/index.html`（version meta + 60 处 `?v=` 指纹）、`capacitor.config.json`、`package.json`、`ios/App/App.xcodeproj/project.pbxproj`、`CHANGELOG.md`、`android/version.properties`。
- 实质代码改动仅 `www/styles.css` 末尾一段；未动 JS / HTML 结构 / Info.plist / manifest.json。
- ① 给 `.sticky-header`、`.brand-banner`、`.bottom-nav`、`.bottom-player-bar`、`.pl-panel`、`.pl-src`、`.pl-close`、`.pl-panel-title`、`.pl-dots`、`.pl-hint` 补 `env(safe-area-inset-left/right)`；普通设备 env=0，等价于原值。
- ② 新增 `@media (orientation: landscape) and (max-height: 500px)`：顶栏 `padding-top: max(env(top)+8px, 44px)`；`.pl-src` 改 `position:static` 回文档流；压缩 dial（`min(32vh,150px)`）/ name / ctrls / play（56px）；`.pl-panel` 底部预留 54px 给 dots/hint。竖屏手机与平板竖屏不命中该条件。

**复测**（本地静态服务 8099 + Playwright；原始证据 `docs/PROBE-iphone-duo-landscape-1507.txt`）

| 视口 | padTop | headerH / brandRight.y | srcPos | srcOverDial | ctrls / play |
|---|---|---|---|---|---|
| 390×844 竖屏 | 8px | 42 / 14 | absolute | 0 | ok / ok |
| 844×390 横屏 | 44px | 78 / 50 | static | 0 | ok / ok |
| 926×428 横屏 | 44px | 78 / 50 | static | 0 | ok / ok |
| 780×360 横屏 | 44px | 78 / 50 | static | 0 | ok / ok |

对比 1505 基线：横屏 `padTop 0→44`、品牌区 y `6→50`、`.pl-src` 与台标重叠 `35~54px→0`、播放键 `CLIPPED→ok`；竖屏 390×844 全部几何量与基线一致（dial 72/250、src 718/54、ctrlsY 412、`srcPos=absolute`）→ **零回归**，零 JS 报错。

**左右 safe-area 链路验证**：新增第 5 组 `mockinset44`（探针拦截 styles.css，把带 `0px` 回退的 left/right env 文本替换为 44px），实测 `padL/padR=44px`、`bbPadL/R=60px`、品牌区左边界 258→346，证明声明命中并生效。**这不代表 iOS 真机 inset 数值**。

**仍未消除的缺口（不得当成已解决）**
- 桌面 Chromium 的 `env(safe-area-inset-*)` 恒为 0；真机 inset 数值、`br-native-shell` 是否生效、挖孔物理位置与旋转方向，全部待 **P1 真机探针**。
- 问题①用户描述为「外屏单显」。若该姿态是竖屏且真机 `env(top)` 返回 0 / `br-native-shell` 未生效，则 44px 兜底只在横屏矮屏条件下命中，**竖屏右上角仍可能遮挡** → 需真机确认后再决定是否放宽兜底条件。
- M1 的 P0.3 回归矩阵仍缺横屏组合，建议补入 844×390 / 926×428 / 780×360。

**状态**：本地复测通过后，用户明确指令「部署沙箱」，已于 **2026-11-12 晚** 经 `scripts/deploy_sandbox.py` 部署。**沙箱版本 1508/7.1.55**（部署时工作树已升到 1508，含首页「显示更多」12→24；本 1507 CSS 修复作为工作树子集一并上线，styles.css 为 5 个增量同步文件之一）。部署健康检查全绿（app-version.json 一致、热更包 web-1508-sandbox.zip 可下载且 md5 一致、index.html meta 一致、沙箱桥引用在）；沙箱 API 同步时 `server/` 全部「未变化」→ 未推送任何后端改动。访问：`https://dev.breezeradio.com.cn/?sb=<token>`。**生产部署 / commit / 发放一律未做**，仍待用户拍板。工作区原有用户未提交的 `ios/` 改动与 `www/gesture-handler.js`（1506）已随工作树一并上沙箱（用户明确授权），但未 commit、未动生产。

## 9. 折叠屏半开横屏 · 上下分栏实验（1509/7.1.56 · G3 探索 · 已部署沙箱）

### 9.1 用户口径与需求

- **姿态口径（用户拍板）**：`180°` 连续平面 = **大屏状态**，不是「半开」；**半开 = 双屏成角度**，适合「上屏一个自洽块、下屏一个自洽块」。
- 用户先问「半开横屏下，图标+台名完整显示在上半屏、下半部分内容完整显示在下半屏，可行？」，选「方案 2：写实验版分栏上沙箱预览，折痕位置估算，接受返工风险」；随后追加要求：**信息页 AI 简介、相似页电台卡片也全部显示在下半屏**。
- 本节属 **G3 双屏协同实验**，不是 P0/P1 的既定范围；正式产品化仍需 P1 真机探针 + 用户再次拍板。

### 9.2 实现（纯 `www/`，无原生改动）

- `www/pure-listen.js`：`?plfold=<0..1>` 开启（`0.5` = 折痕居中），写入 `localStorage.plfold` 持久化（外壳剥离 query 后仍沿用）；`?plfold=off` / `0` 关闭并清除。开启时给 `<html>` 加 `pl-fold-split` 类并注入 `--pl-fold-y`。
- `www/styles.css`：新增 `@media (orientation: landscape)` 实验块，引入两个量，**不写死 50%**：
  - `--pl-fold-y`：折痕 y 占视口高度比例；
  - `--pl-hinge`：折痕物理死区总高（默认 `24px`，真机校准点）。
  - 信息/相似页 `padding-top: calc(var(--pl-fold-y) * 100dvh + var(--pl-hinge) / 2)`；下半屏 `max-height` 由 `1 - var(--pl-fold-y)`、`--pl-hinge`、safe-area、页脚预留 54px 推导，`overflow-y:auto` 保证**全部显示、不裁切**。
  - 封面页 `.pl-hero` 置顶、`.pl-src` `position:static` 回文档流、`margin-top:auto` 把控制区沉到折痕下方。
- 设计取舍：**仅横屏命中**，竖屏/常规布局零回归；折痕位置是估算值，参数化便于真机按实测校准。

### 9.3 本地复测（证据 `docs/PROBE-fold-split-1509.txt`，脚本 `scripts/probe_fold_split.mjs`）

| 组 | 结果 |
|---|---|
| `split-844x390` / `split-926x428`（foldY=0.5） | `split=true`、`infoPadTop=207/226px`；封面 hero 在上半屏、src/ctrls/play 在下半屏且 `ok`；信息卡 `scroll=127/127`、相似卡 `scroll=236/120`（超出触发滚动）；页脚重叠 4 项全 0；`errs=[]` |
| `split-844x390-fold045` | `infoPadTop=187.5px`（vs 0.5 时 207px）→ **参数化边界确实随 `?plfold` 移动**，非写死 |
| `off-844x390` / `baseline-844x390` | `split=false`、`infoPadTop=8px`、`justify=center/center`，两组几何逐项一致 → **关闭路径可逆** |
| `portrait-390x844(fold=0.5)` | 横屏 media 不命中，`srcPos=absolute` 保持基线 → **竖屏零回归** |

### 9.4 沙箱部署与线上核实（1509/7.1.56）

- `python3 scripts/deploy_sandbox.py` 部署，健康检查全绿：`app-version.json` v7.1.56/code=1509、`zipMd5=f1aaa8aeebb5c202ae662d3fcb5fc113`、热更包 HTTP 200 size 1,596,487、index.html meta 一致、沙箱桥引用在；`server/` 全部 `.py` 未变化 → 未推后端。
- 线上只读复核：`styles.css` 180,090 bytes、`html.pl-fold-split` 命中 15 处、`--pl-fold-y`/`--pl-hinge` 各 3 处、`calc(var(--pl-fold-y) * 100dvh + var(--pl-hinge) / 2)` 在；`pure-listen.js` 38,285 bytes、`plfold` 4 处、`pl-fold-split` 2 处、`c==="off"||u===0` 关闭路径在 → **minify 未吃掉实验实现**。
- **「部署脚本读到线上原文已是 1509」的核查结论（不臆测）**：远端 `web-1509-sandbox.zip` md5 = `f1aaa8ae…`、时间 22:39:46；`app-version.json` 时间 22:40:02、`zipMd5=f1aaa8ae…`；站点根目录 `styles.css` 22:39:58、`pure-listen.js` 22:39:54 —— 四项与本次本地构建（22:37:42）构成同一条上传链，**当前线上就是本次版本**。工作日志另有一条不同会话追加的 1509 部署记录，其同名包 md5 记为 `a47b1876…`（与本次不同），说明同名 1509 包至少被构建过两次；因此「写清单前线上已是 1509」只能是**本次部署之前沙箱已被另一次 1509 部署写过清单**。具体由哪个会话、何时触发，现有证据不足以定论，不做推断。
- 验收 URL（`SANDBOX_TOKEN` 取 `scripts/deploy_sandbox.py:55`）：开启 `https://dev.breezeradio.com.cn/?sb=<token>&plfold=0.5`；调折痕 `&plfold=0.45`；关闭 `&plfold=off`。

### 9.5 仍未消除的缺口

- **iOS/WKWebView 是否把半开双屏汇报为 1 个连续视口，未验证**；iOS 不支持 Chromium/Android 的 viewport segments 标准 API，折痕坐标无法由标准 CSS 取得 → 依赖 P1 真机探针回填。若真机是双 UIScene/双 UIScreen，纯 `www/` 方案不成立，需回到 P2 原生 multi-scene。
- 真机 safe-area inset、`br-native-shell`、挖孔位置与旋转方向仍未知；§8.5 的竖屏右上角兜底问题未关闭。
- 折痕 y 与 `--pl-hinge` 均为估算，真机可能偏移；需按实测调 `?plfold` 与 `--pl-hinge`。
- M1 P0.3 回归矩阵仍缺横屏组合（建议补 844×390 / 926×428 / 780×360）。
- **生产部署 / commit / 发放一律未做**。

## 10. 折叠屏半开竖屏 · 左右分栏实验（1510/7.1.57 · G3 探索 · 已部署沙箱）

### 10.1 需求与拍板

- 用户原文：「折叠屏竖屏状态下，极简页面完整显示在左侧屏，电台简介完整显示在右侧屏，滑动切换其它页面。」
- 用户拍板（两项）：
  1. **滑动语义 = 左屏固定完整极简封面，右屏在「电台简介 ↔ 相似电台」间横滑切换**；两屏互不干扰。
  2. **实施路径 = 直接做实验版上沙箱**（沿用 1509 参数化开关 + 本地探针 + 沙箱预览，接受折痕估算与返工风险），不等 P1 真机探针。
- 与 §9 正交：§9 是半开**横屏**上下分栏（`--pl-fold-y`），本节是半开**竖屏**左右分栏（`--pl-fold-x`）；两者 media 互斥，可同时开启而互不覆盖。仍属 G3 实验，正式产品化需 P1 真机探针 + 用户再次拍板。

### 10.2 架构约束：为什么不能照搬 §9 的纯 CSS

- 极简页三页是**互斥叠放**：`.pl-viewport`(relative/overflow:hidden) > `.pl-track` > 三个 `.pl-panel`（`position:absolute; inset:0; opacity:0; pointer-events:none`），仅 `.pl-pane-on` 显示；`setPane()`（`pure-listen.js`）给非当前页设 `aria-hidden=true` + `inert`；横滑在 `0封面→1信息→2相似` 循环。
- 若只用 CSS 强制两页同显：左屏封面会被判为「非当前页」而被 `inert` 锁死（播放键不可点），且滑到 pane=2 时三页叠显。**因此必须同时改 `setPane()` 的 a11y/inert 逻辑与翻页循环**——这是本轮与 1509 最大的差别。

### 10.3 实现（纯 `www/`，无原生改动）

- **开关**（`www/pure-listen.js`）：`?plvfold=<0..1>` 开启（0.5 = 折痕居中），写 `localStorage.plvfold` 持久化；`?plvfold=off` / `0` 关闭并清除。注入 `html.pl-fold-vsplit` 类与 `--pl-fold-x`。
- **`vsplitOn()`**：定义在 IIFE **顶层**，判 `class + matchMedia('(orientation: portrait)')`，与 CSS media 对齐，保证设备转横屏时逻辑自动退回常规三页翻页。
  - ⚠️ 踩坑记录：初版误把该函数定义在 `buildDOM()` 内部，顶层 `setPane()` 访问不到 → `ReferenceError` 导致 `open()` 中断、**所有分组面板 `opacity=0`（全站回归）**；探针首轮即捕获，已移到顶层修复。
- **`setPane()` 改造**：竖屏分栏下把页号归一化到 `{1,2}`（右屏两页循环），`setPane(0,true)`（打开/换台重置）一律回 1（简介）；强制 `instant=true` 禁用 3D 翻面（半屏面板翻转会错位）；`syncA11y` 与 `pl-pane-on` 判定加 `|| (vs && index===0)`，使**左屏封面恒常驻、无 `inert`、可交互**。手势代码无需改动（仍按三页取模调用，由 `setPane` 收口归一化）。
- **手势细节**：横滑跟手 3D 倾角在分栏下跳过；竖滑换台条件改为 `state.pane === 0 || vsplitOn()`（左屏恒封面 → 左屏竖滑仍换台）；右屏信息卡内竖滑在 `touchend` 用 `!(vsplitOn() && tc.inInfo)` 排除，避免滚动简介误触发换台。
- **CSS**（`www/styles.css`，新增 `@media (orientation: portrait)` 块，19 条 `html.pl-fold-vsplit` 规则）：`--pl-fold-x`（折痕 x 比例）+ `--pl-hinge-x`（死区总宽 24px）推导全部边界，**不写死 50%**：
  ```
  左屏宽 = fold-x*100dvw - hinge/2 - safe-left
  右屏起 = fold-x*100dvw + hinge/2
  右屏宽 = (1-fold-x)*100dvw - hinge/2 - safe-right
  ```
  左屏 `.pl-src` 改 `position:static` 回文档流、`margin-top:auto` 把切台源+控制沉到本屏底部；压缩 dial/name/ctrls/play 以适配半屏宽。右屏信息卡/相似卡/说明统一 `max-height` + `overflow-y:auto`，**内容超长可滚动、不裁切**。`.pl-panel-title` / `.pl-hint` 本就在各自 `.pl-panel` 内绝对定位，随面板自动落在本屏；跨折痕的 `.pl-dots` 隐藏（三点语义不适用，改由滑动切页），`.pl-close` 留右屏右上。`padding-bottom` 预留 58px + 提示语压缩，消除控制区压提示语。

### 10.4 复测（本地 7 组 + 线上 2 组，证据见下）

- 本地：`scripts/probe_fold_vsplit.mjs` → `docs/PROBE-fold-vsplit-1510.txt`。
- 线上：`BR_PROBE_URL` 指向沙箱 → `docs/PROBE-fold-vsplit-1510-sandbox.txt`（验证 minify 未破坏实现）。

| 组 | 关键结果 |
|---|---|
| `vsplit-780x844` / `vsplit-720x900`（foldX=0.5） | `on=[0,1]`：左屏封面 + 右屏简介**同显**，两者 `inert=false opacity=1`；左屏 dial/name/src/ctrls/play 全落本屏且 `play=ok`；右屏 card/ai/grid 全落本屏、`cardVis=ok`/`gridVis=ok`；`scroll(card)=127/127`（简介完整无需滚动）、`scroll(grid)=84/84`；`ctrls/hint=0`；`errs=[]` |
| 滑动1 / 滑动2（真实 TouchEvent 手势链） | `[0,1] → [0,2] → [0,1]`：右屏简介↔相似循环，**左屏封面恒定 `on=true inert=false`** |
| `vsplit-780x844-fold045` | cover `0..339`、info `363..780`（vs 0.5 的 `0..378`/`402..780`）→ **参数化边界随 `?plvfold` 移动** |
| `vsplit-390x844-narrow` | 极窄边界仍不裁切，`scroll(grid)=757/709` 触发滚动、`ctrls/hint=0`（非目标设备形态，仅回归） |
| `off-780x844` / `baseline-780x844` | `vsplit=false`、`on=[0]` 单页、`srcPos=absolute`、`dots=flex`，几何逐项一致 → **关闭路径可逆、常规布局零回归** |
| `landscape-844x390` | `vsplit=true portrait=false`，面板仍全屏 `0..844`、`on=[0]`、`dots=flex` → **横屏不受影响** |
| 线上沙箱 2 组 | 与本地逐项一致，`on=[0,1]→[0,2]→[0,1]`、`errs=[]` → **minify 未吃掉 CSS `min()`/`calc(var(...))` 与 JS 分页逻辑** |

- 调试过程中的一次修正：首轮 `ctrls/hint=5`（H=844 时控制区 `726..804`、提示语 `799..832`），据几何把 `padding-bottom` 40→58px 并压缩提示语，复测 `ctrls/hint=0`。

### 10.5 沙箱部署与线上核实（1510/7.1.57）

- `python3 scripts/deploy_sandbox.py`：健康检查全绿。`app-version.json` v7.1.57/code=1510、`zipUrl=/web-updates/web-1510-sandbox.zip?h=9bedbc02`、`zipMd5=9bedbc02e994fb25701e5e37033f98ba`；热更包 HTTP 200、1,596,970 bytes、本地/远端 md5 一致；index.html meta 一致；沙箱桥引用在。线上原文读到 v7.1.56/code=1509（即上一版），本次正常递增。
- 站点根目录按 MD5 增量补传 5 个：`index.html`(76,196)、`pure-listen.js`(39,264)、`sandbox-bridge.js`(2,407)、`styles.css`(181,988)、`sw.js`(5,849)；`server/` 全部 `.py` 未变化 → **跳过重启、零后端改动**。
- 线上静态核实：`styles.css` 181,988 bytes，`html.pl-fold-vsplit` 19 处、`--pl-fold-x`/`--pl-hinge-x` 各 5 处、`orientation:portrait` 1 处、`calc(var(--pl-fold-x)*100dvw)` 在；`pure-listen.js` 39,264 bytes，`plvfold` 4 处、`pl-fold-vsplit` 3 处、`--pl-fold-x` 2 处、`(orientation: portrait)` 1 处。**§9 的横屏实现仍在**（`--pl-fold-y` 3 处、`pl-fold-split` 2 处）→ 两套实验并存。
- 验收 URL（`SANDBOX_TOKEN` 取 `scripts/deploy_sandbox.py:55`，当前值 `00d8c2426a655f39c4f00d8d0edc4615`）：
  - 开启：`https://dev.breezeradio.com.cn/?sb=<token>&plvfold=0.5`
  - 调折痕：`&plvfold=0.45`
  - 关闭：`&plvfold=off`
  - 与横屏实验共存：再加 `&plfold=0.5`（横屏时生效）。

### 10.6 仍未消除的缺口 / 已知简化（不得当成已解决）

- **iOS/WKWebView 是否把半开双屏汇报为 1 个连续视口，未验证**；iOS 无 viewport segments 标准 API，折痕 x 与 `--pl-hinge-x` 均为估算。若真机是双 UIScene/UIScreen，纯 `www/` 方案不成立，须回到 P2 原生 multi-scene。
- 折痕 x 需按真机实测调 `?plvfold` 与 `--pl-hinge-x`；`100dvw` 在目标 WebView 的兼容性同 §9 的 `100dvh`，待真机确认。
- **横滑手势仍是全局的**：绑在 `.pl-view`（整个极简页），因此在左屏横滑也会切换右屏页；用户只要求「滑动切换其它页面」，未限定落点，本轮按最小改动保留，若真机觉得别扭需再收窄到右屏起手。
- `.pl-dots` 在分栏下隐藏（含左右箭头），切页只能靠横滑；页脚提示语已压缩。390×844 这类单手机窄屏不是目标形态，仅作回归，未针对性优化。
- §8.5 竖屏右上角兜底、M1 P0.3 横屏矩阵缺口仍未关闭。
- **生产部署 / commit / 发放一律未做**；工作树中 1506/1507/1508/1509/1510 及用户原有 `ios/`、`server/compute_quality_score.py` 等未提交改动随工作树一并上沙箱（用户明确授权），但均未 commit。

## 11. 开发期 / 沙箱默认开关（1515/7.1.62 · G3 实验辅助 · 非设备识别）

### 11.1 起因与口径演进

- 起因：用户把本地 Xcode 构建装到 iPhone Duo 模拟器后看不到分屏。诊断结论是 `capacitor://localhost` 启动 URL 不带 query、全新安装 localStorage 为空，而 1509/1510 的分栏默认关闭；同时 `ios/App/app/public/` 当时停在 1510/7.1.57，未同步后续代码。
- 用户拍板「加开发期默认开关」→ 追问「沙箱/生产关闭是啥意思」→ 改口径「沙箱默认打开」→ 追问「系统如何判断手机是折叠屏」→ 选「加视口尺寸护栏」→ 再追问「能否根据屏幕尺寸判定是否大屏」→ 最终拍板「**护栏只作否决条件**」。

### 11.2 最终口径（不得再当成设备识别）

- **系统不判断设备是否折叠屏，也不判断半开姿态。** 全项目检索 `viewport-segments|spanning|devicePosture|foldable|UIScreen.screens|SupportsMultipleScenes` 零命中；`ios/App/App` 与 `ios/App/app` 只有 UIScene 生命周期代码；`Info.plist` 仅单个 `Default Configuration`。
- iOS Safari / WKWebView 不提供 Chromium/Android 侧的 Viewport Segments / Device Posture API；`UIScreen.screens` 覆盖的是外接显示器而非折叠姿态；UA 与宽高比区分不了 `180°` 全展开（按 §9 定义为大屏态，不该分栏）与半开，也拿不到折痕/铰链/角度。
- **尺寸只能判「CSS 视口够不够宽」，不能判「大屏态 / 折叠半开」**。`innerWidth/innerHeight` 受缩放、状态栏、旋转、多任务影响；项目里既有的 601/641/768/801px 断点全是组件版式适配，不是分栏可用性下限，不能冒充依据。
- 因此护栏定位为**必要非充分条件 / 否决项**：短边 `<600px` 时一律不默认打开；短边够大也**不**认定为折叠屏，默认打开仍只由环境决定。600px 是可用性下限估算（每半屏约 300px），来自 Playwright 假设视口 `390×844` 对照 `720/780×844`，**待 P1 真机探针校准**。

### 11.3 实现（`www/pure-listen.js:580-660`，纯 www/，不碰原生）

- 环境判定：`location.protocol` 为 `capacitor:` / `capacitor-file:` / `file:`，或 hostname 命中 `dev.breezeradio.com.cn` → 默认打开；生产 PWA 与本地 `http://127.0.0.1:8099` 探针 → 默认关闭。
- 优先级：显式 URL 参数 `?plfold` / `?plvfold` > `localStorage` > 环境默认。显式参数不受环境与护栏限制，且仍写 localStorage。
- `?pldevfold=off`（含 `localStorage.pldevfold=off`）持久关闭，`?pldevfold=on` 恢复；`?plfoldmin=<px>` 覆盖否决阈值，`0` = 不设门槛。
- **环境默认值不写 localStorage**，避免把实验状态持久污染到其它环境；两个 class 可同时注入，CSS media 正交，按 orientation 自动生效其一。
- 域名字面量 `dev.breezeradio.com.cn` 在 `deploy_sandbox.py` 的 `RE_MAIN_HOST`（负向后顾 `[0-9a-z.\-]`）下不会被二次改写，也不会被计入「残留未改写生产域名」。

### 11.4 验证证据

- `scripts/probe_dev_fold_default.mjs`：本地 **14 组 / 失败 0**（`docs/PROBE-dev-fold-default-1515.txt`），覆盖 http 默认关闭、沙箱域默认打开、护栏否决、`?plfoldmin=0` 覆盖、`?pldevfold=off` 持久关闭与 `on` 恢复、显式参数优先、`file://` bundle 默认打开、默认值不污染 localStorage、CSS 实际命中。沙箱域用 `page.route` 把 dev 域请求由本地 `www/` 磁盘直出，页面 hostname 保留 dev 域，不发线上请求。
- 线上沙箱端到端 **2 组 / 失败 0**（`docs/PROBE-dev-fold-default-1515-sandbox.txt`）：780×844 默认 `on=[0,1]`、`coverW=378`、`infoPadTop=44`、CSS 生效、`errs=[]`；`?pldevfold=off` 关闭且写入 `pldevfold=off`。证明 minify 未破坏逻辑。
- 零回归：既有 `scripts/probe_fold_vsplit.mjs`（1510，7 组）与 `scripts/probe_fold_split.mjs`（1509，6 组）重跑，几何量、`on=[0,1]→[0,2]→[0,1]` 切页、页脚重叠 0 与历史证据逐项一致。
- `npx cap copy ios` 已把 `www/` 同步到 `ios/App/app/public/`：index meta 由 `1510/7.1.57` → `1520/7.1.67`，`pure-listen.js` 命中 `pldevfold|plfoldmin` 9 处；顺带把 `ios/App/app/capacitor.config.json` 的版本由 `7.1.49` 更新为 `7.1.67`。该目录被 `ios/.gitignore:7` 忽略，属生成产物，不入库。

### 11.5 已知限制 / 待办（不得当成已解决）

- **横屏默认被护栏否决**：实测 `844×390`（短边 390）不带参数时 `split=false`；需 `?plfoldmin=0` 或显式 `?plfold=0.5` 才打开（`infoPadTop=207`）。原因是普通 iPhone 横屏与半开双屏横屏尺寸重叠，尺寸判据在原理上无法区分。
- **本地模拟器若视口短边 <600 仍看不到分屏**，因为护栏按用户口径无差别作用于所有环境；本地 Capacitor 启动 URL 不带 query，无法直接加 `?plfoldmin=0`。是否让本地 bundle 豁免护栏，待用户拍板。
- iPad 等大视口访问沙箱会通过否决条件并默认分栏——这是「尺寸仅作否决项」口径的直接后果，不是识别为折叠屏。
- **P1 真机探针仍未做**：WKWebView 是否把半开双屏报成 1 个连续视口、真实折痕 x/y 与铰链死区、是否为双 UIScreen/UIScene，全部未知。若为双屏/双场景，纯 `www/` CSS 分栏不成立，须回 P2 原生 multi-scene。
- 版本链并发事实：本会话升到 1515/7.1.62 时工作树已被另一会话推进；核查时真源为 **1520/7.1.67**，线上沙箱 `app-version.json` 同为 1520，且线上 `pure-listen.js` 已含本开关代码——即本改动随另一会话的沙箱部署上线，非本会话执行发放。1512/7.1.59 台账原写「沙箱默认关闭」且无代码落地，已改注为方案占位。
- **生产部署 / commit / 发放一律未做。**


## 12. 口径纠正：横屏才是分两屏，竖屏只有一屏（1523 / 7.1.70 · 模拟器实测驱动）

> 用户 2026-11-13 01:00 前后拍板：**「横屏才是分两屏，竖屏只有一屏」**。
> 这直接否定了 §10（1510 竖屏左右分栏）的适用前提，也解释了为什么本地构建推送到
> Philip Duo 后用户「看不到分屏」——不是代码没打包，而是分栏开错了方向/设备姿态。

### 12.1 Philip Duo 模拟器实测视口（本轮首次拿到真机级数据）

诊断手段：只在 `/tmp` 构建产物 `App.app/public/index.html` 注入临时诊断条，
输出 `location.protocol / innerWidth / innerHeight / orientation / html.className /
CSS 变量 / localStorage`，`xcrun simctl io ... screenshot --display=1|3` 取图。

| 姿态 | 截图 display | 物理像素 | CSS 视口 | 方向 | 分栏 class（修复前） |
| --- | --- | --- | --- | --- | --- |
| 折叠外屏（单屏） | `--display=1` LCD (primary) | 1398×2034 | **466×678** | P | 误挂 `pl-fold-split` + `pl-fold-vsplit` → 被劈成左右两半 |
| 展开内屏（双屏） | `--display=3` LCD-1 (primary-1) | 2007×2853 | **951×669** | L | 同上（两 class 同时在），实际呈现 1509 上下分区 |

诊断条执行瞬间探针 `window.__brProbe` 在横屏读到：
`{"iw":951,"ih":669,"short":669,"min":600,"on":true,"bundle":true,"sandbox":false,"search":"","proto":"capacitor:"}`。

**根因（两条，均有数据支撑）**：

1. 1515 的环境默认把 `plfold` / `plvfold` **同时**设为 `'0.5'`，两个 class 一起挂，
   靠 CSS `@media orientation` 二选一。方向判定与用户口径相反：竖屏单屏反而被
   1510 左右分栏劈成 233pt 两半，字挤成窄列。
2. 护栏与 class 只在 `buildDOM()` 启动时按**当时的瞬时视口**算一次。实测启动瞬时
   视口可能是 951×669（短边 669 → 放行），稳定后变成 466×678（短边 466），
   class 不重算 → 竖屏残留分栏；反之启动在竖屏、后来展开成横屏则不会开分栏。
   Apple 官方《准备你的 App 适配 iPhone Duo》亦明确：「仅在启动时读取一次尺寸
   是不够的，折叠/展开时 App 尺寸会变」，并建议按可用空间宽高判断形状。

### 12.2 实现（`www/pure-listen.js`，纯 www/，不碰原生）

- `foldEnvDefault(name)`：**仅横屏 + `plfold`** 才返回 `'0.5'`；`plvfold` 永不由环境
  默认开启。横屏判据 `matchMedia('(orientation: landscape)')`（等价视口宽>高，
  非物理设备方向），叠加既有 `bundle/沙箱` 环境与 `短边 >= 600` 否决条件。
- `applyFoldMode()` 统一读「URL 参数 > localStorage > 环境默认」并增删两个 class /
  CSS 变量；环境默认**不写 localStorage**；显式 `?plfold=` / `?plvfold=` / `off`
  全部保留，故 1509 / 1510 实验能力未被删除，只是不再默认误触发。
- `resize` + `orientationchange` 防抖 120ms 调 `applyFoldMode()` 重算，覆盖折叠/展开
  切换与窗口在两块 display 间迁移。这是本轮的核心修复。

### 12.3 CSS 修正（`www/styles.css` 横屏分栏块）

`951×669` 几何探针发现 `.pl-ctrls` 与 `.pl-dots` 重叠 **12px**。页脚预留由固定
`54px` 改为 `clamp(54px, 11dvh, 74px)`（`padding-bottom` 与 `.pl-info-card /
.pl-sim-grid` 的 `max-height` 同步）。矮横屏 `844×390` 仍取 54px，未退化：
先试过一刀切 74px，导致 844×390 出现 `src.bottom=NO`、信息卡可视高只剩 109px，
已回退为自适应。

### 12.4 验证证据

- `scripts/probe_duo_orientation_1523.mjs`（新建，`docs/PROBE-duo-orientation-1523.txt`）：
  `file://` 模拟 Capacitor bundle，**10 组 / 失败 0**。含横屏 951×669 默认开
  `split=true/vsplit=false`、竖屏 466×678 全关、`?pldevfold=off`、显式 `?plvfold=0.5`
  保留、`?plfold=off` 优先、http 默认关闭、护栏否决与 `?plfoldmin=0` 覆盖、
  竖屏大视口 669×951 仍单栏；以及**同一页横→竖→横** `split=true→false→true` 重算。
- `scripts/probe_fold_split.mjs` 新增 `951×669`（Philip Duo 实测视口）case，
  连同既有 6 组共 **7 组全绿 / errs=[]**（`docs/PROBE-fold-split-1523.txt`）：
  `hero.top=YES`、`.pl-src`/`.pl-ctrls` 落下半屏、AI 简介与相似卡片 `bottom=YES`
  且 `overflowY=auto`、页脚重叠全部为 0；844×390 无回归。
- 本地构建：`xcodebuild ... -derivedDataPath /tmp/br_sim_build_1523` **BUILD SUCCEEDED**，
  产物 `7.1.70/1523`、`PROTO=` 诊断注入计数 0（干净）、`scheduleFoldRecalc` 命中 3 处。
  `xcrun simctl install` + `launch` 到 Philip Duo，`--display=1` 截图确认
  **466×678 竖屏为常规单栏极简页、无任何分栏**（`/tmp/duo1523_pure_d1.png`）。
  冷启动恢复后重取 `--display=1`（`/tmp/final_portrait_d1.png`，1398×2034，1.7MB）
  仍为竖屏单栏，状态可复现。
- **横屏 951×669 真实 WKWebView 验证（本轮闭环）**：设备类型 `iPhone Duo.simdevicetype`
  的内屏 `screenID 3` 定义为 `nativeOrientation: 270`（原生横屏）。把 `/tmp` 构建产物
  `Info.plist` 的 `UISupportedInterfaceOrientations` 临时改为**仅横屏**
  （`LandscapeLeft`/`LandscapeRight`），系统即把 App 窗口迁到 `--display=3`，
  得到 951×669 横屏视口。注入临时诊断上报脚本（POST 到 host `127.0.0.1:8098`，
  仅 `/tmp` 产物，`www/` 干净），三页几何（折痕 `foldY=0.5` → y=334.5，
  `hinge=24px` → 下半屏起 346.5）：

  | 页 | 上半屏 | 下半屏 | 滚动 |
  | --- | --- | --- | --- |
  | 封面 | `hero` y=8–166、`name` y=146–166 | `src` y=417–471、`ctrls` y=483–561、`dots` y=569–601 | — |
  | 信息 | — | `.pl-info-card` y=347–562 | `scrollHeight 259 > clientHeight 215`，`overflowY=auto` |
  | 相似 | — | `.pl-sim-grid` y=347–546 | `scrollHeight 240 > clientHeight 199`，`overflowY=auto` |

  三页 `cls` 均为 `br-light-mode br-native-shell pl-fold-split`（**无** `pl-fold-vsplit`），
  `foldY=0.5`、`localStorage` 全 null（环境默认生效）。
  证据截图：`docs/PROBE-duo-1523-wkwebview-landscape-cover.png`（2853×2007，封面）、
  `docs/PROBE-duo-1523-wkwebview-landscape-similar.png`（相似页）、
  `docs/PROBE-duo-1523-wkwebview-portrait-cover.png`（1398×2034，竖屏单栏回归）。
- 竖屏回归（恢复 `Info.plist` 支持竖屏后）：466×678 / `ORIENT=P`，
  `cls` 为 `br-light-mode br-native-shell`（**两个分栏 class 都没有**），单栏。
- `1515` 旧探针 `scripts/probe_dev_fold_default.mjs` 按旧口径（竖屏也默认开）编写，
  口径变更后**不再作为回归判据**，由 1523 探针取代；历史证据文件保留不改。

### 12.5 已知边界（不得当成已解决）

- ~~**1523 本版的横屏分栏模拟器截图仍未取得**~~ → **已闭环（2026-11-13 07:4x）**：
  见 §12.4 的横屏 951×669 真实 WKWebView 三页验证。方法：把 `/tmp` 构建产物
  `Info.plist` 的 `UISupportedInterfaceOrientations` 临时改为仅横屏，系统即把 App
  窗口迁到内屏 `display3`（设备类型定义 `nativeOrientation: 270`），得到 951×669
  横屏视口。**折叠↔展开的姿态切换本身**仍无法用 CLI 触发（无 Simulator.app、
  host 框架无 fold API，逐条见下），但代码侧 `resize`/`orientationchange` 重算
  已保证切换后自动挂/摘 class，并有 Playwright 横→竖→横重算证据。
- CLI 尝试清单（本轮实测，逐条有输出）：
  - `screenConfig --display=1 geometry 2034x1398@3` / `2853x2007@3`、
    `--display=3 geometry 2853x2007@3` / `@2` → 全部 `No mode found ...`；
    只有 `--display=3 geometry 2007x2853@3` 成功（仍是竖屏 mode）。
  - `screenConfig --display=1 power off` → `Screen 1 power state set to off`，
    App 可启动（`BreezeRadio: 10011`），但 `screenshot --display=1` 报
    `Timeout waiting for screen surfaces`，`--display=3` 仍为纯黑；
    `power on` 可恢复。关外屏后再设 `2853x2007@3` 仍被拒。
    早期记录里「关外屏会使 system shell 崩溃」的说法不精确，此处按实测更正。
  - `terminate + launch` ×6、`terminate + install + launch` ×5（各等待 9s）、
    `shutdown + boot + install + launch` 后 5/10/16s 三次取样 →
    `--display=3` 恒为 `2007x2853` / 106123 bytes 纯黑，App 始终落在外屏。
  - `osascript -e 'return "ok"'` 正常，但任何 `System Events` 调用均被 SIGTERM
    （辅助功能权限未授权）→ 无法通过菜单 / 快捷键旋转或展开设备。
  - 本轮补充：`power off/on --display=1` 循环后，`--display=3` 一度变为
    `2853x2007` 横屏，但始终纯黑（104737 bytes），App 窗口未迁移；
    `shutdown + boot` 后设备回到竖屏折叠态（`--display=1` 1398×2034、
    `--display=3` 2007×2853 均黑），重装启动后 App 落在竖屏外屏单栏。
    另确认本 Xcode 未安装 `Simulator.app`（`Contents/Developer/Applications` 不存在），
    GUI 菜单 / 快捷键路径在本机根本不可用。
  - **可行路径（本轮发现，已闭环）**：把 `/tmp` 构建产物 `Info.plist` 的
    `UISupportedInterfaceOrientations` 改为仅横屏 → 系统把 App 迁到内屏
    `display3`，得到 951×669 横屏（见 §12.4）。恢复支持竖屏并 `shutdown + boot`
    后设备回到竖屏折叠态，竖屏回归单栏。
- **早期横屏证据（1522，历史留档）**：
  `docs/PROBE-duo-1522-wkwebview-landscape.png`（原 `/tmp/philip_duo_probe3_d3.png`）。
  00:31 那次启动竞态下 `--display=3` 为 `2853x2007` 横向，诊断条读到
  `IW=951 IH=669 ORIENT=L`、`pl-fold-split pl-fold-vsplit`、`foldY=0.5`；
  画面上半屏为台标 + 台名、下半屏为切台源横条 + 播放控制 + 页脚，即 1509 上下分栏封面页。
  该图属 1522/7.1.69 且带调试诊断条，只用于证明「分栏 CSS 在真实 WKWebView
  951×669 视口可渲染」，**不能**当作 1523 版本验收，更不能当作 multi-scene 证据。
  **1523 本版证据见 §12.4 的三张截图。**
- 模拟器里安装的验证包仅在 `/tmp` 产物 `public/index.html` 多了一段调用产品公开 API
  （`PureListen.setMode/open` + mock VIP）自动进入极简页的脚本；**`www/` 源码干净**，
  重新 `xcodebuild` 即得正式包。干净包需用户从「我的」/登录页切到极简模式。
- App 为单 UIScene，未做 multi-scene / 跨物理屏渲染；本方案仍是「在 1 个连续视口内
  用 CSS 分区」，不是真正的双屏同显。实测 App 窗口可在 `display1`（外屏 466×678）与
  `display3`（内屏 951×669）之间迁移——强制横屏时系统把窗口整体迁到内屏，
  两屏不同时显示同一 Scene。
- **P1 真机探针仍未做**：折痕位置、铰链死区、WKWebView 是否报连续视口均未知。
- **沙箱已部署 1523/7.1.70**（2026-11-13 15:4x，`web-1523-sandbox.zip`，
  zipMd5 `07c5da3796e3549a9b9816682347ea7a`；线上复核 `app-version.json`、
  热更包 md5、`index.html` meta、压缩版 `clamp(54px,11dvh,74px)` / `pl-fold-split` /
  `pldevfold` 均在）；**生产发布 / 发放未做**。本轮只改 `www/pure-listen.js`、
  `www/styles.css`、两个探针脚本与文档台账。改动已由 2026-11-13 05:00 的
  auto-sync 提交并推送（commit `45591a63`，含 `pure-listen.js` / `styles.css` /
  `PLAN-iphone-duo.md` / `CHANGELOG.md` / 两个探针脚本），非本会话手动 commit。

## 13. 分栏方向对调 + 外屏编辑按钮修复（1525 / 7.1.72 · 用户实测反馈驱动）

> 用户 2026-11-13 15:5x 反馈三条：
> ① 「横屏展开时，左右屏显示是混乱的，叠加在了一起，没有清晰分开左右屏」；
> ② 「外屏显示的主页上，我的收藏栏目右端的『编辑』按钮被遮挡了」；
> ③ 「竖屏半开时，极简页面的电台图标和电台名称需要完整显示在上半屏，当前卡在了折痕处」。

### 13.1 口径变化

- 1523 的口径是「横屏→上下分栏、竖屏单栏」；1525 按用户反馈改为：
  **横屏展开 → 左右分两屏（`pl-fold-vsplit`）；竖屏半开 → 上下分两屏（`pl-fold-split`）**。
- 外屏（短边 <600，如 466×678）仍单栏；两个 class 互斥，同一时刻只挂一个。

### 13.2 代码改动

- `www/pure-listen.js`：`foldEnvDefault()` 改为按方向二选一——`plvfold` 仅横屏、`plfold` 仅竖屏。
- `www/styles.css`：两个分栏块的 `@media orientation` 对调（`pl-fold-split` → portrait、
  `pl-fold-vsplit` → landscape）；文件末尾补一条
  `@media (orientation: landscape) and (max-height: 500px)` 的左右分栏矮屏压缩规则
  （844×390 实测播放键被裁 → 已修）。
- `www/styles.css` `.category-content`：补
  `padding-left/right: calc(16px + env(safe-area-inset-*))`。

### 13.3 外屏「编辑」按钮：根因与修复

- 诊断（向 `/tmp` 构建产物注入临时脚本，POST 到 host `127.0.0.1:8098`）：
  外屏 466×678，安全区 **`right=84px`**（内屏为 0）；`.category-content` 原 `padding:16px`
  未计入 → 按钮 `right=450` 伸进不安全区（安全右沿 382），被摄孔遮挡。
- 修复后按钮 `right→366`（收进安全区 16px）。
- **数据边界**：外屏安全区在多次冷启动/安装间出现 `right=84` 与 `right=0` 两种读数
  （同一 466×678 视口），疑与设备折叠/显示状态或 WebView 上报时机有关；P1 真机探针待做。

### 13.4 验证

- `scripts/probe_duo_orientation_1525.mjs`（新建）**11 组 / 失败 0**：横屏→vsplit、
  竖屏→split、外屏单栏、`?pldevfold=off`、显式参数、护栏、横↔竖重算。
- `scripts/probe_fold_vsplit.mjs` 新增 `951x669` 实测 case：封面 0..464（左屏）/
  信息 488..951（右屏），播放键 ok、页脚重叠 0。
- `scripts/probe_fold_split.mjs` 新增 `669x951` 实测 case：`hero` y=8..164（上半屏），
  信息卡落下半屏，页脚重叠 0。
- `scripts/probe_duo_home_edit_btn.mjs`（新建）mock inset=84：按钮 right 450→366。
- 干净构建 `7.1.72 / 1525` 已装到 Philip Duo（`simctl appinfo` 核实）。
- **`www/` 源码干净**，诊断脚本仅存在于 `/tmp` 构建产物；生产 / 发放 / 沙箱部署未做。

## 14. 修复左右分栏在横屏不生效（1527 / 7.1.74 · 用户实测反馈驱动）

> 用户 2026-11-13 16:5x 反馈：
> ① 「外屏横屏状态下，不要分屏」；② 「内屏横屏状态下，左右分屏还是重叠了」。

### 14.1 根因

- `www/pure-listen.js` 的 `vsplitOn()` 仍按**竖屏**判定
  （`matchMedia('(orientation: portrait)')`），而 1525 已把 `pl-fold-vsplit` 的 CSS
  改成**横屏**生效——**JS 与 CSS 口径不一致**。
- 后果：横屏下 `vsplitOn()` 恒为 false → `setPane()` 走常规三页翻页分支、
  手势链也不走分栏分支 → 右屏信息页不被挂 `pl-pane-on`（不显示），
  封面被当成整屏面板参与翻页/位移，视觉上即「重叠 / 错位」。
- 外屏横屏（678×466）本身**不分屏**：短边 466 < 600 护栏否决，env 默认不挂 class，
  符合用户 ① 的要求（无需改动，仅复核）。

### 14.2 修复

- `vsplitOn()` 改为按**横屏**判定（`matchMedia('(orientation: landscape)')`），
  与 CSS `@media (orientation: landscape)` 对齐；`setPane()` / 手势链自动跟随。

### 14.3 验证

- `scripts/probe_fold_vsplit.mjs` 用例整组改为横屏（844×780 / 900×720 / 951×669 /
  844×390 / 780×844）：951×669 实测 `on=[0,1]`（封面 + 信息**同显**）、
  封面 0..464 / 信息 488..951 **不重叠**、播放键 ok、页脚重叠 0；
  竖屏 780×844 不再分栏（`vsplit=false` 生效）。
- `scripts/probe_duo_orientation_1525.mjs` 11 组 / 失败 0（方向判定与重算）。
- `scripts/probe_fold_split.mjs` 竖屏 669×951 上下分栏：`hero` 在上半屏、
  信息卡落下半屏、页脚重叠 0。
- **沙箱已部署 1527/7.1.74**（2026-11-13 17:3x，`web-1527-sandbox.zip`，1598001 bytes，
  zipMd5 `a3996a3165c475b17d08f17cc3cb8aee`；线上复核 `app-version.json`、热更包 md5、
  `index.html` meta、压缩版 CSS `pl-fold-split`→`@media(orientation:portrait)` /
  `pl-fold-vsplit`→`@media(orientation:landscape)`、`safe-area-inset-right`、
  `clamp(54px,11dvh,74px)`、JS 分栏字符串均在）；干净构建 7.1.74/1527 已装到 Philip Duo。
- **数据边界**：内屏横屏的真机实测仍受「折叠态无法用 CLI 触发」所限，
  目前为 Playwright 几何证据；P1 真机探针待做；生产 / 发放未做。
