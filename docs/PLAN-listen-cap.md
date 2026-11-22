# 方案：连续收听封顶（可配置 · 手动优先 · 到点提示 + 续听）

> 用户 2026-11-22 提出：「给每个播放事件设置 2 小时的限制，到期自动停止」，
> 经利弊评估后采纳的形态：**可配置封顶、手动定时优先、到点提示 + 续 2 小时**。
> 本文是可执行方案，不含实现代码。

---

## 一、目标与不变量

**目标**：每个播放会话最长可听 T 分钟（可配置，默认 120 = 2 小时）；到点自动停播，并给一次「继续收听」的机会。

**不变量（不得破坏）**：

1. 现有「定时关闭」（15/30/45/60 分钟，App 内 + 小组件时钟区点按循环）行为**完全不变**，包括到点后「停播并退出 App」。
2. 小组件时钟区在任何时刻显示的倒计时，必须等于「实际会停播的剩余时间」。
3. App 被系统杀掉 / 熄屏后的到点停播，仍由系统闹钟兜底（现有 `KIND_END` 链路）。
4. 封顶**不承担反挂机职责**——统计侧已有 1663 的过滤口径；这里只做体验与耗电保护。

---

## 二、状态模型：两个期限 → 一个「实际停播时刻」

现状只有一条期限（手动定时）。封顶加进来后仍然是**一条**有效期限，避免两套倒计时打架：

| 状态 | 存储 | 说明 |
| --- | --- | --- |
| `manualEnd` | `brSleepEnd` / `KEY_SLEEP_END`（**已有**） | 用户显式设定的定时关闭；0 = 未设 |
| `capEnd` | `brListenCapEnd` / `KEY_CAP_END`（**新增**） | 本播放会话的封顶到点时刻；0 = 未激活 |
| `capMinutes` | `brListenCapMin` / `KEY_CAP_MIN`（**新增**） | 配置值，0 = 关闭封顶，默认 120 |
| `stopCause` | 内存 + native `KEY_STOP_CAUSE`（**新增**） | `manual` / `cap`，决定到点后的行为 |

**核心公式**：

```
effectiveEnd = min(正的 manualEnd, 正的 capEnd)     // 取更早者
stopCause    = 更早那一方的类型                      // 相等 → manual（尊重用户显式设定）
```

只有一条 `effectiveEnd` → 只有一套倒计时、一个闹钟、一次到点判定，不会出现「两个倒计时谁说了算」的歧义。

---

## 三、触发规则（「手动优先」的具体含义）

| 事件 | manualEnd | capEnd |
| --- | --- | --- |
| 开始播放（停止/暂停 → 播放） | 不动 | **capEnd = now + capMinutes** |
| 播放中切台 | 不动 | **不重置**（仍是同一次收听） |
| 暂停 / 停止 | 不动 | 清 0（下次播放重新起算） |
| 用户设/改定时关闭 | 按用户设定 | 不动 |
| 用户点「继续收听」 | 不动 | **capEnd = now + capMinutes** |
| 用户在设置里改上限 | 不动 | 若在播放中：capEnd = now + 新值 |

「手动优先」= **谁更早谁生效**：
- 手动设 15 分钟、封顶 2 小时 → 15 分钟先到，走手动行为（停播 + 退出 App）。
- 手动设 60 分钟但已听过 90 分钟（封顶 2 小时还没到）→ 封顶先到，走封顶行为。
- 手动设了 60 分钟，封顶已到点 → 封顶先停；用户「继续收听」后封顶重算 2 小时，手动的 60 分钟仍在（可能又先生效）。这是符合直觉的。

---

## 四、到点行为分流

| cause | 停播 | 提示 | 退出 App |
| --- | --- | --- | --- |
| `manual` | ✅ | 现有 toast 文案（`timerTriggered`） | ✅ **保持现状** |
| `cap` | ✅ | 「已连续收听 2 小时，已自动暂停」+「继续收听」 | ❌ 不退出 |

**App 未打开时（系统闹钟路径）**：只停播，不产生任何提示——下次打开 App 不打扰用户（与现有 `STALE_GRACE_MS` 的"旧定时静默清除"一致）。

**「继续收听」入口形态**（受两条现有约束限制）：

- ⚠️ `window.showToast` 已被产品禁用（`www/index.html:214` 是空函数），**不能用 toast 做提示**。
- 复用现有浮动徽标 `#timerBadge`（`www/index.html:1210`，已用于显示定时倒计时）：封顶到点后把它切成「继续收听 · 已收听 2 小时」的可点状态，60 秒后自动收起。用户点它 → 恢复播放 + 重新封顶。

这样不新增任何浮层组件，符合「奥卡姆 + 简洁」原则。

---

## 五、配置 UI

位置：**我的 → 播放设置卡**（`#mineGroupPlayCard`，`www/index.html:498`）内新增一行：

```
连续收听上限        关闭 · 1 小时 · 2 小时(默认) · 4 小时      ›
```

- 单选，点选即存（localStorage + native prefs），下一档立即生效。
- 迷你播放条 / 极简页**不新增按钮**——定时入口已在迷你条（`#sppMiniTimerBtn`），封顶是"兜底安全阀"，不该再占一个显眼位置。
- 帮助文案（`helpQ/helpA`）补一条说明「连续收听上限与定时关闭的区别」。

---

## 六、文件级改动清单

### Web（`www/` 唯一真源）

| 文件 | 改动 |
| --- | --- |
| `www/sleep-timer.js` | 从「定时关闭管理器」升级为**停播调度器**：新增 `setCapMinutes()` / `capMinutes()` / `onPlaybackStart()` / `onPlaybackStop()` / `continueListening()`；内部统一算 `effectiveEnd` + `cause`，统一 arm native；`_fire()` 按 cause 分支（manual 保持现有"停播+退出"，cap 走"停播+badge 续听"） |
| `www/modules/player-core.js` | 三个挂钩点：`playStation` 进入播放态时 `onPlaybackStart()`；暂停分支 `onPlaybackStop()`；`stopPlayback` 内 `onPlaybackStop()` |
| `www/index.html` | ① 播放设置卡新增「连续收听上限」选择器；② `#timerBadge` 增加"续听"态（文案 + 点击语义） |
| `www/mine-page.js` | 绑定上限选择器、渲染当前值、文案走 i18n |
| `www/i18n-manager.js` | 新增 zh/en 键：`listenCapTitle` / `listenCapOff` / `listenCapHour1` / `listenCapHour2` / `listenCapHour4` / `listenCapHit` / `listenCapResume` / `helpQ/A` 补充 |
| `www/styles.css` | `#timerBadge.is-cap` 续听态样式（少量，沿用现有徽标变量） |

### Native（Android）

| 文件 | 改动 |
| --- | --- |
| `WidgetStateStore.java` | 新增 `KEY_CAP_MIN` / `KEY_CAP_END` / `KEY_STOP_CAUSE` 及 getter/setter；新增 `effectiveStopEnd(ctx)` 静态helper（与 JS 同一公式） |
| `AudioInterface.java` | 新增 `@JavascriptInterface syncCapEnd(long endMs, int minutes)`（写 prefs + `applySleepTimer` + 刷 widget）；新增 `getListenCapMinutes()` |
| `RadioWidgetProvider.java` | ① 倒计时/到点判定全部改走 `effectiveStopEnd()`（替换现有 `getSleepEnd` 直读，3 处）；② 到点按 `stopCause` 区分；③ `cycleSleep` 写完后重新 arm；④ 时钟区倒计时文案不变（本来就用 `mm:ss`） |

**不需要改**：`RadioService.java`（`ACTION_STOP` 复用）、小组件布局资源（`widget_layout3_*` 不动，故**无需**再靠改名强制 re-inflate）。

> 注：`KEY_STOP_CAUSE` 落 prefs 的原因——闹钟广播在 App 进程可能已死的情况下触发，Provider 拿不到 JS 内存态，必须从 prefs 读 cause。

---

## 七、边界与风险

| 风险 | 说明 / 处理 |
| --- | --- |
| 精确闹钟受限（Android 12+） | 现有代码已有非精确兜底（`setAndAllowWhileIdle`），2 小时量级偏差可接受 |
| 双路径重复停播（JS 定时器 + 系统闹钟） | 现有 `_firing` 去重机制沿用；native 侧判断 `endMs <= now` 幂等 |
| 整夜伴听被打断 | 默认 2 小时会切断睡眠伴听 → 提供「4 小时 / 关闭」两档作为出口 |
| 用户暂停再播可无限续 | 属**设计接受**：封顶不是反挂机手段，反复手动续听是用户主动行为 |
| 时钟回拨 | 全部用 epoch ms；系统时间回拨会让剩余时间变长，可接受 |
| 设置值非法 | 仅接受 `{0,60,120,240}`，其它值回落 120 |
| 旧版 APK（无新桥） | `syncCapEnd` 不存在时 JS 侧静默跳过（与现有 `syncSleepEndToWidget` 同款处理），网页端只用 JS 定时器 |

---

## 八、验收清单（沙箱逐条过）

1. 播放 → 迷你条设 15 分钟 → 到点停播 **并退出 App**（旧行为零回归）
2. 播放 → 不设手动定时 → 2 小时到点：停播、**不退出**、徽标出现「继续收听」
3. 点徽标「继续收听」→ 恢复播放且重新计 2 小时
4. 播放中连续切台 5 次 → 倒计时**不重置**
5. 暂停 30 秒 → 再播 → 重新起算 2 小时
6. 设置改 1h / 4h / 关闭 → 下一次播放即生效；播放中改则立即重算
7. 手动 15 分钟 + 封顶 2 小时 → 15 分钟先生效（手动优先）
8. 手动 180 分钟 + 封顶 2 小时 → 2 小时先生效（取更早）
9. App 完全关闭后到点 → 只停播，下次打开无残留提示
10. 小组件时钟区倒计时 = 实际停播剩余（切手动/封顶时应同步变化）
11. 网页版（无原生桥）→ 封顶仍由 JS 生效，无报错

---

## 九、分阶段

- **P1（本次）**：状态模型 + 到点分流 + 设置项（4 档）+ 徽标续听 + 帮助文案。覆盖上面验收 1–11。
- **P2（可选，后续）**：到点前 60 秒在徽标上显示「即将暂停」；播放时长上报携带 `stop_cause` 便于后台分析；`minApkCode` 之外的策略下发（服务端可调默认值）。

---

## 十、工时与风险预估

- P1 改动面：Web 6 个文件 + Android 3 个文件，无布局资源改名、无新依赖。
- 属于**原生 + 前端混合改动** → 需重装 APK 才生效（热更只能覆盖 JS 一侧，native 兜底与小组件倒计时必须走 APK）。
- 回归风险集中在 `sleep-timer.js` 的既有手动定时路径，验收清单第 1 条为必过门槛。
