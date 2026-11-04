# 交接：播放偶发停顿 4 项修复（工作区 dev 已完成，待收编为 spec 004 走 devloop 验证+发布）

- 来源：侧会话排查（2026-11-04），修复已落工作区、**未提交**；按 002 模式收编：
  spec 标「dev 阶段已实质完成」，不重复改码，范围 = 验证（3 道并行）+ 提交/发布（patch）。
- 启动方式（主线执行）：
  `bash scripts/devloop.sh "播放偶发停顿 4 项修复收编：4 文件改动已在工作区未提交（见 docs/handoff-004-playback-stutter.md），spec 照 002 模式标 dev 完成、不重复改码；Java 只编译验证、真机听感列入待发放；api_server 生产重启属发放门控"`
  （devloop 自动编号 = 当前 max(001..003)+1 = 004；若主线此时已推进到其它需求导致编号漂移，以实际产出编号为准并在 spec 顶部注明。）

## 改动清单（4 文件，全部在工作区）

| 文件 | 改动 | 修的问题 |
|---|---|---|
| `www/modules/player-core.js` | `autoReportDelay` 重写（约 191 行起） | ① 旧代码 HEAD 成功回调调用了作用域不存在的 `handleResult`（HEAD 成功也必落 `<audio>` 探针）；② `audioTest._done` 缺失 → 探针成功后 10s 定时器二次 `handleResult(0,true)` → 每会话向 `/api/v1/checkin` 多投一条 `delay_ms=0/success=false` 脏票，污染服务端 7 天多数表决；③ 播放期间又开第二条活连接（HEAD 直连 + 第二 `<audio>` 管道）挤占 icecast/shoutcast listener 槽位，超限被源踢 → 用户侧「偶发停顿」（会话开始 + 每 300s 各一次）。新逻辑：主链路在播（Web readyState≥2 / ExoPlayer 在播）→ 用 `brGetExitTtfb`(主链路 TTFB 记录) 或台站既有 `delay_ms` 做 checkin 心跳，**零新开连接**；仅链路已停/出错才走探针，`finishProbe` 单次终态防双发 |
| `www/proxy-config.js` | 新增 `window.brGetExitTtfb(host)`（约 253 行） | 读既有出口学习表的指数加权 TTFB（3 天 TTL），无记录返回 null |
| `server/api_server.py` | `_PROXY_LIMITS` `max_connections` 50→300 / keepalive 20→60（约 4622 行）；流式 `read` 超时 30s→300s（约 4770 行） | 全局池 50 被全体在播 listener 长期占用，超过 50 人后新连接等池 10s 超时 → 504 → 客户端重连 = 停顿；read=30s 空闲超时会把上游静默 >30s 的健康流掐断（stream_generator 异常 → 响应关闭）。per-host 并发仍由 `_PROXY_PER_HOST_LIMIT=8` 约束，不提额单源压力 |
| `android/app/src/main/java/com/globalbreeze/radio/GainAudioProcessor.java` | 渲染线程热路径去 `synchronized`（`linearGain/agcEnabled/hasFixedGain/agcGain/smoothedRms/rmsInitialized/logCounter` 全部 volatile）；AGC 日志从每秒 `String.format`+`Log.d` 降为每 ~10s 一条 + `Log.isLoggable` 前置 + 纯拼接（约 160-240 行区） | ExoPlayer 渲染线程逐帧抢锁（与 JS 桥线程互斥，UI 持锁抖动直接阻塞渲染线程）+ logd 拥塞时每秒格式化日志 → 可闻 hiccup，与「偶发性停顿」特征吻合 |

## 验证要点（给验证道）

- 单元（3b）：基本 N/A（无 Python 单测框架）；可跑的本地核对：
  `node --check www/modules/player-core.js && node --check www/proxy-config.js`（已过一次）
  `python3 -m py_compile server/api_server.py`（已过一次）
  `rg -n "read=300.0" server/api_server.py` / `rg -n "max_connections=300" server/api_server.py` 各单命中
  Java 编译过即可（`gradlew :app:compileDebugJavaWithJavac`；真机听感列待发放）
- 静态（3a）：`git diff HEAD` 仅上述 4 文件 + spec + 发布产物；`npm test` 既有 60 个失败是 Node localStorage 环境问题（i18n/query-en 等未触碰模块），**勿判为回归**
- 沙箱（3c）：`deploy_sandbox.py` 后 dev 页播一台走代理的电台 ≥2 分钟无停顿；`journalctl -u br-api-dev` 无 ProxyAudio 刷屏；`user_delay_reports` 不再有成对 `delay_ms=0, success=false` 脏行（旧 bug 指纹）

## 发布说明（阶段 4/5 填）

- Bump 类型：patch（纯 bug 修复）。`www/` 改动随热更下发；`server/api_server.py` 需生产 `br-api` 重启（发放门控，等用户「发放」指令）；
  Java 改动需下次 APK 重建生效（`node scripts/build_apk.mjs`），iOS 无 ExoPlayer 路径不受影响。
- 红线：本 spec 不做任何生产写入；生产重启/发放命令只列「待发放」清单。

## 附注

- 工作区里另有主线在途改动（spec 003 explore-tile-wall 的 www 文件、devloop 多 agent 化的 scripts 文件）——与本批 4 文件**零重叠**，提交阶段禁 `git add -A` 按纪律隔离即可。
