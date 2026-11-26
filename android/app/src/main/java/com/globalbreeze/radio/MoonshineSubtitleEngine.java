package com.globalbreeze.radio;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import ai.moonshine.voice.JNI;
import ai.moonshine.voice.TranscriptEvent;
import ai.moonshine.voice.TranscriptLine;
import ai.moonshine.voice.Transcriber;

/**
 * 端侧字幕引擎 · 第三版（Moonshine Streaming Tiny + ONNX Runtime，2026-11-27）
 *
 * 与 LiteRT/Whisper 版的区别：
 *   · **真流式**：音频 100ms 一块喂进 native 流，引擎每 0.5s 增量解码，
 *     说话过程中就出 partial 文本；不再"攒 3 秒整段 + 推理"。
 *   · 端到端滞后约 0.5s（Whisper 版约 3s）→ 音频延后补偿从 5000ms 降到 1500ms，
 *     点 CC 后的启动静音从 5s 降到 1.5s。
 *   · 模型 ~51MB（Whisper 40MB，但流式体验完全不同），仍**不进 APK**：首次点 CC 时从
 *     BuildConfig.UPDATE_HOST/models/ 按需下载到 filesDir，之后离线可用。
 *   · 推理引擎是 ONNX Runtime（libonnxruntime.so + libmoonshine.so + libmoonshine-jni.so
 *     随 APK 分发），与 MediaPipe 互不干扰；两者二选一加载。
 *   · 仍只有英语词表（Moonshine Streaming Tiny 的特性），非英语台由前端/本类闸门拒绝。
 *
 * 线程约束（与 LiteRT 版一致）：
 *   onPcm() 由 ExoPlayer 音频渲染线程同步调用，**只允许一次非阻塞 offer**；
 *   inference / 下载 / 翻译全部在后台单线程执行。
 *
 * JNI 的对象生命周期：Transcriber 的 addAudio/stop 必须在同一线程串行调用，
 * 因此整个 ASR 生命周期都放在 asrExecutor 单线程里。
 */
public class MoonshineSubtitleEngine implements SubtitleAsrEngine {

    private static final String TAG = "MoonshineSubtitleEngine";

    private static final int SAMPLE_RATE = 16000;
    /**
     * 音频延后补偿：Moonshine 端到端滞后 ≈ 0.5s（0.5s 更新间隔 + 推理 + 翻译排队），
     * 留 1s 余量取 1500ms。Whisper 版是 5000ms。
     */
    private static final int AUDIO_DELAY_MS = 1500;
    /** 引擎内部增量解码节流间隔（秒），官方默认值，兼顾延迟与 CPU。 */
    private static final double UPDATE_INTERVAL_S = 0.5;
    /** 当前模型只有英语词表；Moonshine 输出什么语言，翻译源语言就填什么。 */
    private static final String ASR_OUTPUT_LANG = "en";
    private static final int MAX_ORIG_CHARS = 400;
    /** 每块 200ms（LocalSubtitleProcessor 的 chunk）→ 64 块约 12.8s 缓冲 */
    private static final int PCM_QUEUE_CAPACITY = 64;
    /** 积压超过 8 块（1.6s）就弃旧追新，避免推理慢时字幕越来越滞后 */
    private static final int BACKLOG_LIMIT = 8;

    // ==================== 模型（随 App 版本钉死，文件名/体积见 MoonshineStreamingModel::load） ====================
    private static final String MODEL_DIR = "moonshine-streaming-tiny";
    private static final String MODEL_BASE_URL = "/models/" + MODEL_DIR + "/";
    private static final String[] MODEL_FILES = {
            "frontend.ort", "encoder.ort", "adapter.ort", "cross_kv.ort",
            "decoder_kv.ort", "streaming_config.json", "tokenizer.bin"
    };
    /**
     * 各文件字节数（2026-11-27 取自 download.moonshine.ai 官方 catalog：
     * /model/tiny-streaming-en/quantized/，与 AAR 0.1.6 的 native 版本配套）。
     * 作用有两个：下载进度汇总 + 识别旧版/半截文件（体积不符即重下）。
     */
    private static final long[] MODEL_SIZES = {
            8_324_600L, 7_569_200L, 1_319_440L, 1_264_384L,
            32_403_688L, 509L, 249_974L
    };

    private final Context appContext;
    private final SubtitleAsrEngine.Listener callback;

    private final ExecutorService initExecutor = singleThread("br-moon-init");
    private final ExecutorService asrExecutor = singleThread("br-moon-asr");
    private final ExecutorService translateExecutor = singleThread("br-moon-trans");
    private final ScheduledExecutorService emitExecutor =
            Executors.newSingleThreadScheduledExecutor(new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "br-moon-emit");
                    t.setDaemon(true);
                    return t;
                }
            });
    private final ArrayBlockingQueue<float[]> pcmQueue = new ArrayBlockingQueue<>(PCM_QUEUE_CAPACITY);

    private volatile Transcriber transcriber;
    private volatile boolean ready = false;
    private final AtomicBoolean active = new AtomicBoolean(false);
    /** ASR 循环代际：stop/start 快速切换时让旧循环立刻退出，避免两个循环抢同一个流 */
    private final AtomicInteger loopGen = new AtomicInteger(0);
    /** 会话代际（换台/停字幕时 +1）：作废已排队待显示的字幕与在途翻译 */
    private final AtomicInteger sessionGen = new AtomicInteger(0);
    /** 换台：让 ASR 循环丢掉旧台的流，重建新流 */
    private volatile boolean resetRequested = false;

    private volatile String srcLang = "en";
    private volatile String dstLang = "zh";
    /** 上一条已显示的部分文本（流式更新去重，避免同一句重复回调） */
    private volatile String lastPartial = "";
    private volatile String lastTranslatedSource = "";
    private volatile boolean fallbackNotified = false;
    private volatile long droppedPcmChunks = 0;

    public MoonshineSubtitleEngine(Context context, SubtitleAsrEngine.Listener callback) {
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
     * 只做本地判断（零 IO / 零 IPC）：API 26+（Moonshine AAR 的 minSdk）且 arm64-v8a
     * （APK 的 abiFilters 只打 64 位）。模型是否下载不在此判断——未下载时仍应
     * 允许点 CC 触发按需下载。
     */
    @Override
    public boolean isDeviceSupported() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        boolean arm64 = false;
        String[] abis = Build.SUPPORTED_ABIS;
        if (abis != null) {
            for (String abi : abis) {
                if ("arm64-v8a".equals(abi)) { arm64 = true; break; }
            }
        }
        if (!arm64) return false;
        if (cpuUsesSme()) {
            // 2026-11-27 真机事故（OPPO PLP110 / Android 17 / 天玑）：CPU 暴露 SME 但
            // 系统未启用 SME 上下文，Moonshine 内置的 ONNX Runtime 会选到 KleidiAI
            // SME2 内核，执行 smstart/SME2 指令直接 SIGILL 闪退（进程级，Java 兜不住）。
            // 这类设备暂时回落 Whisper（MediaPipe，无 ORT），等换掉 ORT 构建再放开。
            Log.i(TAG, "CPU 暴露 SME（SME2 指令会 SIGILL），本机回落 Whisper 端侧字幕");
            return false;
        }
        return true;
    }

    /** 读 /proc/cpuinfo 的 Features 行，判断 CPU 是否暴露 SME（结果缓存）。 */
    private static volatile Boolean sCpuHasSme = null;
    private static boolean cpuUsesSme() {
        Boolean cached = sCpuHasSme;
        if (cached != null) return cached;
        boolean sme = false;
        try {
            java.io.BufferedReader br = new java.io.BufferedReader(
                    new java.io.FileReader("/proc/cpuinfo"));
            try {
                String line;
                while ((line = br.readLine()) != null) {
                    if (!line.startsWith("Features")) continue;
                    String[] parts = line.split(":")[1].trim().split("\\s+");
                    for (String f : parts) {
                        if ("sme".equals(f) || "sme2".equals(f) || "sme2p1".equals(f)) {
                            sme = true;
                            break;
                        }
                    }
                    if (sme) break;
                }
            } finally {
                try { br.close(); } catch (Exception ignored) { }
            }
        } catch (Throwable t) {
            Log.w(TAG, "读取 cpuinfo 失败，按无 SME 处理: " + t.getMessage());
        }
        sCpuHasSme = sme;
        return sme;
    }

    // ==================== 初始化 / 模型按需下载 ====================

    @Override
    public void ensureReady(String srcLang, String dstLang) {
        this.srcLang = normalizeLang(srcLang);
        this.dstLang = normalizeLang(dstLang);
        // 最后一道闸：英语专用模型不接受非英语源（前端已拦，这里防绕过/防旧缓存）。
        if (!ASR_OUTPUT_LANG.equals(this.srcLang)) {
            Log.w(TAG, "拒绝启动：Moonshine Streaming Tiny 仅支持英语，源语言=" + this.srcLang);
            callback.onState("unsupported-lang", this.srcLang);
            return;
        }
        if (ready && transcriber != null) {
            Log.i(TAG, "ensureReady: 模型已就绪，直接 ready");
            callback.onState("ready", "");
            return;
        }
        initExecutor.execute(new Runnable() {
            @Override public void run() {
                try {
                    if (ready && transcriber != null) {
                        callback.onState("ready", "");
                        return;
                    }
                    callback.onState("initializing", "");
                    File dir = modelDir();
                    boolean downloaded = false;
                    if (!isModelComplete(dir)) {
                        Log.i(TAG, "模型不存在或不完整，开始按需下载: " + MODEL_BASE_URL);
                        if (!downloadModel(dir)) {
                            callback.onError("端侧模型下载失败，请检查网络后重试");
                            callback.onState("error", "model-download-failed");
                            return;
                        }
                        downloaded = true;
                    }
                    try {
                        buildTranscriber(dir);
                    } catch (Throwable loadError) {
                        // 文件齐全但 native 加载失败（旧版残留/下载被截断/升级换模型）：
                        // 清空重下一次，自愈而不必让用户清 App 数据。
                        if (downloaded) throw loadError;
                        Log.w(TAG, "模型加载失败，疑似本地文件损坏，清空后重下: " + loadError.getMessage());
                        deleteRecursively(dir);
                        if (!downloadModel(dir)) {
                            callback.onError("端侧模型下载失败，请检查网络后重试");
                            callback.onState("error", "model-download-failed");
                            return;
                        }
                        buildTranscriber(dir);
                    }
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

    private static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) deleteRecursively(c);
        }
        if (!f.delete()) Log.w(TAG, "删除失败: " + f.getAbsolutePath());
    }

    private File modelDir() {
        return new File(new File(appContext.getFilesDir(), "models"), MODEL_DIR);
    }

    /** 所有文件都存在且不被截断即视为完整（体积按发布时的实际字节数校验）。 */
    private static boolean isModelComplete(File dir) {
        if (dir == null || !dir.isDirectory()) return false;
        for (int i = 0; i < MODEL_FILES.length; i++) {
            if (!isFileValid(new File(dir, MODEL_FILES[i]), i)) return false;
        }
        return true;
    }

    private static boolean isFileValid(File f, int index) {
        if (f == null || !f.isFile()) return false;
        long len = f.length();
        long expected = MODEL_SIZES[index];
        // 允许极小的版本差异，但拒绝截断（<99%）
        return expected > 0 && len >= (long) (expected * 0.99);
    }

    /** 逐个下载缺失/损坏的模型文件，按总字节数汇报百分比，落盘前校验、原子改名。 */
    private boolean downloadModel(File dir) {
        if (!dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "无法创建模型目录 " + dir);
        }
        long totalBytes = 0;
        for (long s : MODEL_SIZES) totalBytes += s;
        long done = 0;
        for (int i = 0; i < MODEL_FILES.length; i++) {
            File dest = new File(dir, MODEL_FILES[i]);
            if (isFileValid(dest, i)) {
                done += MODEL_SIZES[i];
                continue;
            }
            if (!downloadFile(dest, MODEL_FILES[i], done, totalBytes)) return false;
            done += MODEL_SIZES[i];
            int pct = (int) Math.min(100, done * 100 / totalBytes);
            callback.onState("downloading", String.valueOf(pct));
        }
        return isModelComplete(dir);
    }

    private boolean downloadFile(File dest, String name, long baseDone, long totalBytes) {
        final File tmp = new File(dest.getParentFile(), name + ".tmp");
        HttpURLConnection conn = null;
        try {
            URL url = new URL(BuildConfig.UPDATE_HOST + MODEL_BASE_URL + name);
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
            Log.i(TAG, "模型下载开始 " + name + ", total=" + total);
            InputStream in = conn.getInputStream();
            FileOutputStream out = new FileOutputStream(tmp);
            try {
                byte[] buf = new byte[64 * 1024];
                long written = 0;
                int lastPct = -1;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    written += n;
                    if (totalBytes > 0) {
                        int pct = (int) Math.min(99, (baseDone + written) * 100 / totalBytes);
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
            if (total > 0 && tmp.length() != total) {
                Log.e(TAG, "模型文件不完整 " + name + ": " + tmp.length() + " != " + total);
                callback.onError("模型文件不完整");
                return false;
            }
            if (dest.exists() && !dest.delete()) {
                Log.w(TAG, "旧文件删除失败，尝试覆盖: " + name);
            }
            if (!tmp.renameTo(dest)) {
                callback.onError("模型保存失败");
                return false;
            }
            Log.i(TAG, "模型文件就绪 " + name + " " + dest.length() + " B");
            return true;
        } catch (Exception e) {
            Log.e(TAG, "模型下载异常 " + name + ": " + e.getMessage(), e);
            callback.onError("模型下载失败: " + e.getMessage());
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** 加载 native 模型（ONNX Runtime 会话 + tokenizer）。只在 initExecutor 里调用。 */
    private void buildTranscriber(File dir) {
        long t0 = System.currentTimeMillis();
        Transcriber t = new Transcriber();
        t.setUpdateInterval(UPDATE_INTERVAL_S);
        t.addListener(eventConsumer);
        try {
            t.loadFromFiles(dir.getAbsolutePath(), JNI.MOONSHINE_MODEL_ARCH_TINY_STREAMING);
        } catch (Throwable e) {
            try { t.close(); } catch (Throwable ignored) { }
            throw e;
        }
        transcriber = t;
        ready = true;
        Log.i(TAG, "Moonshine Streaming Tiny 加载成功，耗时 "
                + (System.currentTimeMillis() - t0) + " ms");
    }

    // ==================== 采集会话 ====================

    @Override
    public void start() {
        final Transcriber t = transcriber;
        if (!ready || t == null) {
            Log.w(TAG, "start 被忽略：模型未就绪");
            callback.onState("error", "not-ready");
            return;
        }
        if (!active.compareAndSet(false, true)) return;
        pcmQueue.clear();
        droppedPcmChunks = 0;
        lastPartial = "";
        lastTranslatedSource = "";
        fallbackNotified = false;
        resetRequested = false;
        sessionGen.incrementAndGet();
        // 【顺序关键】先设延后量并打开延时链，再开 tap：tap 拿到的音频比耳朵早 AUDIO_DELAY_MS，
        // 字幕按同一延迟显示才能与声音同步。
        DelayAudioProcessor.getInstance().setDelayMs(AUDIO_DELAY_MS);
        DelayAudioProcessor.getInstance().setEnabled(true);
        LocalSubtitleProcessor.getInstance().setEnabled(true);
        callback.onState("active", "");
        final int gen = loopGen.incrementAndGet();
        asrExecutor.execute(new Runnable() {
            @Override public void run() { asrLoop(gen); }
        });
        Log.i(TAG, "端侧字幕采集已启动（Moonshine / 延时 " + AUDIO_DELAY_MS + "ms）");
    }

    @Override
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
     * ASR 主循环：单线程串行喂音频 —— Transcriber 的 native 流不允许并发调用。
     * addAudio 内部按 UPDATE_INTERVAL_S 节流解码，文本通过 TranscriptEvent 回调
     * （同步发生在本线程），因此这里不做任何耗时操作。
     */
    private void asrLoop(int gen) {
        final Transcriber t = transcriber;
        if (t == null) {
            active.set(false);
            return;
        }
        try {
            t.start();   // startStream：new 一个流并把计数器归零
            while (active.get() && loopGen.get() == gen) {
                if (resetRequested) {
                    resetRequested = false;
                    // 换台：flush 旧台尾音（事件被 sessionGen 丢弃），再重建流，
                    // 避免旧台音频残留在 native 流的缓存里串到新台。
                    try { t.stop(); } catch (Throwable e) { Log.w(TAG, "切台 stop: " + e.getMessage()); }
                    t.start();
                    lastPartial = "";
                    Log.i(TAG, "换台：ASR 流已重置");
                    continue;
                }
                // 积压过多 → 丢最旧的，追到实时（宁可丢内容也不让延迟累积）
                int backlog = pcmQueue.size();
                if (backlog > BACKLOG_LIMIT) {
                    int drop = backlog - BACKLOG_LIMIT;
                    for (int i = 0; i < drop; i++) pcmQueue.poll();
                    droppedPcmChunks += drop;
                    Log.w(TAG, "ASR 积压 " + backlog + " 块，丢弃最旧 " + drop + " 块追实时");
                }
                float[] chunk = pcmQueue.poll(300, TimeUnit.MILLISECONDS);
                if (chunk == null) continue;
                t.addAudio(chunk, SAMPLE_RATE);
            }
        } catch (Throwable e) {
            Log.e(TAG, "ASR 循环异常", e);
            callback.onError("ASR: " + e.getMessage());
        } finally {
            // flush 最后半句（正常 stop 时也走这里，保证尾字不丢）
            try { t.stop(); } catch (Throwable e) { Log.w(TAG, "ASR 收尾: " + e.getMessage()); }
        }
    }

    @Override
    public void preload() {
        initExecutor.execute(new Runnable() {
            @Override public void run() {
                try {
                    if (ready || transcriber != null) return;
                    File dir = modelDir();
                    if (!isModelComplete(dir)) {
                        Log.i(TAG, "预加载跳过：模型尚未下载");
                        return;
                    }
                    buildTranscriber(dir);
                } catch (Throwable t) {
                    Log.w(TAG, "预加载失败（不影响后续）: " + t.getMessage());
                }
            }
        });
    }

    @Override
    public void onStationChanged() {
        sessionGen.incrementAndGet();   // 作废排队中的旧台字幕与在途翻译
        pcmQueue.clear();               // 丢掉旧台残留 PCM
        lastPartial = "";
        lastTranslatedSource = "";
        resetRequested = true;          // 让 ASR 循环重建 native 流
        // 延时缓冲里还是旧台的音频，必须清掉，否则新台开头会先播旧台声音
        DelayAudioProcessor.getInstance().clearBuffer();
        Log.i(TAG, "换台：字幕音频源已切到新电台（采集不断流）");
    }

    @Override
    public void stop() {
        // 先作废本代所有待显示字幕（含已排队的那 1.5s）
        sessionGen.incrementAndGet();
        loopGen.incrementAndGet();
        if (!active.getAndSet(false)) {
            LocalSubtitleProcessor.getInstance().setEnabled(false);
            DelayAudioProcessor.getInstance().setEnabled(false);
            return;
        }
        LocalSubtitleProcessor.getInstance().setEnabled(false);
        DelayAudioProcessor.getInstance().setEnabled(false);
        pcmQueue.clear();
        lastPartial = "";
        // 注意：不关 transcriber、不置 ready=false —— 留给下次 begin() 秒开
        callback.onState("idle", "");
        Log.i(TAG, "端侧字幕采集已停止（模型保留，可秒开）");
    }

    @Override
    public void release() {
        stop();
        initExecutor.shutdownNow();
        translateExecutor.shutdownNow();
        emitExecutor.shutdownNow();
        // native 资源只能由 ASR 线程释放：把 close 任务排在循环退出之后执行。
        final Transcriber t = transcriber;
        if (t != null) {
            try {
                asrExecutor.execute(new Runnable() {
                    @Override public void run() {
                        if (transcriber == t) {
                            try { t.close(); } catch (Throwable ignored) { }
                            transcriber = null;
                            ready = false;
                        }
                    }
                });
            } catch (RejectedExecutionException ignored) {
                try { t.close(); } catch (Throwable ignoredInner) { }
                transcriber = null;
                ready = false;
            }
        }
        asrExecutor.shutdown();
    }

    // ==================== 流式结果 → 字幕回调 ====================

    private final TranscriptEvent.Visitor visitor = new TranscriptEvent.Visitor() {
        @Override public void onLineStarted(TranscriptEvent.LineStarted event) {
            onPartial(event.line);
        }
        @Override public void onLineUpdated(TranscriptEvent.LineUpdated event) {
            // 只是重排/时间戳变化，文本没变时 LineTextChanged 会单独触发
        }
        @Override public void onLineTextChanged(TranscriptEvent.LineTextChanged event) {
            onPartial(event.line);
        }
        @Override public void onLineSpeakersChanged(TranscriptEvent.LineSpeakersChanged event) {
            // 未启用说话人分离
        }
        @Override public void onLineCompleted(TranscriptEvent.LineCompleted event) {
            onFinal(event.line);
        }
        @Override public void onError(TranscriptEvent.Error event) {
            String msg = event.cause != null ? String.valueOf(event.cause.getMessage()) : "unknown";
            Log.w(TAG, "native 流错误: " + msg);
            callback.onError("ASR: " + msg);
        }
    };

    private final Consumer<TranscriptEvent> eventConsumer = new Consumer<TranscriptEvent>() {
        @Override public void accept(TranscriptEvent event) {
            event.accept(visitor);
        }
    };

    /** 流式部分结果：原文每 0.5s 刷新一次（final=false），让字幕"边说边出"。 */
    private void onPartial(TranscriptLine line) {
        if (line == null) return;
        String text = line.text == null ? "" : line.text.trim();
        if (text.isEmpty() || text.equals(lastPartial)) return;
        lastPartial = text;
        final String shown = lastSentence(text, MAX_ORIG_CHARS);
        if (shown.isEmpty()) return;
        // 与音频延迟对齐：本段音频在 AUDIO_DELAY_MS 后才真正出声
        scheduleAt(System.currentTimeMillis() + AUDIO_DELAY_MS, new Runnable() {
            @Override public void run() { callback.onOriginal(shown, false); }
        });
    }

    /** 整句完成：原文定稿 + 触发翻译，两行一起切换（与 Whisper 版行为一致）。 */
    private void onFinal(TranscriptLine line) {
        if (line == null) return;
        String full = line.text == null ? "" : line.text.trim();
        lastPartial = "";
        if (full.isEmpty()) return;
        final String shown = lastSentence(full, MAX_ORIG_CHARS);
        // 换台/尾音 flush 可能重复给出同一句，去重避免刷屏
        if (shown.length() < 2 || shown.equals(lastTranslatedSource)) return;
        lastTranslatedSource = shown;
        // 英语台 + 英文界面：不做无意义的英译英，原文即时定稿即可
        final boolean needTranslate = !ASR_OUTPUT_LANG.equals(dstLang);
        Log.i(TAG, "ASR final: " + shown + (needTranslate ? "" : "（目标语言即英语，跳过翻译）"));
        scheduleAt(System.currentTimeMillis() + AUDIO_DELAY_MS, new Runnable() {
            @Override public void run() {
                callback.onOriginal(shown, true);
                if (needTranslate) translate(shown);
            }
        });
    }

    /** 在指定墙钟时刻执行（已过时立即执行）；用单线程调度器保证顺序。 */
    private void scheduleAt(long atMs, final Runnable task) {
        final int gen = sessionGen.get();
        Runnable guarded = new Runnable() {
            @Override public void run() {
                if (sessionGen.get() != gen) return;   // 换台/停字幕 → 丢弃旧台字幕
                task.run();
            }
        };
        long wait = atMs - System.currentTimeMillis();
        if (wait <= 0) {
            // release() 已 shutdown 时静默丢弃，不能让异常冒进 native 回调线程
            try { emitExecutor.execute(guarded); } catch (Throwable ignored) { }
        } else {
            try {
                emitExecutor.schedule(guarded, wait, TimeUnit.MILLISECONDS);
            } catch (Throwable e) {
                try { emitExecutor.execute(guarded); } catch (Throwable ignored) { }
            }
        }
    }

    // ==================== 云端翻译 + 端侧降级 ====================

    private void translate(final String text) {
        final int gen = sessionGen.get();
        Runnable job = new Runnable() {
            @Override public void run() {
                String translated = SubtitleTranslator.translate(text, ASR_OUTPUT_LANG, dstLang);
                if (sessionGen.get() != gen) {
                    Log.i(TAG, "换台/停播，丢弃旧台译文");
                    return;
                }
                if (translated != null) {
                    callback.onTranslated(translated);
                } else {
                    // 端侧兜底：云端全挂时直接把原文顶到主行，字幕不中断
                    Log.w(TAG, "云端翻译不可用 → 端侧显示原文");
                    callback.onTranslated(text);
                    if (!fallbackNotified) {
                        fallbackNotified = true;
                        callback.onState("translate-fallback", "cloud-unavailable");
                    }
                }
            }
        };
        try {
            translateExecutor.execute(job);
        } catch (Throwable ignored) {
            // release() 后翻译线程已关闭：丢弃即可
        }
    }

    // ==================== 工具 ====================

    /**
     * 取"停顿处的完整句子"：含多个句子时只留最后一句（字幕一屏说一句）。
     * 逻辑与 LocalSubtitleEngine.lastSentence 保持一致，保证两套引擎观感相同。
     */
    private static String lastSentence(String s, int maxChars) {
        if (s == null) return "";
        String t = s.trim().replaceAll("\\s+", " ");
        if (t.isEmpty()) return t;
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
            if (tail.length() >= 2) t = tail;
        }
        if (t.length() > maxChars) {
            t = t.substring(t.length() - maxChars).trim();
        }
        return t;
    }

    /** 语言标签归一化为"主语言子标签"：zh-CN → zh、en-US → en、fil-PH → fil。 */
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
