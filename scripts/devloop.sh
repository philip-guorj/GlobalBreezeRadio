#!/usr/bin/env bash
# devloop — 单需求全流程流水线：分析 → 开发 → 验证(3道并行) → 文档 ∥ 升版预置 → 提交/沙箱交付
#
# 用法:
#   bash scripts/devloop.sh "一句话需求"
#   bash scripts/devloop.sh "一句话需求" --stop 3      # 只跑到验证阶段
#   DEVLOOP_MAX_FIX=2 bash scripts/devloop.sh ...      # 验证打回轮数（默认3）
#   DEVLOOP_SANDBOX=danger-full-access bash scripts/devloop.sh ...
#
# 每个阶段 = 一次 codex exec（提示词在 scripts/devloop/prompts/）。
# 阶段 3 = 3a 静态 ∥ 3b 单元 ∥ 3c 沙箱实测（并行子验证道）+ 03 聚合裁决。
# 阶段 4（文档）∥ 5p（升版+CHANGELOG），完成后 05 提交/沙箱交付。
# 产物在 tmp/devloop/<NNN>/（日志、dev/verify/release 报告，不进 git）。
# 限流（429/retry limit）走 30s→90s→270s 指数退避重试（最多4次，不占真实失败预算）；
# 真实失败最多 3 次。
# 生产发放永远留给用户：本脚本最多推到「commit + push + 沙箱」。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

PROMPTS=scripts/devloop/prompts
CODEX_SANDBOX="${DEVLOOP_SANDBOX:-workspace-write}"
MAX_FIX="${DEVLOOP_MAX_FIX:-3}"

REQ="" STOP=5
while [ $# -gt 0 ]; do
  case "$1" in
    --stop) STOP="$2"; shift 2 ;;
    *) [ -n "$REQ" ] && { echo "多需求暂不支持"; exit 1; }; REQ="$1"; shift ;;
  esac
done
[ -n "$REQ" ] || { echo "用法: bash scripts/devloop.sh \"一句话需求\" [--stop N]"; exit 1; }

# ---- spec 编号：docs/specs 最大号 +1
ID3=$(ls docs/specs 2>/dev/null | grep -Eo "^[0-9]{3}" | grep -vx 000 | sort -n | tail -1 || true)
[ -n "$ID3" ] || ID3=0
ID3=$(printf '%03d' $((10#$ID3 + 1)))
RUN="tmp/devloop/$ID3"; mkdir -p "$RUN"
echo "[devloop] 需求: $REQ"
echo "[devloop] 运行目录: $RUN（编号 $ID3，实际 spec 编号以阶段1产出为准）"

# ---- 单次 codex 执行 + 重试
#   限流（429 / exceeded retry limit）：30s→90s→270s 指数退避，最多 4 次，不占真实失败预算
#   真实失败：最多 3 次（间隔 30s）
run_stage() { # $1=阶段号(01..05 / 03a / 03b / 03c / 05p) $2=附加上下文
  local n="$1" ctx="$2"
  local log="$RUN/s${n}.log"
  local real=0 rl=0 delay rc
  while :; do
    echo "[devloop] 阶段 ${n} 执行中 → $log"
    rc=0
    { cat "$PROMPTS/${n}-"*.md; printf '\n--- 附加上下文 ---\n%s\n' "$ctx"; } \
      | codex exec -c "sandbox_mode=\"${CODEX_SANDBOX}\"" > "$log" 2>&1 || rc=$?
    if [ "$rc" -eq 0 ]; then
      echo "[devloop] 阶段 ${n} 结束（rc=0）"
      return 0
    fi
    if grep -qE "exceeded retry limit|429 Too Many Requests|HTTP 429" "$log"; then
      rl=$((rl + 1))
      [ "$rl" -gt 4 ] && { echo "[devloop] ❌ 阶段 ${n} 限流：4 次退避重试仍失败"; return 1; }
      case $rl in 1) delay=30;; 2) delay=90;; *) delay=270;; esac
      echo "[devloop] 阶段 ${n} 限流(429/retry limit) → ${delay}s 后重试（rl=${rl}/4，不占真实失败预算）"
      sleep "$delay"; continue
    fi
    real=$((real + 1))
    [ "$real" -gt 3 ] && { echo "[devloop] ❌ 阶段 ${n} 真实失败 3 次仍失败（rc=$rc，见 $log）"; return 1; }
    echo "[devloop] 阶段 ${n} 失败（rc=$rc，见 $log）→ 30s 后重试（real=${real}/3）"
    sleep 30
  done
}

# ---- 阶段 3：三条子验证道并行 + 聚合裁决
run_verify_once() {
  run_stage 03a "$CTX2" & local pa=$!
  run_stage 03b "$CTX2" & local pb=$!
  run_stage 03c "$CTX2" & local pc=$!
  wait "$pa" "$pb" "$pc" || echo "[devloop] ⚠️ 有子道未成功返回，聚合器按缺失子报告记 FAIL"
  run_stage 03 "$CTX2"
}

CTX1="需求（一句话）：$REQ
spec 编号固定用：$ID3（若 docs/specs 里已存在同号文件则改用更大号并在 spec 顶部说明）。"
run_stage 01 "$CTX1"

# 找到实际 spec（阶段 1 允许改号）
SPEC=$(ls docs/specs/${ID3}-*.md 2>/dev/null | head -1 || true)
[ -n "$SPEC" ] || { echo "[devloop] ❌ 阶段1 未产出 spec（$ID3-*），看 $RUN 日志"; exit 2; }
SPEC_ID=$(basename "$SPEC" | cut -d- -f1)
if [ "$SPEC_ID" != "$ID3" ]; then RUN="tmp/devloop/$SPEC_ID"; mkdir -p "$RUN"; echo "[devloop] spec 实际编号 $SPEC_ID，运行目录换到 $RUN"; fi

CTX2="spec: $SPEC"
run_stage 02 "$CTX2"

# ---- 验证(并行) ↔ 开发 回环（FAIL 打回，最多 MAX_FIX 轮）
fix=0
while :; do
  run_verify_once
  VR="$RUN/verify-report.md"
  [ -f "$VR" ] || { echo "[devloop] ❌ 缺少 $VR（聚合器未产出），看 $RUN 日志"; exit 3; }
  if grep -q '^VERDICT: PASS' "$VR"; then echo "[devloop] ✅ 验证通过"; break; fi
  fix=$((fix + 1))
  [ "$fix" -gt "$MAX_FIX" ] && { echo "[devloop] ❌ 回环超限（$MAX_FIX 轮），置 blocked，需人工介入：$VR"; exit 4; }
  echo "[devloop] ⚠️ 验证 FAIL，打回开发（第 $fix 轮）"
  [ "$STOP" -le 3 ] && { echo "[devloop] --stop 3：停在验证结果"; exit 5; }
  run_stage 02 "$CTX2
重做上下文：上轮 verify-report（FAIL）：
$(cat "$VR")"
done

[ "$STOP" -ge 4 ] || { echo "[devloop] --stop $STOP 完成"; exit 0; }
# ---- 阶段 4（文档）∥ 5p（升版+CHANGELOG）；两者完成后方可 05 提交
CTX4="spec: $SPEC
verify-report: $RUN/verify-report.md"
run_stage 04 "$CTX4" & PID4=$!
CTX5P="spec: $SPEC"
run_stage 05p "$CTX5P" & PID5P=$!
wait "$PID4" "$PID5P" || echo "[devloop] ⚠️ 阶段 4/5p 有未成功返回，阶段 5 将核对产物"

[ "$STOP" -ge 5 ] || { echo "[devloop] --stop $STOP 完成"; exit 0; }

CTX5="spec: $SPEC
release-report 写到: $RUN/release-report.md"
run_stage 05 "$CTX5"

echo
echo "================= devloop 完成 ==========="
cat "$RUN/release-report.md" 2>/dev/null || echo "(缺 release-report.md)"
echo
echo "⚠️ 生产未动。要上线请说「发放」，再跑 release-report 里的待发放清单。"
