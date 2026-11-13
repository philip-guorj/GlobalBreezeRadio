# 项目长期记忆（radio-pwa）

## 部署术语与红线
- 「部署」= 沙箱（dev.breezeradio.com.cn），「发放」= 生产（breezeradio.com.cn），后者是红线操作。
- 纯前端改动走热更：`scripts/hot_update_only.py`（不重建 APK）；含原生改动用 publish_apk.py。
- 沙箱：`scripts/deploy_sandbox.py`（注入 sb token + sandbox-bridge 到临时目录，不碰仓库工作区）。

## 关键认知（易误判，已踩坑）
- **sb token + sandbox-bridge.js / sandbox-media-fix.js 引用是生产 index.html 的标准结构**（线上 7.1.76 也带 62 处 sb）。sandbox-bridge 在生产自动 no-op，sb 是生产 nginx 忽略的多余 query 参数。发放前**不要**把它当"沙箱污染"清理（曾差点误清，已验证是常态）。
- CF 变体校验偶发 `SSL handshake timed out` 是边缘节点瞬时抖动，非内容中毒；确认内容正确应走「本地走相同 minify 流程后比对源站 paramiko md5sum」而非只信 CDN 回读。
- 本机 HTTP_PROXY=127.0.0.1:59961 会让 curl 对 localhost 返回 502；回读用 paramiko 直连源站核对最稳。
- 版本真相以 `android/version.properties` 为准（与 www/index.html meta 必须一致，热更脚本会校验）。
