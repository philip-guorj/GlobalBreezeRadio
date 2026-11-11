#!/usr/bin/env bash
# 开工：一键准备开发 context（git pull 同步远端，不改本地代码逻辑）
set -eu
cd "$(git rev-parse --show-toplevel)"

echo "===== 开工 · Context 简报 ====="

# 0) 同步远端：git pull（只拉代码，不改本地逻辑；有本地改动会先提示）
if git rev-parse --verify origin/HEAD >/dev/null 2>&1 || git remote | grep -q .; then
  echo "--- 同步远端 (git pull) ---"
  git pull --no-rebase 2>&1 | tail -3
  if [ "${PIPESTATUS[0]}" -eq 0 ]; then
    echo "✅ 已同步远端"
  else
    echo "⚠️ git pull 未成功（可能有本地未提交改动或冲突），简报基于当前本地状态"
  fi
fi
echo
echo "仓库: $(pwd)"
echo
echo "--- Git 状态 ---"
git status -sb | head -5
echo
echo "未推送提交 (origin/master..HEAD):"
git log --oneline origin/master..HEAD 2>/dev/null | head -40 || echo "  (无 / 无该 remote)"
echo
echo "Stash 中的 WIP:"
git stash list 2>/dev/null | head -10 || true
echo
echo "--- 当前版本 ---"
cat android/version.properties 2>/dev/null || echo "  (无 version.properties)"
echo
echo "--- 最近 10 提交 ---"
git log --oneline -10
echo
echo "--- 沙箱（直接打开即可看最新版，无需重部署）---"
echo "  https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615"
echo
echo "--- 进行中 TODO / 待办标记（www/android/ios）---"
rg -n --pcre2 --max-columns 200 --glob '!www/hls.js' "TODO|FIXME|XXX|待补|(?<!等)待定" www android/app/src/main/java 2>/dev/null | head -20 || echo "  (无)"
echo
echo "✅ context 就绪。要续某个具体任务，直接说，例如：'继续查锁屏图标切换'。"
