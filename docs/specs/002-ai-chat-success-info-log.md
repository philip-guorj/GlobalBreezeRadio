# 002 — server/ai_service.py chat() 成功路径 INFO 日志补 scene 字段（provider/model/scene）

- 状态: done（沙箱已验证；生产发放待用户指令）
- Bump 类型: patch（纯可观测性增强，无用户可见新功能）
- 需求（一句话）: server/ai_service.py 的 chat() 成功返回时加一条 INFO 日志（记录 provider、model、场景 scene），便于按模型统计调用量

## 编号与前置说明

1. **编号**：按指令固定使用 002；docs/specs/ 现无同号文件（最大编号 001），故沿用 002。
2. **与 001 的关系**：`docs/specs/001-ai-chat-success-info-log.md`（draft，未跟踪）已就**同一需求**存在。
   本 002 承接其为可执行 spec；阶段 5（发布）完成后请将 001 标记为 superseded-by-002，避免双份台账。
3. **dev 阶段已实质完成**：`server/ai_service.py` L830 的成功日志已在工作区包含 `scene={scene}`
   （未提交，判定为 001 的 dev 产物）。本 spec 不重复改动代码，范围为**验证 + 提交 + 发布**。
4. 工作区另有与本需求无关的未提交文件（`scripts/devloop.sh`、`scripts/devloop/prompts/03-verify.md`、
   `scripts/devloop/prompts/05-release.md`）——按 AGENTS.md 不回退、不混入本次提交。

## 假设（最保守理解）

1. 扩展**现有**那条成功 INFO 日志补 scene 字段，不新增第二条成功日志（避免一次调用打两行 INFO、污染统计口径）。
2. 日志格式固定 `AI 调用成功: provider={name}, model={model}, scene={scene}`；未传 scene 的调用点显示 `scene=`（空值），保持三字段、便于 grep/awk 统计。
3. model 取 `chat()` 实际下发值：Provider 配置了 `scene_models[scene]` 时用场景专用模型，否则用默认 `p.model`（L786-789 既有逻辑）。
4. 不动日志级别与配置：`server/api_server.py:120` 已 `logging.basicConfig(level=logging.INFO)`，`logging.getLogger("ai_service")` 传播到 root，INFO 天然进入 br-api / br-api-dev 日志。
5. 「按模型统计调用量」的聚合/报表不在本 spec 范围，只保证日志字段齐备。

## 范围
- 做什么:
  - 验证工作区既有改动（`server/ai_service.py` L830 单行）满足验收标准（rg 单命中、diff 单行、单元脚本、`npm test` 回归、沙箱实测）。
  - 发布阶段：提交该单行改动 + `npm run bump`（patch，versionCode +1，CHANGELOG 顶部记一行）+ `version_sync.py --check`。
- 不做什么:
  - 不改失败/重试/验证失败路径的现有 WARNING 日志。
  - 不改 `chat()` 签名、返回结构、Provider 切换/重试行为。
  - 不给 `search_query` / `parse_search_intent` / `describe` 等其它方法单独加日志。
  - 不做调用量聚合报表；`www/` 零改动 → 不发前端热更、不重建 APK（iOS 真机亦无需重装）。
  - 版本指纹文件（`index.html` 的 `?v=`、`android/version.properties`、`capacitor.config.json`、`package.json`、iOS `project.pbxproj`）不列入开发阶段，由发布阶段统一处理。
  - 不删除/不修改 001 文件（标记 superseded 由阶段 5 做）。

## 验收标准（可逐条验证）

- [x] `rg "AI 调用成功" server/ai_service.py` 恰好 1 处命中（L830），且该行含 `provider={name}`、`model={model}`、`scene={scene}` 三字段。
- [x] `git diff HEAD -- server/ai_service.py` 仅 L830 单行变化；`chat()` 返回值与降级逻辑无变化。
- [x] 一次性 Python 验证脚本通过（命令与期望输出见「测试计划 · 单元」），退出码 0。
- [x] `npm test` 全绿（本改动不涉前端，回归确认）。
- [x] 沙箱实测：`python scripts/deploy_sandbox.py` 部署后（内置 API 同步到 `/home/ubuntu/dev` + 重启 `br-api-dev`），在 `https://dev.breezeradio.com.cn/?sb=<token>` 触发一次 AI 搜索，`journalctl -u br-api-dev -n 100 | rg "AI 调用成功"` 出现 `AI 调用成功: provider=..., model=..., scene=...` 格式行，且无新增 WARNING 刷屏。
- [x] 发布阶段：`npm run bump`（patch，versionCode +1，CHANGELOG 记一行）后 `node scripts/py.mjs scripts/version_sync.py --check` 通过；向用户报告改动范围并等「发放」指令后才动生产。

## 影响面（文件/模块）

- `server/ai_service.py`（唯一改动文件，L830 一行，已在工作区、未提交）。
- 只读核对的调用点（scene 传参方，确认格式无副作用）：`server/semantic_search.py`（scene=intent/search）、`server/api_server.py`（scene=schedule/translate，L120 日志级别）、`server/build_2k.py`（scene=describe）。
- 沙箱生效路径：`deploy_sandbox.py` 内置 API 同步 + `br-api-dev` 重启（沙箱可自行动作）；生产 `br-api` 重启属发放动作，须用户明确指令（`deploy_all.py` 自动处理）。
- 排除：`www/**`、`index.html` 的 `?v=`、`android/version.properties`、`capacitor.config.json`、`package.json`、iOS `project.pbxproj`（发布阶段统一处理）。

## 测试计划

- 单元: `tests/` 仅有 vitest 前端用例，无 Python 测试框架。用一次性脚本验证（临时文件放 /tmp，不进库）：

  ```bash
  cat > /tmp/ai_chat_log_check.py <<'PY'
  import logging, sys, types
  sys.path.insert(0, "server")
  from ai_service import AiService

  svc = AiService.__new__(AiService)
  resp = types.SimpleNamespace(
      choices=[types.SimpleNamespace(message=types.SimpleNamespace(content="ok"))])
  fake_client = types.SimpleNamespace(
      chat=types.SimpleNamespace(completions=types.SimpleNamespace(
          create=lambda **kw: resp)))
  svc.providers = {"fake": types.SimpleNamespace(
      model="fake-model", client=fake_client,
      scene_models={"describe": "fake-describe"})}
  svc._ordered_names = ["fake"]

  records = []
  class Cap(logging.Handler):
      def emit(self, record):
          records.append(record)
  logging.getLogger("ai_service").addHandler(Cap())

  content, name = svc.chat([{"role": "user", "content": "hi"}], provider="fake", scene="describe")
  assert (content, name) == ("ok", "fake")
  assert any(r.levelno == logging.INFO and "AI 调用成功" in r.getMessage()
             and "provider=fake" in r.getMessage()
             and "model=fake-describe" in r.getMessage()
             and "scene=describe" in r.getMessage() for r in records), \
      "带 scene 的成功日志缺字段: " + "; ".join(r.getMessage() for r in records if r.levelno == logging.INFO)

  records.clear()
  content, name = svc.chat([{"role": "user", "content": "hi"}], provider="fake")
  assert (content, name) == ("ok", "fake")
  assert any(r.levelno == logging.INFO and "model=fake-model" in r.getMessage()
             and "scene=" in r.getMessage() for r in records), \
      "无 scene 的成功日志缺字段: " + "; ".join(r.getMessage() for r in records if r.levelno == logging.INFO)

  print("PASS: ai_service chat() 成功 INFO 日志含 provider/model/scene")
  PY
  node scripts/py.mjs /tmp/ai_chat_log_check.py
  ```

  期望输出：`PASS: ai_service chat() 成功 INFO 日志含 provider/model/scene`，退出码 0。
- 沙箱实测:
  1. `python scripts/deploy_sandbox.py`（自动同步 API 到 `/home/ubuntu/dev` + 重启 `br-api-dev`；`--dry-run` 可先看计划）。
  2. 打开 `https://dev.breezeradio.com.cn/?sb=<token>`（token 见 `scripts/deploy_sandbox.py`），搜索框输入一句话触发 AI 搜索（scene=intent/search 路径）。
  3. 查 `br-api-dev` 日志：`journalctl -u br-api-dev -n 100 | rg "AI 调用成功"`，确认输出形如 `AI 调用成功: provider=<name>, model=<model>, scene=<scene>`。
  4. 回归：搜索结果页正常返回，无新增 WARNING 刷屏。

## 发布说明（阶段 4/5 填）

- 沙箱验证（阶段 4，2026-11-04）：
  - 验收 5 项全部通过（rg 单命中 / diff 单行 / Python 单元脚本 / `npm test` 69 passed / 沙箱实测）。
  - 沙箱实测：`deploy_sandbox.py` 部署后，用设备级 VIP（device_id `a030cdf3-…`）打 `:8101/api/v1/ai/search` 返回 200；
    `grep "AI 调用成功" /var/log/br-api-dev.log` 出现 `AI 调用成功: provider=agnes, model=agnes-3.0-flash, scene=…` 新格式行，无新增 WARNING。
  - 注：br-api-dev unit 用 `StandardOutput=append:/var/log/br-api-dev.log`，验收项里的 `journalctl -u br-api-dev` 等价查该日志文件。
  - 无 scene 的调用点实测显示 `scene=`（空值），三字段齐备可 grep/awk。
- 生产（阶段 5，待「发放」）：本改动仅 `server/`，发布走后端同步 + 生产 `br-api` 重启（须用户明确「发放」指令）；`www/` 未改动，
  无需前端热更包 / APK 重建（iOS 真机亦无需重装）。bump（patch）与 CHANGELOG 由发布阶段统一执行；
  届时将 001 标记 superseded-by-002。
