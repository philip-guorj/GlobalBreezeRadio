#!/bin/bash
# 内置盘唯一工作目录 -> 外接盘每日版本化单向备份。
#
# 调度：~/Library/LaunchAgents/com.breezeradio.workspace-backup.plist
# 恢复：docs/LOCAL_BACKUP.md
# 手动检查：scripts/backup_workspace.sh --dry-run
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export COPYFILE_DISABLE=1

SRC="${BR_WORKSPACE_SOURCE:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
BACKUP_VOLUME="${BR_BACKUP_VOLUME:-/Volumes/BR-DEV}"
DEST_ROOT="$BACKUP_VOLUME/radio-pwa-backups"
LATEST_LINK="$BACKUP_VOLUME/radio-pwa"
EXCLUDES="$SRC/scripts/backup_workspace.exclude"
LOG="$HOME/Library/Logs/radio-pwa-workspace-backup.log"
KEEP_DAYS=30
KEY_FILE="$HOME/.config/breezeradio/workspace-backup.key"
DRY_RUN=0
STAGE=""
DRY_TARGET=""
LOCK="$DEST_ROOT/.backup.lock"

[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

log() {
    local line
    line="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
    printf '%s\n' "$line"
    mkdir -p "$(dirname "$LOG")" 2>/dev/null || true
    printf '%s\n' "$line" >> "$LOG" 2>/dev/null || true
}

fail() {
    log "❌ $*"
    exit 1
}

cleanup() {
    if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then
        rm -rf "$STAGE"
    fi
    if [ -n "$DRY_TARGET" ] && [ -d "$DRY_TARGET" ]; then
        rm -rf "$DRY_TARGET"
    fi
    if [ -f "$LOCK/pid" ]; then
        [ "$(cat "$LOCK/pid" 2>/dev/null || true)" = "$$" ] && rm -rf "$LOCK"
    elif [ -d "$LOCK" ]; then
        rm -rf "$LOCK"
    fi
}
trap cleanup EXIT INT TERM

[ -d "$SRC/.git" ] || fail "源目录不是 Git 工作区: $SRC"
[ -f "$SRC/AGENTS.md" ] || fail "源目录缺少 AGENTS.md，拒绝备份: $SRC"
[ -f "$EXCLUDES" ] || fail "缺少排除清单: $EXCLUDES"
[ -d "$BACKUP_VOLUME" ] || fail "外接备份盘未挂载: $BACKUP_VOLUME"

mkdir -p "$DEST_ROOT"
SRC_DEV="$(stat -f '%d' "$SRC")"
DEST_DEV="$(stat -f '%d' "$DEST_ROOT")"
[ "$SRC_DEV" != "$DEST_DEV" ] || fail "源目录和备份目录位于同一文件系统，拒绝执行"

if ! mkdir "$LOCK" 2>/dev/null; then
    OLD_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
        log "已有备份进程运行中（pid=$OLD_PID），本次跳过"
        exit 0
    fi
    LOCK_AGE=$(( $(date '+%s') - $(stat -f '%m' "$LOCK" 2>/dev/null || printf '0') ))
    if [ -z "$OLD_PID" ] && [ "$LOCK_AGE" -lt 60 ]; then
        log "备份锁正在初始化，本次跳过"
        exit 0
    fi
    rm -rf "$LOCK"
    mkdir "$LOCK" || fail "无法取得备份锁: $LOCK"
fi
printf '%s\n' "$$" > "$LOCK/pid"

if [ -f "$SRC/tmp/build.lock" ]; then
    BUILD_INFO="$(head -1 "$SRC/tmp/build.lock" 2>/dev/null || true)"
    log "构建进行中，跳过本次备份：$BUILD_INFO"
    exit 0
fi
for marker in index.lock MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    if [ -e "$SRC/.git/$marker" ]; then
        log "Git 操作进行中（.git/$marker），跳过本次备份"
        exit 0
    fi
done

TODAY="$(date '+%Y%m%d')"
TARGET="$DEST_ROOT/$TODAY"
STAGE="$DEST_ROOT/.staging-$TODAY-$$"
PREV=""
for candidate in "$DEST_ROOT"/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]; do
    [ -d "$candidate" ] || continue
    [ "$(basename "$candidate")" = "$TODAY" ] && continue
    if [ -z "$PREV" ] || [[ "$candidate" > "$PREV" ]]; then
        PREV="$candidate"
    fi
done

RSYNC_ARGS=(-a --delete --exclude-from="$EXCLUDES")
if [ -d "$TARGET/radio-pwa" ]; then
    RSYNC_ARGS+=("--link-dest=$TARGET/radio-pwa")
elif [ -n "$PREV" ] && [ -d "$PREV/radio-pwa" ]; then
    RSYNC_ARGS+=("--link-dest=$PREV/radio-pwa")
fi

if [ "$DRY_RUN" = "1" ]; then
    log "开始 dry-run：$SRC -> $DEST_ROOT/$TODAY/radio-pwa"
    DRY_TARGET="$DEST_ROOT/.dry-run-$$"
    mkdir -p "$DRY_TARGET"
    /usr/bin/rsync "${RSYNC_ARGS[@]}" --itemize-changes --dry-run "$SRC/" "$DRY_TARGET/"
    log "dry-run 完成（未写入快照）"
    exit 0
fi

mkdir -p "$STAGE/radio-pwa"
log "开始备份：$SRC -> $STAGE/radio-pwa"
/usr/bin/rsync "${RSYNC_ARGS[@]}" "$SRC/" "$STAGE/radio-pwa/"

# 凭据和签名材料单独 AES-256 加密；密钥保存在内置盘用户目录，不写进备份盘。
SECRET_LIST="$STAGE/.sensitive-files.list"
(
    cd "$SRC"
    find . \
        \( -path './node_modules' -o -path './DerivedData' -o -path './build' -o -path './ios/DerivedData' -o -path './ios/App/build' -o -path './ios/App/build_dd' -o -path './android/app/build' -o -path './android/build' \) -prune -o \
        -type f \( -name '.env' -o -name '.env.bak.*' -o -name '.env.local' -o -name '.env.development.local' -o -name '.env.test.local' -o -name '.env.production.local' -o -name '*.p8' -o -name '*.p12' -o -name '*.pfx' -o -name '*.keystore' -o -name '*.jks' -o -name '*.pem' -o -name '*.key' -o -name '*.cer' -o -name '*.mobileprovision' \) -print
) | LC_ALL=C sort > "$SECRET_LIST"

if [ -s "$SECRET_LIST" ]; then
    if [ ! -f "$KEY_FILE" ]; then
        mkdir -p "$(dirname "$KEY_FILE")"
        chmod 700 "$(dirname "$KEY_FILE")"
        umask 077
        BACKUP_KEY="$(openssl rand -hex 32)"
        printf '%s\n' "$BACKUP_KEY" > "$KEY_FILE" || fail "无法写入备份加密密钥: $KEY_FILE"
        chmod 600 "$KEY_FILE"
        log "已生成备份加密密钥: $KEY_FILE（请另存密码管理器）"
    else
        BACKUP_KEY="$(cat "$KEY_FILE")"
    fi
    [ -n "$BACKUP_KEY" ] || fail "备份加密密钥为空: $KEY_FILE"
    mkdir -p "$STAGE/radio-pwa/.restricted"
    (
        cd "$SRC"
        tar -cpzf - -T "$SECRET_LIST" | \
            BR_BACKUP_KEY="$BACKUP_KEY" openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
                -pass env:BR_BACKUP_KEY -out "$STAGE/radio-pwa/.restricted/sensitive-files.tar.gz.enc"
    )
    chmod 600 "$STAGE/radio-pwa/.restricted/sensitive-files.tar.gz.enc"
    BR_BACKUP_KEY="$BACKUP_KEY" openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
        -pass env:BR_BACKUP_KEY -in "$STAGE/radio-pwa/.restricted/sensitive-files.tar.gz.enc" | \
        tar -tzf - >/dev/null || fail "敏感文件加密归档自检失败"
    unset BACKUP_KEY
    log "敏感文件已加密归档（$(wc -l < "$SECRET_LIST" | tr -d ' ') 个）"
fi
rm -f "$SECRET_LIST"

{
    printf 'backup_date=%s\n' "$TODAY"
    printf 'source=%s\n' "$SRC"
    printf 'source_head=%s\n' "$(git -C "$SRC" rev-parse HEAD)"
    printf 'source_branch=%s\n' "$(git -C "$SRC" branch --show-current)"
    printf 'restore_docs=%s/docs/LOCAL_BACKUP.md\n' "$SRC"
} > "$STAGE/BACKUP_INFO.txt"
git -C "$SRC" status --porcelain=v1 --branch > "$STAGE/SOURCE_GIT_STATUS.txt"

# 把明天开工所需的本机入口一并留档，避免只恢复代码却忘了启动配置。
CONFIG_STAGE="$STAGE/system-config"
mkdir -p "$CONFIG_STAGE/Desktop" "$CONFIG_STAGE/LaunchAgents"
for file in "$HOME/Desktop/寰宇听风-Codex.command" "$HOME/Desktop/寰宇听风-Codex启动菜单.command"; do
    if [ -f "$file" ] && ! cp -p "$file" "$CONFIG_STAGE/Desktop/" 2>/dev/null; then
        log "⚠️ 无法读取桌面启动脚本，跳过配置副本: $file"
    fi
done
for file in "$HOME/Library/LaunchAgents/com.breezeradio.workspace-backup.plist" \
            "$HOME/Library/LaunchAgents/com.breezeradio.autosync.plist" \
            "$HOME/Library/LaunchAgents/com.breezeradio.pull-backup.plist"; do
    if [ -f "$file" ] && ! cp -p "$file" "$CONFIG_STAGE/LaunchAgents/" 2>/dev/null; then
        log "⚠️ 无法读取 LaunchAgent，跳过配置副本: $file"
    fi
done
if [ -f "$HOME/.codex-lite/config.toml" ] && ! cp -p "$HOME/.codex-lite/config.toml" "$CONFIG_STAGE/" 2>/dev/null; then
    log "⚠️ 无法读取 Codex Lite 配置，跳过配置副本"
fi

# 对所有非敏感内容做逐文件 SHA-256 清单，用于后续恢复时校验。
make_manifest() {
    local root="$1" out="$2"
    (
        cd "$root"
        find radio-pwa system-config -type f ! -path 'radio-pwa/.restricted/*' -print0 | \
            xargs -0 shasum -a 256 | LC_ALL=C sort -k2
    ) > "$out"
}
# 使用与正式备份相同的排除规则做只读快速校验；目录自身 mtime 不参与判断。
VERIFY_RAW="$(/usr/bin/rsync -ani --delete --exclude-from="$EXCLUDES" "$SRC/" "$STAGE/radio-pwa/")"
VERIFY_OUTPUT="$(printf '%s\n' "$VERIFY_RAW" | grep -E '^(>f|<f|\*deleting|c[^d])' || true)"
if [ -n "$VERIFY_OUTPUT" ]; then
    printf '%s\n' "$VERIFY_OUTPUT" | head -80 >&2
    fail "快照校验失败（源目录可能在备份期间发生变化）"
fi

# 在快照自己的 .git/info/exclude 中隐藏加密目录，不修改主工作区的跟踪规则。
chmod u+w "$STAGE/radio-pwa/.git/info/exclude"
printf '\n/.restricted/\n' >> "$STAGE/radio-pwa/.git/info/exclude"
make_manifest "$STAGE" "$STAGE/SHA256SUMS"

# 快照发布后必须只读，防止旧路径里的编辑器或残留代理再次改写备份。
chmod -R a-w "$STAGE/radio-pwa" "$STAGE/system-config"

if [ -d "$TARGET" ]; then
    OLD_TARGET="$DEST_ROOT/.replaced-$TODAY-$$"
    mv "$TARGET" "$OLD_TARGET"
    mv "$STAGE" "$TARGET"
    find "$OLD_TARGET" -type d -exec chmod u+w {} +
    rm -rf "$OLD_TARGET"
else
    mv "$STAGE" "$TARGET"
fi
STAGE=""

ln -s "$TODAY" "$DEST_ROOT/.latest.$$"
rm -f "$DEST_ROOT/latest"
mv "$DEST_ROOT/.latest.$$" "$DEST_ROOT/latest"

if [ -L "$LATEST_LINK" ]; then
    CURRENT_TARGET="$(readlink "$LATEST_LINK")"
    [ "$CURRENT_TARGET" = "radio-pwa-backups/latest/radio-pwa" ] || fail "外部入口指向异常: $LATEST_LINK -> $CURRENT_TARGET"
elif [ -e "$LATEST_LINK" ]; then
    fail "$LATEST_LINK 已存在且不是预期软链接，拒绝覆盖"
else
    ln -s "radio-pwa-backups/latest/radio-pwa" "$LATEST_LINK"
fi

CUTOFF="$(date -v-"${KEEP_DAYS}"d '+%Y%m%d')"
for old in "$DEST_ROOT"/[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]; do
    [ -d "$old" ] || continue
    OLD_DATE="$(basename "$old")"
    [ "$OLD_DATE" = "$TODAY" ] && continue
    if [[ "$OLD_DATE" < "$CUTOFF" ]]; then
        find "$old" -type d -exec chmod u+w {} +
        rm -rf "$old"
        log "已轮换过期快照 $OLD_DATE"
    fi
done

log "✅ 备份完成：$TARGET/radio-pwa（HEAD $(git -C "$SRC" rev-parse --short HEAD)）"
