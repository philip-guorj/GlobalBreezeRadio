# CF（Cloudflare）故障应急手册

> 适用：radio-pwa（breezeradio.com.cn）+ MoonBreeze（ccbreeze.cloud / moon.ccbreeze.cloud）
> 依据 2026-11-11 实测与 DNS 查询结果编写。CF 近期事故密集（10/23、10/27 major、11/6–11 多起），此手册为缓冲落地文档。

## 1. 架构事实（实测证据）

- **DNS 层全部在 CF**：`breezeradio.com.cn` 与 `ccbreeze.cloud` 的 NS 均指向 cloudflare.com，A 记录全部解析到 CF Anycast（172.67.x / 104.21.x）。
  ⚠️ 关键结论：App 内的「tencent:// 直连路径」（breezeradio.com.cn/proxy）**域名仍走 CF DNS**——CF 全局宕机时，App 两条播放路径会同时失效。真正的非 CF 路径只有 IP 直连。
- **服务层缓冲在腾讯云源站**：
  | 服务 | 源站直连入口 | 状态（2026-11-11 实测） |
  |---|---|---|
  | br-api | 8.134.96.143 **:80**（PWA + /api 全 200，生产 origin）；:8100 为内部入口，公网不可达 | 80 ✅；**443 未开放**（failover 时需补，见 §6） |
  | MoonBreeze 站 | 43.159.51.5:443（nginx vhost，**LE 证书已上线** /etc/nginx/moonbreeze-ssl，自动续签至 2027-02-09） | 可达，直连 TLS 验证通过（ssl_verify=0） |
  | 生产域名 | https://breezeradio.com.cn/api/v1/stations | 200，~2s（经 CF） |

## 2. 触发条件（满足其一即启动）

1. cloudflarestatus.com 出现 major/critical 事故，且状态为 ongoing 超过 30 分钟；
2. 外部拨测 breezeradio.com.cn 与 ccbreeze.cloud 连续 5 分钟全部失败，而源站 IP 直连正常。

## 3. 切换前置检查（全部只读，可先行执行）

```bash
# MoonBreeze 源站 TLS 是否活着（4xx/200 即正常）
curl -sSk -o /dev/null -w "%{http_code}\n" https://43.159.51.5/

# br-api 直连是否公网可达（走 80，443 未开放）
curl -s -o /dev/null -w "%{http_code}\n" --max-time 5 "http://8.134.96.143/api/v1/stations?limit=1"

# 源站负载余量（SSH 上机）
ss -s            # 连接数
top -bn1 | head  # CPU
# 腾讯云控制台看带宽用量，音频流并发是带宽大户
```

## 4. 三项加固

### A. 镜像 DNS（无需服务器端配置）
在腾讯云 DNS（DNSPod）添加两个域名的托管，记录（TTL 均 60s）：
- `breezeradio.com.cn` / `www` / `proxy` → 8.134.96.143（⚠️ 该源站 443 未开放，记录可先建，切换生效需先补 TLS，见 §6）
- `ccbreeze.cloud` / `moon` → 43.159.51.5（443 已就绪，建好即可切换）
- CF 全局宕机时 dash/API 可能同时不可用（开关与对象同一家），所以切换动作必须走这条镜像路，而不是改 CF 记录。
- 执行状态：记录已定，待腾讯云登录 DNSPod 控制台创建（2026-11-11）。

### B. 源站 Let's Encrypt 证书（✅ 2026-11-11 已完成）
- 43.159.51.5 装 acme.sh v3.1.7（/root/.acme.sh），LE 正式 CA，ECC 证书签发至 2027-02-09；
- 证书装回 /etc/nginx/moonbreeze-ssl/{key,cert}.pem；旧自签备份 /etc/nginx/moonbreeze-ssl.bak.20261111（回滚：换回备份 + nginx -s reload）；
- moonbreeze vhost 80 端口加了 `location ^~ /.well-known/acme-challenge/ { root /var/www/acme-challenge; }`（注释标「勿删」，自动续签依赖）；
- cron 自动续签 + install-cert hook 已持久化（Le_ReloadCmd=nginx -t && nginx -s reload），续签无需人工；
- 验证：经 CF 200；直连 IP ssl_verify=0（TLS 1.3）。

### C. 直连带宽检查（无永久配置变更）
即 §3 的只读检查项。可选 nginx `limit_conn` 限流——按剃刀原则暂不加，过载风险靠监控先行。

## 5. 紧急切换步骤（CF 全局宕机时）

1. 确认触发条件（§2），跑 §3 前置检查；
2. 在注册商侧把 `breezeradio.com.cn` / `ccbreeze.cloud` 的 NS 切到 DNSPod 镜像（或提前把 App 配置里的 API 基址做成可切换项，直接指向源站 IP，跳过 DNS 切换）；
3. TTL 60s 生效后用户流量落源站；MoonBreeze 直连已是 LE 证书无信任问题；radio 侧需先完成 §6「radio 源站 443 + LE 证书」再切，否则会卡 TLS；
4. 观察 30 分钟（源站连接数、带宽、API 错误率）；
5. **回滚**：CF 恢复后把 NS 切回 Cloudflare，确认解析与缓存正常后收工。

## 6. 状态表

| 项 | 状态 | 备注 |
|---|---|---|
| MoonBreeze 直连 TLS（B） | ✅ 完成 2026-11-11 | LE ECC，自动续签；回滚备份 moonbreeze-ssl.bak.20261111 |
| A 镜像 DNS | ✅ 已建 2026-11-11 | 用户已在 DNSPod 控制台建好 5 条 A 记录（§4A）；NS 仍在 CF，闲置态；2026-11-11 复核：现网解析/NS 无变化，两源站健康（moon 443 ssl=0；radio 80 全 200，443 仍未开） |
| radio 源站 443 + LE 证书 | 未实施 | 8.134.96.143:443 未开放（安全组）；需开放 443 + HTTP-01（80 已公网）签发 breezeradio.com.cn 证书，需另行批准 |
| C 带宽检查 | 无永久变更 | 作为运行项，见 §3 |
| 本周 CF 风险 | 高 | CF 多机房维护中 + Workers Event Subscription 事故未关闭；cf-worker 重大变更等事故关闭再做 |
