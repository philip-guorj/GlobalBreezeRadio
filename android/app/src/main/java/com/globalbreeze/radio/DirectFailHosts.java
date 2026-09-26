package com.globalbreeze.radio;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * 直连失败主机表（端侧，对齐 Web 端 {@code br_direct_fail_hosts}）。
 *
 * <p>背景（2026-09-26）：App 走「直连优先 + 可达代理兜底」后，被墙 host 的直连表现为
 * TCP 挂起（无错误回调），每次播放都要白等一轮看门狗超时（8~20s）才降级到主代理。
 * 本表记录「近期直连失败过的 host」，下次同一 host 直接由主代理起步，把一次性代价
 * 变成只付一次的代价。
 *
 * <p>与 Web 端语义严格对齐：
 * <ul>
 *   <li>按 host 记账（非按电台），同 host 的所有电台共享结论；</li>
 *   <li>TTL 7 天（用户网络可能变化，过期后重新尝试直连）；</li>
 *   <li>表体积上限 200，超出时按时间淘汰最旧记录；</li>
 *   <li>直连正常起播即清除该 host 记录（Web 端 brClearDirectFailed）。</li>
 * </ul>
 *
 * <p>存储用 SharedPreferences（Web 端为 localStorage）：原生侧在 ExoPlayer 回调里
 * 才能拿到真实的直连失败证据，且不依赖 WebView 是否就绪，故两端各存一份、口径一致。
 */
final class DirectFailHosts {
    private static final String TAG = "DirectFailHosts";

    /** 与 Web 端 BR_DIRECT_FAIL_KEY 同名，便于排查时两端对照 */
    private static final String PREFS_NAME = "br_direct_fail_hosts";

    /** 7 天后重试直连（与 Web BR_DIRECT_FAIL_TTL 一致） */
    static final long TTL_MS = 7L * 24 * 3600 * 1000;
    /** 表体积上限（与 Web BR_DIRECT_FAIL_MAX 一致） */
    private static final int MAX_ENTRIES = 200;

    private DirectFailHosts() {
    }

    /**
     * 提取 URL 的主机名（小写，去协议 / 端口 / 路径 / 查询串）。
     *
     * @return 主机名；无法解析时返回 null
     */
    static String hostOf(String url) {
        if (url == null) return null;
        String s = url.trim().toLowerCase();
        int schemeEnd = s.indexOf("://");
        if (schemeEnd >= 0) s = s.substring(schemeEnd + 3);
        int at = s.indexOf('@');
        if (at >= 0) s = s.substring(at + 1);
        int end = s.length();
        for (String sep : new String[]{"/", "?", ":"}) {
            int i = s.indexOf(sep);
            if (i >= 0 && i < end) end = i;
        }
        if (end <= 0) return null;
        return s.substring(0, end);
    }

    /** 该 host 是否近期直连失败过（应直接走主代理） */
    static boolean shouldProxy(Context context, String url) {
        String host = hostOf(url);
        if (host == null) return false;
        try {
            long ts = prefs(context).getLong(key(host), 0L);
            return ts > 0 && (System.currentTimeMillis() - ts) <= TTL_MS;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * 记录某 host 直连失败（直连出口 onPlayerError / 启动看门狗超时）。
     * 已有记录时不刷新时间戳（与 Web 端 {@code brMarkDirectFailed} 一致），
     * 保证 7 天 TTL 从首次失败起算而不是被无限续期。
     */
    static void markFailed(Context context, String url) {
        String host = hostOf(url);
        if (host == null) return;
        try {
            SharedPreferences p = prefs(context);
            String k = key(host);
            if (p.getLong(k, 0L) > 0) return;   // 已在表中，保留首次失败时间
            SharedPreferences.Editor editor = p.edit().putLong(k, System.currentTimeMillis());
            prune(p, editor);
            editor.apply();
            Log.d(TAG, "🚫 直连失败已记录: " + host + "（该 host 后续直接走主代理）");
        } catch (Exception e) {
            Log.w(TAG, "markFailed 失败: " + e.getMessage());
        }
    }

    /** 直连正常起播 → 清除该 host 的记录（用户网络恢复即可重新享受直连） */
    static void clearFailed(Context context, String url) {
        String host = hostOf(url);
        if (host == null) return;
        try {
            SharedPreferences p = prefs(context);
            String k = key(host);
            if (p.getLong(k, 0L) == 0L) return;
            p.edit().remove(k).apply();
            Log.d(TAG, "✅ 直连已恢复，清除失败记录: " + host);
        } catch (Exception e) {
            Log.w(TAG, "clearFailed 失败: " + e.getMessage());
        }
    }

    /** 表体积超限时按时间戳升序淘汰最旧记录 */
    private static void prune(SharedPreferences p, SharedPreferences.Editor editor) {
        List<String> keys = new ArrayList<>();
        for (String k : p.getAll().keySet()) {
            if (k.startsWith("h_")) keys.add(k);
        }
        if (keys.size() < MAX_ENTRIES) return;
        // 按时间戳最旧优先排序，淘汰 (size - MAX + 1) 条（+1 给即将写入的新记录腾位）
        final SharedPreferences sp = p;
        Collections.sort(keys, (a, b) -> Long.compare(sp.getLong(a, 0L), sp.getLong(b, 0L)));
        int removeCount = keys.size() - MAX_ENTRIES + 1;
        for (int i = 0; i < removeCount; i++) {
            editor.remove(keys.get(i));
        }
    }

    private static String key(String host) {
        return "h_" + host;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
}
