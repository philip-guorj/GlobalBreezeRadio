# 2026-12-05 GitHub Secret Scanning 4 密钥泄漏处置

## 事件
GitHub Secret Scanning 报 4 个 Public leak（公开仓库 `philip-guorj/GlobalBreezeRadio`）：
- `#5` GitHub fine-grained PAT（93 位）— `tmp/test_tokens.py:5`（本地已删，历史提交仍在）
- `#4` GitHub classic PAT（40 位）— `tmp/test_tokens.py:6`
- `#3` GitHub classic PAT（40 位）— `git-push.py:12`
- `#2` Google API Key `AIzaSyAS...`（39 位）— `gemini_proxy.py:21`（此前已知欠费）

## 处置（用户明确批准「重写历史清干净」）
1. **只读盘点**：确认 4 个密钥在工作区/HEAD/历史分布；发现最新提交 `d6cafadf2`（15:48:56，并发会话）已把 `git-push.py` / `gemini_proxy.py` 改成环境变量读取（`GITHUB_TOKEN` / `BR_GEMINI_API_KEY`），但历史明文未清。
2. **提取规则**：从 git 历史扫描出恰好 4 个唯一密钥值，生成 `git-filter-repo` 替换规则（`/tmp/br_secret_replace.txt`，权限 600，用后已安全删除）。
3. **备份**：`git bundle create /tmp/br-full-backup-20261205-155734.bundle --all`（1.8G，全 refs）。
4. **stash 保护**：`git stash push -u -m 'SECURITY-REWRITE: ...'`（含未跟踪文件）。
5. **重写历史**：`/usr/bin/python3 -m git_filter_repo --replace-text ... --force`，1493 个提交全部处理，4 密钥 → `REVOKED_*`；filter-repo 按预期移除 origin remote 并重写 stash。
6. **验证**：全历史重新扫描 = **0 残留**；所有分支/tag 完整。
7. **推送**（重写后需重传全部 2.4 万对象，约 406 MiB；前两次因 SSH 断连失败，第三次加 `ServerAliveInterval=30` + `compression=9` 成功）：
   - master: `d6cafadf2 → c748b1a7f`（force）
   - main: `6f643569 → 948860254`（force）
   - tags: v7.20.0 / 寰宇听风 force 更新，v3.2.58-reco-fields 新增
8. 远端 `git ls-remote` 已确认全部指向重写后 hash。

## 关键经验（下次直接复用）
- **filter-repo 会删除 origin remote**，推送前必须 `git remote add origin <url>` 恢复。
- **大仓库 force push 必须加 SSH 保活**：`GIT_SSH_COMMAND='ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=20'` + `core.compression=9`，否则 20 分钟后断连（41% 处失败过一次）。
- 重写会改写**所有** refs 的 commit hash，包括 stash 和 tag；协作者必须重新 clone。
- `fetch` 前本地 `origin/main` 可能过时（本次本地 da01fd8 vs 远端 6f643569），务必以 `ls-remote` 为准。

## 遗留 / 待用户处理（重要）
- **撤销 4 个密钥本身**：重写历史只清仓库，已泄漏的密钥必须去 GitHub / Google AI Studio 撤销才真正失效。GitHub 可能已自动停用泄漏的 PAT，需用户确认。
- **stash@{0} 保留未恢复**：`SECURITY-REWRITE: 重写历史前保护未提交改动`，含 3 文件（`.workbuddy/memory/2026-11-29.md`、`scripts/export_stations.py`、`scripts/refresh_external_sources.py`）。重写期间并发会话又改了工作区，**盲目 pop 会覆盖并发工作**；其中 11-29 日志有 43 行 stash 独有内容（wg-easy 部署、收工提交等），需用户判断如何合并。
- `.env` / `.env.example` 尚无 `GITHUB_TOKEN` / `BR_GEMINI_API_KEY` 占位，当前两个脚本因环境变量缺失会失败，需用户填新值。
- GitHub Secret Scanning alert 可能仍显示 open（历史扫描记录），但仓库当前历史已无明文。
- bundle 备份 `/tmp/br-full-backup-20261205-155734.bundle`（1.8G）保留，可回滚；含旧密钥，勿上传。
