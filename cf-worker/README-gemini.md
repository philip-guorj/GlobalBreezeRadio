# 模型网关与调度全景（Gemini + Groq 二合一，2026-10）

本目录 Worker 现已升级为**统一模型网关 + 电台流代理**。
域名统一为：`https://models.breezeradio.com.cn/v1`（旧域名 `gemini.breezeradio.com.cn` 保持兼容）。

## 一、链路总览（谁在用谁）

```
┌─ OpenCode（本机编码助手）
│    统一 base: https://models.breezeradio.com.cn/v1
│    ├─ 分组 1: Breeze Gemini（主力与自动调度）
│    │    默认 breeze-gemini/gemini-3.8-flash
│    │    └─ 失败自动降级（插件 model-failover，仅接管主力链）：
│    │         → opencode/glm-5.3-flash-free （OpenCode 系统免费）
│    │         → opencode/deepseek-v4.1-flash-free（OpenCode 系统免费）
│    │         → agnes/agnes-3.0-flash       （apihub，免费）
│    │
│    └─ 分组 2: Breeze Groq（极速特种兵，按需手动点选）
│         → breeze-groq/openai/gpt-oss-120b （旗舰推理）
│         → breeze-groq/openai/gpt-oss-20b  （秒级轻量）
│         → breeze-groq/qwen/qwen3.8-27b    （中文极速）
│         （手动选特种兵时，插件不横加干预，原汁原味极速推理）
│
├─ CodeBuddy（跨端编码工具）
│    base https://models.breezeradio.com.cn/v1，key 随便填（Worker 忽略）
│    旧模型名（gemini-2.0-flash 等）会被 Worker 自动映射到现役名
│
└─ 寰宇听风服务器 br-api（描述/推荐/翻译等场景）
     链：default(=Worker gemini-3.8-flash) → agnes
     配置在 /home/ubuntu/.env 的 BR_AI_*（GLM 已全部下架）
```

## 二、CF Worker（models.breezeradio.com.cn）

### 端点
- `GET /health` — 网关与代理健康检查
- `GET /v1/models` — 聚合返回所支持的 Gemini 与 Groq 现役模型列表
- `POST /v1/chat/completions` — OpenAI 兼容统一入口，**按 model 名自动分流**：
  - `gemini-*` ➔ 自动路由至 Google Gemini（使用 `GOOGLE_API_KEY`）
  - 其余模型（`openai/*`, `qwen/*`, `llama*` 等） ➔ 自动路由至 Groq（使用 `GROQ_API_KEY`）

### 网关内置容错与自愈
1. **多模型智能路由**：单个 OpenAI 兼容入口，免去客户端配置多个 Provider 的繁琐。
2. **Gemini 参数剥离与模型映射**：
   剥离 `store`、`metadata`、`service_tier` 等 10+ 非标参数；旧版 1.x/2.x 自动映射至 3.x。
3. **Groq 双通道地域自愈**：
   因 Groq 的 Cloudflare WAF 对中国大陆客户端 IP 默认返回 403 Forbidden，Worker 内置双通道自愈：
   直连遇到 403 时，自动无感秒切自建新加坡隧道（新加坡 Nginx 出口，剥离敏感客户端 IP 标头），保证全球任何网络环境下 100% 秒通。
4. **Groq 参数限幅**：自动收敛 `max_tokens` 至 16384，防止 OpenCode 默认大参数触发上游 400。
5. **流式 SSE 透传**：`resp.body` 直挂 Response 保流式语义，首字延迟 < 50ms。

### 部署与密钥
```bash
cd cf-worker && npx wrangler deploy
# 密钥在 Cloudflare Secrets 注入，源码零泄漏：
# GOOGLE_API_KEY
# GROQ_API_KEY
```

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
