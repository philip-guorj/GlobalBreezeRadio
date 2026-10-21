# Gemini 网关与模型调度全景（2026-10）

本目录 Worker 即 Gemini 网关 + 电台流代理二合一。本 README 记录 2026-10-21
全链路改动的最终状态，供日后排障/重建参考。

## 一、链路总览（谁在用谁）

```
┌─ OpenCode（本机编码助手）
│    默认 breeze-gemini/gemini-3.8-flash
│    └─ 失败自动降级（插件 model-failover）
│         → opencode/glm-5.3-flash-free （OpenCode 系统免费）
│         → opencode/deepseek-v4.1-flash-free（OpenCode 系统免费）
│         → agnes/agnes-3.0-flash       （apihub，免费）
│
├─ CodeBuddy（跨端编码工具）
│    base https://gemini.breezeradio.com.cn/v1，key 随便填（Worker 忽略）
│    旧模型名（gemini-2.0-flash 等）会被 Worker 自动映射到现役名
│
└─ 寰宇听风服务器 br-api（描述/推荐/翻译等场景）
     链：default(=Worker gemini-3.8-flash) → agnes
     配置在 /home/ubuntu/.env 的 BR_AI_*（GLM 已全部下架）
```

## 二、CF Worker（gemini.breezeradio.com.cn）

### 端点
- `GET /health` — 电台代理健康检查（Gemini 网关复用此入口）
- `POST /v1/chat/completions` — OpenAI 兼容，转发 Gemini

### Worker 内置四项容错
1. **参数剥离**：Gemini 不认的字段直接剔除（`GEMINI_UNSUPPORTED`——含
   CodeBuddy 的 10 个经典参数 + OpenCode 运行时的 `store`/`stream_options`/
   `parallel_tool_calls`/`service_tier`/`metadata`/`prediction`/`variants`）
2. **旧模型名自动映射**（`mapLegacyModel`）：
   `gemini-3*` 放行；旧系 pro/ultra → `gemini-3.1-pro-preview`；
   flash/lite/nano/exp → `gemini-3.8-flash`；非 gemini- 前缀原样传
3. **地理自愈**：Workers 出口 POP 落在 Google 不支持的地区（如 HK）时
   上游返回 400 "User location is not supported" —— 自动重发最多 2 次
   （共 3 发），换线即通。仍失败才算真错
4. **流式 SSE 透传**：`resp.body` 直挂 Response 保流式语义

### 部署
```bash
cd cf-worker && npx wrangler deploy
# 密钥 GOOGLE_API_KEY 在 Cloudflare 控制台 Secrets，不落源码
```
2026-10-21 状态版本：`0f9a7382-8849-4ee1-8677-a0e71f5970c0`

## 三、OpenCode 端（本机）

### 配置（`~/.config/opencode/opencode.json`）
- `model`：默认模型 = `breeze-gemini/gemini-3.8-flash`（新会话全自动走它）
- `providers.breeze-gemini`：openai-compatible 指向 Worker；apiKey 填
  `placeholder`（Worker 忽略客户端 key）
- `plugins[]`：本目录 `model-failover` 插件（自动加载）

### model-failover 插件（`~/.config/opencode/plugins/model-failover/`）
- **被动运行**，注册即生效；改动配置后需 `opencode service restart`
- 触发：HTTP 401/402/403/408/425/429/500/502/503/504 或无状态码传输错
  （上下文溢出等模型自身逻辑错误不降级，走 OpenCode 内建）
- 动作：`session.retry` 钩子里 `switchModel` 到链上下一位并立即重试；
  链位由「失败模型在链中的位置」推导（无状态、可自我纠正）
- 上限：走完链路后交还 OpenCode 原生重试策略与错误
- 实测（2026-10-21）：死链 `dead1 → dead2 → agnes` 三跳穿透成功；
  正式链 `gemini-3.8-flash → glm-free → deepseek-free → agnes` 已验证
- 注意：`retry` 钩子的 `attempt` 是全局物理次数（首发=1），
  不要拿它当「链内跳数」闸门，否则会在链没走完时提前掐断降级

### 手动切换
- TUI：`/models`
- CLI：`opencode run -m <provider/model> "..."`
  （当前会话会留在所选模型上，新会话回到默认）

## 四、服务器 br-api（/home/ubuntu/.env）

```
BR_AI_API_KEY=placeholder          # Worker 不校验，占位即可
BR_AI_BASE_URL=https://gemini.breezeradio.com.cn/v1
BR_AI_MODEL=gemini-3.8-flash
# GLM 相关行已全部删除（含 br-api.service unit 里硬编码的 Environment=）
```
- 生效链：`ai_providers: ["default","agnes"]`（`/health` 可验）
- 改 `.env` 或 unit 后：`sudo systemctl restart br-api`（daemon-reload 必要时）
- 备份留档：`/home/ubuntu/.env.bak.ai.*`、`/etc/systemd/system/br-api.service.bak.*`

## 五、已知边界

- Worker 出口 POP 落 HK 时仍可能三发都被拒（约 10% 概率）——服务端/本地端
  会**立即**落 agnes/免费兜底，不阻塞用户；OpenCode 侧由 model-failover 吸收
- Gemini 3.x 为思考型模型：`max_tokens` 太小会被思考耗尽返回空
- 旧模型名 404（"no longer available"）已由 `mapLegacyModel` 覆盖；
  若 Google 未来再换代模型名，更新映射表即可
- Worker 出口 POP 落在 HK 时仍可能 3 发全拒（~10% 概率）；
  客户端(OpenCode/br-api)都有下一层兜底，用户无感
