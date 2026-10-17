# 收藏电台分组（Fav Groups）跨设备同步 —— 实施方案

> 状态：**已实施并部署沙箱（6.4.0 / 988），待验收**；生产未发放。
> 撰写依据：读码 + 线上实测（2026-10-17）。所有"实测"结论均可复现。
> 关联：`www/station-groups.js`、`www/fav-groups-sync.js`、`www/user-auth.js`、`server/api_server.py`、`server/auth_api.py`、`scripts/deploy_fav_groups.py`

## 实施结果（2026-10-17）

一句话：**阶段 0/1/2 全部落地，阶段 3 只做到沙箱站**（iOS 真机、安卓 APK、生产发放待验收后决定）。

已交付：

| 层 | 文件 | 内容 |
|---|---|---|
| 迁移 | `server/migrate_user_tokens.sql` | `user_tokens` 表 + `br_active_tokens` 视图（多设备 token 的唯一来源） |
| 迁移 | `server/migrate_fav_groups.sql` | `user_fav_groups` / `user_fav_group_items`（纯新增，带墓碑与索引） |
| 后端 | `server/api_server.py` | `GET/POST /api/v2/me/fav-groups[/sync]`；`get_user_id` 改查视图（带迁移缺失兜底） |
| 后端 | `server/auth_api.py` | 登录写 `user_tokens`（SAVEPOINT 包裹，迁移未跑也不 500）；登出只作废当前 token |
| 后端 | `server/entitlement.py` | token→user_id 走同一视图（VIP 判定不再因多设备失效） |
| 部署 | `scripts/deploy_fav_groups.py` | `check` / `sandbox` / `deploy` 三模式，顺序校验 + 自动回滚（照 `deploy_entitlement.py`） |
| 前端 | `www/fav-groups-sync.js`（新） | 操作队列、先推后拉、防抖 1.5s、指数退避重试、VIP 402 保留队列 |
| 前端 | `www/station-groups.js` | 成员规范化 key、**修掉 prune 落库**、同步钩子、分组拖拽排序手柄、`replaceGroups/getGroups/stationForKey` |
| 前端 | `www/user-auth.js` | `syncFavorites` 完成后顺带同步分组；登出清同步状态 |
| 前端 | `www/station-categories-3.js` | 「我的」页同步状态追加分组数量/待同步 |
| 前端 | `www/station-categories.js` | 收藏为空但存在分组时仍渲染分组区（新设备中间态） |
| 前端 | `www/i18n-manager.js` | 9 个新键，zh/en 双份 |
| 前端 | `www/styles.css` | `.fg-reorder-handle` / `.fg-reordering` |
| 测试 | `tests/fav-groups-sync.test.js` | 16 个用例（变更集归并、快照解析、墓碑、未解析成员） |

相对原方案的**三处调整**（实施时发现更优/更必需）：

1. **上传改成「操作队列」而不是「整份成员列表」**。若每次上传整组，B 设备的旧成员列表会把 A 刚删掉的成员"复活"。改成 delta 后，只有用户真正改过的实体才会上报。
2. **排序值改由服务端统一分配**（`(idx+1)*10`），客户端只用 `reorder` 上报整份 id 顺序 —— 避免逐组 LWW 把顺序拼错，也避免客户端/服务端基准值不一致。
3. **补了 `scripts/deploy_fav_groups.py` 的 `sandbox` 模式**：沙箱后端代码在 `/home/ubuntu/dev`，此前**没有任何脚本同步它**（`deploy_sandbox.py` 只发前端），这个缺口一直在。

验证记录（沙箱，共用生产库，测试账号已清理）：

- API E2E 7 项全绿：VIP 402 门控 / 上传+排序+`not_found` / 幂等重提 / **多设备双 token 同时有效** / 成员墓碑 / 分组墓碑 / 登出只作废当前 token。
- 浏览器端到端：设备 B（空分组）拉取→拿到 A 的分组与成员；B 改名+新建+排序→A 用**原 token**拉取→看到全部变更。
- P0 修复实证：清空收藏并重载后，分组成员仍在（老代码会被 prune 掉）。
- 单测：`npx vitest run` 4 个文件 49 个用例全过。

沙箱访问：`https://dev.breezeradio.com.cn/`（6.4.0 / 988）。

---


## 0. TL;DR

分组目前**只存本机**（`localStorage['radioFavGroups']`），且代码注释明确写着"不云同步"。而**收藏**早已云同步（`/api/v2/me/favorites/sync`，全量替换、VIP 门控）。

好消息：地基基本齐——登录体系、设备标识、收藏↔`stations.id` 的三路匹配逻辑、迁移脚本范式（`scripts/deploy_entitlement.py`）都有现成可抄。

坏消息：**有三个必须先解决的坑**，否则做出来是"看起来能同步、实际会丢数据/互相踢下线"：

| # | 坑 | 后果 | 严重度 |
|---|---|---|---|
| 1 | `users.token` 是**单列单 token**，B 设备登录立刻作废 A 设备 token | 跨设备根本走不通；A 被静默登出（401 → 清 token → 弹登录框） | **P0 阻塞** |
| 2 | `_pruneOrphans()` 会把"当前本地收藏里匹配不上的成员"**静默删除并落库** | 新设备收藏还没下回来时会删成员，再上传 → 把老设备的成员**传染式删除** | **P0 数据安全** |
| 3 | 成员标识是 url/uuid/int id 混杂的多 key 冗余数组 | 跨设备对不上号（历史同类事故：本地旧收藏 id 是 radio-browser UUID，服务端是自增 int） | **P0 正确性** |

建议顺序：**先修坑 1（多 token）→ 再做同步（顺带修坑 2、3）**。分组同步本身工作量不大，坑才是主要成本。

---

## 1. 现状盘点（实测，非推测）

### 1.1 本地

```
localStorage['radioFavorites']  // 收藏：已是云同步的权威副本
localStorage['radioFavGroups']  // 分组：[{ id:'g_xxx', name:'通勤', members:[key,...] }, ...]
localStorage['br_device_id']    // 稳定的每安装设备号（w+ts36+rand，Entitlement.deviceId()）
```

- `members` 里**同一台电台会存多个 key**（`_stationKeys()`：`url_resolved`、`url`、`station_uuid`、`stationuuid`、`id`、`station_id` 全部塞进去）。
- `groups[]` 的**数组顺序即展示顺序**；拖拽只做"电台拖进分组"（`_handleDrop`），**没有分组排序**功能。
- 「全部电台」是虚拟项（`ALL_ID = '__all__'`），不入库、不入同步。
- `renderSectionHTML()` 每次都调 `_pruneOrphans()`（→ 坑 2）。

### 1.2 云端（线上库实测：`radiobreeze`）

```
user_favorites(id, user_id, station_id, added_at)      -- 只有"哪台"，没有分组、没有顺序
users(id, email, device_id, token, token_exp, created_at, last_login, name, total_listening_duration)
```

- `users` **只有一列 `token`** → 单会话。`get_user_id()` 就是 `SELECT id FROM users WHERE token=%s AND token_exp>NOW()`。
- 收藏同步是**全量替换**语义：`POST /api/v2/me/favorites/sync` 先 `DELETE` 再批量 `INSERT`，靠 `EMPTY_SYNC_GUARD`（空列表 + `force≠true` + 云端非空 → 400）兜底。**这个语义造成过线上事故**（代码注释里写着"历史事故根因"）。
- 收藏同步**已有 VIP 门控**：`is_enforced(platform) && !has_vip(uid)` → 402 `{code:'VIP_REQUIRED', feature:'收藏云同步'}`。
- 线上实测 `BR_VIP_GATE_ENABLED=1`、`EXEMPT_PLATFORMS` 为空（方案 A 全平台门控）→ **收藏云同步现在就是 VIP 功能**。
- 体量：用户 331、有收藏的用户 149、收藏总条数 1441、近 30 天活跃 170。→ 数据量小到"每用户一份文档"都绰绰有余，但为了不丢数据仍建议行级建模（见 §3）。

### 1.3 登录 / 设备

- `POST /auth/login`：**邮箱 + 昵称，无密码、无验证**，用户不存在即自动注册；登录成功即覆盖 `users.token`（`token_exp = now + TOKEN_DAYS`）。
- 401 处理：客户端 `_handleAuthError` 会**删掉本地 token 并弹登录框** → 坑 1 的体感就是"另一台登录，这台被踢出去"。

### 1.4 环境（**重要，直接影响验证方式**）

- 沙箱站 `dev.breezeradio.com.cn`：`/api/` → `127.0.0.1:8101`（`br-api-dev`），`/auth/` → `8201`（`br-auth-dev`）。
- `br-api-dev` 的 `WorkingDirectory=/home/ubuntu/dev`，`EnvironmentFile=/home/ubuntu/dev/.env`，其中 `BR_DB_HOST=127.0.0.1`、`BR_DB_NAME=radiobreeze`；生产 `/home/ubuntu/.env` **没有** `BR_DB_*` 覆盖项，走 `server/db_config.py` 的同名默认值（`127.0.0.1:5432/radiobreeze`）。
  → **沙箱后端与生产共用同一套 PostgreSQL、同一批用户数据。**
- `/home/ubuntu/dev/api_server.py` 与 `/home/ubuntu/api_server.py` **md5 不同**（沙箱是较旧的代码副本），且 **`deploy_sandbox.py` 只发前端**（只写 `/var/www/breezeradio-dev`），**没有任何脚本同步 `/home/ubuntu/dev` 的后端代码**。

---

## 2. 目标与非目标

**目标**
1. 同一账号在 iOS / Android / Web 任意设备上看到**同一份分组**（组名、成员、增删）。
2. 离线可用：断网时照常建组/拖电台，联网后自动补齐。
3. **合并语义**：任何设备**不会因为同步而丢组或丢成员**（只在用户显式删除时删）。
4. 未登录用户行为完全不变（继续纯本地）。

**非目标**
1. 不做分享/协作/多人共用分组。
2. 不同步"全部电台"虚拟项、不同步手风琴展开态（纯 UI 态）。
3. 不做分组排序同步（当前无此功能；预留字段即可）。
4. 不把分组数据喂给推荐/统计管道（`user_favorites` 是推荐算法的输入之一，**分组表不进推荐**，避免用户给分组起个名字就影响推荐）。

---

## 3. 数据模型（服务端，纯新增表）

```sql
-- server/migrate_fav_groups.sql
CREATE TABLE IF NOT EXISTS user_fav_groups (
    user_id     INTEGER      NOT NULL,
    group_id    TEXT         NOT NULL,                     -- 客户端生成 'g_<ts36><rand>'，加用户维度后天然唯一
    name        TEXT         NOT NULL DEFAULT '分组',
    sort_order  DOUBLE PRECISION NOT NULL DEFAULT 0,       -- 预留（当前无排序 UI）
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ,                               -- 墓碑：解散分组
    PRIMARY KEY (user_id, group_id)
);

CREATE TABLE IF NOT EXISTS user_fav_group_items (
    user_id     INTEGER      NOT NULL,
    group_id    TEXT         NOT NULL,
    station_id  INTEGER      NOT NULL,                     -- 统一锚点：stations.id（不是 url、不是 radio-browser uuid）
    added_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ,                               -- 墓碑：移出分组
    PRIMARY KEY (user_id, group_id, station_id)
);
CREATE INDEX IF NOT EXISTS idx_ufgi_user      ON user_fav_group_items(user_id);
CREATE INDEX IF NOT EXISTS idx_ufgi_group     ON user_fav_group_items(user_id, group_id);
```

要点：

- **所有时间戳由服务端产生**（`NOW()`），客户端回传的时间**只作为参考不参与裁决** → 彻底免掉"设备时钟不准导致谁覆盖谁"的问题。
- **墓碑而不是硬删**：`deleted_at` 非空的行保留 ≥90 天再 GC。否则"设备 A 离线时删组、设备 B 在线时往里加成员"，重连后 A 的删除会被 B 的加入覆盖（或反之）——墓碑让删除也是一次"发生在后的事件"。
- **成员以 `stations.id` 为唯一锚点**：与 `user_favorites.station_id` 同一体系，跨端稳定；url 会变、radio-browser uuid 本地服务端两套，都不能当主键。
- 迁移是**纯新增**，不动任何现有表 → 对老版本客户端零影响。

---

## 4. 同步协议

### 4.1 端点（新增，不改现有契约）

```
GET  /api/v2/me/fav-groups
     → 200 { groups:[{group_id,name,sort_order,updated_at,deleted_at}],
             items:[{group_id,station_id,added_at,deleted_at}],
             stations:{ "<station_id>": {…s.* 完整行…} },   # 便于客户端回填 url/uuid/name
             server_time:"2026-10-17T…" }

POST /api/v2/me/fav-groups/sync
     body { groups:[…], items:[…] }        # 只提交"本地变更集"（dirty 行），不是全量
     → 200 与 GET 同构的权威全量结果
```

- **不做"全量替换"**：不 `DELETE` 任何东西，只按行 upsert → **结构上杜绝**了收藏同步那个"空列表清空云端"的事故类型。空 body = 无操作（天然幂等）。
- **LWW 裁决 = 服务端接收顺序**（后到者赢）：`INSERT … ON CONFLICT (…) DO UPDATE SET name=EXCLUDED.name, updated_at=NOW(), deleted_at=EXCLUDED.deleted_at`。
- **成员集合语义 = 并集 + 墓碑**：A 加台、B 加另一台 → 两台都在（这是"不丢数据"的核心）；A 移出台、B 又加回同一个台 → 看谁最后到达服务端。
- 幂等性：同一变更重复提交无副作用（结果相同，`updated_at` 刷新但语义不变）。
- 未登录 → 401；命中 VIP 门控且非会员 → 402 `{code:'VIP_REQUIRED', feature:'分组云同步'}`（与收藏同款，前端复用现有提示）。

### 4.2 客户端合并函数（纯函数，可单测）

```
mergeFavGroupsFromCloud(cloud, local) -> { groups, items }
  1) 组：按 group_id 合并；云端 deleted_at 非空 → 本地移除（保留墓碑）
  2) 成员：本地 ∪ 云端；任一侧 deleted_at 非空 → 以"另一侧更晚的 added_at"判断是否恢复
  3) 无法解析成 station_id 的本地成员：**保留在本地、不入库、不删**
```

前 3 条都是纯数据变换 → 放 `tests/fav-groups-sync.test.js`，用 vitest 覆盖：并发加/删、墓碑、名字冲突、无法解析成员、空输入。

### 4.3 客户端触发点

| 时机 | 动作 |
|---|---|
| 登录成功后（现有 `syncFavorites('first'/'both')` 同一处） | 拉取 + 合并 + 回写 |
| 应用启动 / 进入收藏页 | 静默拉取（带 `lastSyncAt` 节流，≥5 分钟） |
| 每次分组改动（建组/改名/解散/拖入/移出） | 本地打 dirty 标记 → **防抖 1.5s** → 静默上传变更集 |
| `window.online` 事件 / 上传失败 | 退避重试（指数，上限 ~5 分钟），dirty 保留 |
| 登出前 | 尽力 flush（与现有 `syncFavorites('upload')` 同一位置） |

`dirty` 使用 `localStorage['radioFavGroupsDirty']`（`{groups:{id:1},items:{'gid|sid':1},ts}`），上传成功后清对应项——**只上传变更，避免把整份分组反复覆盖**。

---

## 5. 客户端改造清单

### 5.1 `www/station-groups.js`

- `load()` 时给每个组补 `updated_at` 兜底（老数据无此字段）。
- 新增"成员 key ⇄ station_id"双向解析：
  - 上传：用本地 `favorites` 里同 key 的对象取 `station_uuid`/`name`，交给服务端三路匹配（复用 `/me/favorites/sync` 已有逻辑，服务端返回 `not_found` 的**保留本地**）。
  - 下载：用响应里的 `stations` 映射，把 `station_id` 转回成员 key（优先 `url_resolved`）。
- 导出 `window.FavGroups.onLocalChange(cb)`（供同步模块挂钩），保持现有 `renderSectionHTML/bind/getGroupStations` 签名不变。

### 5.2 `www/fav-groups-sync.js`（新增，~180 行）

拉取/上传/合并/重试/节流全部收在这一处，避免污染 `station-groups.js`。经 `BRState`/`eventBus` 通知 UI 重绘（沿用现有 `favorites-synced` 的模式，新增 `fav-groups-synced`）。

### 5.3 **修坑 2**：`_pruneOrphans()`

现状：渲染时把匹配不上的成员**落库删除**。
改为：**渲染期只跳过、不落库**；且"删除成员"只能由**用户显式操作**（拖出分组）产生，并且必须以"本地收藏已同步完成"为前提。
附带收益：现在"清缓存/新设备上收藏还没下回来 → 分组被静默清空"的隐患一并修掉。

### 5.4 UI 与文案

- 「我的」页现有"同步收藏夹（可展开：上传/下载/双向）"区块（`station-categories-3.js:472` 起）→ 追加一行分组状态：`分组 N 个 / M 台`，失败时给重试入口。
- 未登录：沿用"请先登录"；非 VIP：提示开通（复用 `vipB3` 同款组件）。
- i18n **必须 zh/en 双份**（`www/i18n-manager.js`）：`fgSyncTitle`、`fgSyncOk`、`fgSyncFailed`、`fgSyncLoginFirst`、`fgSyncVipRequired`、`fgSyncRetry` 等约 6–8 键。

---

## 6. 修坑 1：多设备 token（P0，建议独立先做）

**问题**：`users.token` 单列 → 同账号第二台设备登录即作废旧 token（A 端 401 → 被登出并清 token）。

**方案（向后兼容，不需要同步发版）**

```sql
-- server/migrate_user_tokens.sql
CREATE TABLE IF NOT EXISTS user_tokens (
    token        TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL,
    device_id    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_tokens_user ON user_tokens(user_id);
```

- `/auth/login`：**仍然照写 `users.token`**（老客户端/老查询不受影响），同时在 `user_tokens` 插一行。返回的 token 就是这一行的 token。
- `get_user_id()` / `/auth/check`：先查 `users.token`，miss 再查 `user_tokens`（带 `expires_at > NOW()`）。
- `/auth/logout`：只删当前 token 在 `user_tokens` 的行；若是 `users.token` 则照旧清空。
- 遗留：**老客户端**（还在读 `users.token` 的那些版本）依然会被同账号的新登录踢掉——属预期，随客户端升版自然收敛。

---

## 7. 门控与商业决策（需要你拍板）

线上 `BR_VIP_GATE_ENABLED=1` 且无豁免平台，**收藏云同步当前 = VIP 功能**。若分组同步沿用同一门控：

- 默认结果：**非会员用不了分组同步**（本地分组功能当然还能用）。
- 如果希望"分组同步免费、收藏同步 VIP"，需要一个**特征级豁免**（不改总开关），例如在 `server/entitlement.py` 加 `GATE_FREE_FEATURES = {'fav_groups'}` 之类的最小改动。

这一条是产品决策，不是技术决策，所以列入待拍板（§11）。

---

## 8. 实施顺序与文件清单

**阶段 0（前置，独立可发布）· 多设备 token**
- 新增 `server/migrate_user_tokens.sql`
- 改 `server/auth_api.py`（login/logout/check）、`server/api_server.py`（`get_user_id`）
- 新增 `scripts/deploy_user_tokens.py`（照抄 `scripts/deploy_entitlement.py` 的**顺序校验**范式：先传依赖 → 远端验 `import` → 建表 → 再传主文件 → 重启 → 健康检查 → 失败回滚）
- 不需要前端改动、不需要升版

**阶段 1 · 服务端分组同步**
- 新增 `server/migrate_fav_groups.sql`、`server/apply_fav_groups_sql.py`（远端建表，走 `db_config`，服务器没配 `BR_DB_PASSWORD` 时 `psql` 会卡密码）
- 改 `server/api_server.py`：新增 2 个端点（~180 行，含门控、幂等、`not_found` 回执）
- 老客户端无感；沙箱验证需**手工**同步后端（见 §9.1）

**阶段 2 · 客户端（需升版：`npm run bump`，patch 起步，前端功能性质 → minor 亦可）**
- 新增 `www/fav-groups-sync.js`
- 改 `www/station-groups.js`（key↔station_id、dirty 标记、**prune 修复**）
- 改 `www/user-auth.js`（触发点）、`www/station-categories-3.js`（我的页状态）
- 改 `www/i18n-manager.js`（zh/en 双份）、`www/index.html`（按序 defer 引入新脚本）、`CHANGELOG.md` 记一行
- 新增 `tests/fav-groups-sync.test.js`

**阶段 3 · 发布**
- 沙箱：`python scripts/deploy_sandbox.py`（前端）+ 手工后端到 `/home/ubuntu/dev` + `sudo systemctl restart br-api-dev`
- 三端同步（iOS 真机 + 安卓沙箱 APK + 沙箱站）→ 四端同步（生产网站 + 安卓生产版），定义见 `SOP-DEPLOY.md`
- 生产后端走 `deploy_all.py`（它会同步 `server/` 并重启 `br-api`）；**数据库迁移不会自动跑**，必须先手工执行（这是现有 21 个 `migrate_*.sql` 的一贯做法）

---

## 9. 验证方案

### 9.1 沙箱的坑：和后端共用生产库

`br-api-dev` 连的就是生产 `radiobreeze` 库。所以沙箱验证**必须用专门测试账号**（如 `otg-test+grp@example.com`），验证完清理 `user_fav_groups` / `user_fav_group_items` / `users` / `user_tokens` 里的测试行，**不要拿真实用户账号做破坏性实验**（尤其"解散分组/移出成员"会真的写进生产库）。

另：沙箱后端代码在 `/home/ubuntu/dev`，与仓库**不同步且更旧**。要测新端点必须先把 `api_server.py` 等推上去再重启 `br-api-dev`（顺手补一个 `scripts/deploy_sandbox_backend.py` 是值得的，之前一直缺）。

### 9.2 双端联调脚本（人工，沙箱）

1. 桌面 Chrome 登录测试账号 → 建 2 组、每组 3 台 → 看"我的"页状态。
2. 第二个浏览器 profile（或手机）同账号登录 → 应看到同样 2 组 6 台。
3. 断网（DevTools offline）在 A 端改名/加台 → 联网 → B 端刷新应看到。
4. 并发：A 建组、B 同时删组、各自联网 → 结果符合 §4.1（现代码不丢成员）。
5. 反向验证坑 1：A、B 同时在线，B 登录后 A 是否还能调接口（阶段 0 修完应是 200）。

### 9.3 自动化

- 合并纯函数：`npx vitest run tests/fav-groups-sync.test.js`
- 服务端：仓库无 pytest 基建 → 沿用现有做法，写 curl 冒烟脚本在沙箱打（含 401 / 402 / 空 body / 幂等重复提交四例）

---

## 10. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 传染式删除（坑 2 未修就上线） | 阶段 2 必须先修 `_pruneOrphans`；服务端不接受"全量替换"式删除 |
| 时钟偏移导致错判 | 裁决时间戳全部服务端产生 |
| station 对不上（url 变、uuid 双体系） | 统一以 `stations.id` 锚定；解析失败保留本地、不入库、不删 |
| 用户看不到没同步 | 我的页状态 + 失败重试入口 |
| 迁移出错 | 纯新增表，回滚 = 下端点；DDL 顶层 `IF NOT EXISTS` 可重复执行 |
| 前端回滚 | 前端走热更，`sw.js` 版本可回退；但已升 versionCode 不可逆（老设备只认更大 code） |
| 隐私 | 分组表不参与推荐/统计；仅 owner 可读 |

---

## 11. 待拍板（需要你的决定）

1. **分组同步是否也限 VIP？**（现状总开关已开 → 默认限 VIP；若要免费需加特征级豁免）
2. **先单独做阶段 0（多设备 token）吗？** 不做的话跨设备同步名存实亡。
3. **两台设备各建同名分组** → 合并后保留两个同名（简单、不猜意图）还是自动合并（需额外规则）？建议前者。
4. **分组排序**当前不存在，是否要这次一起加（A 端排好的顺序同步到 B 端）？不加则 `sort_order` 只是预留字段。
5. **工作量预估**：阶段 0 ≈ 0.5 天；阶段 1 ≈ 0.5 天；阶段 2 ≈ 1 天（含单测）；阶段 3 三端/四端发布 ≈ 0.5 天。合计 **≈2.5 天**（不含被拒/iOS 审核等外部等待）。
