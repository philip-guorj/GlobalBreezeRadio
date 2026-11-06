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

## 已知遗留

- 5,378 台（约 8.8%）没有 `countrycode`：清单本身不带国家、托管商也判断不了，前端不显示国旗。后续可由 enrich 流程补。
- junguler 里 29% 是 laut.fm 用户自建频道（`*.stream.laut.fm`），随时可能关停，只能靠 6 小时一轮的体检持续清。
- 喜马拉雅那批（211 台）走的是候选池，未打 `experimental` 标记到 `stations`；如需在 UI 上区隔，要另加字段。
