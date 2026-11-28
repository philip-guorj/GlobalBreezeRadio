#!/bin/bash
# ============================================================
# 每天 05:00 把工作区所有改动同步到 GitHub（自动 commit + push）
#
#   调度: ~/Library/LaunchAgents/com.breezeradio.autosync.plist (launchd)
#   日志: logs/auto-sync-github.log
#   手动测试: scripts/auto_sync_github.sh --dry-run   （只看会提交什么，无副作用）
#
# 设计要点:
#   1. 工作区干净 → 结束，不产生空提交
#   2. 安全闸: 新出现(未跟踪)的疑似密钥文件一律跳过，绝不推上 GitHub
#   3. 远端有新提交 → 先 rebase 再 push；冲突则回退并保留本地提交
#   4. 任何一步失败都写日志，提交留在本地，下次自动补推
# ============================================================
set -uo pipefail

# 从脚本自身位置推导仓库根（scripts/ 的上一级），搬位置无需再改这里
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRANCH="master"
LOG="$REPO/logs/auto-sync-github.log"

DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

# launchd 的环境极其干净，必须显式给 PATH；非交互下禁止 git 弹窗询问凭据
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new"

mkdir -p "$(dirname "$LOG")" 2>/dev/null
log() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"
    [ "$DRY_RUN" = "1" ] && printf '%s\n' "$*"
}

cd "$REPO" 2>/dev/null || { log "❌ 仓库目录不存在: $REPO"; exit 1; }

if [ "$DRY_RUN" = "1" ]; then
    log "════════ 自动同步 dry-run（不会改动任何东西）════════"
else
    log "════════ 自动同步开始 ════════"
fi

# ---------- 1) 有没有改动 ----------
if [ -z "$(git status --porcelain)" ]; then
    log "✅ 工作区干净，无需同步"
    exit 0
fi
TOTAL=$(git status --porcelain | wc -l | tr -d ' ')
log "检测到 $TOTAL 处改动"

# ---------- 2) 安全闸：新出现的疑似密钥文件不入库 ----------
# 只看「未跟踪的新文件」——已跟踪的文件早就公开在 GitHub 上，不在此列
RISKY=$(git ls-files --others --exclude-standard | \
    grep -Ei '(\.p8$|\.p12$|\.pfx$|\.keystore$|\.jks$|\.pem$|\.key$|\.cer$|\.mobileprovision$|(^|/)\.env|secret|credential|token|password|id_rsa|id_ed25519)' || true)
# 白名单：名字带 token/secret 但确认是源码/建表脚本的文件（如 migrate_user_tokens.sql）。
# 精确路径匹配，每行一个；不做通配，避免把真正的密钥文件放进来。
ALLOW_FILE="$REPO/.autosync-allowlist"
if [ -n "$RISKY" ] && [ -f "$ALLOW_FILE" ]; then
    RISKY=$(printf '%s\n' "$RISKY" | while IFS= read -r f; do
        [ -z "$f" ] && continue
        grep -qxF -- "$f" "$ALLOW_FILE" 2>/dev/null || printf '%s\n' "$f"
    done)
fi
if [ -n "$RISKY" ]; then
    printf '%s\n' "$RISKY" | while IFS= read -r f; do
        [ -n "$f" ] && log "⛔ 跳过疑似密钥文件（不提交、不推送）: $f"
    done
fi

# ---------- dry-run 到此为止 ----------
if [ "$DRY_RUN" = "1" ]; then
    log "—— 会提交的内容 ——"
    git status --porcelain | while IFS= read -r l; do log "    $l"; done
    log "——————————————————————————"
    log "（dry-run 结束，索引与工作区均未改动）"
    exit 0
fi

# ---------- 3) 入库（并踢掉疑似密钥） ----------
git add -A
if [ -n "$RISKY" ]; then
    printf '%s\n' "$RISKY" | while IFS= read -r f; do
        [ -n "$f" ] && git reset -q -- "$f" 2>/dev/null
    done
fi
# 大体积/构建缓存目录：git add -A 会无视 .gitignore，必须显式剔除，
# 否则 .gradle-home（曾 4.7 万文件、含 100MB+ jar）会把 GitHub push 卡死。
for skip in ".gradle-home" "android/.gradle" "android/.gradle_cache" "releases" "node_modules" "android/app/build" "ios/App/build"; do
    [ -d "$skip" ] && git reset -q -- "$skip" 2>/dev/null
done

if git diff --cached --quiet; then
    log "⚠️ 除被跳过的密钥文件外没有其它改动，本次不提交"
    exit 0
fi

# ---------- 4) 提交 ----------
N=$(git diff --cached --name-only | wc -l | tr -d ' ')
MSG="chore(auto-sync): $(date '+%Y-%m-%d %H:%M') 自动同步 $N 个文件"
if ! git commit -q -m "$MSG"; then
    log "❌ 提交失败"
    exit 1
fi
log "✅ 已提交: $MSG"
git diff-tree --no-commit-id --name-status -r HEAD | head -30 | while IFS= read -r l; do log "    $l"; done

# ---------- 5) 与远端对齐（远端领先时先 rebase） ----------
if ! git fetch -q origin "$BRANCH"; then
    log "❌ git fetch 失败（网络或 SSH 密钥问题）—— 提交保留在本地，下次自动补推"
    exit 1
fi
REBASE_OUT=$(git rebase "origin/$BRANCH" 2>&1)
if [ $? -ne 0 ]; then
    git rebase --abort >/dev/null 2>&1
    log "❌ 与远端 origin/$BRANCH 有冲突，已回退 rebase —— 提交保留在本地，需手工处理"
    printf '%s\n' "$REBASE_OUT" | head -10 | while IFS= read -r l; do log "    $l"; done
    exit 1
fi

# ---------- 6) 推送 ----------
if git push -q origin "$BRANCH"; then
    log "🚀 已推送到 origin/$BRANCH"
else
    log "❌ git push 失败 —— 提交保留在本地，下次自动补推"
    exit 1
fi

log "════════ 自动同步结束 ════════"
