# 003 — 探索页磁贴墙（大洲/类型/语言三组磁贴 + 大洲→国家两级下钻）

- 状态: done（沙箱全链路验证通过；1277 待发放）
- Bump 类型: minor（新功能：前端磁贴墙 + 服务端 4 个统计端点）
- 需求（一句话）: 探索页筛选区从「四行下拉」改为三组磁贴墙（大洲/类型/语言，带电台数徽标），大洲磁贴下钻到国家列表（磁贴+搜索框，中英名过滤），点国家进该国电台列表 + 组合筛选条
- 方案来源: `docs/探索页磁贴改造方案.md`（v2，用户已拍板：无 A-Z 索引、磁贴下钻到语言/类型、大洲→国家两级、国家提供搜索框）

## 现状盘点（2026-11-04 核实）

已就位（不重复做）:
- `_COUNTRY_CONTINENT` 静态映射 + `_CONTINENT_COUNTRIES` 反查表（server/api_server.py:3140s-3180）
- `GET /api/v1/explore?continent=` 大洲筛选参数（L3193）
- `GET /api/v1/countries`（国家+电台数，L2966，无 continent 参数）
- 前端 `_filterCountryList` 国家过滤（www/station-categories-1.js:955）
- 中文国名映射 `countryNames`（www/i18n-manager.js:923/2054）
- 第一步 tags_enriched 规范化（方案第一节，已完成）

缺:
- `GET /api/v1/continents`（各大洲电台数）
- `GET /api/v1/languages`（Top 语言 + 电台数）
- `GET /api/v1/categories`（精选类型磁贴 + 电台数）
- `/api/v1/countries` 的 `?continent=` 过滤
- 前端磁贴墙 UI（现为四行下拉 explore-row，station-categories-1.js:634）

## 服务端改动（server/api_server.py）

1. `GET /api/v1/continents`：固定 6 大洲（asia/europe/africa/north_america/south_america/oceania），
   按 `_CONTINENT_COUNTRIES` 的 countrycode 列表聚合 `count(*) WHERE is_active`；`@_api_ttl_cache(3600)`。
   响应: `{"data":[{"continent":"asia","total":12345}, ...]}`（6 行全量返回，缺电台的洲 total=0）
2. `GET /api/v1/countries?continent=<可选>`：现有端点加可选参数；传入时 countrycode 限定在
   `_CONTINENT_COUNTRIES[continent]` 内；不传行为不变（老调用方零影响）
3. `GET /api/v1/languages?limit=15`：按 `languagecodes` 拆分统计（该字段形如 `zh,en`，
   SPLIT 后 LOWER 计词频，取 Top limit；剔除空值与超长异常值）；响应 `{"data":[{"language":"zh","name":"中文","total":n}...]}`。
   name 用 i18n 同源映射（语言码→展示名，服务端内置中英双语小字典，前端也可覆盖）
4. `GET /api/v1/categories`：精选 6 类（music_all/news/sports/talk/religious/entertainment，
   与方案磁贴一一对应），SQL 按 `_CAT_MAP` patterns 对 `COALESCE(NULLIF(tags_enriched,''), tags)`
   ILIKE 聚合计数（一次查 6 组 count，避免 6 次往返）；响应 `{"data":[{"category":"music_all","total":n}...]}`

## 前端改动（www/station-categories-1.js + www/styles.css）

1. `_renderExplorePage` 筛选区替换为磁贴墙 `.explore-tiles`（三组：大洲 6 磁贴 / 类型 6 磁贴 / 语言 Top15 磁贴），
   每磁贴: emoji/图标 + 名称 + 电台数徽标；进入时并发拉 `/continents` `/categories` `/languages`（任一失败该组隐藏，不阻塞页面）
2. `_exploreState` 增加 `view: 'tiles' | 'countries' | 'list'`：
   - 点类型/语言磁贴 → `view='list'`：设置对应 category/language 后立即 `_doExploreSearch()`；
     结果区顶部渲染筛选条（chips）：当前 类型/语言 徽标（可点掉）+ 地区下拉（复用 `_openCountryPicker` overlay）+ 语言下拉（复用 `_openLangPicker`）
   - 点大洲磁贴 → `view='countries'`：`/countries?continent=` 拉国家，渲染国家磁贴网格
     （中文国名 + 英文国名 + 电台数）+ 搜索框（`_filterCountryList` 过滤，补 `countryNames` 中文匹配）；点国家 → `view='list'` 带 country+continent 搜索
   - 搜索框（关键词）与 AI 搜索按钮保留在磁贴墙顶部；「重置」回到 `view='tiles'`
3. CSS `.explore-tiles`：grid（每行 3 列、磁贴内图标+名+徽标竖排）、渐变色底、入场渐显动画；
   国家磁贴 `.country-tile` 行式（国旗+名+数）；筛选条 chips 复用 `.explore-btn` 视觉档

## 验收标准（可逐条验证）

- [x] `curl https://dev.breezeradio.com.cn:8101/api/v1/continents` 返回 6 行含 total（沙箱 API）
- [x] `curl '/api/v1/countries?continent=asia'` 仅含亚洲国家码；不带参数与老行为一致
- [x] `curl '/api/v1/languages?limit=10'` 返回 ≤10 行 Top 语言含 total
- [x] `curl '/api/v1/categories'` 返回 6 类含 total
- [x] 沙箱前端：探索页渲染三组磁贴（带电台数）；点「音乐」出电台列表 + 筛选条（地区下拉可组合）；
      点「亚洲」出国家磁贴墙 + 搜索框，输入「中国」或「China」均命中 CN 磁贴；点中国出该国电台 + 类型/语言筛选条
- [x] 「重置」回磁贴墙；老 `explore?continent=` 调用方（App 老版本）响应结构不变
- [x] `npm test` 全绿；沙箱 `deploy_sandbox.py` 部署后无新增 WARNING 刷屏
- [x] 发布: `npm run bump --minor`（6.18.0/1277）+ `version_sync.py --check`；生产发放须用户「发放」指令

## 范围外（本轮不做）

- A-Z 索引（用户已明确去掉）
- 省/市第三级下钻（现有 state 筛选保留在地区下拉内）
- 磁贴数量/顺序个性化配置
- 国家磁贴电台数与洲统计的实时一致性（3600s TTL 缓存口径即可）


## 发布说明（阶段 4/5，2026-11-04）

- 沙箱验证：磁贴墙三组（大洲 6 / 类型 6 / 语言 Top15）带台数徽标渲染正常；大洲→国家下钻
  48 国（亚洲），搜索框中/英名（日本/japan、法国/france 各按所属大洲过滤）均命中；点国家
  进电台列表 + 组合筛选条（类型/语言/地区 chips 可摘除）；「重置」回磁贴墙（含磁贴墙显示恢复）。
- 同版本（1277）并带：分类页台名再缩一档（--font-10→--font-8）、搜索页文字除标题外统一缩一档、
  5 列结果卡间距 14→22px + 台标缩至 84% 宽。
- 服务端 4 端点（/continents、/languages、/categories、/countries?continent=）已随沙箱 API 部署验证。
- 生产发放须用户「发放」指令（deploy_all.py，API 重启 + www 热更 1277）。
