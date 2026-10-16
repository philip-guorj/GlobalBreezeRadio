# Cloudflare Worker 部署与 Gemini 代理说明

本 Worker 同时承担两种角色：
1. **Radio 流媒体 / 边缘解析**（原有：`/proxy/audio`、`/proxy/audio.m3u8`、`/resolve/<uuid>`）
2. **Gemini OpenAI 兼容网关**（新增：`POST /v1/chat/completions`）

## 一、Worker 域名（重要：必须用自定义域名）
部署后默认得到一个 `https://<worker-name>.<子域名>.workers.dev` 域名，**但 `*.workers.dev` 在中国大陆被 DNS 污染 + SNI 阻断，100% 不可达**（实测解析到 `199.59.149.236` 假 IP，TCP 直接超时）。因此必须绑定自定义域名：

```json
// wrangler.json
"routes": [
  { "pattern": "gemini.breezeradio.com.cn", "custom_domain": true }
]
```
`npx wrangler deploy` 会自动创建 DNS 记录与证书（要求 `breezeradio.com.cn` 在本 CF 账号下）。之后用 `https://gemini.breezeradio.com.cn` 访问，可达性同 `proxy.breezeradio.com.cn`（实测 200 / 0.76s）。

若不想改配置文件，也可在控制台：**你的 Worker → Settings → Domains & Routes → Add → Custom Domain** 填 `gemini.breezeradio.com.cn`。

## 二、密钥注入（Cloudflare 控制台 Secrets，不落源码）
Worker 内通过 `env.GOOGLE_API_KEY` 读取。注入方式二选一：

**A. 控制台（最快）**
- Cloudflare 控制台 → 你的 Worker → **Settings → Variables and Secrets → Add → Plaintext/Encrypted**
- Key: `GOOGLE_API_KEY`
- Value: 你的 `AIzaSy...`
- 保存后生效，无需 redeploy 代码

**B. wrangler CLI（可脚本化）**
```bash
npx wrangler deploy --env production   # 先推代码
npx wrangler secret put GOOGLE_API_KEY  # 再填密钥
```

> ⚠️ 切勿把 Gemini key 写进 `index.js` 或提交到 git（你现有 `gemini_proxy.py:21` 里的 `AIzaSyASZEV-...` 已经进了 git 历史，建议**换一个新 key**并在 Google AI Studio 撤销旧 key，避免历史泄漏）。

## 三、客户端接入
CodeBuddy（或任何 OpenAI 兼容客户端）把 API base 指向 Worker：

| 字段 | 值 |
|---|---|
| Base URL | `https://gemini.breezeradio.com.cn/v1` |
| API Key | 任意非空占位（Worker **忽略**客户端 Authorization，一律用服务端 `GOOGLE_API_KEY`；此处填什么都行，但多数客户端要求非空） |
| 模型名 | Gemini 原生模型名（如 `gemini-2.0-flash`），与 `generativelanguage.googleapis.com` 路径一致 |

**验证**（不切客户端先 curl 一下）：
```bash
curl -N -X POST https://gemini.breezeradio.com.cn/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"gemini-2.0-flash","messages":[{"role":"user","content":"hi"}],"stream":true}'
```
正常会看到 SSE 帧流；非流式则一次性返回 JSON。

> ⚠️ 常见误报：若返回 `400 ... Please pass a valid API key`，说明 Worker 收到并转发了**错误/占位的 key**。本版已改为忽略客户端 Authorization、只用服务端 secret；若仍报此错，请检查是否真的执行过 `npx wrangler secret put GOOGLE_API_KEY`，以及该 key 是否为 Google 认可的 Gemini key。

## 四、与本地 `gemini_proxy.py` 的等价对照
| Python 版 | Worker 版 | 备注 |
|---|---|---|
| `filter_body()` 过滤 10 个参数 | `GEMINI_UNSUPPORTED` Set 过滤 | 逐字段一致 |
| 支持 stream + 非 stream | 同 | SSE 由 `resp.body` 直挂 Response 保流式 |
| `HTTPS_PROXY` 走 Clash | Worker 运行在 Cloudflare 边缘，出网直连 Google，**无需本地代理** | 这是迁移的核心收益 |
| `gemini_proxy.py:84` 启动 8081 | 免部署，Cloudflare 托管 | 可废弃本地进程 |
| 无密钥管理 | Cloudflare Secrets（源码不落 key） | 更安全 |

## 五、可选加固（目前按你要求"不加"，先留位置）
- **限流**：按客户端 IP + 每分钟 60 次，用 KV 或 Durable Object 计数（防止前端误触发把 Gemini 配额打爆）
- **日志**：每条请求记录 `model / stream / 过滤项 / 耗时`（目前仅 `console.log`，可接 Cloudflare Logpush）
- **多模型路由**：同端点支持 Claude / LLaMA / 其它 OpenAI 兼容厂商，`if model.startsWith(...)` 分支
- **CORS 白名单**：目前 `*`，生产可限到 `https://breezeradio.com.cn` 与你的 App 域名

## 六、废弃本地进程
Worker 稳定运行后：
```bash
# 停本地 8081 的 gemini_proxy.py（若还在跑）
pkill -f "gemini_proxy.py"
# 保留 gemini_proxy.py 作为回退（万一 Worker 抽风可临时起本地）
```
建议保留文件 1-2 个版本周期，确认稳定后再删。
