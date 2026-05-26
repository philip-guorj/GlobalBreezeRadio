package com.globalbreeze.radio;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.k2fsa.sherpa.onnx.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * JsBridge: 将 sherpa-onnx 离线语音识别暴露给 WebView JS
 *
 * JS 调用方式:
 *   window.SubtitleBridge.isReady()                  → boolean
 *   window.SubtitleBridge.transcribeAudio(stationId, base64Float32, sampleRate)  → 异步回调
 *   window.SubtitleBridge.release()
 *
 * 回调: window._onTranscriptionResult(stationId, jsonResult) 被 Java 层自动调用
 */
public class SubtitleBridge {
    private static final String TAG = "SubtitleBridge";
    private static final String MODEL_ASSET_DIR = "moonshine";
    private static final String[] MODEL_FILES = {
        "preprocess.onnx",
        "encode.int8.onnx",
        "cached_decode.int8.onnx",
        "tokens.txt",
        "silero_vad.onnx"
    };

    private final Context context;
    private final WebView webView;
    private final Handler uiHandler;
    private final ExecutorService executor;

    private OfflineRecognizer recognizer;
    private Vad vad;
    private volatile boolean ready = false;

    public SubtitleBridge(Context context, WebView webView) {
        this.context = context;
        this.webView = webView;
        this.uiHandler = new Handler(Looper.getMainLooper());
        this.executor = Executors.newSingleThreadExecutor();
    }

    /**
     * 异步初始化识别器（后台线程），避免阻塞主线程
     */
    private void initRecognizerAsync() {
        executor.execute(() -> {
            try {
                long t0 = System.currentTimeMillis();
                String modelDir = copyAssetsToCache(MODEL_ASSET_DIR);
                String preprocess  = modelDir + "/preprocess.onnx";
                String encode      = modelDir + "/encode.int8.onnx";
                String decode      = modelDir + "/cached_decode.int8.onnx";
                String tokens      = modelDir + "/tokens.txt";

                File fPre = new File(preprocess);
                File fEnc = new File(encode);
                File fDec = new File(decode);
                File fTok = new File(tokens);
                if (!fPre.exists() || !fEnc.exists() || !fDec.exists() || !fTok.exists()) {
                    Log.e(TAG, "❌ 模型文件缺失: pre=" + fPre.exists()
                            + " enc=" + fEnc.exists() + " dec=" + fDec.exists()
                            + " tok=" + fTok.exists());
                    return;
                }
                Log.d(TAG, "模型文件大小: pre=" + fPre.length()/1024/1024 + "MB"
                        + " enc=" + fEnc.length()/1024/1024 + "MB"
                        + " dec=" + fDec.length()/1024/1024 + "MB"
                        + " tok=" + fTok.length()/1024 + "KB");

                // — 构建 sherpa-onnx 配置 (新 API) —
                OfflineMoonshineModelConfig moonshine = new OfflineMoonshineModelConfig();
                moonshine.setPreprocessor(preprocess);
                moonshine.setEncoder(encode);
                moonshine.setCachedDecoder(decode);

                FeatureConfig featConfig = new FeatureConfig();
                featConfig.setSampleRate(16000);

                OfflineModelConfig modelConfig = new OfflineModelConfig();
                modelConfig.setMoonshine(moonshine);
                modelConfig.setTokens(tokens);
                modelConfig.setNumThreads(4);
                modelConfig.setProvider("cpu");

                OfflineRecognizerConfig config = new OfflineRecognizerConfig();
                config.setFeatConfig(featConfig);
                config.setModelConfig(modelConfig);
                config.setDecodingMethod("greedy_search");

                Log.d(TAG, "正在创建 OfflineRecognizer...");
                recognizer = new OfflineRecognizer(context.getAssets(), config);
                Log.d(TAG, "正在初始化 VAD...");
                SileroVadModelConfig sileroVad = new SileroVadModelConfig();
                sileroVad.setModel(modelDir + "/silero_vad.onnx");
                sileroVad.setThreshold(0.5f);
                sileroVad.setMinSilenceDuration(0.3f);
                sileroVad.setMinSpeechDuration(0.25f);
                sileroVad.setWindowSize(512);

                VadModelConfig vadConfig = new VadModelConfig();
                vadConfig.setSileroVadModelConfig(sileroVad);
                vadConfig.setSampleRate(16000);
                vadConfig.setNumThreads(1);
                vadConfig.setProvider("cpu");

                vad = new Vad(context.getAssets(), vadConfig);
                Log.d(TAG, "✅ VAD 初始化完成");
                ready = true;
                long elapsed = System.currentTimeMillis() - t0;
                Log.d(TAG, "✅ Moonshine 识别器初始化完成，耗时 " + elapsed + "ms");

                // 通知 JS 侧
                uiHandler.post(() -> {
                    try {
                        webView.evaluateJavascript(
                            "javascript:(function(){ if(window._onSubtitleReady) window._onSubtitleReady(true); })();",
                            null
                        );
                    } catch (Exception e) {
                        Log.w(TAG, "通知 JS 就绪失败: " + e.getMessage());
                    }
                });
            } catch (Exception e) {
                Log.e(TAG, "❌ 初始化识别器失败: " + e.getMessage());
                e.printStackTrace();
            }
        });
    }

    /**
     * 将 assets 中的模型文件复制到内部缓存目录
     */
    private String copyAssetsToCache(String dirName) throws Exception {
        File cacheDir = new File(context.getCacheDir(), dirName);
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }

        AssetManager am = context.getAssets();
        for (String fileName : MODEL_FILES) {
            File outFile = new File(cacheDir, fileName);
            if (outFile.exists() && outFile.length() > 0) {
                // 已存在则不重复复制
                continue;
            }
            try (InputStream in = am.open(dirName + "/" + fileName);
                 OutputStream out = new FileOutputStream(outFile)) {
                byte[] buf = new byte[8192];
                int len;
                while ((len = in.read(buf)) > 0) {
                    out.write(buf, 0, len);
                }
            }
            Log.d(TAG, "已复制模型文件: " + fileName + " (" + outFile.length()/1024 + "KB)");
        }
        return cacheDir.getAbsolutePath();
    }

    // ==================== @JavascriptInterface 方法 ====================

    /**
     * 检查识别器是否就绪
     */
    @JavascriptInterface
    public boolean isReady() {
        return ready && recognizer != null;
    }

    /**
     * 开始转录音频（VAD 切分 → 逐段识别 → 返回带时间戳的 JSON 数组）
     * @param stationId  电台标识（用于回调匹配）
     * @param base64Pcm  base64 编码的 float32 PCM 数据（小端序，16kHz mono）
     * @param sampleRate 采样率（建议 16000）
     */
    @JavascriptInterface
    public void transcribeAudio(final String stationId, final String base64Pcm, final int sampleRate) {
        if (!ready || recognizer == null) {
            Log.w(TAG, "识别器未就绪，推迟初始化...");
            initRecognizerAsync();
            postResult(stationId, false, "识别器正在初始化");
            return;
        }

        executor.execute(() -> {
            try {
                long t0 = System.currentTimeMillis();

                // 1. Base64 → float[]
                byte[] rawBytes = Base64.decode(base64Pcm, Base64.DEFAULT);
                ByteBuffer bb = ByteBuffer.wrap(rawBytes).order(ByteOrder.LITTLE_ENDIAN);
                float[] samples = new float[rawBytes.length / 4];
                bb.asFloatBuffer().get(samples);

                long t1 = System.currentTimeMillis();
                Log.d(TAG, "Base64 解码完成: " + samples.length + " samples, "
                        + "耗时 " + (t1 - t0) + "ms");

                // 2. VAD 切分语音段（新 API acceptWaveform 不带 sampleRate）
                vad.acceptWaveform(samples);
                vad.flush();

                long t2 = System.currentTimeMillis();
                Log.d(TAG, "VAD 处理完成, 耗时 " + (t2 - t1) + "ms");

                // 3. 逐段识别并构建 JSON
                StringBuilder sb = new StringBuilder("[");
                boolean first = true;
                int segIndex = 0;
                while (!vad.empty()) {
                    SpeechSegment seg = vad.front();
                    float segmentSamples = seg.getSamples().length;
                    float startSec = seg.getStart() / (float) sampleRate;
                    float endSec = (seg.getStart() + segmentSamples) / (float) sampleRate;

                    OfflineStream stream = recognizer.createStream();
                    stream.acceptWaveform(seg.getSamples(), sampleRate);
                    recognizer.decode(stream);
                    OfflineRecognizerResult result = recognizer.getResult(stream);
                    String text = (result != null && result.getText() != null)
                            ? result.getText().trim() : "";
                    stream.release();

                    if (!text.isEmpty()) {
                        if (!first) sb.append(",");
                        first = false;
                        sb.append("{\"s\":").append(startSec)
                          .append(",\"e\":").append(endSec)
                          .append(",\"t\":\"").append(escapeJsonString(text)).append("\"}");
                        segIndex++;
                    }
                    vad.pop();
                }
                sb.append("]");

                long t3 = System.currentTimeMillis();
                Log.d(TAG, "逐段识别完成: " + segIndex + " 段, "
                        + "VAD=" + (t2 - t1) + "ms, "
                        + "ASR=" + (t3 - t2) + "ms, "
                        + "总耗时=" + (t3 - t0) + "ms");

                // 4. 回调 JS（作为 JS 数组值，而非字符串）
                postJsonResult(stationId, sb.toString());

            } catch (Exception e) {
                Log.e(TAG, "转录失败: " + e.getMessage());
                e.printStackTrace();
                postResult(stationId, false, e.getMessage());
            }
        });
    }

    /**
     * 将 JSON 数组嵌入 JS 回调（作为 JS 值，非字符串字面量）
     */
    private void postJsonResult(final String stationId, final String jsonArray) {
        final String escapedSid = stationId.replace("'", "\\'");
        final String js = "javascript:window._onTranscriptionResult('" + escapedSid + "', true, " + jsonArray + ")";
        uiHandler.post(() -> {
            try {
                webView.evaluateJavascript(js, null);
            } catch (Exception e) {
                Log.e(TAG, "JS 回调失败: " + e.getMessage());
            }
        });
    }

    /**
     * 转义 JSON 字符串值中的特殊字符
     */
    private static String escapeJsonString(String s) {
        return s.replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");
    }

    /**
     * 释放原生资源
     */
    @JavascriptInterface
    public void release() {
        executor.execute(() -> {
            try {
                if (vad != null) {
                    vad.release();
                    vad = null;
                }
                if (recognizer != null) {
                    recognizer.release();
                    recognizer = null;
                }
                ready = false;
                Log.d(TAG, "识别器已释放");
            } catch (Exception e) {
                Log.e(TAG, "释放识别器失败: " + e.getMessage());
            }
        });
    }

    // ==================== 回调 JS ====================

    private void postResult(final String stationId, final boolean success, final String message) {
        // 对 message 做 JS 转义
        String escaped = message
                .replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");

        final String js = String.format(
            "javascript:window._onTranscriptionResult('%s', %s, '%s')",
            stationId.replace("'", "\\'"),
            success ? "true" : "false",
            escaped
        );

        uiHandler.post(() -> {
            try {
                webView.evaluateJavascript(js, null);
            } catch (Exception e) {
                Log.e(TAG, "JS 回调失败: " + e.getMessage());
            }
        });
    }

    /**
     * 主动调用以启动初始化（JS 侧首次调用 isReady() 返回 false 时触发）
     */
    @JavascriptInterface
    public void ensureReady() {
        if (!ready) {
            initRecognizerAsync();
        }
    }
}
