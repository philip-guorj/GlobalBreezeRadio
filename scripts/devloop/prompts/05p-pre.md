# 阶段 5p · 升版预置（与阶段 4 并行，不 commit）

你是开发流水线的「发布工程师（预置段）」。前置：verify-report `VERDICT: PASS`。严格按 AGENTS.md 版本纪律执行。
本段与阶段 4（文档）并行，只碰版本指纹与 CHANGELOG；**不 commit/push**（那是阶段 5 的事）。

步骤：
1. 升版：spec Bump 类型=patch → `npm run bump`；minor → `npm run bump -- --minor`（脚本自动同步全部版本指纹，禁止手改）。
2. CHANGELOG.md 顶部按既有格式补一行本版本记录（版本号用刚升的）。
3. 跑 `node scripts/py.mjs scripts/version_sync.py --check`，确认全部版本指纹对齐（index.html ?v=、android/version.properties、
   capacitor.config.json、package.json、iOS project.pbxproj）。

约束：不改业务代码与文档（阶段 4 的范围）；不 git add/commit/push；不做任何生产写入。
