# 寰宇听风本地仓库迁移到外接硬盘（2026-10-31）

工作仓库位置：`/Volumes/BR-DEV/radio-pwa`（APFS 稀疏镜像内）。
原仓库 `/Users/apple/radio-pwa` 作为冷备暂留，确认稳定几天后再删。

## 架构

外接盘 `AI-DEV-BACK`（ExFAT，不支持 Unix 权限/符号链接）⇒ 不能直接放工作仓库。
解决办法：盘上放一个 APFS 稀疏镜像 `BR-DEV.sparsebundle`（上限 200G，按需增长），
挂载后就是真 APFS 卷 `/Volumes/BR-DEV`，权限位/符号链接全部正常。

```
/Volumes/AI-DEV-BACK/          ← ExFAT 物理卷（Finder 可见）
  └─ BR-DEV.sparsebundle       ← APFS 镜像（真正的工作数据在这里面）
/Volumes/BR-DEV/               ← 镜像挂载后的卷
  ├─ radio-pwa/                ← 寰宇听风工作仓库
  └─ MoonBreeze/               ← 月屿播放器项目（2026-10-31 从 GitHub 重新 clone）
```

## 自动挂载

LaunchAgent：`~/Library/LaunchAgents/local.breezeradio.attach-br-dev.plist`
脚本：`~/bin/attach-br-dev.sh`（幂等，日志 `~/Library/Logs/attach-br-dev.log`）

- 插盘 / 挂载任何卷时 `WatchPaths`（监听 `/Volumes`）触发，秒挂
- `WatchPaths` 偶尔不可靠，另有 `StartInterval = 60` 兜底，最迟 1 分钟挂上
- 开机登录时自检一次（`RunAtLoad`），盘没插就静默跳过
- 已挂载时脚本直接退出，不会重复挂载

## 纪律（重要）

1. **拔盘前必须先卸载 BR-DEV 镜像**：`diskutil eject BR-DEV`（或点 Finder 推出），
   然后物理盘可以直接拔。直接拔盘的代价见下面的事故记录。
2. `.env`（含 SSH / 数据库凭据）有一份在 radio-pwa 内。项目若要同步或外传须**排除 .env**。
3. versionCode 热更链没有因此变化，沙箱/生产脚本都是 `__file__` 相对定位，搬家无感。

## 事故记录（2026-10-31，同一天三次镜像损坏/重建）

- 根因：直接拔盘 → stale 挂载点，用 `rm -rf` 清理时把删除写回了物理盘（误删了
  MoonBreeze、tv-pwa、App 预览 PNG、当时的第一份 sparsebundle 拷贝）。
- 处置：MoonBreeze 从 GitHub `philip-guorj/moonbreeze` 重新 clone（完整）；tv-pwa
  无远程备份，接受损失；App 预览 PNG 用户另有备份。
- 后两份 sparsebundle 分别遇到「无法识别映像」「无可装载的文件系统」死锁（残留
  disk image 设备与同一 bundle 叠挂），最终以 eject 全部设备 + 重建镜像解决。
- 教训：
  a. 盘掉线后先确认挂载点不是半死状态，再决定是否清理；
  b. sparsebundle 挂载必须唯一——同 bundle 被 attach 两次会出现 mount 叠加和设备僵尸；
  c. image 设备僵死时第一选项是 `diskutil eject <diskN>` 干净弹出再重来，不要反复 attach。
- 重要的补救数据：ExFAT 上 `du` 会计入 512K 簇的虚高，小文件目录巨大数值是不可信的，
  真实大小以 APFS 卷上的 `du` 为准（MoonBreeze 实际只有 20M）。

## 验证记录（2026-10-31 最终态）

- `git status`（radio-pwa）：master，未提交改动 `www/sw.js`、`scripts/build_android.sh` 原样带过
- `node scripts/py.mjs scripts/version_sync.py --check` ✅ 全部一致
- `npm test`（6.12.47）✅ 54/54
- `.env`（0700）、`.git/hooks` 执行位、`node_modules/.bin` 符号链接 ✅ 保留
- `git fsck`（MoonBreeze）：✅ 无错误；最新提交 340e627（2026-10-28 ASC 交付物）
- `proxy-server/` 子模块目录内容与旧仓库一致（未 init，照旧状态）
