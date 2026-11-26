package com.globalbreeze.radio;

import android.content.Context;
import android.os.Build;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * 端侧字幕 JS 桥（2026-11-24 建立，2026-11-27 起双引擎）
 *
 * 引擎二选一，JS 协议完全不变：
 * 当前只启用 LocalSubtitleEngine（LiteRT/MediaPipe Whisper-Tiny，40MB，3s 分段）。
 * MoonshineSubtitleEngine 暂不打包（详见 newEngine 注释），代码保留待 ORT 修复后恢复。
 *
 * WebView 注入为 window.BRLocalSubtitle。前端调用：
 *   isSupported()                 → boolean（同步，本地 ABI/版本判断，零阻塞）
 *   start(srcLang, dstLang)       → 触发异步 ensureReady（按需下载模型）+ 状态回调
 *   begin()                       → 引擎 ready 后打开 PCM tap 开始识别
 *   stop()                        → 停止采集
 *   getState()                    → 当前状态字符串
 *
 * 原生→JS 回调（均在主线程 evaluateJavascript）：
 *   window._onBRLocalSubtitleState(json)     {state, detail}
 *   window._onBRLocalSubtitleOriginal(json) {text, final}
 *   window._onBRLocalSubtitleTranslated(json){text}
 *   window._onBRLocalSubtitleError(json)    {message}
 *
 * 同时作为 LocalSubtitleProcessor.PcmSink：把 tap 到的 16bit PCM 归一化成
 * float[-1,1] 喂给当前引擎（占位接口见 SubtitleAsrEngine.onPcm）。
 */
public class LocalSubtitleBridge implements LocalSubtitleProcessor.PcmSink {

    private static final String TAG = "LocalSubtitleBridge";

    /** 能力探测用的空回调（真正回调在 getEngine 里绑定到 WebView） */
    private static final SubtitleAsrEngine.Listener NOOP_LISTENER = new SubtitleAsrEngine.Listener() {
        @Override public void onState(String state, String detail) {}
        @Override public void onOriginal(String text, boolean isFinal) {}
        @Override public void onTranslated(String text) {}
        @Override public void onError(String message) {}
    };

    private final WebView webView;
    private final Context appContext;
    private volatile SubtitleAsrEngine engine;
    private volatile String state = "idle";
    /** 端侧能力探测结果：后台线程算一次，主线程只读（@JavascriptInterface 跑在 UI 线程） */
    private volatile Boolean localSupportedCache = null;

    public LocalSubtitleBridge(WebView webView) {
        this.webView = webView;
        this.appContext = webView.getContext().getApplicationContext();
        probeSupportAsync();
    }

    /**
     * 后台线程探测一次设备端侧字幕能力。
     * 7.7.1 的播放失效根因是 ML Kit checkStatus() 在主线程 runBlocking 卡死 UI；
     * 现在 isDeviceSupported() 只做纯本地 ABI/版本判断（零 IPC、零 IO），
     * 仍保留后台探测结构，保证将来换成耗时探测也不会阻塞主线程。
     */
    private void probeSupportAsync() {
        new Thread(new Runnable() {
            @Override public void run() {
                boolean ok = false;
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        SubtitleAsrEngine probe = newEngine(NOOP_LISTENER);
                        try {
                            ok = probe.isDeviceSupported();
                        } finally {
                            probe.release();
                        }
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "probeSupportAsync: " + t.getMessage());
                }
                localSupportedCache = ok;
                Log.d(TAG, "端侧字幕能力探测完成: " + ok);
            }
        }, "br-subtitle-probe").start();
    }

    /** 由 MainActivity 在注入桥后调用，绑定 processor 的 PCM 采集 */
    public void attachProcessor(LocalSubtitleProcessor processor) {
        if (processor != null) processor.setSink(this);
    }

    /**
     * 后台预加载端侧字幕模型（App 启动后由 MainActivity 调用）。
     * 模型已在本地时省掉用户点 CC 后的加载等待；
     * 未下载则不动（不替用户决定下载几十 MB）。
     */
    public void preload() {
        // 探测可能在另一个线程还没跑完（cache 为 null）。这里不依赖它：
        // 放到后台等探测结果出来再决定，避免"探测未完成就放弃预加载"的时序问题。
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    // 最多等探测 3 秒；仍无结果就按"支持"处理（预加载失败也无害）
                    long deadline = System.currentTimeMillis() + 3000;
                    Boolean c = localSupportedCache;
                    while (c == null && System.currentTimeMillis() < deadline) {
                        Thread.sleep(50);
                        c = localSupportedCache;
                    }
                    if (c != null && !c) {
                        Log.i(TAG, "预加载跳过：设备不支持端侧字幕");
                        return;
                    }
                    SubtitleAsrEngine e = getEngine();
                    if (e != null) e.preload();
                } catch (Throwable t) {
                    Log.w(TAG, "preload: " + t.getMessage());
                }
            }
        }, "br-subtitle-preload").start();
    }

    /**
     * 引擎选择（2026-11-27）：Moonshine 流式优先，LiteRT/Whisper 兜底。
     *
     * MoonshineSubtitleEngine.isDeviceSupported() 内置 SME 门控：
     *   · 暴露 SME/SME2 的 CPU（真机复现：OPPO PLP110 / Android 17 天玑）会直接返回
     *     false → 本方法回落 LocalSubtitleEngine（Whisper），避免 ORT KleidiAI SME2 内核
     *     SIGILL 闪退（进程级，Java 拦不住）；
     *   · 其余机型走 Moonshine（首字 ~1.5s、边说边出字）。
     * 待换掉带 KleidiAI SME2 的 ORT 构建后，可去掉该门控让全机型用 Moonshine。
     */
    private SubtitleAsrEngine newEngine(SubtitleAsrEngine.Listener listener) {
        MoonshineSubtitleEngine moonshine = new MoonshineSubtitleEngine(appContext, listener);
        if (moonshine.isDeviceSupported()) {
            Log.i(TAG, "引擎选择: Moonshine 流式");
            return moonshine;
        }
        Log.i(TAG, "引擎选择: 回落 LiteRT/Whisper（本机不满足 Moonshine 条件）");
        return new LocalSubtitleEngine(appContext, listener);
    }

    private synchronized SubtitleAsrEngine getEngine() {
        if (engine == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            engine = newEngine(new SubtitleAsrEngine.Listener() {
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
        SubtitleAsrEngine e = engine;
        if (e == null) return;
        // short[] → float[-1,1]（AudioTranscriber.transcribe 只接受 float[]）
        // 注意：本方法跑在 ExoPlayer 音频渲染线程，只做转换 + 非阻塞入队。
        float[] samples = new float[length];
        for (int i = 0; i < length; i++) {
            samples[i] = pcm[offset + i] / 32768.0f;
        }
        e.onPcm(samples);
    }

    // ==================== @JavascriptInterface ====================
    @JavascriptInterface
    public boolean isSupported() {
        // 只读后台探测结果，绝不在主线程做任何 IPC/IO。
        // 探测未完成时返回 false（走云端字幕），完成后前端下一秒轮询自然拿到 true。
        Boolean c = localSupportedCache;
        return c != null && c;
    }

    @JavascriptInterface
    public void start(String srcLang, String dstLang) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            emit("_onBRLocalSubtitleState", kv("state", "unsupported", "detail", "api<26"));
            return;
        }
        try {
            SubtitleAsrEngine e = getEngine();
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
            SubtitleAsrEngine e = getEngine();
            if (e != null) e.start();
        } catch (Throwable t) {
            Log.e(TAG, "begin: " + t.getMessage());
        }
    }

    @JavascriptInterface
    public void stop() {
        try {
            SubtitleAsrEngine e = engine;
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

    /**
     * 换台：保持采集不断流，只把音频源切到新电台（用户 2026-11-24 指定）。
     * 换台时音频继续播、tap 继续拿新 player 的 PCM，字幕清屏后立即跟新台。
     * 若当前没在采集则什么都不做（用户没开字幕时换台无需处理）。
     */
    public void onStationChanged() {
        try {
            SubtitleAsrEngine e = engine;
            if (e != null) e.onStationChanged();
        } catch (Throwable t) {
            Log.w(TAG, "onStationChanged: " + t.getMessage());
        }
    }

    /** 页面退出彻底释放 */
    public synchronized void release() {
        try {
            SubtitleAsrEngine e = engine;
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
