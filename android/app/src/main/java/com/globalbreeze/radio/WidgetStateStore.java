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
 * 「当前播放台 / 完整播放列表 / 默认台（自动播放自定义台）」写入本 Store；
 * App 未打开时桌面小部件直接读本 Store 起播，不依赖 WebView / 内存列表。
 *
 * 三份数据各自独立存为 JSON 字符串（SharedPreferences 轻量、进程死亡后仍在）。
 */
public final class WidgetStateStore {
    private static final String TAG = "WidgetStateStore";
    private static final String PREFS = "br_widget_prefs";

    public static final String KEY_PLAYING  = "playing";   // {"uuid","name","url","icon","id","delay","codec","auth"}
    public static final String KEY_PLAYLIST = "playlist";  // [{"uuid","name","url","icon","id","delay","codec","auth"}, ...]
    public static final String KEY_INDEX    = "index";     // 当前台在列表中的索引
    public static final String KEY_DEFAULT  = "default";   // 默认台，结构同 playing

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

    public static String getPlaying(Context c)  { return prefs(c).getString(KEY_PLAYING, null); }
    public static String getPlaylist(Context c) { return prefs(c).getString(KEY_PLAYLIST, null); }
    public static int    getIndex(Context c)    { return prefs(c).getInt(KEY_INDEX, 0); }
    public static String getDefault(Context c)  { return prefs(c).getString(KEY_DEFAULT, null); }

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
