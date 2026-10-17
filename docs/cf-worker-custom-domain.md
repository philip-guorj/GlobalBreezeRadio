# Cloudflare Worker 自定义域名绑定指南

> 目标：将 `radio-proxy-cf` Worker 从 `workers.dev` 默认子域切换到自定义域名 `proxy.breezeradio.com.cn`，以绕过 `workers.dev` 在大陆网络的 SNI 阻断，提升 CF Worker 代理在国内的可达性。

## 一、背景

`workers.dev` 在国内常被 SNI 阻断。实测发现：

- 客户端对 `radio-proxy-cf.philip-guorj.workers.dev` 请求超时或失败
- 即使绕过 DNS 直连 CF 真实 IP，并保持 `workers.dev` SNI 也失败
- 同时段 `breezeradio.com.cn` 同段 IP 段可达

判定为 `workers.dev` 域名级别的 SNI 阻断。切换到自定义域名 `proxy.breezeradio.com.cn`（使用同一 Worker，不同 SNI 证书）有望恢复可达。

## 二、前置条件

1. 拥有一个 Cloudflare 账号
2. `breezeradio.com.cn` 域名已加入 Cloudflare 管理（或 `proxy` 子域通过 DNS 指向 Cloudflare Worker 的 CNAME）
3. 目标 Worker：`radio-proxy-cf`（账号 `philip-guorj`，或对应账号）

## 三、操作步骤

### 步骤 1：在 Cloudflare Dashboard 添加自定义域名

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com)
2. 进入 **Workers & Pages** → 选择目标 Worker `radio-proxy-cf`
3. 点击 **Settings**（或 **Domains** 标签）
4. 在 **Custom domains**（自定义域名）区块，点击 **Set up a domain**
5. 填入 `proxy.breezeradio.com.cn`
6. 选择证书/SSL 模式（推荐 **Full** 或 **Full (Strict)**，Worker 内已处理 https）
7. 提交保存

### 步骤 2：等待 DNS 记录生效

- Cloudflare 会自动为 `proxy.breezeradio.com.cn` 创建一条 CNAME 记录指向 Worker
- 如果 `breezeradio.com.cn` 的 NS 记录未指向 Cloudflare，需先在 **DNS** 区域手动添加：
  - 类型：`CNAME`
  - 名称：`proxy`
  - 目标：`<worker-subdomain>.workers.dev`（Cloudflare 会提示当前 Worker 的 workers.dev 地址）
- 等待 DNS 传播（通常 1~5 分钟）

### 步骤 3：验证可达性

- 本地（理想情况是大陆网络）执行：

  ```bash
  curl -I https://proxy.breezeradio.com.cn/proxy/audio?url=https%3A%2F%2Fexample.com%2Fstream.m3u8
  ```

- 预期返回 404 + `{"error":"Target error","status":404,"statusText":"Not Found"}` —— 该 404 来自目标 URL `example.com/stream.m3u8` 本身不存在，Worker 把目标源的 404 透传回来，说明 **Worker 本身工作正常**
- 若需要验证真实音频流，可换成一个有效的 m3u8 URL（如 `https://stream.francebleu.fr/...`）
- 同时对比 `workers.dev` 原地址是否仍可达（兜底）

### 步骤 4：更新客户端配置

`www/proxy-config.js` 中已更新：

```js
var BR_CF_WORKER_PROXY_URL = 'https://proxy.breezeradio.com.cn/proxy/audio?url=';
```

同时 `_exitIndexOf` 函数已兼容识别 `proxy.breezeradio.com.cn` 与旧 `workers.dev` 两个地址为出口 2，保证向后兼容。

### 步骤 5：保留 workers.dev 作为兜底（可选）

如 `proxy` 自定义域名也异常，可手动将 `BR_CF_WORKER_PROXY_URL` 切回 `workers.dev` 地址。`_exitIndexOf` 已支持两种写法。

## 四、代码变更点

### 1. `www/proxy-config.js`

- `BR_CF_WORKER_PROXY_URL` 默认值切换为 `https://proxy.breezeradio.com.cn/proxy/audio?url=`
- `_exitIndexOf` 函数新增对 `proxy.breezeradio.com.cn` 的识别，与 `workers.dev` 同列为出口 2

### 2. 其他位置

`station-manager.js` / `station-hls.js` 中 CF Worker 仅作为 HLS 出口容灾链的**最末兜底**，未硬编码 `workers.dev`，依赖 `proxy-config.js` 的 `BR_CF_WORKER_PROXY_URL`，无需额外改动。

## 五、验证清单

| 检查项 | 预期 |
| --- | --- |
| `curl https://proxy.breezeradio.com.cn/...` 在大陆网络可达 | 200（音频流）或 404（目标不存在） |
| `curl https://radio-proxy-cf.philip-guorj.workers.dev/...` | **大陆预期失败**（DNS 污染 + SNI 阻断），故仅作海外兜底 |
| DNS：`proxy.breezeradio.com.cn` 解析到 CF 真实 IP（104.21.x / 172.67.x） | 是 |
| 线上热更包内 `proxy-config.js` 的 CF 出口地址正确 | 解包 `releases/web-<code>.zip` 比对 md5 |
| 浏览器中 HLS 白名单台降级 CF 兜底时，命中新域名 | 控制台日志 |

## 六、回滚方案

若新域名出现异常：

1. 将 `proxy-config.js` 中 `BR_CF_WORKER_PROXY_URL` 切回 `workers.dev` 地址
2. 重新发布客户端
3. 保留 Cloudflare Dashboard 中的自定义域名配置（不删除，作为备用）

## 七、相关文档

- `www/proxy-config.js`：代理出口配置
- `www/station-hls.js`：HLS 出口容灾链
- `www/station-manager.js`：`getAudioUrl` 主逻辑
- `reports/backup_playback_scan_812_20260925.md`：SNI 阻断原始报告

## 八、实测记录与 200 台真实电台验证（2026-09-27）

### 8.1 域名可达性（本地家宽，中国大陆）

| 域名 | DNS 解析 | 结果 |
| --- | --- | --- |
| `proxy.breezeradio.com.cn`（新，自定义域） | `172.67.132.46`（CF 真实 IP） | ✅ 可达 |
| `radio-proxy-cf.philip-guorj.workers.dev`（旧） | `128.242.250.157`（**DNS 被污染，非 CF IP**） | ❌ 不可达 |

### 8.2 端到端实测（真实电台流，非占位 URL）

| 出口 | 目标流 | 结果 |
| --- | --- | --- |
| 新域名 `proxy.breezeradio.com.cn` | `stream.srg-ssr.ch/m/rsj/mp3_128` | ✅ HTTP 200，4096B，`audio/mpeg`，1390ms |
| 新域名 `proxy.breezeradio.com.cn` | `icecast.omroep.nl/radio1-bb-mp3` | ✅ HTTP 200，4096B，`audio/mpeg`，765ms |
| 旧占位 `cfproxy.breezeradio.com.cn` | 同上 | ❌ `getaddrinfo failed`（域名未绑定，DNS 无记录） |
| 主代理 `breezeradio.com.cn` | 同上 | ✅ HTTP 200，2125ms / 1780ms |

### 8.3 200 台真实电台批量扫描（`scripts/scan_backup_playback_exits.py`）

以中国大陆本地家宽、1:1 复刻线上出口链的方式实测 200 台内置备用电台：

| 出口 | 实测 | 成功 | 成功率 | TTFB 中位 |
| --- | --- | --- | --- | --- |
| e0 直连 | 186 | 146 | 78.5% | — |
| e1 主代理 | 200 | 193 | 96.5% | 2390ms |
| **e2 CF Worker 自定义域** | **200** | **192** | **96.0%** | **1905ms** |
| e3 明文 http | 5 | 1 | 20.0% | — |
| 旧 `workers.dev`（对照抽样 6 台） | 6 | 0 | **0%** | — |

- 主口径可播率 **98.0%**（196/200），平均出口尝试 1.29 次，196 台首出口即命中
- CF Worker 与主代理互补：两者都成功 189 台，**仅 CF 可达 3 台**，仅主代理可达 4 台，都失败 4 台
- 结论：**自定义域名已彻底解决大陆不可达问题（0% → 96.0%），且 TTFB 优于主代理**，可作为有效兜底
- 完整报告：`reports/backup_playback_scan_821_20260927_021412.md`

### 8.4 复现方式

```bash
python scripts/scan_backup_playback_exits.py                     # 全量 200 台，约 4 分钟
python scripts/scan_backup_playback_exits.py --limit 20          # 冒烟
python scripts/scan_backup_playback_exits.py --no-cf-matrix      # 仅主口径链，更快
python scripts/scan_backup_playback_exits.py --regenerate <json> # 从既有结果重建报告
```

---

## 九、历史缺陷与修复记录（重要）

`code821`（5.37.9）热更包内 `BR_CF_WORKER_PROXY_URL` 仍是**未绑定的占位域名 `cfproxy.breezeradio.com.cn`**，即：

- 线上包内该地址 DNS 无记录 → 出口 2 对 **821 全体用户 100% 失败**（等于没有 CF 兜底）
- 本地 `www/proxy-config.js` 已改为 `proxy.breezeradio.com.cn`，但**未随包发布**，属「本地已修、线上未生效」

已于 `code822`（5.37.10）热更修复并验证：

- 线上 `web-822.zip` 内 `proxy-config.js` 的 CF 出口 = `https://proxy.breezeradio.com.cn/proxy/audio?url=`
- zip 内 `proxy-config.js` md5 与本地逐字节一致（`cecfb182fffb4aea2cf231f6933b78fd`）

**教训**：改动 `proxy-config.js` 这类出口地址后，必须核对「线上热更包内」的实际字节，而不能只看本地文件——本次即通过下载线上 zip 解包比对才发现 821 仍在下发失效域名。
