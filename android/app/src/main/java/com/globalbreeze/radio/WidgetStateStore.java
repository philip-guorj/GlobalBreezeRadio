package com.globalbreeze.radio;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 桌面小部件状态存储（桥接层）。
 *
 * App 在线时由 JS 经 AudioInterface 的 @JavascriptInterface 方法把
 * 「当前播放台 / 完整播放列表 / 默认台（自动播放自定义台）/ 多源切台列表」写入本 Store；
 * App 未打开时桌面小部件直接读本 Store 起播，不依赖 WebView / 内存列表。
 *
 * 四份数据各自独立存为 JSON 字符串（SharedPreferences 轻量、进程死亡后仍在）。
 * 多源结构 KEY_SOURCES = [{"key","label","list":[{台对象},...]}, ...]，
 * 与 KEY_SOURCE_INDEX（当前源索引）配套，供 widget 切源行点击换整套列表。
 */
public final class WidgetStateStore {
    private static final String TAG = "WidgetStateStore";
    private static final String PREFS = "br_widget_prefs";

    public static final String KEY_PLAYING  = "playing";   // {"uuid","name","url","icon","id","delay","codec","auth"}
    public static final String KEY_PLAYLIST = "playlist";  // [{"uuid","name","url","icon","id","delay","codec","auth"}, ...]
    public static final String KEY_INDEX    = "index";     // 当前台在列表中的索引
    public static final String KEY_DEFAULT  = "default";   // 默认台，结构同 playing
    public static final String KEY_SOURCES  = "sources";   // [{"key","label","list":[{台对象},...]}, ...]
    public static final String KEY_SOURCE_INDEX = "source_index"; // 当前源在 sources 中的索引
    public static final String KEY_PENDING_SRC = "pending_source_key"; // widget 切源待同步给 App 的 key
    public static final String KEY_PENDING_STATION = "pending_station"; // widget 切台待回填给 App 的当前台 json
    public static final String KEY_THEME = "theme"; // 小组件配色主题：silver(默认)/orange/dark
    public static final String KEY_SLEEP_END = "sleep_end"; // 定时关播到点时间戳（epoch ms，0=未设）
    /** 播放意图（playWhenReady 语义）：起播即 true、暂停即 false。
     *  权威写入方 = RadioService.updateNotificationAndSession()，覆盖 App/锁屏/耳机/通知栏所有路径；
     *  widget 点击时乐观写入，消除 startForegroundService 异步期间的 700ms 状态滞后。
     *  App 冷启动、Service 单例尚未就位时，widget 直接读本键，不再误显示「暂停」。 */
    public static final String KEY_PLAY_INTENT = "play_intent";
    // ===== 1675 单台连续收听上限（封顶）=====
    // 用户决策（2026-11-22）：每个「播放事件」（起播 + 播放中切台）重置为 now + capMin；
    // 手动定时关闭仍然优先（取更早者），封顶是兜底安全阀，不占小组件时钟区显示。
    public static final String KEY_CAP_MIN = "listen_cap_min"; // 上限分钟数；0=关闭，默认 120
    public static final String KEY_CAP_END = "listen_cap_end"; // 本次播放事件的封顶到点（epoch ms，0=未激活）
    public static final int DEFAULT_CAP_MIN = 120;

    private WidgetStateStore() {}

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static void savePlaying(Context c, String json) {
        prefs(c).edit().putString(KEY_PLAYING, json).apply();
    }

    public static void savePlaylist(Context c, String json, int index) {
        prefs(c).edit().putString(KEY_PLAYLIST, json).putInt(KEY_INDEX, index).apply();
    }

    public static void saveDefault(Context c, String json) {
        prefs(c).edit().putString(KEY_DEFAULT, json).apply();
    }

    /** 保存多源切台列表 + 当前源索引（JS 在线时写入，供 widget 切源行换整套列表）。 */
    public static void saveSources(Context c, String json, int sourceIndex) {
        prefs(c).edit().putString(KEY_SOURCES, json).putInt(KEY_SOURCE_INDEX, sourceIndex).apply();
    }

    /** widget 点击切源时只改当前源索引，不重传整份列表。 */
    public static void saveSourceIndex(Context c, int sourceIndex) {
        prefs(c).edit().putInt(KEY_SOURCE_INDEX, sourceIndex).apply();
    }

    public static String getPlaying(Context c)  { return prefs(c).getString(KEY_PLAYING, null); }
    public static String getPlaylist(Context c) { return prefs(c).getString(KEY_PLAYLIST, null); }
    public static int    getIndex(Context c)    { return prefs(c).getInt(KEY_INDEX, 0); }
    public static String getDefault(Context c)  { return prefs(c).getString(KEY_DEFAULT, null); }
    public static String getSources(Context c)  { return prefs(c).getString(KEY_SOURCES, null); }
    public static int    getSourceIndex(Context c) { return prefs(c).getInt(KEY_SOURCE_INDEX, 0); }

    /** 播放意图是否已落盘。false = 从未播放过，此时 isPlaying 才回退到内存单例。 */
    public static boolean hasPlayIntent(Context c) {
        return prefs(c).contains(KEY_PLAY_INTENT);
    }

    /** 权威播放态：由 RadioService 每次播放态变化写入；widget 点击时乐观写入。 */
    public static boolean getPlayIntent(Context c) {
        return prefs(c).getBoolean(KEY_PLAY_INTENT, false);
    }

    public static void savePlayIntent(Context c, boolean playing) {
        prefs(c).edit().putBoolean(KEY_PLAY_INTENT, playing).apply();
    }

    /** widget 切源后写入待同步 key；App 启动消费一次后清除。 */
    public static void setPendingSourceKey(Context c, String key) {
        prefs(c).edit().putString(KEY_PENDING_SRC, key == null ? "" : key).apply();
    }
    public static String pendingSourceKey(Context c) { return prefs(c).getString(KEY_PENDING_SRC, null); }
    public static void clearPendingSourceKey(Context c) { prefs(c).edit().remove(KEY_PENDING_SRC).apply(); }

    // ===== widget 切台的「当前台」回填（1684，供 App 内迷你栏/极简页同步）=====
    /** widget 原生换台后写入当前台快照（playing json）；App 侧读取即消费。 */
    public static void setPendingStation(Context c, String playingJson) {
        prefs(c).edit().putString(KEY_PENDING_STATION, playingJson == null ? "" : playingJson).apply();
    }

    public static String pendingStation(Context c) { return prefs(c).getString(KEY_PENDING_STATION, null); }

    public static void clearPendingStation(Context c) { prefs(c).edit().remove(KEY_PENDING_STATION).apply(); }

    /** 小组件配色主题：silver（默认）/ orange / dark。App 内切换后写入，widget 读它取色。 */
    public static void saveTheme(Context c, String theme) {
        String t = normalizeTheme(theme);
        prefs(c).edit().putString(KEY_THEME, t).apply();
    }

    public static String getTheme(Context c) {
        return normalizeTheme(prefs(c).getString(KEY_THEME, THEME_SILVER));
    }

    /** 定时关播到点时间戳（epoch ms）；0 = 未设定时。JS 与 widget 共享本键。 */
    public static long getSleepEnd(Context c) {
        return prefs(c).getLong(KEY_SLEEP_END, 0L);
    }

    public static void saveSleepEnd(Context c, long endMs) {
        prefs(c).edit().putLong(KEY_SLEEP_END, endMs).apply();
    }

    // ===== 1675 单台连续收听上限（封顶）=====

    /** 上限分钟数：0=关闭。只接受 0/60/120/240，其它值（含旧版本残留）回落默认 120。 */
    public static int getListenCapMinutes(Context c) {
        int v = prefs(c).getInt(KEY_CAP_MIN, DEFAULT_CAP_MIN);
        if (v == 0 || v == 60 || v == 120 || v == 240) return v;
        return DEFAULT_CAP_MIN;
    }

    public static void saveListenCapMinutes(Context c, int minutes) {
        int v = (minutes == 0 || minutes == 60 || minutes == 120 || minutes == 240)
                ? minutes : DEFAULT_CAP_MIN;
        prefs(c).edit().putInt(KEY_CAP_MIN, v).apply();
    }

    /** 本次播放事件的封顶到点（epoch ms）；0 = 未激活（未播放/已暂停/已关闭封顶）。 */
    public static long getCapEnd(Context c) {
        return prefs(c).getLong(KEY_CAP_END, 0L);
    }

    public static void saveCapEnd(Context c, long endMs) {
        prefs(c).edit().putLong(KEY_CAP_END, endMs).apply();
    }

    /**
     * 实际会停播的时刻 = min(手动定时到点, 封顶到点)，只取正数；都为 0 返回 0。
     * 这是「手动优先」的实现口径：谁更早谁生效，不叠加、不互相覆盖。
     */
    public static long effectiveStopEnd(Context c) {
        long sleep = getSleepEnd(c);
        long cap = getCapEnd(c);
        if (sleep > 0 && cap > 0) return Math.min(sleep, cap);
        return sleep > 0 ? sleep : cap;
    }

    /** 只接受已知主题值，非法值（含 null / 旧版本残留 / 已下线的 white）一律回落亮银，避免 widget 取不到资源。 */
    private static String normalizeTheme(String t) {
        if (THEME_ORANGE.equals(t) || THEME_DARK.equals(t)) return t;
        return THEME_SILVER;
    }

    public static final String THEME_SILVER = "silver";
    public static final String THEME_ORANGE = "orange";
    public static final String THEME_DARK = "dark";

    /** 按 uuid 在列表中找台；找不到返回 null。 */
    public static JSONObject findByUuid(String json, String uuid) {
        if (json == null || uuid == null || uuid.isEmpty()) return null;
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String u = o.optString("uuid", "");
                if (u.isEmpty()) u = o.optString("id", "");
                if (uuid.equals(u)) return o;
            }
        } catch (Exception e) {
            Log.w(TAG, "findByUuid 解析失败: " + e.getMessage());
        }
        return null;
    }

    /** 从列表 JSON 取指定索引的台；越界返回 null。 */
    public static JSONObject atIndex(String json, int index) {
        if (json == null || index < 0) return null;
        try {
            JSONArray arr = new JSONArray(json);
            if (index >= arr.length()) return null;
            return arr.getJSONObject(index);
        } catch (Exception e) {
            Log.w(TAG, "atIndex 解析失败: " + e.getMessage());
            return null;
        }
    }

    /** 台对象是否含可播 URL。 */
    public static boolean playable(JSONObject station) {
        if (station == null) return false;
        String url = station.optString("url", "");
        return url != null && !url.trim().isEmpty();
    }
}
