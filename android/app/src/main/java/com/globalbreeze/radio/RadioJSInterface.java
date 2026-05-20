package com.globalbreeze.radio;

import android.webkit.JavascriptInterface;
import android.util.Log;

/**
 * JS 桥接接口 — 直接管理 ExoPlayer 播放
 */
public class RadioJSInterface {
    private static final String TAG = "RadioJSInterface";
    private static final String PROXY_URL = "https://radio-proxy-oozf.onrender.com/proxy/audio?url=";

    private final MainActivity activity;
    private androidx.media3.exoplayer.ExoPlayer player;

    public RadioJSInterface(MainActivity activity) {
        this.activity = activity;
    }

    private boolean needProxy(String url) {
        if (url == null) return false;
        return !url.contains("neusoft.com")
                && !url.contains("radio.cn")
                && !url.contains("cri.cn")
                && !url.contains("rthk.hk")
                && !url.contains("bbc.co.uk")
                && !url.contains("bbcmedia.co.uk");
    }

    private String buildUrl(String url) {
        if (needProxy(url)) {
            try {
                // 使用 Android Uri.encode()（与 JS encodeURIComponent 行为一致）
                // 不对 : 和 / 编码，正好符合代理服务器的期望
                String encoded = android.net.Uri.encode(url, ":/");
                String finalProxyUrl = PROXY_URL + encoded;
                Log.d(TAG, "代理URL: " + finalProxyUrl);
                return finalProxyUrl;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败: " + e.getMessage());
                return PROXY_URL + url;
            }
        }
        Log.d(TAG, "直连URL: " + url);
        return url;
    }

    @JavascriptInterface
    public void play(String url) {
        Log.d(TAG, "play 调用，原始URL: " + url);
        stop();
        try {
            player = new androidx.media3.exoplayer.ExoPlayer.Builder(activity).build();
            String finalUrl = buildUrl(url);
            Log.d(TAG, "最终播放URL: " + finalUrl);

            androidx.media3.datasource.DefaultHttpDataSource.Factory dsf =
                    new androidx.media3.datasource.DefaultHttpDataSource.Factory();
            dsf.setUserAgent("GlobalBreezeRadio/1.8 (Linux; Android) ExoPlayer");
            androidx.media3.exoplayer.source.DefaultMediaSourceFactory msf =
                    new androidx.media3.exoplayer.source.DefaultMediaSourceFactory(dsf);

            player.setMediaSource(msf.createMediaSource(
                    androidx.media3.common.MediaItem.fromUri(finalUrl)));
            player.prepare();
            player.play();

            player.addListener(new androidx.media3.common.Player.Listener() {
                @Override
                public void onPlayerError(androidx.media3.common.PlaybackException error) {
                    Log.e(TAG, "播放错误 code=" + error.errorCode + " msg=" + error.getMessage());
                }
            });

            Log.d(TAG, "播放开始");
        } catch (Exception e) {
            Log.e(TAG, "play failed: " + e.getMessage());
        }
    }

    @JavascriptInterface
    public void pause() {
        if (player != null) {
            player.pause();
            Log.d(TAG, "暂停");
        }
    }

    @JavascriptInterface
    public void stop() {
        if (player != null) {
            try {
                player.stop();
                player.release();
            } catch (Exception e) {
                Log.e(TAG, "stop error: " + e.getMessage());
            }
            player = null;
            Log.d(TAG, "停止并释放");
        }
    }

    @JavascriptInterface
    public boolean isPlaying() {
        return player != null && player.isPlaying();
    }

    @JavascriptInterface
    public void setVolume(float volume) {
        if (player != null) {
            player.setVolume(volume);
        }
    }

    public void cleanup() {
        stop();
        Log.d(TAG, "cleanup 完成");
    }
}
