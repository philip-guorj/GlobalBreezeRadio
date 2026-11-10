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
- 每日 03:00：`com.breezeradio.pull-backup` 从服务器拉取数据库和网站备份。

外接盘未挂载、正在构建或 Git 正在执行 merge/rebase 时，目录备份会安全跳过。launchd 会在 Mac 唤醒后补跑错过的 04:30 任务；若当时盘不在，下一次成功备份要等到次日或手动运行。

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
