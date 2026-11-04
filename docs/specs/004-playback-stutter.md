# 004 — 播放偶发停顿 4 项修复（收编）

- 状态: dev 已实质完成（改动落工作区，收编提交）；沙箱听感 + 生产重启待发放
- Bump 类型: patch（纯 bug 修复）
- 需求（一句话）: 用户侧「偶发停顿」四因修复：checkin 脏票/双连接挤占 listener、代理池 50 连接上限 + 30s 读超时、ExoPlayer 渲染线程锁竞争 + 每秒格式化日志
- 方案来源: 侧会话排查 2026-11-04，完整改动说明与验证口径见 `docs/handoff-004-playback-stutter.md`（收编按 002 模式：不重复改码）

## 改动清单（4 文件，零重叠于 003/1280 UI 批次）

| 文件 | 改动 |
|---|---|
| www/modules/player-core.js | autoReportDelay 重写：在播用主链路 TTFB / 既有 delay_ms 做心跳，零新开连接；仅链路停/错才探针，单次终态防双发 |
| www/proxy-config.js | 新增 brGetExitTtfb(host)：出口学习表指数加权 TTFB（3 天 TTL） |
| server/api_server.py | _PROXY_LIMITS max_connections 50→300 / keepalive 20→60；流式 read 超时 30s→300s |
| android/.../GainAudioProcessor.java | 渲染线程热路径去 synchronized（全 volatile）；AGC 日志每秒→每 ~10s + 前置判断 |

## 验证门（收编时已过）

- node --check player-core.js / proxy-config.js ✅
- python3 -m py_compile api_server.py ✅
- rg 单命中: `read=300.0`、`max_connections=300` ✅
- gradlew :app:compileDebugJavaWithJavac ✅（真机听感列待发放）

## 待发放清单（红线：本 spec 不做生产写入）

- server/api_server.py 生产 `br-api` 重启（发放门控）
- Java 改动下次 APK 重建生效（node scripts/build_apk.mjs）；iOS 无 ExoPlayer 路径不受影响
- 沙箱 ≥2 分钟代理电台无停顿听感 + user_delay_reports 无成对 delay_ms=0 脏行
