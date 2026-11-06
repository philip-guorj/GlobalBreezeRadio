# 候选电台池（station_candidates）

来源：[haonanren118/jiexiang-radio](https://github.com/haonanren118/jiexiang-radio) 的 presets 清单
（喜马拉雅 / CNR+地方 / 蜻蜓 qtfm），经本地批量探测后导入。

**这张表不参与线上任何查询。** 线上播放仍只读 `stations`，候选池是待观察的候选区。

## 为什么单独建表

- 直接写 `stations` 会立刻进入 API/推荐位，未经验证的源（尤其商业平台直链）会污染用户体验；
- 候选池可随时整表清空重来，不影响用户收藏与播放历史（收藏是按 `stations.station_uuid` 关联的）。

## 字段

| 字段 | 说明 |
|---|---|
| `url_key` | 规范化 URL（小写 scheme/host、去 fragment），唯一键，保证重复导入幂等 |
| `tier` | `public` = CNR/地方广电公开推流；`experimental` = 喜马拉雅/蜻蜓等商业平台直链 |
| `match_type` | `new_candidate` 库里没有这台；`name_exact` / `name_norm` 同名不同源（可当兜底源）；`url_exist` 完全重复 |
| `kind` | `hls_media` / `hls_master`（已二次解析到真媒体列表）/ `raw_audio` |
| `token_ipbind` | 子播放列表带 `wsSession`/`wsBindIP` 类 token 且 IP 绑定，必须「播放列表与分片同一出口 IP」 |
| `favicon` | 来自 jiexiang 的 `logo-index.json`（按台名精确匹配，514 条里补到 433 条） |
| `promote_uuid` | 转正后写入 `stations.station_uuid`，便于回溯 |

## 存活判定口径

不是「HTTP 200 就算活」，而是：

1. 拉 1.5KB 响应体，必须含 `#EXTM3U`；
2. 含 `#EXTINF` → `hls_media`；含 `#EXT-X-STREAM-INF` → 再下一层拿子列表，子列表含 `#EXTINF` 才算 `hls_master` 有效；
3. 返回 `{...}` JSON 的一律判死（喜马拉雅对失效频道的固定响应）。

## 导入 / 重跑

```bash
# 预览（不写库）
python3 scripts/import_station_candidates.py --dry-run \
    --logo-index /path/to/jiexiang-radio/presets/logo-index.json

# 实际写库（幂等，可反复跑）
python3 scripts/import_station_candidates.py \
    --csv docs/jiexiang-candidates-2026-11-06.csv \
    --logo-index /path/to/jiexiang-radio/presets/logo-index.json
```

CSV 由一次性探测脚本生成（在腾讯机上跑，避免跨境误差）：`docs/jiexiang-candidates-2026-11-06.csv`。

## 2026-11-06 首次导入结果

| 档 | 条数 | 其中新台候选 | 同名换源 | 完全重复 | 带台标 | token/IP 绑定 |
|---|---|---|---|---|---|---|
| public（CNR/地方） | 222 | 101 | 97 | 24 | — | 155 |
| experimental（喜马拉雅 278 + 蜻蜓 14） | 292 | 113 | 161 | 18 | — | — |
| **合计** | **514** | **214** | **258** | **42** | **433** | **155** |

存活率：喜马拉雅 278/536（52%，TTFB 中位 0.19s）、CNR/地方 222/386（58%，中位 1.5s，master 二次解析 2.5s）、蜻蜓 14/17（82%，但时通时不通，中位 3.4s）。

## 已知风险

1. **法务**：喜马拉雅/蜻蜓/企鹊是商业平台直链，属盗链；App 上架审核与平台投诉都是实际风险。`public` 档（CNR、地方广电公开推流）风险低得多。
2. **稳定性**：喜马拉雅 39% 已死且会整频道下线（不是临时抖动），必须周期复检，不能当主源。
3. **IP 绑定**：CNR 有 155 条经 `100ycdn.com` 且带 `wsBindIP`，走 CF 多 IP 出口会概率性失败；应固定走腾讯单 IP 出口。
4. **CRLF**：喜马拉雅 m3u8 是 CRLF，分片 URI 行末带 `\r`，代理重写必须 strip，否则拉不到分片。

## 转正路线（2026-11-06 已执行第一步）

用户决定：**直接入库，交给既有体检/筛选机制判定**，不再走"观察一周"流程。

已执行：
1. `scripts/promote_candidates.py` 把 `match_type='new_candidate'` 的 214 条里（3 条因 URL 已存在跳过）**211 条写入 `stations`**：
   `public` 98 + `experimental` 113（喜马拉雅 110 / 蜻蜓 3）；写入时 `lastcheckok=false`、`delay_ms=0`、
   `lastchecktime=NULL`，直接进入体检队列（`/stations/check` 回调按 `station_uuid` 回写健康态）。
2. `station_uuid` 用 `uuid5(NS, url_key)` 确定性生成，重复跑幂等（`ON CONFLICT DO NOTHING`）。
3. 候选池保留：`promote_uuid` 记下转正后的 uuid；`name_exact`/`name_norm` 的 258 条**不转正**
   （stations 无多源字段，同名插入会造成重复台），继续当兜底源候选。

后续（未执行）：
- 观察体检结果：`select count(*) filter (where lastcheckok), count(*) from stations where created_at > '2026-11-06'`
- 体检通过率低的来源（尤其喜马拉雅整频道下线）用候选池复检 + `is_active=false` 下架
- 若要长期维护，加一个 6~12h 一轮的 `probe` 任务回写 `delay_ms/lastcheckok`

