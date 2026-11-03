# 001 — ai_service.chat() 成功日志补充 scene 字段

- 状态: superseded-by-002
- Bump 类型: patch（纯可观测性增强，无用户可见新功能）
- 需求（一句话）: server/ai_service.py 的 chat() 成功返回时加一条 INFO 日志（记录 provider、model、场景 scene），便于按模型统计调用量

## 假设（最保守理解，需求含糊处）

1. **扩展现有日志，不新增日志点**：`chat()` 成功路径已有一条 INFO（`server/ai_service.py:830`，
   `AI 调用成功: provider={name}, model={model}`，缺 scene）。需求按「给这条日志补上 scene 字段」理解，
   不另加第二条成功日志（避免一次调用打两行 INFO、污染统计口径）。
2. **日志格式固定**为 `AI 调用成功: provider={name}, model={model}, scene={scene}`：
   `scene` 为 `chat()` 参数（默认 `""`），未传 scene 的调用点（如 `enrich_tags.py`、`admin_server.py`）
   显示 `scene=`（空值），保持每行三字段、便于 grep/awk 统计。
3. **不动日志级别与配置**：`server/api_server.py:120` 已 `logging.basicConfig(level=logging.INFO)`，
   `logging.getLogger("ai_service")` 传播到 root，INFO 天然进入 br-api / br-api-dev 日志，无需改动。
4. 「按模型统计调用量」的统计/聚合不在本 spec 范围，本 spec 只保证日志字段齐备。

## 范围
- 做什么:
  - `server/ai_service.py` L830 的 success 日志加 `scene={scene}`（单行改动）。
- 不做什么:
  - 不改失败/重试/验证失败路径的现有 WARNING 日志（已覆盖，格式不动）。
  - 不改 `chat()` 签名、返回结构与 Provider 切换/重试行为。
  - 不给其它业务方法（`search_query` / `parse_search_intent` / `describe` 等）单独加日志。
  - 不做调用量聚合报表；不做前端改动（`www/` 零改动 → 不发前端热更、不重建 APK）。
  - 版本指纹文件（`www/index.html` 的 `?v=`、`android/version.properties`、`capacitor.config.json`、
    `package.json`、iOS `project.pbxproj`）一律不列入本阶段，由发布阶段 `npm run bump` 统一处理。

## 验收标准（可逐条验证）

- [ ] `rg "AI 调用成功" server/ai_service.py` 恰好 1 处命中，且该行含 `provider={name}`、`model={model}`、`scene={scene}` 三字段。
- [ ] 改动 diff 仅限 `server/ai_service.py` 该一行日志；`chat()` 返回值与降级逻辑无变化。
- [ ] 一次性 Python 验证脚本（fake Provider 注入、无网络无 Key）通过，见「测试计划 · 单元」，期望输出 `PASS: ai_service chat() 成功 INFO 日志含 provider/model/scene`，退出码 0。
- [ ] `npm test` 全绿（本改动不涉前端，回归确认）。
- [ ] 沙箱实测：`python scripts/deploy_sandbox.py` 部署后，在 `https://dev.breezeradio.com.cn/?sb=<token>` 触发一次 AI 搜索，`br-api-dev` 日志（journalctl / 服务 stdout）出现 `AI 调用成功: provider=..., model=..., scene=intent`（或对应场景）格式行。
- [ ] 发布阶段：`npm run bump`（patch，versionCode +1，CHANGELOG 顶部记一行）后 `node scripts/py.mjs scripts/version_sync.py --check` 通过。

## 影响面（文件/模块）

- `server/ai_service.py`（唯一改动文件，L830 一行）；沙箱经 `deploy_sandbox.py` 内置 API 同步 + `br-api-dev` 重启生效。
- 只读核对的调用点（scene 传参方，确认格式无副作用）：`server/semantic_search.py`（scene=intent/search）、`server/api_server.py`（scene=schedule/translate、L120 日志级别）、`server/build_2k.py`（scene=describe）。
- 排除：`www/**`、`index.html` 的 `?v=`、`android/version.properties` 等版本指纹（发布阶段处理）。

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
  1. `python scripts/deploy_sandbox.py`（自动同步 API 到 `/home/ubuntu/dev` + 重启 `br-api-dev`）。
  2. 打开 `https://dev.breezeradio.com.cn/?sb=<token>`（token 见 `scripts/deploy_sandbox.py`），搜索框输入一句话触发 AI 搜索（scene=intent/search 路径）。
  3. 查 `br-api-dev` 日志：`journalctl -u br-api-dev -n 100 | rg "AI 调用成功"`，确认输出形如
     `AI 调用成功: provider=<name>, model=<model>, scene=<scene>`。
  4. 回归：搜索结果页正常返回，无新增 WARNING 刷屏。

## 发布说明（阶段 4/5 填）

- 预留：本改动仅 `server/`，发布走后端同步 + 生产 `br-api` 重启（须用户明确「发放」指令）；`www/` 未改动，
  无需前端热更包 / APK 重建（iOS 真机亦无需重装）。bump 由发布阶段统一执行。
