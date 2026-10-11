---
name: harden-service-env
description: 部署或加固 systemd 服务（br-admin/br-api/br-auth/br-dev-server 等）时，凭据必须外置到受权限保护的 .env（EnvironmentFile=），禁止内联明文于 *.service 文件；使用 scripts/harden_service_env.py 执行。
---

# 规则：systemd 服务凭据 .env 化

## 适用场景

- 新建 / 修改任何 `systemd` 服务（当前包括 `br-admin`、`br-api`、`br-auth`、`br-dev-server`）。
- 当 unit 文件中出现 `Environment=...PASSWORD...`、`...API_KEY...`、`...SECRET...`、`BR_DB_*` 等明文凭据时。
- 轮换服务凭据后重新加载。

> 说明：本规则补强 `security-credentials-migration` 计划——那次只迁移了 **Python 源码**里的硬编码凭据，未覆盖 **systemd unit 文件**里的内联明文（如 `br-admin.service` 中的 `BR_DB_PASSWORD`、`BR_ADMIN_PASSWORD`、AI Key）。本规则专门堵这个口子。

## 硬性要求

1. **凭据不得内联在 `/etc/systemd/system/*.service`**。
2. 统一外置到 `.env`：
   - 默认位置：`/etc/systemd/system/<service>.env`
   - 或复用既有：`/home/ubuntu/.env`（如 `br-api` 已在用）
   - 权限 **`600`**，属主为**服务运行用户**（unit 的 `User=`，通常 `ubuntu`）。
3. unit 改为单行 `EnvironmentFile=<path>` 引用；改完必须 `systemctl daemon-reload` + `restart`。
4. 改 unit 文件前**先备份**（`*.bak_<时间戳>`）。

## 标准做法（复用脚本，不要手改）

```bash
# 幂等：已用 EnvironmentFile 则自动跳过；自动备份 + 改权限 + 重载
python scripts/harden_service_env.py br-admin
python scripts/harden_service_env.py br-auth --env-file /home/ubuntu/.env
```

脚本行为：
- 仅抽取内联 `Environment=` 行写入 `.env`（保留既有 `.env` 中其它变量，内联值覆盖同名 key 以保证生效值不变）。
- 改写 unit 为单行 `EnvironmentFile=`；`daemon-reload` + `restart`。
- 验证：进程环境 `BR_*` 数量、`.env`/`unit` 权限、`unit` 内无 `PASSWORD/API_KEY/SECRET` 残留、日志无 `Error/Traceback`。

## 轮换凭据

改 `.env` 后 `sudo systemctl restart <service>` 即可，**不要**再把手写明文塞回 unit。

## 例外

- 纯非机密变量（如 `PATH`）可随 `.env` 一起外置，也可保留在 unit；但**任何含密码/密钥的变量必须外置**。
- 若服务改由容器 / 其它编排管理，凭据走对应 secrets 机制，同样不得落地明文。
