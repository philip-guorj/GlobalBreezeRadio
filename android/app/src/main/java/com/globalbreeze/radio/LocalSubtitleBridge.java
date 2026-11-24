package com.globalbreeze.radio;

import android.os.Build;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * 端侧字幕 JS 桥（2026-11-24）
 *
 * WebView 注入为 window.BRLocalSubtitle。前端调用：
 *   isSupported()                 → boolean（同步，机型版本判断）
 *   start(srcLang, dstLang)       → 触发异步 ensureReady + start；状态走 _onBRLocalSubtitleState
 *   stop()                        → 停止采集
 *   getState()                    → 当前状态字符串
 *
 * 原生→JS 回调（均在主线程 evaluateJavascript）：
 *   window._onBRLocalSubtitleState(json)    {state, detail}
 *   window._onBRLocalSubtitleOriginal(json) {text, final}
 *   window._onBRLocalSubtitleTranslated(json){text}
 *   window._onBRLocalSubtitleError(json)    {message}
 *
 * 同时作为 LocalSubtitleProcessor.PcmSink：把 tap 到的 PCM 转成 byte[] 喂引擎。
 */
public class LocalSubtitleBridge implements LocalSubtitleProcessor.PcmSink {

    private static final String TAG = "LocalSubtitleBridge";

    private final WebView webView;
    private LocalSubtitleEngine engine;
    private volatile String state = "idle";

    public LocalSubtitleBridge(WebView webView) {
        this.webView = webView;
    }

    /** 由 MainActivity 在注入桥后调用，绑定 processor 的 PCM 采集 */
    public void attachProcessor(LocalSubtitleProcessor processor) {
        if (processor != null) processor.setSink(this);
    }

    private LocalSubtitleEngine getEngine() {
        if (engine == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            engine = new LocalSubtitleEngine(new LocalSubtitleEngine.Callback() {
                @Override
                public void onState(String s, String detail) {
                    state = s;
                    emit("_onBRLocalSubtitleState", kv("state", s, "detail", detail));
                }
                @Override
                public void onOriginal(String text, boolean isFinal) {
                    JSONObject o = new JSONObject();
                    try {
                        o.put("text", text);
                        o.put("final", isFinal);
                    } catch (JSONException ignored) {}
                    emit("_onBRLocalSubtitleOriginal", o);
                }
                @Override
                public void onTranslated(String text) {
                    emit("_onBRLocalSubtitleTranslated", kv("text", text, null, null));
                }
                @Override
                public void onError(String message) {
                    emit("_onBRLocalSubtitleError", kv("message", message, null, null));
                }
            });
        }
        return engine;
    }

    // ==================== PcmSink ====================
    @Override
    public void onPcm(short[] pcm, int offset, int length) {
        LocalSubtitleEngine e = engine;
        if (e == null) return;
        // short[] → byte[]（小端 16bit）
        byte[] bytes = new byte[length * 2];
        for (int i = 0; i < length; i++) {
            short s = pcm[offset + i];
            bytes[i * 2] = (byte) (s & 0xFF);
            bytes[i * 2 + 1] = (byte) ((s >> 8) & 0xFF);
        }
        e.onPcm(bytes);
    }

    // ==================== @JavascriptInterface ====================
    @JavascriptInterface
    public boolean isSupported() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        try {
            LocalSubtitleEngine e = getEngine();
            return e != null && e.isDeviceSupported();
        } catch (Throwable t) {
            Log.w(TAG, "isSupported: " + t.getMessage());
            return false;
        }
    }

    @JavascriptInterface
    public void start(String srcLang, String dstLang) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            emit("_onBRLocalSubtitleState", kv("state", "unsupported", "detail", "api<26"));
            return;
        }
        try {
            LocalSubtitleEngine e = getEngine();
            if (e == null) {
                emit("_onBRLocalSubtitleState", kv("state", "unsupported", "detail", "no-engine"));
                return;
            }
            e.ensureReady(srcLang == null ? "en" : srcLang, dstLang == null ? "zh-CN" : dstLang);
        } catch (Throwable t) {
            Log.e(TAG, "start: " + t.getMessage());
            emit("_onBRLocalSubtitleError", kv("message", String.valueOf(t.getMessage()), null, null));
        }
    }

    /** 引擎 ready 后由前端再调一次，真正开始采集与流式识别 */
    @JavascriptInterface
    public void begin() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            LocalSubtitleEngine e = getEngine();
            if (e != null) e.start();
        } catch (Throwable t) {
            Log.e(TAG, "begin: " + t.getMessage());
        }
    }

    @JavascriptInterface
    public void stop() {
        try {
            LocalSubtitleEngine e = engine;
            if (e != null) e.stop();
        } catch (Throwable t) {
            Log.w(TAG, "stop: " + t.getMessage());
        }
    }

    @JavascriptInterface
    public String getState() {
        return state;
    }

    /** 供 RadioService 在换台/停止播放时调用（非 JS） */
    public void stopFromService() {
        stop();
    }

    /** 页面退出彻底释放 */
    public void release() {
        try {
            LocalSubtitleEngine e = engine;
            if (e != null) e.release();
        } catch (Throwable ignored) {}
        engine = null;
    }

    // ==================== 工具 ====================
    private JSONObject kv(String k1, String v1, String k2, String v2) {
        JSONObject o = new JSONObject();
        try {
            if (v1 != null) o.put(k1, v1);
            if (k2 != null && v2 != null) o.put(k2, v2);
        } catch (JSONException ignored) {}
        return o;
    }

    private void emit(String fn, JSONObject payload) {
        if (webView == null) return;
        final String js = "javascript:(function(){if(window." + fn + ")window." + fn + "(" + payload.toString() + ");})()";
        webView.post(() -> {
            try {
                webView.evaluateJavascript(js, null);
            } catch (Exception e) {
                Log.w(TAG, "emit " + fn + " failed: " + e.getMessage());
            }
        });
    }
}
