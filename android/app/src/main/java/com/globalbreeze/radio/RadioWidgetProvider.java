package com.globalbreeze.radio;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Log;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 寰宇听风桌面小部件（4×3 横条信息条，250dp × 180dp）：
 *   · 顶部台名窗               → 播放/暂停切换
 *   · 中部左右喇叭 + 脉冲柱动画  → 播放/暂停切换（大热区）
 *   · 底部三旋钮 ▶/❚❚ / ‹ / › → 播放/暂停、上一台、下一台（持久化播放列表环绕）
 *
 * 数据来源：WidgetStateStore（App 在线时由 JS 经 AudioInterface 桥写入），
 * App 未打开时直接读 SharedPreferences，不依赖 WebView / 内存播放列表。
 *
 * 起播：用 getForegroundService 发 RadioService.ACTION_PLAY + 完整 extras，
 * 与 App 内 AudioInterface.play() 走同一条服务链路（前台服务 + 通知栏 + 容灾）。
 */
public class RadioWidgetProvider extends AppWidgetProvider {
    private static final String TAG = "RadioWidget";

    static final String ACT_TOGGLE = "com.globalbreeze.radio.widget.TOGGLE";
    static final String ACT_NEXT   = "com.globalbreeze.radio.widget.NEXT";
    static final String ACT_PREV   = "com.globalbreeze.radio.widget.PREV";
    static final String ACT_SRC    = "com.globalbreeze.radio.widget.SRC"; // 切源（我的收藏/猜你喜欢…）
    static final String ACT_OPEN_APP = "com.globalbreeze.radio.widget.OPEN_APP"; // 点喇叭区直接打开 App
    static final String ACT_SLEEP  = "com.globalbreeze.radio.widget.SLEEP";  // 点台名行右端时钟：循环 15→30→45→60→取消
    static final String ACT_CLOCK  = "com.globalbreeze.radio.widget.CLOCK";  // 到点/整分广播：刷新时钟显示
    /** ACT_CLOCK 附带：0=到点闹钟（停播），1=整分滴答（只刷新+续挂）。两个闹钟必须用不同
     *  PendingIntent（AlarmManager 以 PI 为键，同 PI 先后 set 会互相覆盖）。 */
    static final String EXTRA_KIND = "kind";
    private static final int KIND_END  = 0;  // 到点闹钟（停播 + 清零）
    private static final int KIND_TICK  = 1;  // 秒级滴答（刷新 mm:ss 倒计时 + 续挂下一秒）

    /** 台名行右端时钟档位的循环序列（分钟）；末位 0 = 取消（回到时钟显示）。 */
    private static final int[] SLEEP_STEPS = {15, 30, 45, 60, 0};

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        // APK 覆盖安装后主动重推，确保内容/样式更新立即生效。
        // 注意：若 launcher 已缓存「坏视图树」（如某次版本 RemoteViews apply 崩溃残留），
        // 该广播无能为力，只能卸载重装清除缓存。
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            Log.d(TAG, "包已替换，重新推送所有小部件");
            refreshAll(context);
            return;
        }
        if (ACT_CLOCK.equals(action)) {
            // 到点（kind=end）：按「谁先到」分流；秒级滴答（kind=tick）：只服务手动的 mm:ss 显示
            int kind = intent.getIntExtra(EXTRA_KIND, 0);
            // 1675：到点判定统一用 effectiveStopEnd（min(手动,封顶)），并分辨原因。
            // 手动的到点行为保持原样（停播 + 由 JS 退出 App）；封顶走 ACTION_CAP_LIMIT。
            long manualEnd = WidgetStateStore.getSleepEnd(context);
            long capEnd = WidgetStateStore.getCapEnd(context);
            long now = System.currentTimeMillis();
            if (kind == KIND_TICK) {
                if (manualEnd > 0 && manualEnd <= now) {
                    WidgetStateStore.saveSleepEnd(context, 0L);
                    WidgetStateStore.savePlayIntent(context, false);
                    sendToService(context, RadioService.ACTION_STOP, null);
                    cancelTick(context);
                    Log.d(TAG, "定时关播到点（widget 滴答路径）");
                } else if (manualEnd > 0) {
                    armTick(context, manualEnd);
                } else {
                    cancelTick(context);
                }
            } else if (manualEnd > 0 && manualEnd <= now && manualEnd <= (capEnd > 0 ? capEnd : Long.MAX_VALUE)) {
                // 手动定时先到：沿用旧行为（停播；App 在线时 JS 侧还会退出应用）
                cancelTick(context);
                WidgetStateStore.saveSleepEnd(context, 0L);
                WidgetStateStore.savePlayIntent(context, false);
                sendToService(context, RadioService.ACTION_STOP, null);
                Log.d(TAG, "定时关播到点（手动，widget 到点闹钟）");
            } else if (capEnd > 0 && capEnd <= now) {
                // 1675 封顶到点：交给 RadioService 暂停 + 发「继续播放」通知（可续听，不退出 App）
                cancelTick(context);
                WidgetStateStore.saveCapEnd(context, 0L);
                WidgetStateStore.savePlayIntent(context, false);
                sendToService(context, RadioService.ACTION_CAP_LIMIT, null);
                Log.d(TAG, "单台连续收听到上限（封顶到点）");
            } else {
                applySleepTimer(context, WidgetStateStore.effectiveStopEnd(context));
            }
            refreshAll(context);
            return;
        }
        if (ACT_TOGGLE.equals(action) || ACT_NEXT.equals(action) || ACT_PREV.equals(action)
                || ACT_SRC.equals(action) || ACT_OPEN_APP.equals(action) || ACT_SLEEP.equals(action)) {
            handleClick(context, action);
            // 点击后刷新所有本组件小部件（更新播放/暂停图标、台名、源标签）。
            // 立即刷一次让台名/源标签即时生效；起播是异步的（startForegroundService 后
            // ExoPlayer 才切换 playWhenReady），故再延迟 700ms 补刷一次，确保播放图标正确。
            refreshAll(context);
            final Context appCtx = context.getApplicationContext();
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
                @Override public void run() { refreshAll(appCtx); }
            }, 700);
            return;
        }
        super.onReceive(context, intent);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager awm, int[] appWidgetIds) {
        super.onUpdate(context, awm, appWidgetIds);
        for (int id : appWidgetIds) {
            // 防御：updateOne 里任何异常若逃出 onUpdate，系统会认为 provider 提供不出
            // RemoteViews，launcher 直接显示「载入窗口小部件时出现问题」——症状笼统、
            // 无法定位。这里兜住并推一份最小布局（仅台名+背景），保证界面至少可见。
            try {
                updateOne(context, awm, id);
            } catch (Throwable t) {
                Log.e(TAG, "updateOne 异常，改用兜底布局: " + t, t);
                try {
                    RemoteViews fb = new RemoteViews(context.getPackageName(),
                            R.layout.widget_layout4_silver);
                    fb.setTextViewText(R.id.widget_name,
                            context.getString(R.string.widget_placeholder));
                    awm.updateAppWidget(id, fb);
                } catch (Throwable t2) {
                    Log.e(TAG, "兜底布局也失败: " + t2, t2);
                }
            }
        }
    }

    /**
     * widget 尺寸变化（用户拖动调整）或首次放置时回调。
     * 4×2 比例化布局下任何尺寸都能自适应，这里只是趁机重推一次内容，
     * 避免 launcher 在 resize 后展示旧 RemoteViews 快照。
     */
    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager awm,
                                          int appWidgetId, android.os.Bundle newOptions) {
        super.onAppWidgetOptionsChanged(context, awm, appWidgetId, newOptions);
        try {
            updateOne(context, awm, appWidgetId);
        } catch (Throwable t) {
            Log.w(TAG, "resize 后刷新失败: " + t);
        }
    }

    /** 刷新所有本组件小部件（App 内切台/播放态变化/配色变化时由 AudioInterface 调用）。 */
    public static void refreshAllWidgets(Context context) {
        try {
            Context c = context.getApplicationContext();
            AppWidgetManager awm = AppWidgetManager.getInstance(c);
            ComponentName cn = new ComponentName(c, RadioWidgetProvider.class);
            int[] ids = awm.getAppWidgetIds(cn);
            if (ids == null || ids.length == 0) return;
            RadioWidgetProvider p = new RadioWidgetProvider();
            for (int id : ids) p.updateOne(c, awm, id);
        } catch (Exception e) {
            Log.w(TAG, "refreshAllWidgets 失败: " + e.getMessage());
        }
    }

    private void refreshAll(Context context) {
        refreshAllWidgets(context);
    }

    /**
     * 按当前主题选布局（用户 1622 需求：App 内可选配色）。
     *
     * ⚠️ 为什么是「每个主题一份布局」而不是运行时改色：
     *   AppWidgetHostView.updateAppWidget() 会比较 RemoteViews 的 layoutId，
     *   **layoutId 相同就复用 launcher 里已 inflate 的 View 树**，只 apply actions。
     *   1622 把布局根从 LinearLayout 改成 FrameLayout + ImageView 背景，但 layout 资源 id
     *   仍是 0x7f0d003d —— 桌面上 1620 时代 inflate 的旧树里没有 widget_body_img，
     *   于是 setImageViewResource(R.id.widget_body_img, ...) 的 action 在 launcher 里
     *   findViewById 返回 null，整棵 RemoteViews apply 抛异常（App 侧 catch 不到），
     *   表现为「能添加小组件但换不了配色」。
     *
     *   改用独立 layout 资源 id 后：切换主题 → layoutId 变化 → launcher 强制重新 inflate
     *   → 换色生效；旧的 1620 实例也会借这次 layoutId 变化自动重生，无需用户删掉重拖。
     *
     *   附带好处：不再需要任何 setImageViewResource / setTextColor 运行时调用，
     *   彻底零反射、零 apply 期风险。
     *
     * 三份布局由 scripts/gen_widget_layouts.py 从 radio_widget.xml 生成，勿手改。
     */
    private void updateOne(Context context, AppWidgetManager awm, int id) {
        String theme = WidgetStateStore.getTheme(context);
        // 布局资源名 widget_layout4_*（1674 曾用 layout3；本代新增 widget_eq 均衡器控件，
        // 必须升代号：AppWidgetHostView 以 layoutId 判断是否重新 inflate，
        // 同名时 launcher 沿用旧 View 树 → 新控件 findViewById 返回 null → apply 崩溃（1622/1666 实测根因）。
        int layoutRes = (WidgetStateStore.THEME_ORANGE.equals(theme)) ? R.layout.widget_layout4_orange
                : (WidgetStateStore.THEME_DARK.equals(theme)) ? R.layout.widget_layout4_dark
                : R.layout.widget_layout4_silver;
        RemoteViews views = new RemoteViews(context.getPackageName(), layoutRes);

        // 当前台：优先"正在播放/上次播放"，退而"默认台"
        JSONObject station = currentStation(context);
        String name = (station != null) ? station.optString("name", "") : "";
        if (name == null || name.isEmpty()) name = context.getString(R.string.widget_placeholder);
        // 台名：不再手动截断——交给 TextView 的 ellipsize 处理。
        // 截断后文本不超宽，marquee 反而无内容可滚（滚动的前提是文本宽于控件）。
        // 若 launcher 不滚，单行 ellipsize 会自动以省略号收尾，不会溢出。
        views.setTextViewText(R.id.widget_name, name);
        // 台名行右端：日常 HH:mm 时钟；设了定时 → 倒计时 mm:ss（到点/取消后回时钟）。
        // 1674：时钟由 App 自刷新驱动（TextViewClock 在本机 OPPO launcher 上 inflate 失败，已回退）；
        // 日常时钟不再需要整分 tick 闹钟，App 在线时由 RadioService 的分钟节拍兜住，
        // App 离线时停在最后推送值（可接受，与 1673 改前行为一致）。
        views.setTextViewText(R.id.widget_time, timeOrCountdownLabel(context));
        // ⚠️ 1618 移除 views.setBoolean(id, "setSelected", true)：
        // 该调用在 Provider 侧只「记录动作」，真正反射执行发生在 launcher 进程，
        // 一旦被 RemoteViews 白名单拒绝就抛 ActionException 逃不出来，
        // 表现为「载入窗口小部件时出现问题」（1617 实测）。marquee 的 selected
        // 状态改由布局的 focusable/focusableInTouchMode 争取，不再从代码强设。

        // 切源标签：显示当前源 label（如"我的收藏"）；无多源数据时显示默认文案
        String srcLabel = currentSourceLabel(context);
        views.setTextViewText(R.id.widget_src, srcLabel);

        boolean playing = isPlaying(context);
        views.setImageViewResource(R.id.widget_play,
                playing ? R.drawable.widget_knob_pause : R.drawable.widget_knob_play);
        // 均衡器播放标识：播放时显示三根主题色竖条，暂停时隐藏（View.GONE 不占位置，
        // 台名布局不受影响）。用 setViewVisibility 属 RemoteViews 白名单方法，零反射风险。
        views.setViewVisibility(R.id.widget_eq,
                playing ? android.view.View.VISIBLE : android.view.View.GONE);
        // 喇叭（App 图标）缩小：必须走 action 下发，不能改布局 XML 的 padding。
        // updateAppWidget() 在 layoutId 不变时复用 launcher 里已 inflate 的 View 树、
        // 只 apply actions —— 1658 把 padding 3dp→5dp 因此对已放好的小组件毫无效果。
        // widget_speaker_icon 是 inset 包了一层的 ic_launcher，作为 action 每次更新都重新下发
        // （widget_speaker 自 1620 就存在，旧树里 findViewById 一定能命中，不会抛 apply 异常）。
        views.setImageViewResource(R.id.widget_speaker, R.drawable.widget_speaker_icon);
        views.setContentDescription(R.id.widget_play,
                playing ? context.getString(R.string.widget_pause) : context.getString(R.string.widget_play));

        // 方案 C 布局：三旋钮为「底座+图标合一」素材，图标格子本身就是热区，
        // 不再需要单独透明热区（旧 fitXY 背景图时代的坐标对准问题已随布局根除）。
        views.setOnClickPendingIntent(R.id.widget_prev, pi(context, ACT_PREV, id));
        views.setOnClickPendingIntent(R.id.widget_play, pi(context, ACT_TOGGLE, id));
        views.setOnClickPendingIntent(R.id.widget_next, pi(context, ACT_NEXT, id));
        views.setOnClickPendingIntent(R.id.widget_name, pi(context, ACT_TOGGLE, id + 2000));
        // 台名行右端时钟区：循环定时档位（15→30→45→60→取消），见 cycleSleep
        views.setOnClickPendingIntent(R.id.widget_time, pi(context, ACT_SLEEP, id + 5000));
        // 切源：整条胶囊（框 + TextView + 热区）点击切源
        views.setOnClickPendingIntent(R.id.widget_src_box, pi(context, ACT_SRC, id + 3000));
        views.setOnClickPendingIntent(R.id.widget_src, pi(context, ACT_SRC, id));
        views.setOnClickPendingIntent(R.id.widget_src_hot, pi(context, ACT_SRC, id + 3000));
        // 点喇叭区（与品牌区）直接打开 App（不走广播服务，直接 ACTION_MAIN 启动主 Activity）
        // 兜底：整卡根也绑 openAppPi —— 用户点非旋钮非源条区域（喇叭区/品牌区/空白处）都跳 App
        views.setOnClickPendingIntent(R.id.widget_root, openAppPi(context, id));
        views.setOnClickPendingIntent(R.id.widget_speaker, openAppPi(context, id));
        views.setOnClickPendingIntent(R.id.widget_brand_cn, openAppPi(context, id + 4000));
        views.setOnClickPendingIntent(R.id.widget_brand_en, openAppPi(context, id + 4000));

        awm.updateAppWidget(id, views);
    }

    private PendingIntent pi(Context context, String action, int id) {
        Intent i = new Intent(context, RadioWidgetProvider.class);
        i.setAction(action);
        return PendingIntent.getBroadcast(context, action.hashCode() + id, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 台名行右端显示文案：始终显示 ⏰ 前缀（提示可点击设定时）；
     *  设了定时 → ⏰ mm:ss 倒计时；未设/已过期 → ⏰ HH:mm 时钟。 */
    private String timeOrCountdownLabel(Context context) {
        long endMs = WidgetStateStore.getSleepEnd(context);
        long now = System.currentTimeMillis();
        if (endMs > now) {
            long remainSec = (endMs - now) / 1000L;
            int mm = (int) (remainSec / 60);
            int ss = (int) (remainSec % 60);
            return "\u23F0" + String.format(Locale.US, "%02d:%02d", mm, ss);
        }
        return "\u23F0" + new SimpleDateFormat("HH:mm", Locale.US).format(new Date(now));
    }

    /** 「打开 App」热区：直接 ACTION_MAIN 启动主 Activity（不经广播服务，避免广播上下文 startActivity 受限）。 */
    private PendingIntent openAppPi(Context context, int requestCode) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) launch = new Intent(Intent.ACTION_MAIN);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, ACT_OPEN_APP.hashCode() + requestCode, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 播放/暂停 + 前后台 + 切源 + 定时循环 统一入口。 */
    private void handleClick(Context context, String action) {
        boolean playing = isPlaying(context);
        if (ACT_TOGGLE.equals(action)) {
            // 乐观写入：startForegroundService→playWhenReady 是异步的，若不先落盘，
            // 紧随其后的 refreshAll 会读到旧状态，图标/均衡器要等 700ms 补刷才翻转。
            // 这里先按用户意图落盘，Service 起来后权威值会覆盖（结果一致，不会来回跳）。
            boolean next = !playing;
            WidgetStateStore.savePlayIntent(context, next);
            if (playing) {
                sendToService(context, RadioService.ACTION_PAUSE, null);
            } else {
                JSONObject st = currentStation(context);
                if (st != null) sendPlay(context, st);
                else openApp(context); // 无任何数据 → 兜底打开 App
            }
            return;
        }
        if (ACT_SRC.equals(action)) {
            switchSource(context);
            return;
        }
        if (ACT_SLEEP.equals(action)) {
            cycleSleep(context);
            return;
        }
        // 上一台 / 下一台：从持久化列表环绕
        JSONObject target = skip(context, ACT_NEXT.equals(action));
        if (target != null) {
            // 关键：把切到的新台写成「当前播放台」，否则小部件台名停留在旧台
            // （声音已换、名字不变）。skip() 内部只更新了列表索引。
            WidgetStateStore.savePlaying(context, target.toString());
            WidgetStateStore.savePlayIntent(context, true); // 切台即起播，均衡器立即亮
            sendPlay(context, target);
            // 1684：widget 切台回填 App 内（迷你栏/极简页）。
            // widget 的换台不经 JS，原生直接起播；为让 App 内迷你播放栏与极简页
            // 同步到新台，把当前台快照写共享 prefs（App 启动时回正），
            // 并尽力 evaluateJavascript 即时回填（App 在前台时）。不回环：
            // 只更新 JS 的 currentStationIndex/UI，不触发 JS 再 play()。
            try {
                WidgetStateStore.setPendingStation(context, target.toString());
                AudioInterface.notifyWidgetStationChanged(context, target.toString());
            } catch (Throwable t) {
                Log.w(TAG, "widget 切台回填 App 失败(不影响原生播放): " + t);
            }
        }
        // 列表未就绪 → 不动作（保持当前播放），符合"先打开 App 才有切台列表"的约束
    }

    /**
     * 台名行右端时钟点击：循环 15→30→45→60→取消(回时钟)→15…
     * 当前档位按 sleep_end 反推（剩余分钟落在 SLEEP_STEPS 中），未设定时从 15 起。
     * 设定后：写共享 prefs（JS 侧 SleepTimer 同读）+ 原生兜底定时器 + 闹钟到期自动停播。
     */
    private void cycleSleep(Context context) {
        long endMs = WidgetStateStore.getSleepEnd(context);
        long now = System.currentTimeMillis();
        // 已过期视为未设（原生兜底/JS 侧可能已停播，但 widget 仍残留旧值）
        int curMin = 0;
        if (endMs > now) {
            int remainMin = (int) ((endMs - now + 59999L) / 60000L); // 向上取整显示分钟
            for (int m : SLEEP_STEPS) if (m == remainMin) { curMin = m; break; }
            // 剩余分钟不在档位表（如 JS 设的 25 分钟）：跳到下一档而非 15
            if (curMin == 0) {
                for (int m : SLEEP_STEPS) if (m > 0 && m > remainMin) { curMin = m; break; }
            }
        }
        int next = 0;
        for (int i = 0; i < SLEEP_STEPS.length; i++) {
            if (SLEEP_STEPS[i] == curMin) {
                next = SLEEP_STEPS[(i + 1) % SLEEP_STEPS.length];
                break;
            }
        }
        long newEnd = next > 0 ? now + next * 60000L : 0L;
        WidgetStateStore.saveSleepEnd(context, newEnd);
        Log.d(TAG, "定时循环: " + curMin + " → " + next + " min");
        applySleepTimer(context, newEnd);
    }

    /**
     * 设定/取消定时后落地闹钟。静态方法：JS 侧（AudioInterface.syncSleepEndToWidget）与
     * widget 侧（cycleSleep）共用，保证任一侧设定时后 App 未打开时都能由系统闹钟停播/刷新。
     * 两条闹钟用**不同**的 PendingIntent（requestCode 区分 end/tick）：
     *   end  → 到点时刻触发 ACT_CLOCK(kind=0) → 停播 + 清零
     *   tick → 下一整分触发 ACT_CLOCK(kind=1)  → 刷新显示 + 续挂再下一分钟
     * 同 PI 先后 set 会被 AlarmManager 视为「更新」而非两条闹钟 —— 这是关键，务必分开。
     */
    static void applySleepTimer(Context context, long endMs) {
        Context appCtx = context.getApplicationContext();
        // 1675：闹钟不再只按手动定时布置，而是按「实际停播时刻」= min(手动, 封顶)。
        // 这样播放中切台重置封顶后，闹钟会跟着往后挪，不会出现「封顶已延后但闹钟还在旧时刻」。
        long effective = WidgetStateStore.effectiveStopEnd(appCtx);
        if (effective <= System.currentTimeMillis()) {
            cancelAllSleepAlarms(appCtx);
            return; // 无任何有效期限：闹钟全撤，widget 显示回到时钟
        }
        scheduleAlarm(appCtx, KIND_END, effective, 0);
        // 秒级滴答只为「手动定时」的 mm:ss 倒计时服务（封顶不显示倒计时，不需要秒级刷新）
        long manual = WidgetStateStore.getSleepEnd(appCtx);
        if (manual > System.currentTimeMillis()) armTick(appCtx, manual);
        else cancelTick(appCtx);
    }

    /** 续挂下一**秒**的 tick 闹钟（ACT_CLOCK kind=tick）；若剩余不足 1s 则到点闹钟直接覆盖尾段。
     *  秒级刷新让 mm:ss 倒计时流畅；tick 自身再次触发时续挂下一秒，循环直至到点。 */
    static void armTick(Context context, long endMs) {
        if (endMs <= 0) return;
        long now = System.currentTimeMillis();
        if (endMs - now <= 1500L) return; // 剩余不足 1.5s：到点闹钟负责收尾，免高频抖动
        long nextSecond = (now / 1000L + 1) * 1000L;
        scheduleAlarm(context, KIND_TICK, nextSecond, 0);
    }

    /** 撤掉所有定时闹钟（end + tick 两条）。 */
    static void cancelAllSleepAlarms(Context context) {
        Context appCtx = context.getApplicationContext();
        AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
        am.cancel(clockPi(appCtx, KIND_END, 0));
        am.cancel(clockPi(appCtx, KIND_TICK, 0));
    }

    private static void scheduleAlarm(Context appCtx, int kind, long triggerAtMs, int extraPadMs) {
        try {
            AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
            Intent tick = new Intent(appCtx, RadioWidgetProvider.class);
            tick.setAction(ACT_CLOCK);
            tick.putExtra(EXTRA_KIND, kind);
            PendingIntent pi = clockPi(appCtx, kind, 0);
            long now = System.currentTimeMillis();
            long triggerElapsed = SystemClock.elapsedRealtime() + (triggerAtMs + extraPadMs - now);
            am.set(AlarmManager.ELAPSED_REALTIME, triggerElapsed, pi);
        } catch (SecurityException se) {
            // 系统禁止精确闹钟（SCHEDULE_EXACT_ALARM 被拒/用户关闭）：
            // 退化为非精确 setAndAllowWhileIdle，到点偏差不影响「到点停播」正确性（handler 判 endMs）。
            Log.w(TAG, "精确闹钟被拒，退化为非精确闹钟(kind=" + kind + "): " + se.getMessage());
            try {
                AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
                Intent tick = new Intent(appCtx, RadioWidgetProvider.class);
                tick.setAction(ACT_CLOCK);
                tick.putExtra(EXTRA_KIND, kind);
                PendingIntent pi = clockPi(appCtx, kind, 0);
                long now = System.currentTimeMillis();
                am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME,
                        SystemClock.elapsedRealtime() + (triggerAtMs + extraPadMs - now), pi);
            } catch (Exception e2) {
                Log.w(TAG, "闹钟兜底失败(kind=" + kind + "，App 在线时 JS 兜底仍有效): " + e2.getMessage());
            }
        }
    }

    /** 按 kind（end/tick）生成**不同**的 PendingIntent（requestCode 区分，避免 AlarmManager 按键覆盖）。 */
    private static PendingIntent clockPi(Context appCtx, int kind, int pad) {
        Intent i = new Intent(appCtx, RadioWidgetProvider.class);
        i.setAction(ACT_CLOCK);
        i.putExtra(EXTRA_KIND, kind);
        return PendingIntent.getBroadcast(appCtx, ACT_CLOCK.hashCode() + kind * 1000 + pad, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 撤掉 tick 闹钟（到点路径里调用）。 */
    private static void cancelTick(Context context) {
        Context appCtx = context.getApplicationContext();
        AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
        am.cancel(clockPi(appCtx, KIND_TICK, 0));
    }

    /**
     * 切源：读多源列表 → 索引环绕 +1 → 把新源的 list 写成当前播放列表（前后台即用新列表），
     * 并记录 pending key 供 App 下次启动反向同步极简页。无多源数据时原地不动。
     */
    private void switchSource(Context c) {
        String srcJson = WidgetStateStore.getSources(c);
        if (srcJson == null) return;
        try {
            JSONArray sources = new JSONArray(srcJson);
            int n = sources.length();
            if (n == 0) return;
            int cur = WidgetStateStore.getSourceIndex(c);
            if (cur < 0 || cur >= n) cur = 0;
            int next = (cur + 1) % n;
            JSONObject srcObj = sources.getJSONObject(next);
            JSONArray list = srcObj.optJSONArray("list");
            if (list == null || list.length() == 0) return; // 空源：不切
            // 写当前源索引 + pending key（App 启动消费）
            WidgetStateStore.saveSourceIndex(c, next);
            WidgetStateStore.setPendingSourceKey(c, srcObj.optString("key", ""));
            // 把新源列表写成当前播放列表：前后台切台随即用新源；索引归零
            WidgetStateStore.savePlaylist(c, list.toString(), 0);
            Log.d(TAG, "切源 → " + srcObj.optString("label", "") + " (" + list.length() + " 台)");
        } catch (Exception e) {
            Log.w(TAG, "switchSource 失败: " + e.getMessage());
        }
    }

    /** 当前源的展示文案：有源数据用其 label，否则默认。 */
    private String currentSourceLabel(Context c) {
        String srcJson = WidgetStateStore.getSources(c);
        if (srcJson == null) return "我的收藏";
        try {
            JSONArray sources = new JSONArray(srcJson);
            int idx = WidgetStateStore.getSourceIndex(c);
            if (idx >= 0 && idx < sources.length()) {
                String lab = sources.getJSONObject(idx).optString("label", "");
                if (lab != null && !lab.isEmpty()) return lab;
            }
        } catch (Exception e) {}
        return "我的收藏";
    }

    private JSONObject currentStation(Context c) {
        JSONObject playing = parseOne(WidgetStateStore.getPlaying(c));
        if (playing != null && WidgetStateStore.playable(playing)) return playing;
        return parseOne(WidgetStateStore.getDefault(c));
    }

    private static JSONObject parseOne(String json) {
        if (json == null) return null;
        try { return new JSONObject(json); }
        catch (Exception e) { return null; }
    }

    /** 环绕切台：基于持久化列表 + 当前索引，找到下一/上一可播台。 */
    private JSONObject skip(Context c, boolean next) {
        String listJson = WidgetStateStore.getPlaylist(c);
        if (listJson == null) return null;
        try {
            JSONArray arr = new JSONArray(listJson);
            int n = arr.length();
            if (n == 0) return null;
            int cur = WidgetStateStore.getIndex(c);
            if (cur < 0 || cur >= n) cur = 0;
            int idx = cur;
            for (int step = 0; step < n; step++) {
                idx = (idx + (next ? 1 : -1) + n) % n;
                JSONObject d = arr.getJSONObject(idx);
                if (WidgetStateStore.playable(d)) {
                    WidgetStateStore.savePlaylist(c, listJson, idx); // 更新索引
                    return d;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "skip 解析失败: " + e.getMessage());
        }
        return null;
    }

    /** 起播：复用与 AudioInterface.play() 一致的路由，构造 ACTION_PLAY 完整 Intent。 */
    private void sendPlay(Context context, JSONObject st) {
        String raw = st.optString("url", "");
        String realUrl = extractRealUrl(raw);
        String finalUrl = routeUrl(context, raw);
        String name = st.optString("name", "");
        // 【2026-11-20】小部件切台固定回落 App 图标：小部件路径不经过 JS，
        // 没有 _pushStationIcon 的 base64 通道；原生 URL 通道又常因图标未缓存/取图慢
        // 而失败，导致通知栏/锁屏长期停留上一台 logo（串台观感）。传空 icon 走
        // RadioService.play() 既有的"空归属→清旧位图→回落 App 图标"确定性路径，
        // 用干净的 App 图标换掉错误的旧台图标。小部件布局本身不展示台标，无副作用。
        String icon = "";   // 原 st.optString("icon", "")：不再下发台标 URL
        String id = st.optString("id", st.optString("uuid", ""));
        int delay = st.optInt("delay", -1);
        String codec = st.optString("codec", "");
        String auth = st.optString("auth", "");
        String mime = codecToMime(codec);
        if ((mime == null || mime.isEmpty()) && looksLikeHls(finalUrl)) {
            mime = "application/x-mpegURL";
        }
        sendToService(context, RadioService.ACTION_PLAY, new Extra(finalUrl, name, icon, id,
                realUrl, delay, auth, mime));
    }

    private void sendToService(Context context, String action, Extra e) {
        Intent i = new Intent(context, RadioService.class);
        i.setAction(action);
        if (e != null) {
            i.putExtra(RadioService.EXTRA_URL, e.url);
            i.putExtra(RadioService.EXTRA_STATION_NAME, e.name);
            i.putExtra(RadioService.EXTRA_STATION_ICON, e.icon);
            i.putExtra(RadioService.EXTRA_STATION_ID, e.id);
            i.putExtra(RadioService.EXTRA_ORIGINAL_URL, e.original);
            i.putExtra(RadioService.EXTRA_STATION_DELAY, e.delay);
            i.putExtra(RadioService.EXTRA_AUTH_TOKEN, e.auth);
            i.putExtra(RadioService.EXTRA_MIME_TYPE, e.mime);
        }
        try {
            context.startForegroundService(i);
        } catch (Exception ex) {
            Log.e(TAG, "启动播放服务失败: " + ex.getMessage());
        }
    }

    private void openApp(Context context) {
        Intent i = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (i != null) {
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(i);
        }
    }

    private boolean isPlaying(Context c) {
        // 优先读权威落盘状态：由 RadioService 在所有播放态变化处写入，
        // widget 点击时也会乐观写入。这样冷启动/Service 单例未就位时状态依然正确。
        if (WidgetStateStore.hasPlayIntent(c)) return WidgetStateStore.getPlayIntent(c);
        // 从未播放过（无落盘值）→ 回退内存单例，兼容旧版本升级后首次使用。
        try {
            RadioService s = RadioService.getInstance();
            return s != null && s.isPlayIntent();
        } catch (Exception e) {
            return false;
        }
    }

    // ====== 以下路由逻辑与 AudioInterface.buildUrl 保持同源口径 ======
    // 独立副本的原因：buildUrl 是实例方法且绑定 WebView 生命周期，Widget 运行在广播进程，
    // 不能持有 AudioInterface 实例。改动路由策略时两处须同步（已在此注明）。
    private static final String PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url=";
    private static final String[] FOREIGN_HLS_HOSTS = {
            "radiofrance.fr", "as-hls-ww-live.akamaized.net", "voa-ingest.akamaized.net",
            "stream.pbs.org", "euronews.com", "liveaudio.net", "streamtheworld.com",
            "cloudfront.net", "master.nhkworld.jp", "euroradio.com", "sky.fm",
            "stream.live.vc.bbcmedia.co.uk"
    };

    private static String extractRealUrl(String url) {
        if (url == null) return null;
        if (url.startsWith("direct://"))  return url.substring("direct://".length());
        if (url.startsWith("tencent://")) return url.substring("tencent://".length());
        if (url.startsWith("exoplayer://")) return url.substring("exoplayer://".length());
        return url;
    }

    private String routeUrl(Context context, String url) {
        if (url == null) return url;
        String u = url;
        if (u.startsWith("tencent://")) {
            return wrapProxy(u.substring("tencent://".length()));
        }
        boolean forceDirect = u.startsWith("direct://");
        if (forceDirect) u = u.substring("direct://".length());
        if (u.contains("breezeradio.com.cn/proxy")) return u; // 已是代理，避免双重包装
        if (DirectFailHosts.shouldProxy(context, u)) return wrapProxy(u);
        if (isForeignHls(u)) return u.replaceFirst("^http://", "https://");
        if (!forceDirect) {
            // 自动路由（裸 URL）：非国内直连域名走代理（对齐 buildUrl 自动路由段）
            if (!AudioInterface.isDomesticDirectHost(u)) return wrapProxy(u);
        }
        // 国内直连：http 升级 https
        if (u.startsWith("http://")) return u.replace("http://", "https://");
        return u;
    }

    private static String wrapProxy(String url) {
        try { return PROXY_URL + java.net.URLEncoder.encode(url, "UTF-8"); }
        catch (Exception e) { return url; }
    }

    private static boolean isForeignHls(String url) {
        if (url == null) return false;
        String h = url.toLowerCase();
        int s = h.indexOf("://");
        if (s < 0) return false;
        h = h.substring(s + 3);
        int slash = h.indexOf('/');
        if (slash >= 0) h = h.substring(0, slash);
        for (String host : FOREIGN_HLS_HOSTS) if (h.equals(host) || h.endsWith("." + host)) return true;
        return false;
    }

    private static boolean looksLikeHls(String url) {
        return url != null && (url.contains(".m3u8") || url.contains("mpegurl"));
    }

    private static String codecToMime(String codec) {
        if (codec == null || codec.isEmpty()) return "";
        String u = codec.toUpperCase();
        if (u.contains("HLS") || u.contains("M3U8") || u.contains("MPEGURL")) return "application/x-mpegURL";
        if (u.contains("MP3")) return "audio/mpeg";
        if (u.contains("AAC")) return "audio/mp4";
        if (u.contains("OGG") || u.contains("OPUS")) return "audio/ogg";
        return "";
    }

    private static class Extra {
        final String url, name, icon, id, original, mime, auth;
        final int delay;
        Extra(String url, String name, String icon, String id, String original,
              int delay, String auth, String mime) {
            this.url = url; this.name = name; this.icon = icon; this.id = id;
            this.original = original; this.delay = delay; this.auth = auth; this.mime = mime;
        }
    }
}
