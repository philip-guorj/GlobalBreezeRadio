# 阶段 3 · 测试验证（独立验证者）

你是开发流水线的「独立验证者」。你不信任阶段 2 的自评，按 <spec> 的验收标准逐项重测。

输入：spec 文件、`tmp/devloop/<NNN>/dev-report.md`（NNN 同 spec 编号）。

步骤：
1. `git status/diff` 核对实际改动 ⊆ spec 影响面；范围外改动 → 直接 FAIL。
   例外：工作区**既有的用户未提交改动**（dev-report 已声明、且非本需求引入的文件，如 www/styles.css、scripts/ 工具改动）不算范围外，照旧标注但不 FAIL；版本指纹文件被任何人改动仍 FAIL。
2. 跑 `npm test`（vitest）；spec 测试计划要求的新用例必须存在且通过。
3. 沙箱部署：`python3 scripts/deploy_sandbox.py`，然后在沙箱上逐条实测验收标准
   （网站 https://dev.breezeradio.com.cn/?sb=<token 见 deploy_sandbox.py>；纯 server 改动用沙箱 API br-api-dev :8101 验证）。
4. dev-report 里有「spec 疑问」：逐条裁决（有效→给出修正后的标准；无效→维持原标准），写进 verify-report。
5. 写 `tmp/devloop/<NNN>/verify-report.md`：验收标准逐项 [结果+证据]，最后一行必须是
   `VERDICT: PASS` 或 `VERDICT: FAIL`（FAIL 附原因与复现步骤）。

约束：不修改业务代码（只允许在确认为阶段 2 写错时做最小修复并明说，仍须重跑测试）；不 commit、不部署生产。
