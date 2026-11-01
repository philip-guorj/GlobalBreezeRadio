#!/usr/bin/env bash
# 收工：保存开发状态（未提交改动存为 WIP 提交 + push 备份 + 交接摘要）
# 用法: bash scripts/shougong.sh [ --no-commit ] [ --no-push ]
set -eu
cd "$(git rev-parse --show-toplevel)"

NO_COMMIT=0; NO_PUSH=0
for a in "$@"; do
  case "$a" in
    --no-commit) NO_COMMIT=1 ;;
    --no-push)   NO_PUSH=1 ;;
  esac
done

BRANCH=$(git rev-parse --abbrev-ref HEAD)
echo "===== 收工 · 保存状态 ====="
echo "分支: $BRANCH  |  $(date '+%Y-%m-%d %H:%M')"
echo

# 1) 未提交改动 -> 存为 WIP 提交（保存现场）
if ! git diff --quiet || ! git diff --cached --quiet; then
  if [ "$NO_COMMIT" -eq 1 ]; then
    echo "⚠️ 有未提交改动，但指定了 --no-commit，未提交；当前改动："
    git status --short
  else
    git add -A
    git commit -q -m "WIP(shougong): 自动保存工作现场 $(date '+%Y-%m-%d %H:%M')"
    echo "✅ 未提交改动已存为 WIP 提交"
  fi
else
  echo "✓ 工作区干净（无未提交改动）"
fi
echo

# 2) push 到 remote 做备份（= 代码备份，不是生产发放）
if [ "$NO_PUSH" -eq 1 ]; then
  echo "ℹ️ 指定 --no-push，跳过 push"
elif git rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1; then
  git push origin "$BRANCH"
  echo "✅ 已 push 到 origin/$BRANCH（代码已备份）"
else
  echo "⚠️ 该分支没有 upstream，未自动 push；需要时执行: git push -u origin $BRANCH"
fi
echo

# 3) 交接摘要
echo "--- 交接摘要（回来时看这里 + git log）---"
echo "版本:"; cat android/version.properties 2>/dev/null
echo; echo "最近 5 提交:"; git log --oneline -5
echo; echo "仍未推送 (若有):"; git log --oneline "origin/$BRANCH..HEAD" 2>/dev/null || echo "  (已全部推送 / 无 remote)"
echo
echo "✅ 收工完成。下次说『开工』即可一键恢复 context。"
