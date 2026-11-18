package com.globalbreeze.radio;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 寰宇听风桌面小部件（1×2，4 热区）：
 *   · 主区（图标 + 台名）→ 播放/暂停切换
 *   · 左 ‹              → 上一台（持久化播放列表环绕）
 *   · 右 ›              → 下一台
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

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (ACT_TOGGLE.equals(action) || ACT_NEXT.equals(action) || ACT_PREV.equals(action)) {
            handleClick(context, action);
            // 点击后刷新所有本组件小部件（更新播放/暂停图标、台名）
            refreshAll(context);
            return;
        }
        super.onReceive(context, intent);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager awm, int[] appWidgetIds) {
        super.onUpdate(context, awm, appWidgetIds);
        for (int id : appWidgetIds) updateOne(context, awm, id);
    }

    private void refreshAll(Context context) {
        AppWidgetManager awm = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, RadioWidgetProvider.class);
        int[] ids = awm.getAppWidgetIds(cn);
        for (int id : ids) updateOne(context, awm, id);
    }

    private void updateOne(Context context, AppWidgetManager awm, int id) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.radio_widget);

        // 当前台：优先"正在播放/上次播放"，退而"默认台"
        JSONObject station = currentStation(context);
        String name = (station != null) ? station.optString("name", "") : "";
        if (name == null || name.isEmpty()) name = context.getString(R.string.widget_placeholder);
        // 调谐窗很窄（约 10 字符），过长台名截断显示
        if (name.length() > 12) name = name.substring(0, 11) + "…";
        views.setTextViewText(R.id.widget_name, name);

        boolean playing = isPlaying();
        views.setImageViewResource(R.id.widget_play,
                playing ? R.drawable.widget_ic_pause : R.drawable.widget_ic_play);
        views.setContentDescription(R.id.widget_play,
                playing ? context.getString(R.string.widget_pause) : context.getString(R.string.widget_play));

        // 热区：喇叭大区 + 中旋钮（播放/暂停）；左右旋钮（切台）
        views.setOnClickPendingIntent(R.id.widget_hot_play, pi(context, ACT_TOGGLE, id + 1000));
        views.setOnClickPendingIntent(R.id.widget_play, pi(context, ACT_TOGGLE, id));
        views.setOnClickPendingIntent(R.id.widget_name, pi(context, ACT_TOGGLE, id + 2000));
        views.setOnClickPendingIntent(R.id.widget_prev, pi(context, ACT_PREV, id));
        views.setOnClickPendingIntent(R.id.widget_next, pi(context, ACT_NEXT, id));

        awm.updateAppWidget(id, views);
    }

    private PendingIntent pi(Context context, String action, int id) {
        Intent i = new Intent(context, RadioWidgetProvider.class);
        i.setAction(action);
        return PendingIntent.getBroadcast(context, action.hashCode() + id, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 播放/暂停 + 前后台 统一入口。 */
    private void handleClick(Context context, String action) {
        boolean playing = isPlaying();
        if (ACT_TOGGLE.equals(action)) {
            if (playing) {
                sendToService(context, RadioService.ACTION_PAUSE, null);
            } else {
                JSONObject st = currentStation(context);
                if (st != null) sendPlay(context, st);
                else openApp(context); // 无任何数据 → 兜底打开 App
            }
            return;
        }
        // 上一台 / 下一台：从持久化列表环绕
        JSONObject target = skip(context, ACT_NEXT.equals(action));
        if (target != null) sendPlay(context, target);
        // 列表未就绪 → 不动作（保持当前播放），符合"先打开 App 才有切台列表"的约束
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
        String icon = st.optString("icon", "");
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

    private boolean isPlaying() {
        try {
            RadioService s = RadioService.getInstance();
            return s != null && s.isPlaying();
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
