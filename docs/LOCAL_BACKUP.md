# 本地工作目录与每日备份

## 目录职责

- **唯一工作目录**：`/Users/apple/radio-pwa`（内置硬盘 APFS）。
- **每日备份**：`/Volumes/BR-DEV/radio-pwa`，指向最新快照的软链接。
- **版本快照**：`/Volumes/BR-DEV/radio-pwa-backups/YYYYMMDD/`，默认保留 30 天。
- **迁移前外盘工作区**：`/Volumes/BR-DEV/radio-pwa-legacy-20261111`，确认新版备份稳定后再删除。
- **Git 托管**：`origin/master`，负责可追溯的代码历史；外盘负责工作区、未提交内容和构建产物。

外盘是**单向备份目标**。不要在 `/Volumes/BR-DEV/radio-pwa` 中继续开发；所有修改都在内置盘完成。

正式快照发布后会被设为只读。旧编辑器、语言服务或残留代理即使仍持有旧路径，也不能再改写备份内容。

## 自动化

- 每日 04:30：`com.breezeradio.workspace-backup` 执行内置盘 → 外盘版本化备份。
- 每日 05:00：`com.breezeradio.autosync` 从内置盘提交并推送尚未入库的改动。
- 每日 03:00：`com.breezeradio.pull-backup` 从服务器拉取数据库和网站备份（见下节「服务器备份拓扑」）。

外接盘未挂载、正在构建或 Git 正在执行 merge/rebase 时，目录备份会安全跳过。launchd 会在 Mac 唤醒后补跑错过的 04:30 任务；若当时盘不在，下一次成功备份要等到次日或手动运行。

## 服务器备份拓扑（2026-11-23 起）

服务器上的备份不再直接落地外接盘，改为三级：

| 层级 | 位置 | 保留 | 作用 |
|---|---|---|---|
| 服务器 | `/home/ubuntu/radio-pwa-backups/` | 3 天 | 兜底（crontab 生成） |
| 本地主落地 | `~/breeze-backup/YYYYMMDD/` | 14 天 | 可靠、可校验的主副本（内置盘） |
| 微云副本 | `~/Documents/Weiyun/breeze-backup/YYYYMMDD/` | 3 天 | 由微云客户端自动上云，异地副本 |

要点：

- 拉取脚本 `scripts/pull_server_backup.py` 先下载到 `~/breeze-backup/.staging/`，大小校验通过才原子落地；本地主落地失败即整体失败。
- 微云复制是**附加**步骤，失败只告警、不影响主落地。同名同大小的文件若已在任一日期目录存在则跳过，避免每天重复占用微云空间。
- 微云同步目录是**镜像**：本地删除会同步删除云端，勒索软件加密也会同步覆盖。因此它只能当第三份副本，不能当唯一备份；历史回滚靠本地 14 天快照。
- 数据库 dump 超过 2 天未更新会在日志里告警（`BR_DB_STALE_WARN_DAYS`）。2026-11-24 发现服务器 pg_dump 任务丢失、dump 停在 11/10，已在 `deploy/crontab.txt` 补回任务，**尚未发放到生产**。
- 服务器网站包约 390MB/份、数据库 dump 约 265MB/份，服务器磁盘余量约 28G；3 天保留约占用 2G，安全。

手动检查与执行：

```bash
python3 scripts/pull_server_backup.py --dry-run
python3 scripts/pull_server_backup.py
```

可用环境变量覆盖：`BR_LOCAL_BACKUP_ROOT`、`BR_WEIYUN_BACKUP_ROOT`、`BR_LOCAL_KEEP_DAYS`、`BR_WEIYUN_KEEP_DAYS`、`BR_DB_STALE_WARN_DAYS`。

手动检查与执行：

```bash
bash scripts/backup_workspace.sh --dry-run
bash scripts/backup_workspace.sh
```

## 快照内容

快照包含代码、`.git`、未提交改动、文档和版本发布包，保留文件权限与软链接。`system-config/` 另存两份桌面启动脚本、三个 LaunchAgent 和 Codex Lite 配置。`node_modules`、Xcode/Gradle 构建缓存、日志和可再生成文件不复制。

macOS 可能禁止后台 LaunchAgent 读取 Desktop（TCC 隐私权限）。此时正式快照仍会成功完成，只跳过桌面脚本副本并写警告日志；手动运行脚本时通常可以正常备份这部分。

`.env`、keystore、证书、描述文件等敏感材料不会明文写入外盘，而是汇总为 `.restricted/sensitive-files.tar.gz.enc`。加密密钥保存在内置盘用户目录，权限为 `600`，且不会进入外盘快照：

```text
/Users/apple/.config/breezeradio/workspace-backup.key
```

请执行 `cat ~/.config/breezeradio/workspace-backup.key` 并把结果另存到密码管理器；否则内置盘损坏时，加密文件无法恢复。

## 校验与恢复

先检查快照清单：

```bash
cd /Volumes/BR-DEV/radio-pwa-backups/YYYYMMDD
shasum -a 256 -c SHA256SUMS
```

普通文件恢复到任意安全目录，例如：

```bash
rsync -a /Volumes/BR-DEV/radio-pwa-backups/YYYYMMDD/radio-pwa/ \
  /Users/apple/radio-pwa-restore/
chmod -R u+w /Users/apple/radio-pwa-restore
```

敏感文件单独解密：

```bash
BACKUP_KEY="$(cat ~/.config/breezeradio/workspace-backup.key)"
BR_BACKUP_KEY="$BACKUP_KEY" openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
  -pass env:BR_BACKUP_KEY \
  -in /Volumes/BR-DEV/radio-pwa-backups/YYYYMMDD/radio-pwa/.restricted/sensitive-files.tar.gz.enc | \
  tar -xpzf - -C /Users/apple/radio-pwa-restore
unset BACKUP_KEY
```

恢复后确认 `.git`、版本文件和凭据权限（`.env` 应为 `700`），再按正常流程 `git status`、测试和发布。
