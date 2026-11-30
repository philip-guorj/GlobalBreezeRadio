# 寰宇听风 ·「电台信息处理工具」改造方案

> 定位转向：从「平台自动策展的全球电台 App」转为「用户自建电台信息处理工具」。
> 目标：从根本上拆除 TuneIn 式著作权风险（平台聚合 + 定向分发），让策展权从 App 转移到用户。
> 状态：**方案 + 任务清单**（尚未开工）。战略点 P3（砍自动策展分发）须用户单独拍板后再动。
> 基线版本：7.20.0 (1782)。

---

## 0. 为什么是「纯用户自建库」

TuneIn 案（Warner/Sony v. TuneIn，UK 2021）核心认定：平台**自己策展、聚合、把外国电台流定向分发给用户**，即使只给链接不托管内容，也构成「向公众传播」侵权，因为音乐许可是**地域性**的。

「纯用户自建库」翻转策展权：

| | 现状（平台聚合） | 目标（用户自建） |
|---|---|---|
| 谁决定听什么 | App 自动抓全目录 + 推荐 + 定向分发 | 用户自己手填 / 导入 M3U / 提交，自选 |
| 法律角色 | 内容分发方（TuneIn，高危） | 用户工具 + 链接（类 Google，Svensson/GMA 先例） |
| 著作权暴露面 | 高 | 低（策展与分发责任归用户） |
| 5.2.2 / 5.2.3 风险 | 平台须自证全部授权（不可能） | 用户对自己添加的台负责，App 提供 takedown 机制 |

**不可逆代价（务必知悉）**：放弃「开箱即搜即有」卖点；`stations_data.js`（BUILTIN）+ 服务端 `playlists_data.js` 自动歌单这套现有最大资产要降权/砍。详见 P3。

---

## 1. 现状盘点（已坐实的代码事实）

### 1.1 要保留/复用的基建

| 能力 | 位置 | 在工具里的角色 |
|---|---|---|
| 播放 + HLS/CORS 代理 | `www/stream-router.js` / `www/station-hls.js` / `proxy-server.js` | 用户填进来的流也要能播 |
| 收藏库 | `www/station-favorites.js`（`window.favorites`，localStorage `radioFavorites`） | **自建库管理的地基** |
| 分组 + 账号同步 | `www/station-groups.js` / `fav-groups-sync.js`（`fav-groups`，op 协议跨端同步） | 个人电台库的分组/跨设备 |
| 提交电台入口 | 前端 + 后端 `POST /api/v1/stations/register`（`station_submissions` 表 + admin 审核流） | **用户自建主通道**（已有） |
| 流地址探测 | 后端 `GET /api/v1/stations/check-url`（已实现 URL 可播校验） | 流体检的服务端半边 |
| M3U 清单导入流水线 | `docs/station-import.md`：`scripts/import_external_stations.py` + `verify_audio.py` + `station_import_log` 批次记账 | **用户批量导入的服务端范式可复用** |
| 报告/下架 | `POST /api/v1/stations/report`（含版权原因）+ `docs/AppStore-5.2.3-回复与证据.md` 的 24h takedown 承诺 | UGC 合规配套（已具备） |
| 下载/缓存 | `cache-system.js` / `recording-manager.js`（用户主动触发、仅本机、5.2.3 已论证合规） | 保留，不动 |

### 1.2 要降权/砍的策展链路

| 链路 | 位置 | 处置 |
|---|---|---|
| 离线兜底全球目录 | `www/stations_data.js`（`BUILTIN_STATIONS`，`fetch-builtin.py` 生成） | P3 砍或收窄为「示例」 |
| 自动智能歌单 | `www/playlists_data.js`（服务端 10 场景 × 50 台，自动分发） | P3 砍自动分发 |
| 自动类目分发 | `www/station-categories-*.js` | P3 降级为「用户已添加台」的组织维度，而非 App 策展 |

---

## 2. 三大工具模块设计

### 2.1 模块 A：流解析 / 体检（最先做，最独立）

**价值点**：粘贴/选中的一个 stream URL，自动给出「这个台在我这儿能不能稳定放」的诊断卡。普通播放器给不了。

输入：一个 URL（手填 / 从 M3U / 从收藏选）。
输出诊断项：
- 格式：HLS(`.m3u8`) / MP3 / ICY / AAC / 未知（按扩展名 + Content-Type 嗅探）
- 可达性：HTTP 状态、是否出声（复用后端 `check-url`；服务端 `verify_audio` 出声口径）
- 需代理：是否命中 `station-hls.js` 的 `_CORS_BAD` 受限域名 → 提示「本 App 代理可解」
- 码率 / 延迟：能拿到则展示
- 建议动作：可播 → 加入自建库；不可达 → 标离线原因

实现要点：
- 前端新增 `www/stream-diagnose.js`（纯 JS，零新依赖）；探测走已有 `check-url` + 本地 fetch 嗅探
- 诊断卡挂到 `station-drawer.js` / 新建电台页
- i18n 补 key（`diagFormat/diagReachable/diagProxyNeeded/...`，中英同步 `i18n-manager.js`）

### 2.2 模块 B：M3U / 清单批量导入

**价值点**：拖一个电台清单（`.m3u` / `.m3u8` / `.pls`）进来，整理成个人库。电台清单现成（radio-browser 导出、TuneIn 导出、自己的收藏）——这是冷启动的关键。

解析规则（对齐 `station-import.md` 口径）：
- `#EXTM3U` / `#EXTINF:-1,name,url` 行解析；`.pls` 按 INI 解析
- 去重：`url_resolved` 规范化（去空格/标点/频率）+ 台名归一化，任一命中跳过（复用 `import_external_stations.py` 的去重逻辑）
- 字段映射到现有 `stations_data.js` 结构（`di/n/u/r/f/c/l`），导入即落自建库
- 可选：服务端「出声体检」开关（默认本地即可，离线也能用）

实现要点：
- 新增 `www/m3u-import.js`：`<input type=file>` + File API 读文本 → 解析 → 调模块 A 体检（可选）→ 写入 `window.favorites`
- 与模块 A 串联：导入列表逐条出体检结果
- i18n 补 key（`m3uImportTitle/m3uImported/m3uDedupe/...`）

### 2.3 模块 C：个人电台库管理（升级现有收藏体系）

**价值点**：把收藏/分组升级为「我的电台库」一级公民：多来源（手填/M3U/提交）、按来源/地区/语言自动归类、去重、已体检标记、历史。

实现要点：
- `window.favorites` 加 `source` 字段（`manual` / `m3u` / `submit` / `fav`）与 `diagnosedAt` 时间戳
- 分组基建复用 `station-groups.js` / `fav-groups-sync.js`（已支持账号级跨端）
- 「我的」页（`mine-page.js`）加「电台库」入口：按来源/地区/语言 tab 组织
- i18n 补 key（`myLib/myLibSource/...`）

### 2.4 冷启动缓冲（合规灰区里最安全的一招）

空库不吓人：提供 2–3 个**用户主动点才加载的「示例 M3U 清单」**（如「新闻台示例」「音乐台示例」），用户点「导入示例」才载入，非 App 自动分发。策展权仍在用户。

---

## 3. UGC 合规配套（一旦允许用户上传，5.2 强制项）

1. **内容审核 + 用户行为准则**：用户提交/导入的电台须可被举报、可下架（已有 `stations/report`）；用户协议补「用户上传内容责任」条款。
2. **takedown 流程**：已有 24h 下架承诺 + `feedback@` 通道（`docs/AppStore-5.2.3`）。在 App 内「关于」明示「我们提供下架机制」。
3. **元数据彻底改写**：`ios/app-store-metadata-en.md` 的 "Listen to global radio live / thousands of stations" 全删，改为工具定位描述（"Your personal radio toolkit: add your stations, import playlists, diagnose streams"）。截图换工具界面，**不露全球电台列表**。
4. **下载功能**：`cache-system` / `recording` 已是用户主动触发 + 仅本机，5.2.3 已论证合规，保留。

---

## 4. 任务清单（分阶段）

> 每阶段都走「沙箱验证」流程：本地改 → commit → `python scripts/deploy_sandbox.py` 自测 → 报告 → 等「发放」。
> 版本号纪律：任何改动先 `npm run bump`（patch），改 UI 必须同步补 `i18n-manager.js` 中英 key。

### P0 · 模块 A 流体检（最小可用，先落地一个独立价值）
- [ ] T-A1 新增 `www/stream-diagnose.js`：URL → 格式/可达/CORS/码率诊断卡
- [ ] T-A2 接后端 `GET /api/v1/stations/check-url`（无 token 可游客调用）；本地 fetch 嗅探 Content-Type/扩展名
- [ ] T-A3 诊断卡挂到新建电台页 + `station-drawer.js`
- [ ] T-A4 i18n 中英 key（`diag*`）补全 + `npm test` 过
- [ ] T-A5 沙箱部署 + 真机自测（活流/死流/CORS 受限流各一条）

### P1 · 模块 B M3U 导入
- [ ] T-B1 新增 `www/m3u-import.js`：File API 读 `.m3u/.m3u8/.pls`，解析 `#EXTINF`
- [ ] T-B2 去重逻辑对齐 `import_external_stations.py`（url_resolved + 台名归一化）
- [ ] T-B3 字段映射到 `window.favorites`（加 `source: 'm3u'`）
- [ ] T-B4 导入后逐条调模块 A 体检（可选开关）
- [ ] T-B5 i18n key（`m3u*`）+ 沙箱自测（含一个真实 M3U + 去重验证）

### P2 · 模块 C 自建库 + 冷启动示例
- [ ] T-C1 `window.favorites` 加 `source` / `diagnosedAt` 字段，存量数据兼容（默认 `fav`）
- [ ] T-C2 「我的」页 `mine-page.js` 加「电台库」入口：按 来源/地区/语言 tab
- [ ] T-C3 示例 M3U 清单（新闻/音乐各一）+ 用户主动「导入示例」按钮（非自动加载）
- [ ] T-C4 复用 `fav-groups-sync` 让电台库账号级跨端同步
- [ ] T-C5 i18n key（`myLib*`）+ 沙箱自测（多来源归类 + 跨端同步）

### P3 · 砍策展分发 + 元数据改写（⚠️ 战略点，须单独拍板）
- [ ] T-P3-1 砍 `stations_data.js` BUILTIN 自动加载（或降为示例清单之一）
- [ ] T-P3-2 砍 `playlists_data.js` 自动智能歌单分发；`station-categories-*` 降为「用户已添加台」的组织维度
- [ ] T-P3-3 改写 `ios/app-store-metadata-en.md`（去「全球/thousands」，转工具定位）+ 准备新截图
- [ ] T-P3-4 用户协议补「用户上传/导入内容责任」条款
- [ ] T-P3-5 出 IPA → 用户批准后 `build_ipa.sh --upload` 推 ASC → 提审

---

## 5. 风险 / 取舍

| 项 | 说明 | 缓解 |
|---|---|---|
| 失去开箱即用 | 用户首开是空库，拉新变难 | 模块 B（M3U 一键导入）+ 示例清单冷启动（P2） |
| 砍 BUILTIN/playlists 资产 | 现有最大资产战略放弃，不可逆 | P3 单独拍板；先 P0–P2 上线工具价值再砍 |
| 法律未彻底清零 | 用户自建后 App 暴露面大降，但「示例清单」仍属灰区 | 示例清单用户主动触发 + takedown 机制兜底 |
| 开发量 | A/B/C 三模块 + i18n，中等 | 分 P0→P1→P2 渐进，每阶段可独立交付 |

---

## 6. 与现有文档的关系

- 复用 `docs/station-import.md` 的 M3U 解析/去重/出声验证口径（模块 B 直接对齐）。
- 复用 `docs/AppStore-5.2.3-回复与证据.md` 的 takedown 机制（合规配套 §3.2）。
- 本方案是「定位转向」的总纲；P0–P2 是新增代码，P3 是删减现有代码 + 改写元数据。
