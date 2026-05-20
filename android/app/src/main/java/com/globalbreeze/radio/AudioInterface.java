package com.globalbreeze.radio;

import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * 音频接口 — 薄封装层
 *
 * 接收 WebView JS 调用，通过 Intent 转发到 RadioService（Foreground Service）。
 * 所有 ExoPlayer 播放逻辑完全移入 RadioService。
 * JS 接口签名完全不变：play(url)/pause()/stop()/isPlaying()/setVolume(v)
 */
public class AudioInterface {
    private static final String TAG = "AudioInterface";
    private static final String PROXY_URL = "http://43.156.131.60:3000/proxy/audio?url=";
    private static final String RENDER_PROXY_URL = "https://radio-proxy-oozf.onrender.com/proxy/audio?url=";

    private final Context context;
    private String currentStationName = "";
    private String currentStationIcon = "";

    // 双路容灾状态（在 AudioInterface 层管理，不涉及 ExoPlayer）
    private String currentOriginalUrl = null;
    private boolean retriedWithRender = false;

    public AudioInterface(Context context) {
        this.context = context;
    }

    // ====== 判断是否走代理 ======
    private boolean needProxy(String url) {
        if (url == null) return false;
        return !url.contains("neusoft.com")
                && !url.contains("radio.cn")
                && !url.contains("cri.cn")
                && !url.contains("rthk.hk")
                && !url.contains("bbc.co.uk")
                && !url.contains("bbcmedia.co.uk")
                && !url.contains("ifeng.com");
    }

    // 从带路由前缀的 URL 中提取真实 URL
    private String extractRealUrl(String url) {
        if (url == null) return null;
        if (url.startsWith("direct://"))  return url.substring("direct://".length());
        if (url.startsWith("tencent://")) return url.substring("tencent://".length());
        if (url.startsWith("render://"))  return url.substring("render://".length());
        return url;
    }

    // ====== 三通道路由（构建最终播放地址） ======
    private String buildUrl(String url) {
        if (url == null) return url;

        // 剥离 exoplayer:// 前缀
        if (url.startsWith("exoplayer://")) {
            url = url.substring("exoplayer://".length());
        }

        // 强制直连
        if (url.startsWith("direct://")) {
            String realUrl = url.substring("direct://".length());
            Log.d(TAG, "🔗 直连URL: " + realUrl);
            return realUrl;
        }
        // 强制腾讯云代理
        if (url.startsWith("tencent://")) {
            String realUrl = url.substring("tencent://".length());
            try {
                String encoded = java.net.URLEncoder.encode(realUrl, "UTF-8");
                String proxyUrl = PROXY_URL + encoded;
                Log.d(TAG, "☁️ 腾讯云代理: " + proxyUrl);
                return proxyUrl;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                return realUrl;
            }
        }
        // 强制 Render 代理
        if (url.startsWith("render://")) {
            String realUrl = url.substring("render://".length());
            try {
                String encoded = java.net.URLEncoder.encode(realUrl, "UTF-8");
                String proxyUrl = RENDER_PROXY_URL + encoded;
                Log.d(TAG, "🌐 Render代理: " + proxyUrl);
                return proxyUrl;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                return realUrl;
            }
        }

        // ====== 自动路由（向后兼容） ======
        if (url.contains("43.156.131.60:3000/proxy")) {
            Log.d(TAG, "已是代理URL，直接使用: " + url);
            return url;
        }

        if (needProxy(url)) {
            try {
                String encoded = java.net.URLEncoder.encode(url, "UTF-8");
                Log.d(TAG, "自动代理URL: " + PROXY_URL + encoded);
                return PROXY_URL + encoded;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                return url;
            }
        }
        Log.d(TAG, "自动直连URL: " + url);
        return url;
    }

    // ====== 设置当前电台名（由 JS 层在播放前调用） ======
    @android.webkit.JavascriptInterface
    public void setStationName(String name) {
        this.currentStationName = name != null ? name : "";
    }

    @android.webkit.JavascriptInterface
    public void setStationIcon(String iconUrl) {
        this.currentStationIcon = iconUrl != null ? iconUrl : "";
    }

    // ====== 设置应用名（语言切换后更新通知栏 + 锁屏） ======
    @android.webkit.JavascriptInterface
    public void setAppName(String name) {
        Log.d(TAG, "setAppName: " + name);
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_UPDATE_APP_NAME);
        intent.putExtra(RadioService.EXTRA_APP_NAME, name != null ? name : "寰宇听风");
        context.startForegroundService(intent);
    }

    // ====== JS 桥接口（签名不变） ======
    @android.webkit.JavascriptInterface
    public void play(String url) {
        Log.d(TAG, "play 调用，原始URL: " + url);

        if (url == null) return;

        // 剥离 exoplayer:// 前缀
        if (url.startsWith("exoplayer://")) {
            url = url.substring("exoplayer://".length());
        }

        // 提取真实 URL 并重置容灾状态
        currentOriginalUrl = extractRealUrl(url);
        retriedWithRender = false;

        if (currentOriginalUrl == null) {
            Log.e(TAG, "无法提取真实 URL");
            return;
        }

        // 构建最终播放地址
        String finalUrl = buildUrl(url);
        Log.d(TAG, "最终播放URL: " + finalUrl);

        // 启动 RadioService 播放
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_PLAY);
        intent.putExtra(RadioService.EXTRA_URL, finalUrl);
        intent.putExtra(RadioService.EXTRA_STATION_NAME, currentStationName);
        intent.putExtra(RadioService.EXTRA_STATION_ICON, currentStationIcon);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void pause() {
        Log.d(TAG, "暂停");
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_PAUSE);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void resume() {
        Log.d(TAG, "恢复播放");
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_RESUME);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void stop() {
        Log.d(TAG, "停止");
        // 重置容灾状态
        currentOriginalUrl = null;
        retriedWithRender = false;

        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_STOP);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public boolean isPlaying() {
        RadioService service = RadioService.getInstance();
        return service != null && service.isPlaying();
    }

    @android.webkit.JavascriptInterface
    public void setVolume(float volume) {
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_SET_VOLUME);
        intent.putExtra(RadioService.EXTRA_VOLUME, volume);
        context.startForegroundService(intent);
    }
}
