package com.globalbreeze.radio;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import com.google.mediapipe.tasks.audio.audiotranscriber.AudioTranscriber;
import com.google.mediapipe.tasks.audio.audiotranscriber.AudioTranscriberResult;
import com.google.mediapipe.tasks.core.BaseOptions;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 端侧字幕引擎 · 第二版（LiteRT / MediaPipe AudioTranscriber，2026-11-24）
 *
 * 与 ML Kit GenAI 版的区别：
 *   · 不依赖 AICore / Google TTS —— 国行机型也能跑（原版 checkStatus 直接 UNAVAILABLE）。
 *   · 模型 whisper_tiny_30s_i8.litertlm（~40MB）**不进 APK**，首次点 CC 时从
 *     BuildConfig.UPDATE_HOST/models/ 按需下载到 filesDir，之后离线可用。
 *   · 翻译走云端 /api/v2/translate（服务端 Agnes→DeepSeek 自动降级）；
 *     云端全挂或超时 → 端侧兜底直接显示原文，字幕链路不中断。
 *
 * 线程约束（7.7.1 血泪教训）：
 *   onPcm() 由 ExoPlayer 音频渲染线程经 LocalSubtitleProcessor 同步调用，
 *   **只允许做一次非阻塞队列 offer**，任何网络/推理/IO 都必须在后台线程。
 *
 * 已知限制（MVP）：Whisper-Tiny 为固定 30 秒窗口 + 默认英语，中文台与首字延迟
 * 待后续换 Qwen3-ASR-0.6B 解决；本版目标是验证「无 AICore 机型能出字幕」。
 */
public class LocalSubtitleEngine {

    private static final String TAG = "LocalSubtitleEngine";

    public static final String MODEL_FILE = "whisper_tiny_30s_i8.litertlm";
    private static final String MODEL_URL_PATH = "/models/" + MODEL_FILE;
    /** 官方模型 41,804,416 B；低于 40MB 视为下载不完整 */
    private static final long MODEL_MIN_SIZE = 40_000_000L;
    private static final int SAMPLE_RATE = 16000;
    /**
     * 当前 ASR 模型的输出语言。Whisper-Tiny 的解码器固定 `<|en|>` 前缀，
     * 无论输入什么语言都输出英文（真机实测：中文台会输出
     * "(speaking in foreign language)" 或英文串）。
     * 换多语言模型（如 Qwen3-ASR，自动识别语言）时把这里改成 null，
     * 表示"输出语言未知，一律按界面语言翻译"。
     */
    private static final String ASR_OUTPUT_LANG = "en";
    /**
     * 当前模型是否只能识别英语。Whisper-Tiny 只有英语词表/解码器，
     * 非英语语音会被强行转成英文乱码（真机实测中文台输出
     * "(speaking in foreign language)"）。为 true 时拒绝非英语源，
     * 避免产出毫无意义的字幕。换 Qwen3-ASR（自动识别 30 语言）时置 false。
     */
    private static final boolean MODEL_ENGLISH_ONLY = true;
    /**
     * 每段音频长度：**3 秒**（16k × 3）。
     *
     * 【为什么从 1.5 秒改回 3 秒】翻译是按段请求云端的，段越短请求越密、
     * 成本越高：1.5 秒 → 2400 次/小时（¥0.40/时），3 秒 → 1200 次/小时（¥0.20/时），
     * **成本直接减半**。代价是滞后从 1.6 秒涨到约 4 秒，仍在用户要求的 6 秒以内，
     * 而且 3 秒片段句子更完整、不会把短语切碎。
     */
    private static final int SEGMENT_SAMPLES = SAMPLE_RATE * 3;   // 3 秒
    /** 队列积压上限（块数，每块 200ms）：超过就丢最旧的，避免字幕延迟累积。 */
    /**
     * 队列积压上限（块数，每块 200ms）：超过就丢最旧的。
     * 取 4 块 = 0.8 秒，比一段(2s)还短 —— 一旦推理慢于实时就立刻弃旧追新，
     * 保证字幕滞后稳定在"一段 + 推理"≈2.5 秒，不会累积。
     */
    private static final int BACKLOG_LIMIT = 4;
    /**
     * 字幕长度安全上限（不是显示行数限制）。
     * 正常一条 = 一个自然停顿处的完整句子；此上限只用于拦截 Whisper 偶发的
     * 病态长输出（整段抄本），避免一次性刷满屏幕。
     */
    private static final int MAX_ORIG_CHARS = 400;
    private static final int PCM_QUEUE_CAPACITY = 128;   // 每块 200ms → 约 25s 缓冲
    private static final int TRANSLATE_CONNECT_TIMEOUT_MS = 6000;
    private static final int TRANSLATE_READ_TIMEOUT_MS = 12000;
    private static final String TRANSLATE_API = "/api/v2/translate";

    public interface Callback {
        void onState(String state, String detail);
        void onOriginal(String text, boolean isFinal);
        void onTranslated(String text);
        void onError(String message);
    }

    private final Context appContext;
    private final Callback callback;
    private final ExecutorService initExecutor = singleThread("br-lite-init");
    private final ExecutorService asrExecutor = singleThread("br-lite-asr");
    private final ExecutorService translateExecutor = singleThread("br-lite-trans");
    /** 按「音频出声时刻」定时投递字幕（与 DELAY_MS 音频延时对齐） */
    private final ScheduledExecutorService emitExecutor =
            Executors.newSingleThreadScheduledExecutor(new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "br-lite-emit");
                    t.setDaemon(true);
                    return t;
                }
            });
    private final ArrayBlockingQueue<float[]> pcmQueue = new ArrayBlockingQueue<>(PCM_QUEUE_CAPACITY);

    private volatile AudioTranscriber transcriber;
    private volatile boolean ready = false;
    private final AtomicBoolean active = new AtomicBoolean(false);
    private volatile String srcLang = "en";
    /**
     * 目标语言（= 界面语言，由前端传入）：中文界面 → "zh"，英文界面 → "en"。
     * 之前 translate() 把 target 写死 "zh"，导致英文界面下依然英译中，
     * 且英语电台 + 英文界面时会做一次毫无意义的"英译英"。
     */
    private volatile String dstLang = "zh";

    // ===== 方案 A（2026-11-24）：翻译按"整句"而非"3 秒窗口" =====
    /**
     * 翻译累积缓冲。ASR 仍每 3 秒跑一次（原文刷新快），但送去翻译的文本要
     * **攒到句末标点**才发——这样一句话不会被 3 秒窗口从中间切断，
     * 译文语义完整；请求数也更少（成本更低）。
     */
    private final StringBuilder pendingTranslate = new StringBuilder();
    /** 缓冲里已累积的段数（安全阀：连续无标点最多攒这么多段就强制翻译） */
    private int pendingSegments = 0;
    /**
     * 安全阀：连续 MAX_PENDING_SEGMENTS 段都没有句末标点（说话人一直不停、
     * 或 ASR 没打标点）→ 强制翻译一次，避免译文长时间不更新。
     * 3 段 = 9 秒音频，是"最长等待"与"断句质量"的折中。
     */
    private static final int MAX_PENDING_SEGMENTS = 3;
    private volatile String lastTranslatedSource = "";
    private volatile long lastFinalFromMs = -1;
    private volatile long droppedPcmChunks = 0;
    /**
     * 会话代际（换台/停字幕时 +1）。
     * 旧台识别出的句子可能已在 emit 队列里排队等 2 秒才显示，
     * 换台后必须整批作废，否则会串到新台上（用户要求"旧字幕清除并停止显示"）。
     */
    private final java.util.concurrent.atomic.AtomicInteger sessionGen =
            new java.util.concurrent.atomic.AtomicInteger(0);
    /** 换台标记：让 asrLoop 丢弃手上半段旧音频，从新台第一帧重新累积 */
    private volatile boolean resetSegment = false;
    /** 连续无识别结果的段数（用于检测流式会话失效并重建） */
    private volatile int emptyStreak = 0;
    /** 翻译降级只提示一次，避免每段刷屏 */
    private volatile boolean fallbackNotified = false;

    public LocalSubtitleEngine(Context context, Callback callback) {
        this.appContext = context.getApplicationContext();
        this.callback = callback;
    }

    private static ExecutorService singleThread(final String name) {
        return Executors.newSingleThreadExecutor(new ThreadFactory() {
            @Override public Thread newThread(Runnable r) {
                Thread t = new Thread(r, name);
                t.setDaemon(true);
                return t;
            }
        });
    }

    /**
     * 设备是否具备 LiteRT 端侧字幕能力。
     * 只做本地判断（不触碰 MediaPipe 类、不 IPC、不阻塞）：
     *   · API >= 26
     *   · 64 位（本 APK 的 abiFilters 只打 arm64-v8a，32 位设备加载 .so 会失败）
     * 模型是否下载不在此判断——模型按需下载，未下载时 CC 按钮仍应可见并触发下载。
     */
    public boolean isDeviceSupported() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        String[] abis = Build.SUPPORTED_ABIS;
        if (abis != null) {
            for (String abi : abis) {
                if ("arm64-v8a".equals(abi)) return true;
            }
        }
        return false;
    }

    // ==================== 初始化 / 模型按需下载 ====================

    /** 前端 start(src, dst) → 检查/下载模型 → 建 AudioTranscriber → onState("ready") */
    public void ensureReady(String srcLang, String dstLang) {
        this.srcLang = normalizeLang(srcLang);
        this.dstLang = normalizeLang(dstLang);
        // 最后一道闸：英语专用模型不接受非英语源（前端已拦，这里防绕过/防旧缓存）。
        if (MODEL_ENGLISH_ONLY && !"en".equals(this.srcLang)) {
            Log.w(TAG, "拒绝启动：当前模型仅支持英语，源语言=" + this.srcLang);
            callback.onState("unsupported-lang", this.srcLang);
            return;
        }
        // 模型已加载（预加载过 / 上次会话保留）→ 直接 ready，省掉重新建实例的几秒
        if (ready && transcriber != null) {
            Log.i(TAG, "ensureReady: 模型已就绪，直接 ready");
            callback.onState("ready", "");
            return;
        }
        initExecutor.execute(new Runnable() {
            @Override public void run() {
                try {
                    callback.onState("initializing", "");
                    File model = modelFile();
                    if (!isValidModel(model)) {
                        Log.i(TAG, "模型不存在或不完整，开始按需下载: " + MODEL_URL_PATH);
                        if (!downloadModel(model)) {
                            callback.onError("端侧模型下载失败，请检查网络后重试");
                            callback.onState("error", "model-download-failed");
                            return;
                        }
                    }
                    Log.i(TAG, "模型就绪: " + model.getAbsolutePath() + " (" + model.length() + " B)");

                    long t0 = System.currentTimeMillis();
                    AudioTranscriber t = buildTranscriber(model);
                    transcriber = t;
                    ready = true;
                    Log.i(TAG, "AudioTranscriber 创建成功（Whisper-Tiny / 16kHz / interim on），耗时 "
                            + (System.currentTimeMillis() - t0) + " ms");
                    callback.onState("ready", "");
                } catch (Throwable t) {
                    Log.e(TAG, "ensureReady 失败", t);
                    String msg = String.valueOf(t.getMessage());
                    callback.onError(msg);
                    callback.onState("error", msg);
                }
            }
        });
    }

    private File modelFile() {
        return new File(new File(appContext.getFilesDir(), "models"), MODEL_FILE);
    }

    private boolean isValidModel(File f) {
        return f != null && f.exists() && f.length() >= MODEL_MIN_SIZE;
    }

    /** 从当前通道的 UPDATE_HOST 下载模型，带进度回调，落盘前校验大小，原子改名。 */
    private boolean downloadModel(final File dest) {
        File dir = dest.getParentFile();
        if (dir != null && !dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "无法创建模型目录 " + dir);
        }
        final File tmp = new File(dir, MODEL_FILE + ".tmp");
        HttpURLConnection conn = null;
        try {
            URL url = new URL(BuildConfig.UPDATE_HOST + MODEL_URL_PATH);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(90000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept-Encoding", "identity");
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.e(TAG, "模型下载失败 HTTP " + code + " url=" + url);
                callback.onError("模型下载 HTTP " + code);
                return false;
            }
            long total = conn.getContentLengthLong();
            Log.i(TAG, "模型下载开始, total=" + total);
            InputStream in = conn.getInputStream();
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                byte[] buf = new byte[64 * 1024];
                long done = 0;
                int lastPct = -1;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    done += n;
                    if (total > 0) {
                        int pct = (int) (done * 100 / total);
                        if (pct != lastPct && pct % 2 == 0) {
                            lastPct = pct;
                            callback.onState("downloading", String.valueOf(pct));
                        }
                    }
                }
                out.flush();
            } finally {
                try { in.close(); } catch (Exception ignored) { }
                try { out.close(); } catch (Exception ignored) { }
            }
            if (!isValidModel(tmp)) {
                Log.e(TAG, "模型文件不完整: " + tmp.length() + " B");
                // 保留 .tmp 便于下次排查，下次会覆盖重试
                callback.onError("模型文件不完整");
                return false;
            }
            if (dest.exists() && !dest.delete()) {
                Log.w(TAG, "旧模型删除失败，尝试覆盖");
            }
            if (!tmp.renameTo(dest)) {
                callback.onError("模型保存失败");
                return false;
            }
            callback.onState("downloading", "100");
            Log.i(TAG, "模型下载完成: " + dest.length() + " B");
            return true;
        } catch (Exception e) {
            Log.e(TAG, "模型下载异常: " + e.getMessage(), e);
            callback.onError("模型下载失败: " + e.getMessage());
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // ==================== 采集会话 ====================

    /** 前端收到 ready 后调 begin() → 打开 PCM tap + 启动后台 ASR 循环 */
    public void start() {
        if (!ready || !active.compareAndSet(false, true)) return;
        pcmQueue.clear();
        droppedPcmChunks = 0;
        resetPendingTranslation();   // 新会话不带上一轮的半句话
        lastFinalFromMs = -1;
        fallbackNotified = false;
        // 新会话代际：让上一次会话残留的待显示字幕全部作废（换台防串台）
        sessionGen.incrementAndGet();
        // 【顺序关键】先开音频延时（攒 DELAY_MS 缓冲），再开 tap。
        // tap 在延时之前 → 拿到的音频比耳朵听到的早 DELAY_MS，字幕才能与声音同步出现。
        // 只有需要"真同步"（DELAY_MS>0）才压后音频；=0 时完全不碰音频，立刻出声
        DelayAudioProcessor.getInstance().setEnabled(DelayAudioProcessor.DELAY_MS > 0);
        // 打开音频渲染链上的 PCM 旁路（7.7.x 旧版从未调用，tap 一直是关的）
        LocalSubtitleProcessor.getInstance().setEnabled(true);
        callback.onState("active", "");
        asrExecutor.execute(new Runnable() {
            @Override public void run() { asrLoop(); }
        });
        Log.i(TAG, "端侧字幕采集已启动");
    }

    /**
     * ExoPlayer 渲染线程回调：16kHz mono 16bit PCM 已由 Bridge 归一化成 float[-1,1]。
     * 只做一次非阻塞 offer，满则丢帧（绝不阻塞音频线程）。
     */
    public void onPcm(float[] samples) {
        if (!active.get() || samples == null || samples.length == 0) return;
        if (!pcmQueue.offer(samples)) {
            droppedPcmChunks++;
            if (droppedPcmChunks % 25 == 1) {
                Log.w(TAG, "ASR 跟不上，PCM 丢帧累计 " + droppedPcmChunks);
            }
        }
    }

    /**
     * ASR 主循环：按 4 秒切成独立小段，每段 endOfStream=true 强制结算。
     *
     * 【为什么必须这样】Whisper-Tiny 是固定 30 秒编码窗口：用 transcribe(chunk, false)
     * 一直累积，必须攒满 30 秒才吐第一句，之后更是越跑越滞后（用户实测滞后 30s+）。
     * 改成每 4 秒一段 + endOfStream=true，模型立刻解码这一小段，首字延迟降到约 4~6 秒。
     *
     * 【防积压】推理慢于实时时队列会滚雪球，导致字幕越来越旧。队列长度超过
     * BACKLOG_LIMIT 就丢弃最旧的块、直接追到最新音频，宁可丢内容也不让延迟累积。
     */
    private void asrLoop() {
        AudioTranscriber t = transcriber;
        if (t == null) return;
        float[] seg = new float[SEGMENT_SAMPLES];
        int segLen = 0;
        // 本段第一帧进入 tap 的墙钟时刻；该段音频在 tapStart + DELAY_MS 后才真正出声，
        // 字幕按这个时刻显示即可与声音同步。
        long segTapStart = 0;
        try {
            while (active.get()) {
                // 换台：丢掉手上半段旧台的音频，从新台重新开始累积
                if (resetSegment) {
                    resetSegment = false;
                    segLen = 0;
                    Log.i(TAG, "ASR 已切源，从新电台第一帧重新累积");
                }
                // 积压过多 → 丢最旧的，追到实时
                int backlog = pcmQueue.size();
                if (backlog > BACKLOG_LIMIT) {
                    int drop = backlog - BACKLOG_LIMIT;
                    for (int i = 0; i < drop; i++) pcmQueue.poll();
                    droppedPcmChunks += drop;
                    Log.w(TAG, "ASR 积压 " + backlog + " 块，丢弃最旧 " + drop + " 块追实时");
                }
                float[] chunk = pcmQueue.poll(300, TimeUnit.MILLISECONDS);
                if (chunk == null) {
                    // 静音超过 1.5 秒且已有半段音频：先结算这半段，避免停顿时字幕卡住
                    if (segLen > SEGMENT_SAMPLES / 4) {
                        t = flushSegment(t, seg, segLen, segTapStart);
                        segLen = 0;
                    }
                    continue;
                }
                if (segLen == 0) segTapStart = System.currentTimeMillis();
                int copy = Math.min(chunk.length, seg.length - segLen);
                System.arraycopy(chunk, 0, seg, segLen, copy);
                segLen += copy;
                if (segLen >= SEGMENT_SAMPLES) {
                    t = flushSegment(t, seg, segLen, segTapStart);
                    segLen = 0;
                }
            }
            if (segLen > SEGMENT_SAMPLES / 4) {
                flushSegment(t, seg, segLen, segTapStart);
            }
            // 不需要 finishStream：每段都是独立的 transcribe(seg, true) 会话，
            // 没有待 flush 的缓冲；调用它反而会干扰被复用的实例（踩过坑）。
        } catch (Throwable e) {
            Log.e(TAG, "ASR 循环异常", e);
            callback.onError("ASR: " + e.getMessage());
        }
    }

    /**
     * 结算一个音频段（endOfStream=true 强制解码），返回可能已重建的 transcriber。
     * 若连续两段都识别不出任何文字，说明流式会话在 endOfStream 后已失效，
     * 重建 AudioTranscriber 自愈（模型已在本地，重建开销很小）。
     */
    private AudioTranscriber flushSegment(AudioTranscriber t, float[] buf, int len, long segTapStart) {
        float[] seg = new float[len];
        System.arraycopy(buf, 0, seg, 0, len);
        try {
            long t0 = System.currentTimeMillis();
            AudioTranscriberResult r = t.transcribe(seg, true);
            long cost = System.currentTimeMillis() - t0;
            // 耗时是判断"推理是否跟得上实时"的唯一依据（4 秒音频须 <4 秒算完）
            Log.i(TAG, "transcribe " + len + " 样本(" + (len * 1000 / SAMPLE_RATE)
                    + "ms) 耗时 " + cost + " ms");
            boolean got = handleResult(r, segTapStart);
            if (got) {
                emptyStreak = 0;
            } else if (++emptyStreak >= 2) {
                Log.w(TAG, "连续 " + emptyStreak + " 段无结果，重建 AudioTranscriber");
                emptyStreak = 0;
                return rebuild(t);
            }
            return t;
        } catch (Throwable e) {
            Log.w(TAG, "transcribe 失败，重建 transcriber: " + e.getMessage());
            return rebuild(t);
        }
    }

    /** 创建 AudioTranscriber（模型加载 + prewarm）。注意不要再喂 endOfStream 静音，
     *  那会结束流式会话导致后续 transcribe 空转（真机踩过：一条字幕都不出）。 */
    private AudioTranscriber buildTranscriber(File model) {
        BaseOptions baseOptions = BaseOptions.builder()
                .setModelAssetPath(model.getAbsolutePath())
                .build();
        AudioTranscriber.AudioTranscriberOptions options =
                AudioTranscriber.AudioTranscriberOptions.builder()
                        .setBaseOptions(baseOptions)
                        .setSampleRateHz(SAMPLE_RATE)
                        .setEnableInterimResults(true)
                        .build();
        AudioTranscriber t = AudioTranscriber.createFromOptions(appContext, options);
        try { t.prewarm(); } catch (Throwable ignored) { }
        return t;
    }

    private AudioTranscriber rebuild(AudioTranscriber old) {
        try { if (old != null) old.close(); } catch (Throwable ignored) { }
        try {
            AudioTranscriber t = buildTranscriber(modelFile());
            transcriber = t;
            return t;
        } catch (Throwable e) {
            Log.e(TAG, "重建 transcriber 失败", e);
            return old;
        }
    }

    /**
     * 预加载（App 启动后后台调用）：模型已在本地就直接建好 AudioTranscriber，
     * 用户点 CC 时省掉约 5 秒的模型加载等待。
     * 模型未下载则跳过——不替用户决定下载 40MB，等真正开字幕时再下。
     */
    public void preload() {
        initExecutor.execute(new Runnable() {
            @Override public void run() {
                try {
                    if (transcriber != null || ready) return;
                    File model = modelFile();
                    if (!isValidModel(model)) {
                        Log.i(TAG, "预加载跳过：模型尚未下载");
                        return;
                    }
                    long t0 = System.currentTimeMillis();
                    transcriber = buildTranscriber(model);
                    ready = true;
                    Log.i(TAG, "后台预加载完成，耗时 " + (System.currentTimeMillis() - t0) + " ms");
                } catch (Throwable t) {
                    Log.w(TAG, "预加载失败（不影响后续）: " + t.getMessage());
                }
            }
        });
    }

    /**
     * 解析流式结果并按「音频真正出声的时刻」调度显示。
     *
     * @param segTapStart 本段音频进入 tap 的时刻（音频在 +DELAY_MS 后出声）
     * @return 是否拿到了文字
     */
    private boolean handleResult(AudioTranscriberResult result, long segTapStart) {
        if (result == null) return false;
        List<AudioTranscriberResult.Segment> segments = result.segments();
        StringBuilder finals = new StringBuilder();
        String interim = "";
        if (segments != null) {
            for (AudioTranscriberResult.Segment seg : segments) {
                String txt = seg.transcript();
                if (txt == null || txt.trim().isEmpty()) continue;
                if (seg.isFinal()) {
                    if (finals.length() > 0) finals.append(' ');
                    finals.append(txt.trim());
                } else {
                    interim = txt.trim();
                }
            }
        }
        String text = finals.toString().trim();
        if (text.isEmpty()) {
            // 某些实现只在 getText() 里给全文，segments 为空时兜底
            try {
                String all = result.getText();
                if (all != null) text = all.trim();
            } catch (Throwable ignored) { }
        }
        // rawFinal：本窗口的**完整**识别文本（不截断），用于翻译累积。
        //   绝不能先截断再累积，否则跨窗口的句子仍会丢前半截。
        final String rawFinal = text;
        // 原文行：只显示最后一句，保证刷新快、一屏放得下
        text = lastSentence(text, MAX_ORIG_CHARS);
        interim = lastSentence(interim, MAX_ORIG_CHARS);

        // 显示时刻 = 该段音频"真正出声"的时刻 = 段起点 + 音频延后量(DELAY_MS)。
        //   · 算完时刻已晚于出声时刻（分段 3s + 推理 0.5s > DELAY_MS）→ 算完立刻显示；
        //   · 算完更早 → 等到声音播到那一刻再显示（不提前泄露未播内容）。
        //
        // 日志里的"落后音频" = 字幕相对**当前播放进度**的真实滞后
        //   = now - segTapStart - DELAY_MS
        // 调大 DELAY_MS 会让这个值变小（字幕显得更早），代价是启动静音变长。
        final long now = System.currentTimeMillis();
        final long audioDelay = DelayAudioProcessor.DELAY_MS;
        final long displayAt = segTapStart > 0
                ? Math.max(now, segTapStart + audioDelay)
                : now;
        final long lag = segTapStart > 0 ? Math.max(0, now - segTapStart - audioDelay) : 0;

        if (!interim.isEmpty()) {
            final String it = interim;
            scheduleAt(displayAt, new Runnable() {
                @Override public void run() { callback.onOriginal(it, false); }
            });
        }
        boolean got = false;
        if (!text.isEmpty()) {
            got = true;
            Log.i(TAG, "ASR final: " + text + "（落后音频 " + lag + " ms）");
            final String ft = text;
            if (!text.equals(lastTranslatedSource)) {
                lastTranslatedSource = text;
            }
            // 判断依据必须是 **ASR 的实际输出语言**，不能用电台的标记语言：
            // 中文台的 language=chinese → srcLang=zh，但 Whisper-Tiny 实际吐的是英文，
            // 若按 srcLang 判断会得出 "zh==zh 不用翻译"，导致中文界面下
            // 用户只能看到一句英文原文、译文永远为空（真机复现）。
            final boolean needTranslate = ASR_OUTPUT_LANG == null
                    || !ASR_OUTPUT_LANG.equals(dstLang);

            if (!needTranslate) {
                // 无需翻译（英语台+英文界面）：原文照旧每 3 秒即时刷新
                scheduleAt(displayAt, new Runnable() {
                    @Override public void run() { callback.onOriginal(ft, true); }
                });
            }

            // 需要翻译时：**原文与译文同在整句结算时一起更新**。
            //
            // 为什么不各自刷新：原文每 3 秒推进、译文等整句才更新，
            // 会让两行显示的不是同一句话（真机复现：
            // 原文 "I can talk about that as well." 配 译文 "不，你知道的，我肯定会同意的"），
            // 用户看到的就是"音字不同步"。整句结算时一起切换，两行永远对应。
            if (needTranslate) {
                final String sentence = accumulateForTranslation(rawFinal);
                if (sentence != null) {
                    // 攒够一整句 → 原文补成完整整句（与译文严格对应），再翻译
                    Log.i(TAG, "整句翻译: " + sentence + "（累积 " + pendingSegments + " 段后结算）");
                    scheduleAt(displayAt, new Runnable() {
                        @Override public void run() {
                            callback.onOriginal(sentence, true);
                            translate(sentence);
                        }
                    });
                } else {
                    Log.i(TAG, "译文暂缓（等句末标点）: " + rawFinal);
                }
            }
        }
        return got;
    }

    /**
     * 把本窗口的完整识别文本累积进翻译缓冲，判断是否已攒成"一整句"。
     *
     * 方案 A 的核心：ASR 仍每 3 秒切一次（原文刷新快），但翻译只在
     * **句末标点**出现时才发请求 —— 一句话不会被 3 秒窗口从中间切断。
     *
     * @param rawFinal 本窗口的完整识别文本（未截断）
     * @return 攒够一整句时返回该整句（并清空缓冲）；否则返回 null 表示继续攒
     */
    private String accumulateForTranslation(String rawFinal) {
        String t = rawFinal.trim();
        if (t.isEmpty()) return null;

        if (pendingTranslate.length() > 0) pendingTranslate.append(' ');
        pendingTranslate.append(t);
        pendingSegments++;

        String buf = pendingTranslate.toString();

        // ① 缓冲里只要出现了句末标点，就在**最后一个**标点处切开：
        //    前半部分拿去翻译，后半部分留作新的待续内容。
        //    （只看末尾不够 —— "even a strange way. And this must" 中间已有完整句，
        //     却要等安全阀才发，白白拖了 6 秒）
        int cut = lastSentenceEnd(buf);
        if (cut > 0) {
            String sentence = buf.substring(0, cut).trim();
            String rest = buf.substring(cut).trim();
            pendingTranslate.setLength(0);
            if (!rest.isEmpty()) pendingTranslate.append(rest);
            pendingSegments = rest.isEmpty() ? 0 : 1;
            return sentence.isEmpty() ? null : sentence;
        }

        // ② 安全阀一：攒的段数过多（说话人一直不带停顿）
        if (pendingSegments >= MAX_PENDING_SEGMENTS
                || pendingTranslate.length() >= MAX_ORIG_CHARS) {
            String sentence = buf.trim();
            pendingTranslate.setLength(0);
            pendingSegments = 0;
            return sentence.isEmpty() ? null : sentence;
        }
        return null;   // 还没有句末标点，继续攒
    }

    /**
     * 返回"最后一个句末标点"之后的索引（用于把缓冲切成 [完整句][剩余]）；
     * 没有句末标点返回 -1。
     *
     * 判定：标点后必须是空白或文本结尾，避免把 "U.S." 里的点当成句号
     * （"U.S. officials" 第一个点后面是 'S'，不算边界）。
     * 收尾引号/括号一起划进句子，如 `he said."`、`「好。」`。
     */
    private static int lastSentenceEnd(String t) {
        if (t == null || t.isEmpty()) return -1;
        int last = -1;
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            boolean punct = c == '.' || c == '!' || c == '?' || c == '。'
                    || c == '！' || c == '？' || c == '…' || c == ';' || c == '；';
            if (!punct) continue;
            int j = i + 1;
            while (j < t.length() && "\"'”’）)」』】".indexOf(t.charAt(j)) >= 0) j++;
            // 标点后必须紧跟空白或到结尾，才算真正的句子边界
            if (j >= t.length() || Character.isWhitespace(t.charAt(j))) {
                last = j;
                i = j - 1;
            }
        }
        return last;
    }

    /** 清空翻译累积缓冲（换台/停字幕/切语言时必须调用，避免旧内容串过去） */
    private void resetPendingTranslation() {
        pendingTranslate.setLength(0);
        pendingSegments = 0;
    }

    /** 在指定墙钟时刻执行（已过时立即执行）；用单线程调度器保证顺序。 */
    private void scheduleAt(long atMs, final Runnable task) {
        final int gen = sessionGen.get();
        Runnable guarded = new Runnable() {
            @Override public void run() {
                // 换台/停字幕后代际已变 → 丢弃这条旧台字幕，不再显示
                if (sessionGen.get() != gen) return;
                task.run();
            }
        };
        long wait = atMs - System.currentTimeMillis();
        if (wait <= 0) {
            emitExecutor.execute(guarded);
        } else {
            try {
                emitExecutor.schedule(guarded, wait, TimeUnit.MILLISECONDS);
            } catch (Throwable e) {
                emitExecutor.execute(guarded);
            }
        }
    }

    /**
     * 取"停顿处的完整句子"（用户指定：不按固定行数硬切）。
     *
     * 规则：
     *   1. 文本已以句末标点结尾 → 就是一个完整句子，原样返回；
     *   2. 含多个句子 → 只保留最后一个完整句子（字幕一屏说一句，跟随停顿推进）；
     *   3. 没有句末标点（Whisper 在气口处切出来的片段）→ 原样返回，
     *      它本身就是口语的一个自然停顿单元；
     *   4. 超过 MAX_ORIG_CHARS 的病态长文本才从尾部截断（安全网）。
     */
    private static String lastSentence(String s, int maxChars) {
        if (s == null) return "";
        String t = s.trim().replaceAll("\\s+", " ");
        if (t.isEmpty()) return t;

        // 最后一个句末标点的位置（排除结尾处：结尾标点说明这句本身是完整的）
        int lastEnd = -1;
        for (int i = 0; i < t.length() - 1; i++) {
            char c = t.charAt(i);
            if (c == '.' || c == '!' || c == '?' || c == '。' || c == '！'
                    || c == '？' || c == '…' || c == ';' || c == '；') {
                lastEnd = i;
            }
        }
        if (lastEnd >= 0) {
            String tail = t.substring(lastEnd + 1).trim();
            // 尾段太短（如 "Mr." 之类缩写残留）或为空则忽略这个边界
            if (tail.length() >= 2) t = tail;
        }
        if (t.length() > maxChars) {
            t = t.substring(t.length() - maxChars).trim();
        }
        return t;
    }

    // ==================== 云端翻译 + 端侧降级 ====================

    /**
     * 翻译一句原文。链路：
     *   POST /api/v2/translate（服务端 Agnes 报错/超时 → 自动切 DeepSeek → 其余 Provider）
     *   → 成功：onTranslated(译文)
     *   → HTTP 失败 / 超时 / error / fallback=local：端侧兜底 onTranslated(原文)
     *     并发一次 onState("translate-fallback")，字幕始终有内容，不因翻译挂掉而中断。
     */
    private void translate(final String text) {
        // 捕获当前会话代际：换台后旧台的翻译请求可能才刚好返回，
        // 若不校验会把旧台译文写回新台的字幕行（真机复现过）。
        final int gen = sessionGen.get();
        translateExecutor.execute(new Runnable() {
            @Override public void run() {
                String translated = null;
                String usedProvider = "";
                HttpURLConnection conn = null;
                try {
                    JSONObject body = new JSONObject();
                    body.put("text", text);
                    // 用 ASR 实际输出语言，而不是电台标记语言（见 ASR_OUTPUT_LANG 注释）
                    body.put("source_lang", ASR_OUTPUT_LANG != null ? ASR_OUTPUT_LANG : srcLang);
                    body.put("target_lang", dstLang);
                    body.put("mode", "translate");
                    URL url = new URL(BuildConfig.UPDATE_HOST + TRANSLATE_API);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    conn.setConnectTimeout(TRANSLATE_CONNECT_TIMEOUT_MS);
                    conn.setReadTimeout(TRANSLATE_READ_TIMEOUT_MS);
                    conn.setDoOutput(true);
                    OutputStream os = conn.getOutputStream();
                    try {
                        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                        os.flush();
                    } finally {
                        try { os.close(); } catch (Exception ignored) { }
                    }
                    int code = conn.getResponseCode();
                    if (code == HttpURLConnection.HTTP_OK) {
                        BufferedReader br = new BufferedReader(new InputStreamReader(
                                conn.getInputStream(), StandardCharsets.UTF_8));
                        StringBuilder sb = new StringBuilder();
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                        br.close();
                        JSONObject resp = new JSONObject(sb.toString());
                        translated = resp.optString("translation", "");
                        usedProvider = resp.optString("provider", "");
                        if (translated != null && translated.trim().isEmpty()) translated = null;
                    } else {
                        Log.w(TAG, "翻译 HTTP " + code + " → 端侧降级");
                    }
                } catch (Exception e) {
                    Log.w(TAG, "翻译失败(" + e.getMessage() + ") → 端侧降级");
                } finally {
                    if (conn != null) conn.disconnect();
                }

                if (translated != null && !translated.trim().isEmpty()) {
                    if (sessionGen.get() != gen) {
                        Log.i(TAG, "换台/停播，丢弃旧台译文: " + translated);
                        return;
                    }
                    Log.i(TAG, "翻译成功 provider=" + usedProvider + ": " + translated);
                    callback.onTranslated(translated.trim());
                } else {
                    // 端侧兜底：云端全挂时直接把原文顶到主行，字幕不中断
                    if (sessionGen.get() != gen) return;   // 旧台的降级兜底也不要了
                    Log.w(TAG, "云端翻译不可用 → 端侧显示原文");
                    callback.onTranslated(text);
                    if (!fallbackNotified) {
                        fallbackNotified = true;
                        callback.onState("translate-fallback", "cloud-unavailable");
                    }
                }
            }
        });
    }

    // ==================== 停止 / 释放 ====================

    /**
     * 换台：**不停止采集，直接把音频源切到新电台**（用户 2026-11-24 指定）。
     *
     * 与 stop() 的区别：这里不动 tap、不关 transcriber、不退出 ASR 循环，
     * 只做三件事——
     *   1. 丢弃队列里属于旧台的 PCM（否则新台字幕会先蹦出旧台内容）；
     *   2. 作废已排队待显示的旧台字幕（sessionGen 代际 +1）；
     *   3. 让 asrLoop 丢掉手上那半段旧音频，从新台的第一帧重新累积。
     *
     * 这样换台瞬间 tap 依然挂在新的 ExoPlayer 上（LocalSubtitleProcessor 是单例，
     * 新 player 构建时自动复用），音频源零空档切换；音频播放本身完全不受影响。
     */
    public void onStationChanged() {
        sessionGen.incrementAndGet();   // 作废排队中的旧台字幕
        pcmQueue.clear();               // 丢掉旧台残留 PCM
        resetPendingTranslation();      // 丢掉旧台攒到一半的句子
        resetSegment = true;            // 让 asrLoop 放弃手上半段旧音频
        // 延时缓冲里还是旧台的音频，必须清掉，否则新台开头会先播 DELAY_MS 旧台声音
        DelayAudioProcessor.getInstance().clearBuffer();
        Log.i(TAG, "换台：字幕音频源已切到新电台（采集不断流）");
    }

    /**
     * 停止采集（关字幕）。
     *
     * 重要：**保留 transcriber 与 ready=true**。模型加载是最耗时的一步（约 0.3~5 秒），
     * 换台后自动重启若重新加载会明显卡顿。AudioTranscriber 每段都是独立
     * transcribe(seg, true) 会话，实例可以安全复用（见 flushSegment）。
     * 只有 release() 才真正关闭并释放模型。
     */
    public void stop() {
        // 先作废本代所有待显示字幕（含已在 emit 队列排队的那几秒）
        sessionGen.incrementAndGet();
        if (!active.getAndSet(false)) {
            // 未在采集：只确保 tap/延时关掉（不回调 idle，避免覆盖状态机）
            LocalSubtitleProcessor.getInstance().setEnabled(false);
            DelayAudioProcessor.getInstance().setEnabled(false);
            return;
        }
        LocalSubtitleProcessor.getInstance().setEnabled(false);
        DelayAudioProcessor.getInstance().setEnabled(false);
        pcmQueue.clear();
        resetPendingTranslation();
        // 注意：这里不关 transcriber、不置 ready=false —— 留给下次 begin() 秒开
        callback.onState("idle", "");
        Log.i(TAG, "端侧字幕采集已停止（模型保留，可秒开）");
    }

    /** 页面退出彻底释放；下次 start 会重新走 ensureReady */
    public void release() {
        stop();
        initExecutor.shutdownNow();
        translateExecutor.shutdownNow();
        // asrExecutor 留给上面的 close() 执行完，不在此 shutdownNow
        asrExecutor.shutdown();
    }

    /**
     * 语言标签归一化为"主语言子标签"：zh-CN → zh、it-IT → it、fil-PH → fil。
     *
     * 旧实现只认 zh/ja/ko/fr/de/es 六种，其余一律当英文 —— 于是意大利语、荷兰语、
     * 阿拉伯语等电台会被误判成英文，导致"源语言 == 目标语言"判断错误
     * （例如意大利语台 + 英文界面时不会翻译）。改成通用取子标签后无需穷举。
     */
    private static String normalizeLang(String tag) {
        if (tag == null || tag.isEmpty()) return "en";
        String s = tag.toLowerCase().trim();
        int cut = s.indexOf('-');
        String base = cut > 0 ? s.substring(0, cut) : s;
        if (base.isEmpty()) return "en";
        if (base.equals("cmn") || base.equals("mandarin")) return "zh";
        if (base.equals("chinese")) return "zh";
        if (base.equals("english")) return "en";
        return base;
    }
}
