# 寰宇听风本地工作目录与备份（2026-11-11 更新）

## 当前架构

2026-11-11 起，**内置硬盘恢复为唯一工作目录**：

```text
/Users/apple/radio-pwa/                    ← 唯一工作目录（内置盘 APFS）
/Volumes/BR-DEV/radio-pwa                   ← 指向最新备份的软链接
/Volumes/BR-DEV/radio-pwa-backups/          ← 每日版本快照（保留 30 天）
/Volumes/BR-DEV/radio-pwa-legacy-20261111/  ← 切换前的外盘工作区（临时保留）
```

日常开发、构建、部署和 Git 操作只使用内置盘。外盘只接收每日单向备份，禁止反向写入。完整说明见 `docs/LOCAL_BACKUP.md`。

## 外接盘结构

物理盘 `AI-DEV-BACK` 使用 ExFAT，不能承载 Unix 权限和软链接。项目备份放在 APFS 稀疏镜像中：

```text
/Volumes/AI-DEV-BACK/BR-DEV.sparsebundle  ← APFS 稀疏镜像（上限 200G）
/Volumes/BR-DEV/                           ← 镜像挂载点
```

## 自动挂载

LaunchAgent：`~/Library/LaunchAgents/local.breezeradio.attach-br-dev.plist`
脚本：`~/bin/attach-br-dev.sh`（幂等，日志 `~/Library/Logs/attach-br-dev.log`）

- 插盘或挂载卷时由 `WatchPaths` 触发。
- `StartInterval = 60` 每分钟幂等兜底。
- 已挂载时脚本直接退出，不会重复挂载。

## 纪律

1. 拔盘前先执行 `diskutil eject BR-DEV`，再拔物理盘。
2. 开发只写 `/Users/apple/radio-pwa`；外盘是只读用途的恢复源。
3. `.env` 和签名材料包含凭据，普通快照不存明文；它们由备份脚本单独 AES-256 加密。
4. 每日目录备份不等于异地灾备。代码仍须及时 commit + push；重要凭据密钥另存密码管理器。
5. 外接盘未挂载时，04:30 的任务会跳过；当天保存过工作现场后建议手动运行一次备份。

## 切换记录

- 内置盘主分支切回前为 `1495 / 7.1.42`，外盘为 `1488 / 7.1.35`，且存在两条独有提交。
- 外盘完整仓库、全部 Git 引用、主工作区未提交差异、`mighty-garden` 工作区差异及 6.8G 原目录已归档。Git 差异包位于 `/Users/apple/radio-pwa-backups/external-20261111/`，原目录改名为 `/Volumes/BR-DEV/radio-pwa-legacy-20261111/`。
- 检查确认外盘独有提交涉及的极简页旋转、暗色对比等内容已经进入内置盘主线。

## 历史事故记录（2026-10-31）

直接拔盘会造成 stale 挂载点；同日曾发生三次稀疏镜像损坏/重建，并在错误清理中造成部分非 Git 数据损失。后续必须使用 `diskutil eject BR-DEV` 正常卸载，并在挂载点异常时先检查设备状态，不要直接 `rm -rf` 清理。
