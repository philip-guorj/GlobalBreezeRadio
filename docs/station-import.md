# 外部清单导入流水线（stations + 批次记账）

来源已评估并入过的清单：

| 来源 | 条数 | 入库批次 | 说明 |
|---|---|---|---|
| deroverda/recommended-radio-streams | 141 | `step1` | CC0、96% HTTP 存活、16 个流派 |
| mikepierce/internet-radio-streams | 10 | `step1` | 只取有正经台名的（43 条是文件名的码率变体，跳过） |
| junguler/m3u-radio-music-playlists（95 个流派文件） | 14,714 | `junguler-1..4` | 96% 抽样存活、带流派、偏德系/欧洲 |
| jiexiang-radio（国内） | 211 | — | 走候选池 `station_candidates`，见 station-candidates.md |

## 三张表的分工

- `stations` —— 线上唯一数据源，前端只读这里。
- `station_candidates` —— 需要人工/长期观察的来源（商业平台直链等有法务风险的），`promote_uuid` 记录转正。
- `station_import_log` —— 外部清单的主库导入台账：`batch` / `source` / `verified_ok` / `rollback_at`，批次回滚和通过率统计都靠它。

## 脚本

```bash
# 1) 导入（幂等：uuid5(NS, url) + ON CONFLICT DO NOTHING）
python3 scripts/import_external_stations.py \
    --input /tmp/jg_batch1.jsonl --batch junguler-1 --source junguler [--dry-run]

# 2) 出声验证（复用生产 verify_audio.py，按批次取样）
ssh ubuntu@... 'cd /home/ubuntu && python3 batch_verify_import.py \
    --batch junguler-1 --workers 12 --duration 2 --rollback-failed'

# 3) 复测失败项（瞬时失败很常见，第二次能回来一批）
python3 batch_verify_import.py --batch junguler-1 --only-failed --workers 8
```

输入 JSONL 一行一条：`{"name","url","genre","kind","countrycode"}`，`kind` 可留空。

## 口径

- **存活 = 出声**：`lastcheckok=true` 只由 `verify_audio.py`（ffmpeg 解码出 PCM）写入，HTTP 200 不算。
- **失败防抖**：连续 2 次解码失败才下榜，单次失败只记 `audio_ok=false`。
- **回滚 = 下架不是删除**：`is_active=false`，收藏/历史不断链；`station_import_log.rollback_at` 记账。
- **去重**：URL（规范化，含 url_resolved）+ 台名归一化（去空格/标点/FM 频率）双口径，任一命中即跳过。
- **国家推断**：清单给值 > 流派语种（deutsch→DE 等）> 推流商（laut.fm/streamabc→DE，streamtheworld/securenetsystems→US）> 域名 TLD > 留空。

## 实测通过率（出声口径）

| 批次 | 入库 | 通过 | 通过率 |
|---|---|---|---|
| step1（deroverda+mikepierce） | 148 | 133 | 89.9% |
| junguler-1..4 | 14,714 | 见 `station_import_log` 统计 | ~89% |

注意：这些清单的 **HTTP 存活率（96%）和出声率（89%）不是一回事**——差的那 7 个百分点是「端口活着但不给音频流 / 解码不出 PCM / 静音」。

```sql
-- 随时看批次质量
SELECT batch, count(*) AS n,
       count(*) FILTER (WHERE verified_ok) AS ok,
       round(100.0 * count(*) FILTER (WHERE verified_ok) / count(*), 1) AS pct
FROM station_import_log GROUP BY 1 ORDER BY 1;
```

## 定期任务（已上线，服务器 crontab）

| 时间 | 任务 | 说明 |
|---|---|---|
| `10 */6 * * *` | `verify_pending.py --limit 1200 --workers 10` | 未验证/久未验证优先补验出声，新入库台几小时内自动上线或下架 |
| `30 4 * * 1` | `refresh_external_sources.py --source deroverda` | 每周一查新 + 补 `station_alt_urls` |
| `30 5 1 1,4,7,10 *` | `refresh_external_sources.py --source mikepierce` | 季度 |
| `0 6 1 * *` | `refresh_external_sources.py --source junguler --max-new 1500` | 每月 1 号，95 个流派文件 |

日志：`/var/log/br-verify-pending.log`、`/var/log/br-refresh-sources.log`。

为什么必须有 `verify_pending`：`lastcheckok` 的唯一权威写入者是 `verify_audio.py`，而它原先**没有任何定时任务**
（`check_connectivity` / `check_builtin_stations` 只写 `delay_ms`，`analyze_audio_content` 只写音频统计）。
新导入的台因此会长期停在 `lastcheckok=false`（前端显示离线）。

查新脚本的三个约束：
- 单轮新增上限 `--max-new`（deroverda 3000 / junguler 1500）：2 核机按 ~3 台/s 出声验证，超过会让验证拖过 6 小时窗口；
- 幂等：`uuid5(NS, url)` + `ON CONFLICT DO NOTHING`，重复跑不会翻倍；
- 已下架（`is_active=false`）的 URL 也计入去重集，避免每轮把死台当新增重新插一遍。

## 备用源表 `station_alt_urls`

```
station_uuid | url | source | genre | added_at | last_ok_at | fail_count
UNIQUE (station_uuid, url)
```

写入口径：清单里 URL 是新的、但台名归一化后能在库里找到 → 记为这个台的备用源，而不是新建一台。
目前由每周 deroverda 任务填充（首轮 65 条）。

**尚未接线**：播放失败时自动换到 `alt_urls` 需要改前端/服务端的选源逻辑（属于 `stream-router` 那条链路），
本表目前只是候选池。

## 已知遗留

- 5,378 台（约 8.8%）没有 `countrycode`：清单本身不带国家、托管商也判断不了，前端不显示国旗。后续可由 enrich 流程补。
- junguler 里 29% 是 laut.fm 用户自建频道（`*.stream.laut.fm`），随时可能关停，只能靠 6 小时一轮的体检持续清。
- 喜马拉雅那批（211 台）走的是候选池，未打 `experimental` 标记到 `stations`；如需在 UI 上区隔，要另加字段。
