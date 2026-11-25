package com.globalbreeze.radio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.app.DownloadManager;
import android.net.Uri;
import java.net.URLEncoder;
import android.os.Build;
import android.os.Environment;
import android.app.DownloadManager.Request;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.media.AudioManager;
import android.webkit.WebView;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.provider.Settings;
import androidx.core.content.FileProvider;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.LoadControl;
import androidx.media3.exoplayer.DefaultLoadControl;

import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.io.OutputStreamWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 寰宇听风 - 前台播放服务
 *
 * 独立于 Activity 生命周期运行，提供：
 * - ExoPlayer 后台持续播放
 * - MediaSession 锁屏控制 + 蓝牙/耳机按键
 * - 前台通知（电台图标 + 电台名 + 播放/暂停/停止/退出）
 */
public class RadioService extends Service {
    private static final String TAG = "RadioService";
    private static final int NOTIFICATION_ID = 1001;
    /**
     * 1675：封顶到点后的「已暂停 · 继续播放」态。true 时播放通知会多一个「继续播放」动作、
     * 副标题改为原因说明。复位点：起播 / resume / stop。
     * ⚠️ 用播放通知承载而不是独立通知：Android 13+ 普通通知需 POST_NOTIFICATIONS，
     * 本应用未授予（真机 granted=false）会被静默丢弃，前台服务通知则豁免。
     */
    private boolean capPauseActive = false;
    private static final String CHANNEL_ID = "radio_playback";

    // ====== Intent Actions ======
    public static final String ACTION_PLAY       = "com.globalbreeze.radio.PLAY";
    public static final String ACTION_PAUSE      = "com.globalbreeze.radio.PAUSE";
    public static final String ACTION_RESUME     = "com.globalbreeze.radio.RESUME";
    public static final String ACTION_STOP       = "com.globalbreeze.radio.STOP";
    public static final String ACTION_EXIT          = "com.globalbreeze.radio.EXIT";
    public static final String ACTION_PLAY_PAUSE    = "com.globalbreeze.radio.PLAY_PAUSE";
    public static final String ACTION_PRELOAD_ICON  = "com.globalbreeze.radio.PRELOAD_ICON";
    public static final String ACTION_SET_VOLUME    = "com.globalbreeze.radio.SET_VOLUME";
    public static final String ACTION_SET_STATION_ICON_BITMAP = "com.globalbreeze.radio.SET_STATION_ICON_BITMAP";
    public static final String ACTION_CLEAR_STATION_ICON = "com.globalbreeze.radio.CLEAR_STATION_ICON";
    public static final String ACTION_UPDATE_APP_NAME = "com.globalbreeze.radio.UPDATE_APP_NAME";
    public static final String ACTION_UPDATE_SUBTITLE = "com.globalbreeze.radio.UPDATE_SUBTITLE";
    public static final String ACTION_SKIP_NEXT     = "com.globalbreeze.radio.SKIP_NEXT";
    public static final String ACTION_SKIP_PREVIOUS = "com.globalbreeze.radio.SKIP_PREVIOUS";
    public static final String ACTION_DOWNLOAD     = "com.globalbreeze.radio.DOWNLOAD";
    /** 1675：单台连续收听封顶到点（由小组件到点闹钟投递；App 关闭时也能触发）。 */
    public static final String ACTION_CAP_LIMIT    = "com.globalbreeze.radio.CAP_LIMIT";

    public static final String EXTRA_URL         = "extra_url";
    public static final String EXTRA_STATION_NAME = "extra_station_name";
    public static final String EXTRA_VOLUME      = "extra_volume";
    public static final String EXTRA_APP_NAME    = "extra_app_name";
    public static final String EXTRA_STATION_ICON = "extra_station_icon";
    public static final String EXTRA_ORIGINAL_URL = "extra_original_url";
    public static final String EXTRA_FALLBACK_PROXY_URL = "extra_fallback_proxy_url";
    public static final String EXTRA_STATION_ID   = "extra_station_id";
    public static final String EXTRA_STATION_DELAY = "extra_station_delay";
    public static final String EXTRA_AUTH_TOKEN   = "extra_auth_token";
    public static final String EXTRA_MIME_TYPE    = "extra_mime_type";
    public static final String EXTRA_ICON_URL     = "extra_icon_url";
    public static final String EXTRA_STATION_ICON_BITMAP = "extra_station_icon_bitmap";
    public static final String EXTRA_SUBTITLE = "extra_subtitle";
    public static final String EXTRA_DOWNLOAD_FILENAME = "extra_download_filename";

    // ====== Singleton（供 AudioInterface 查询 isPlaying） ======
    private static RadioService instance;

    private ExoPlayer player;
    private GainAudioProcessor gainAudioProcessor;
    private MediaSessionCompat mediaSession;
    // 蓝牙 media button 注册的 PendingIntent，用于 onDestroy 时清理
    private PendingIntent mMediaButtonPendingIntent;
    private NotificationManager notificationManager;

    private String currentStationName = "寰宇听风";
    private String currentAppName = "寰宇听风";
    private String currentUrl = null;
    private String currentStationIcon = null;
    // 音频编码 MIME type（跳过 ExoPlayer 流探测）
    private String currentMimeType = "";

    // 当前流元数据（来自 ExoPlayer ICY/HLS 元数据）
    private String currentStreamTitle = "";
    private String currentStreamArtist = "";

    // 通知栏/锁屏副标题（EPG 节目信息，由 JS 侧推送）
    private String currentSubtitle = "";

    // 播放重试计数器（每出口最多重试 3 次，5s/15s/30s 递增）
    private int playbackRetryCount = 0;
    private static final int MAX_PLAYBACK_RETRIES = 3;
    private static final long[] RETRY_DELAYS_MS = {5000L, 15000L, 30000L};  // 5s, 15s, 30s：覆盖部署重启空窗（2026-11-05）

    // 上次播放是否出错（用于 ExoPlayer 复用判断）
    private volatile boolean lastPlaybackHadError = false;

    // 播放代数计数器（每次 startPlayback 递增，用于废弃旧重试回调）
    private volatile int playbackGeneration = 0;

    // 当前播放器的缓冲档位（0:好, 1:中, 2:差, -1:未定义）
    // 用于档位对比：档位不变则复用 ExoPlayer，档位变化则强制重建
    private int currentBufferLevel = -1;

    // ====== 缓冲档位常量（与 Web 端策略一致） ======
    // 0: 好 (delay<=300ms)  min=30s max=60s 起播=2.5s 重缓冲=5s 读取超时=30s
    // 1: 中 (300<delay<=800) min=60s max=120s 起播=3s 重缓冲=8s 读取超时=35s
    // 2: 差 (delay>800)     min=90s max=180s 起播=3s 重缓冲=10s 读取超时=45s
    private static final int[][] BUFFER_LEVEL_PARAMS = {
            {30_000, 60_000, 2_500, 5_000},    // level 0
            {60_000, 120_000, 3_000, 8_000},   // level 1
            {90_000, 180_000, 3_000, 10_000}   // level 2
    };
    private static final int[] BUFFER_LEVEL_READ_TIMEOUT = {30_000, 35_000, 45_000};

    /**
     * 根据延迟计算缓冲档位
     * 0: 好 (<=300ms)
     * 1: 中 (300-800ms)
     * 2: 差 (>800ms)
     */
    private int calculateBufferLevel(int delayMs) {
        if (delayMs <= 0) return 0; // 默认好
        if (delayMs <= 300) return 0;
        if (delayMs <= 800) return 1;
        return 2;
    }

    /**
     * 根据缓冲档位构建 DefaultLoadControl
     * LoadControl 只能在 ExoPlayer 构建时固定，不能热切换，
     * 因此档位变化时必须重建播放器（见 play() 的档位对比逻辑）。
     */
    private LoadControl buildLoadControl(int level) {
        int idx = Math.max(0, Math.min(level, 2));
        int[] p = BUFFER_LEVEL_PARAMS[idx];
        return new DefaultLoadControl.Builder()
                .setBufferDurationsMs(p[0], p[1], p[2], p[3])
                .setTargetBufferBytes(DefaultLoadControl.DEFAULT_TARGET_BUFFER_BYTES)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();
    }

    // ====== 多 URL 容灾链 ======
    // 降级链（直连优先入口，2026-09-26 放宽构建条件后）：
    //   直连（index=0，主 URL）→ 主代理（index=1，可达兜底）
    // 降级链（代理优先入口）：主 URL 代理（index=0）→ 源站直连（index=1，仅国内可直连域）
    //
    // 【2026-09-26 两项调整】
    // ① 兜底构建条件放宽：原来只有 FOREIGN_HLS_HOSTS 命中（国外 HLS）才建代理备用出口，
    //    国内台/显式直连台一旦直连失败就是「静默死」（无任何出口可降级）。现改为
    //    「主 URL 是直连即构建主代理兜底」，覆盖全部直连入口。
    // ② CF Worker 从 App 容灾链中摘除：大陆 SNI 阻断，100% 不可达
    //    （见 reports/backup_playback_scan_812_20260925.md），继续占 index=1 只会让每次
    //    降级白等一轮超时。Web 端仍把 CF Worker 留在链尾（出口链 0 → 1 → 3 → 2）。
    private String fallbackOriginalUrl = null;   // 原始电台直连 URL
    private String fallbackProxyUrl = null;      // 主代理兜底 URL（仅当主 URL 是直连时构建）
    private String fallbackCfWorkerUrl = null;   // CF Worker 独立出口（proxy.breezeradio.com.cn，与主代理不同主机）
    private boolean mainUrlIsDirect = false;     // 主 URL 是否为直连出口（非 /proxy/audio）
    private boolean currentAttemptIsDirect = false; // 当前正在尝试的出口是否为直连
    private int fallbackUrlIndex = 0;            // 当前尝试的 URL 索引（0=主URL, 1/2=兜底出口）

    // 主代理（腾讯云）音频出口地址
    private static final String AUDIO_PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url=";
    // 【2026-11-05】CF Worker 出口重新入链：大陆服务器实测 200/audio/mpeg（CF 边缘缓存，首包 0.1~0.5s），
    // 2026-09-26 摘链时"大陆 100% 不可达"的结论已失效。作为独立主机兜底，主代理(br-api)空窗不带走整条链。
    private static final String CF_WORKER_AUDIO_PROXY_URL = "https://proxy.breezeradio.com.cn/proxy/audio?url=";

    /** 判定 URL 是否已是主代理出口（含历史 /proxy/audio.m3u8 别名形态） */
    private static boolean isProxyUrl(String url) {
        return url != null && url.contains("/proxy/audio");
    }

    // 国外 HLS 源站白名单已收敛为单一真源：AudioInterface.FOREIGN_HLS_HOSTS（2026-09-27）。
    // 原先同一份清单在 AudioInterface / RadioService / stream-router.js / station-hls.js
    // 各存一份副本，改一处漏一处会造成「两端策略相反」（一端直连一端代理），症状是
    // 「同一电台网页端可播、APP 无声」——v5.37.2(814) → v5.37.4(816) → v5.37.7(819) 连续
    // 三次同一根因，故收敛。2026-09-25 三出口实测结论（直连 TTFB 全部最快或接近最快）保留在真源注释里。

    // ====== Native stall 看门狗（缓冲假死自动降级，不必等 ExoPlayer 读超时 30-45s） ======
    // 假死流（代理/源站"连接在但无数据"）会让 ExoPlayer 无限 BUFFERING 而无错误回调；
    // 看门狗在缓冲停滞超过阈值后主动推进容灾链，把"无声假死"收敛到秒级自动恢复。
    private static final long STALL_WATCHDOG_STARTUP_MS = 20_000;  // 起播缓冲（含代理 8s 降级窗口）
    // FOREIGN_HLS_HOSTS 白名单台走直连优先：直连被墙/超时时表现为 TCP 挂起（无错误回调），
    // 等 20s 太久，故收敛到 8s 即降级主代理
    // （与 Web 端 station-hls.js 的 8s HLS 出口看门狗保持一致）
    // 注：国内台直连优先仍沿用 20s——国内源站多为「慢」而非「不可达」，过早切代理得不偿失；
    //     真被墙的 host 会被记入直连失败表，下次直接由主代理起步（只付一次代价）。
    private static final long STALL_WATCHDOG_STARTUP_FOREIGN_MS = 8_000;
    private static final long STALL_WATCHDOG_RESUME_MS = 12_000;   // 播放中二次缓冲（高于各档重缓冲 5-10s）
    private Handler stallWatchdogHandler;
    private Runnable stallWatchdogRunnable;
    // 本次播放代数是否曾进入 READY（区分起播缓冲 vs 播放中重缓冲，取不同阈值）
    private volatile boolean playbackEverReady = false;
    // 用户主动暂停标志：区分「用户点暂停」与「ExoPlayer 因音频焦点丢失自动暂停」
    private boolean userPauseActive = false;
    // 自动暂停探测：5s 一轮检查「READY/ENDED 但 isPlaying()==false 且非用户暂停」——
    // 音频焦点丢失时 ExoPlayer(handleAudioFocus=true) 会静默 setPlayWhenReady(false)，
    // 无任何回调，通知/JS 停留在"播放中"而实际无声（后台播放突然没声的根因候选）
    private Runnable autoPauseCheckRunnable;
    private boolean autoPauseSynced = false;
    // 全链失败后低频自愈：保存最近一次 ACTION_PLAY 的主出口/延迟，流恢复时整链重放
    private String lastMainExitUrl = null;
    private int lastPlayDelayMs = -1;
    private Runnable failedRecoveryRunnable;
    private int recoveryDelayIdx = 0;   // 回退档位（连续失败递增，播放正常/新会话复位）

    // App 兜底图标缓存（预缩放至 128x128）：旧实现每帧 decodeResource + 每帧新建缩放副本，
    // 会持续分配/丢弃位图（GC 抖动），故改为一次解码长期复用。
    private Bitmap appFallbackIcon = null;

    // 图标加载线程池（2 线程），避免重复 new Thread 导致线程爆炸。
    // 【修复 code782】原为单线程池：快速连续切台时前几个电台的图标下载会把队列堵住，
    // 最后切到的电台要等前面全部跑完（各自最长 5s）才轮到自己 → 通知栏图标迟迟不更新。
    // 现在过期任务在 run() 开头即退出，且留 2 个线程让最新请求不必空等前一个下载超时。
    private final ExecutorService iconLoadExecutor = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "icon-loader");
        t.setDaemon(true);
        return t;
    });

    // 通知栏图标获取出口：① 手机直连 → ② 腾讯云代理。
    // （历史上曾有第三级 Render 美国出口兜底，该服务已下架，出口链收敛为两级。）
    private static final String ICON_CLOUD_PROXY_BASE = "https://breezeradio.com.cn/proxy/icon?url=";
    private static final String ICON_PROXY_MARKER = "/proxy/icon?url=";
    // favicon 源站普遍按 UA 做防盗链，客户端默认 UA 会被 403
    private static final String ICON_BROWSER_UA =
            "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    // ====== 收听历史上报 ======
    // 【code790】上报口径由「挂钟时长」改为「真实播放时长累加」：
    // 原实现用 (System.currentTimeMillis() - playStartTime) 计算，暂停/缓冲/流挂死/熄屏忘关时
    // 挂钟照走，曾产生数小时乃至一天的虚高记录。现改为在 ExoPlayer 的 onIsPlayingChanged
    // 回调里按「播放片段」累加 playedMs，只有音频真正在推进时才计时。
    private String currentStationId = null;
    private String authToken = null;
    private long playStartTime = 0;        // 会话开始时间（仅作「会话是否活跃」的开关）
    private long playedMs = 0;             // 本会话已累计的真实播放毫秒
    private long playSegmentStartMs = 0;   // 当前播放片段起点（elapsedRealtime），0=未在播放
    private Handler autoReportHandler = null;  // 自动上报定时器（每 5 分钟）
    private static final long AUTO_REPORT_INTERVAL_MS = 5 * 60 * 1000L;  // 5 分钟
    private static final long MAX_LISTEN_SESSION_MS = 2 * 3600 * 1000L;  // 单会话上报时长硬上限（2 小时）
    private final ExecutorService reportExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "history-reporter");
        t.setDaemon(true);
        return t;
    });

    /**
     * 启动自动上报定时器（每 5 分钟上报一次累计时长）
     */
    private void startAutoReportTimer() {
        if (autoReportHandler != null) {
            return;  // 已启动
        }
        autoReportHandler = new Handler(Looper.getMainLooper());
        Runnable reportRunnable = new Runnable() {
            @Override
            public void run() {
                // 上报但不重置 playStartTime（持续累加）
                reportListeningHistory(false);
                // 5 分钟后再次调度
                autoReportHandler.postDelayed(this, AUTO_REPORT_INTERVAL_MS);
            }
        };
        autoReportHandler.post(reportRunnable);
        Log.d(TAG, "⏰ 自动上报定时器已启动（每 5 分钟）");
        logToFile("⏰ 自动上报定时器已启动（每 5 分钟）");
        startWidgetMinuteTick();
    }

    /**
     * 停止自动上报定时器
     */
    private void stopAutoReportTimer() {
        if (autoReportHandler != null) {
            autoReportHandler.removeCallbacksAndMessages(null);
            autoReportHandler = null;
            Log.d(TAG, "⏰ 自动上报定时器已停止");
            logToFile("⏰ 自动上报定时器已停止");
        }
    }

    // ===== 1674：小组件日常时钟的分钟节拍 =====
    // 系统 TextViewClock 在本机 OPPO launcher 上 inflate 失败（1673 实测），已回退为普通
    // TextView。时钟的「走针」改由 App 侧驱动：播放期间每整分刷一次所有小组件，
    // 让日常 HH:mm 在 App 在线时与手机时钟保持同步（±1 分钟内）。
    // 用独立的 Handler 实例，避免与 autoReportHandler 共享 removeCallbacksAndMessages 互相误杀。
    private Handler widgetTickHandler = null;
    private Runnable widgetTickRunnable = new Runnable() {
        @Override
        public void run() {
            try {
                RadioWidgetProvider.refreshAllWidgets(getApplicationContext());
            } catch (Throwable t) {
                Log.w(TAG, "小组件分钟 tick 刷新失败: " + t);
            }
            // 对齐到下一个整分（最多 ~60s），保持 HH:mm 显示与手机时钟同步
            long now = System.currentTimeMillis();
            long delay = 60000L - (now % 60000L);
            if (widgetTickHandler != null) widgetTickHandler.postDelayed(this, delay);
        }
    };

    private void startWidgetMinuteTick() {
        if (widgetTickHandler == null) {
            widgetTickHandler = new Handler(Looper.getMainLooper());
        }
        widgetTickHandler.removeCallbacks(widgetTickRunnable);
        widgetTickHandler.post(widgetTickRunnable);
    }

    private void stopWidgetMinuteTick() {
        if (widgetTickHandler != null) {
            widgetTickHandler.removeCallbacks(widgetTickRunnable);
            widgetTickHandler = null;
        }
    }

    // 标记是否已调用 startForeground（防止首次播放时误调用 stopForeground）
    private boolean foregroundStarted = false;

    // WakeLock：防止休眠时 CPU 睡眠导致播放停止
    private PowerManager.WakeLock wakeLock;

    // ====== 应用内文件日志（解决用户无法查看 Logcat 的问题） ======
    private static RadioLogFile radioLogFile;

    /**
     * 应用内日志写入器 — 同时写入 Logcat 和文件
     * 文件位于 getCacheDir()/radio_log.txt，可通过 JS 读取
     */
    public static class RadioLogFile {
        private File logFile;
        private final SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US);

        public RadioLogFile(File cacheDir) {
            logFile = new File(cacheDir, "radio_log.txt");
            // 限制 500KB，超过则清空
            if (logFile.exists() && logFile.length() > 500 * 1024) {
                logFile.delete();
            }
            writeLine("=== RadioService 日志开始 ===");
        }

        public void writeLine(String msg) {
            try {
                String timestamp = sdf.format(new Date());
                String line = "[" + timestamp + "] " + msg + "\n";
                FileOutputStream fos = new FileOutputStream(logFile, true);
                OutputStreamWriter writer = new OutputStreamWriter(fos, "UTF-8");
                writer.write(line);
                writer.close();
                fos.close();
            } catch (Exception e) {
                // 文件写入失败则忽略
            }
        }

        public String readLog() {
            // 【修复 2026-11-20】原实现 new byte[32K] + FileInputStream.read(bytes) 只读文件
            // 开头 32KB——日志追加超过 32KB 后 getLog() 永远停在 32KB 处，看不到新日志
            // （表现为"日志停在某时刻"，实际是读取缺陷非停写）。改为从文件末尾读最后 32KB。
            try {
                long len = logFile.length();
                int readSize = (int) Math.min(len, 32 * 1024);
                if (readSize <= 0) return "";
                byte[] bytes = new byte[readSize];
                int off = 0;
                try (RandomAccessFile raf = new RandomAccessFile(logFile, "r")) {
                    raf.seek(len - readSize);
                    while (off < readSize) {
                        int n = raf.read(bytes, off, readSize - off);
                        if (n < 0) break;
                        off += n;
                    }
                }
                return new String(bytes, 0, off, "UTF-8");
            } catch (Exception e) {
                return "读取日志失败: " + e.getMessage();
            }
        }

        public void clearLog() {
            try {
                logFile.delete();
                logFile.createNewFile();
                writeLine("=== 日志已清空 ===");
            } catch (Exception e) {
                // ignore
            }
        }
    }

    /** 获取日志内容（供 AudioInterface JS 桥调用） */
    public static String getLogContent() {
        if (radioLogFile != null) return radioLogFile.readLog();
        return "日志未初始化";
    }

    /** 清空日志 */
    public static void clearLog() {
        if (radioLogFile != null) radioLogFile.clearLog();
    }

    /** 写入一行日志 */
    public static void logToFile(String msg) {
        if (radioLogFile != null) radioLogFile.writeLine(msg);
    }

    /** 获取当前播放 URL（供诊断） */
    public static String getCurrentUrlForDiagnostics() {
        RadioService inst = instance;
        return inst != null && inst.currentUrl != null ? inst.currentUrl : "";
    }

    /** 获取当前容灾索引 */
    public static int getFallbackUrlIndex() {
        RadioService inst = instance;
        return inst != null ? inst.fallbackUrlIndex : 0;
    }

    /** 当前播放位置（ms）；-1=无播放器。供字幕按播放进度对齐分片。 */
    public static long getPlaybackPositionMs() {
        RadioService inst = instance;
        if (inst == null || inst.player == null) return -1;
        try { return inst.player.getCurrentPosition(); } catch (Exception e) { return -1; }
    }

    /** 当前直播窗口时长（ms）；-1=无播放器或未知。 */
    public static long getPlaybackDurationMs() {
        RadioService inst = instance;
        if (inst == null || inst.player == null) return -1;
        try { return inst.player.getDuration(); } catch (Exception e) { return -1; }
    }

    /** 获取当前重试计数 */
    public static int getPlaybackRetryCount() {
        RadioService inst = instance;
        return inst != null ? inst.playbackRetryCount : 0;
    }

    // ================================================================

    public static RadioService getInstance() {
        return instance;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createNotificationChannel();
        setupMediaSession();

        // 初始化应用内文件日志（无 Logcat 时也可查看）
        radioLogFile = new RadioLogFile(getCacheDir());
        logToFile("RadioService 已创建 (v3.2.51)");

        // 初始化 WakeLock（防止休眠时 CPU 停止导致播放中断）
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RadioService:WakeLock");
        wakeLock.setReferenceCounted(false);

        Log.d(TAG, "RadioService 已创建");

        // 后台检测代理服务器连通性（不影响启动）
        checkProxyConnectivity();
    }

    /**
     * 检测腾讯云代理服务器是否可达
     * 结果写入文件日志，供 in-app 诊断查看
     */
    private void checkProxyConnectivity() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    logToFile("🔄 检测代理服务器连通性...");
                    java.net.URL url = new java.net.URL("https://breezeradio.com.cn/proxy/health");
                    java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);
                    conn.setRequestMethod("GET");
                    int code = conn.getResponseCode();
                    logToFile("📡 代理服务器响应码: " + code);
                    conn.disconnect();
                } catch (Exception e) {
                    logToFile("❌ 代理服务器不可达: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                }
            }
        }, "proxy-check").start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Android 12+ 要求：通过 startForegroundService() 启动后 5 秒内必须调用 startForeground()
        // 无论收到什么 Action，都立即确保前台通知已发布，防止 ForegroundServiceDidNotStartInTimeException
        if (!foregroundStarted) {
            startForeground(NOTIFICATION_ID, buildPlaceholderNotification());
            foregroundStarted = true;
            Log.d(TAG, "✅ startForeground() 已调用（占位通知）");
        }

        if (intent == null || intent.getAction() == null) {
            Log.w(TAG, "空 Intent 或无 Action");
            return START_STICKY;
        }

        String action = intent.getAction();
        Log.d(TAG, "收到命令: " + action);

        switch (action) {
            case ACTION_PLAY:
                String url = intent.getStringExtra(EXTRA_URL);
                String name = intent.getStringExtra(EXTRA_STATION_NAME);
                String icon = intent.getStringExtra(EXTRA_STATION_ICON);
                String stationId = intent.getStringExtra(EXTRA_STATION_ID);
                String token = intent.getStringExtra(EXTRA_AUTH_TOKEN);
                int delayMs = intent.getIntExtra(EXTRA_STATION_DELAY, -1);
                // 容灾 URL + 兜底链构建
                fallbackOriginalUrl = intent.getStringExtra(EXTRA_ORIGINAL_URL);
                if (fallbackOriginalUrl != null) {
                    Log.d(TAG, "📦 原始直连URL: " + fallbackOriginalUrl);
                }
                // 【2026-09-26 放宽条件】兜底出口的构建条件由「仅 FOREIGN_HLS_HOSTS 命中」
                // 改为「主 URL 是直连即构建主代理兜底」：
                //   原实现下，国内台（needProxy=false 走直连）与显式直连台的直连一旦失败，
                //   容灾链为空 → 从"慢"直接变成"静默死"（无任何出口可降级）。
                //   现在任何直连入口都有一条可达的主代理兜底；代理优先入口不重复构建（主 URL 已是代理）。
                mainUrlIsDirect = !isProxyUrl(url);
                fallbackProxyUrl = null;
                if (mainUrlIsDirect && fallbackOriginalUrl != null
                        && !isProxyUrl(fallbackOriginalUrl)) {
                    try {
                        String encoded = URLEncoder.encode(fallbackOriginalUrl, "UTF-8");
                        fallbackProxyUrl = AUDIO_PROXY_URL + encoded;
                        Log.d(TAG, "📦 直连优先容灾链: 直连 → 主代理"
                                + " | proxy=" + fallbackProxyUrl.substring(0, Math.min(fallbackProxyUrl.length(), 100)));
                    } catch (Exception e) {
                        Log.e(TAG, "自动构建容灾URL失败: " + e.getMessage());
                        fallbackProxyUrl = null;
                    }
                }
                // 【2026-11-05】CF Worker 独立出口：两种起步都构建（与主代理不同主机，br-api 空窗兜底）
                fallbackCfWorkerUrl = null;
                if (fallbackOriginalUrl != null && !isProxyUrl(fallbackOriginalUrl)) {
                    try {
                        String encoded = URLEncoder.encode(fallbackOriginalUrl, "UTF-8");
                        fallbackCfWorkerUrl = CF_WORKER_AUDIO_PROXY_URL + encoded;
                    } catch (Exception e) {
                        fallbackCfWorkerUrl = null;
                    }
                }
                // 保存主出口 URL + 延迟：供「全链失败后低频自愈」复用（流恢复时整链重放）
                lastMainExitUrl = url;
                lastPlayDelayMs = delayMs;
                // 保存收听会话（JS 侧负责切台上报，Native 只在 stop() 时兜底上报）
                if (stationId != null) {
                    boolean sameSession = stationId.equals(currentStationId) && playStartTime > 0;
                    currentStationId = stationId;
                    authToken = token;
                    if (!sameSession) {
                        // 【code790】切台/重开 → 开新会话，真实播放计数归零
                        playStartTime = System.currentTimeMillis();
                        playedMs = 0;
                        playSegmentStartMs = 0;
                        logToFile("📊 新收听会话: " + stationId);
                    }
                }
                // 【修复 v5.37.x】MIME 必须在 play() 之前赋值。
                // play() 内部（首播 :946 / 复用 :1113）会读取 currentMimeType 构建 MediaItem，
                // 原来在 play() 之后才赋值 → 本次播放用的是【上一个台】的 MIME。
                // 而 media3 的 Util.inferContentTypeForUriAndMimeType 在 MIME 非空时【只按 MIME 判定】
                // （字节码 lookupswitch 命中 application/x-mpegURL 即返回 HLS，不看 URL 后缀），
                // 于是「HLS 台 → 非 HLS 台」时本台会被建成 HlsMediaSource，把 mp3 字节当 playlist
                // 解析 → 必然失败。实测：凤凰卫视(HLS) → 德云社(代理出口非 HLS，容灾链为空)
                // 第一次起播即失败并标红。修复：先声明本台 MIME，再启动播放。
                currentMimeType = intent.getStringExtra(EXTRA_MIME_TYPE);
                if (currentMimeType == null) currentMimeType = "";
                Log.d(TAG, "🎵 本台MIME=" + (currentMimeType.isEmpty() ? "(未声明→按URL推断)" : currentMimeType));
                play(url, name, icon, delayMs);
                break;
            case ACTION_PAUSE:
                pause();
                break;
            case ACTION_RESUME:
                resume();
                break;
            case ACTION_PLAY_PAUSE:
                if (isPlaying()) pause(); else resume();
                break;
            case ACTION_STOP:
                stop();
                break;
            case ACTION_CAP_LIMIT:
                onListenCapReached();
                break;
            case ACTION_EXIT:
                stop();
                stopSelf();
                break;
            case ACTION_SET_VOLUME:
                float vol = intent.getFloatExtra(EXTRA_VOLUME, 1.0f);
                setVolume(vol);
                break;
            case ACTION_UPDATE_APP_NAME:
                String appName = intent.getStringExtra(EXTRA_APP_NAME);
                if (appName != null && !appName.isEmpty()) {
                    currentAppName = appName;
                    updateAppName();
                }
                break;
            case ACTION_SKIP_NEXT:
                skipNext();
                break;
            case ACTION_SKIP_PREVIOUS:
                skipPrevious();
                break;
            case ACTION_DOWNLOAD:
                String dlUrl = intent.getStringExtra(EXTRA_URL);
                String dlName = intent.getStringExtra(EXTRA_DOWNLOAD_FILENAME);
                if (dlUrl != null && !dlUrl.isEmpty()) {
                    downloadFile(dlUrl, dlName);
                }
                break;
            case ACTION_PRELOAD_ICON:
                String iconUrl2 = intent.getStringExtra(EXTRA_ICON_URL);
                if (iconUrl2 != null && !iconUrl2.isEmpty()) {
                    // 【修复 v5.31.20/code768】同步"当前请求 URL"：异步回调靠它做过期判定，
                    // 原来只依赖 JS 先调 setStationIcon() 的隐式时序，时序错位时该次加载会被丢弃。
                    currentIconRequestUrl = iconUrl2;
                    loadIconFromUrlSafe(iconUrl2);
                }
                break;
            case ACTION_SET_STATION_ICON_BITMAP:
                Bitmap iconBmp = (Bitmap) intent.getParcelableExtra(EXTRA_STATION_ICON_BITMAP);
                if (iconBmp == null) break;
                // 【修复 code782】base64 通道归属校验：JS 生成 dataURL 是异步的（canvas 渲染 +
                // 跨进程 IPC），快速连续切台时上一电台的图标会晚于新电台到达，无条件覆盖会让
                // 通知栏/锁屏显示上一个电台的图标，而且此后没有二次校正的机会。
                // 新 JS 会携带归属 URL（EXTRA_ICON_URL），只接受与当前请求 URL 一致的图标；
                // 未携带 URL 的旧 JS 保持原行为（不做校验）。
                String iconBmpUrl = intent.getStringExtra(EXTRA_ICON_URL);
                if (iconBmpUrl != null && !iconBmpUrl.equals(currentIconRequestUrl)) {
                    Log.d(TAG, "⏭️ 丢弃归属过期的 base64 图标: " + iconBmpUrl
                            + " (当前=" + currentIconRequestUrl + ")");
                    logToFile("⏭️ 丢弃归属过期的 base64 图标: " + iconBmpUrl);
                    break;
                }
                // 立即更新通知 + 锁屏（记录来源 URL：供"无图"清图通道区分"本台图标已加载"与"上一台残留"）
                applyStationIconBitmap(iconBmp, iconBmpUrl != null ? iconBmpUrl : currentIconRequestUrl);
                break;
            case ACTION_CLEAR_STATION_ICON:
                // 【修复 6.14.17】JS 候选序列全败（本台无可用图标）时显式清图：
                // 此前切到无图标电台后，play() 保留的上一台过渡位图永远不会被替换
                // （新台两条通道都取不到图），通知栏/锁屏长期显示旧台 logo。
                // 双守卫防误清：① 归属 URL 须等于当前请求（上一台的"无图"消息不影响本台）；
                // ② 当前有效位图若正是从该 URL 加载来的（原生 URL 通道后于 JS 成功），不清。
                String clearUrl = intent.getStringExtra(EXTRA_ICON_URL);
                String clearUrlNorm = clearUrl != null ? clearUrl : "";
                if (android.text.TextUtils.equals(clearUrlNorm, currentIconRequestUrl)
                        && !android.text.TextUtils.equals(clearUrlNorm, currentStationIconBitmapSourceUrl)) {
                    // 【1589】不 recycle：位图归 stationIconCache 持有（见字段注释）。
                    currentStationIconBitmap = null;
                    currentStationIconBitmapSourceUrl = "";
                    logToFile("🖼️ 本台无可用图标，已清旧位图回落 App 图标");
                    notificationManager.notify(NOTIFICATION_ID, buildNotification());
                    updateMediaMetadata();
                }
                break;
            case ACTION_UPDATE_SUBTITLE:
                String subtitle = intent.getStringExtra(EXTRA_SUBTITLE);
                if (subtitle != null) {
                    currentSubtitle = subtitle;
                    // 同步通知栏 + 锁屏（MediaSession）
                    notificationManager.notify(NOTIFICATION_ID, buildNotification());
                    updateMediaMetadata();
                }
                break;
        }

        return START_STICKY;
    }

    // ====== 推送流元数据到 JS 侧 ======
    private void updateNowplayingDisplay() {
        String display = currentStreamTitle;
        if (!currentStreamArtist.isEmpty()) {
            display = currentStreamArtist + " - " + currentStreamTitle;
        }
        if (display.isEmpty() || display.equals(currentStationName)) return;
        final String finalDisplay = display;
        final String js = "javascript:(function(){if(window.updateNowPlaying)" 
            + "{window.updateNowPlaying('" + finalDisplay.replace("'", "\\'").replace("\"", "\\\"") + "');}})();";
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            android.webkit.WebView wv = com.globalbreeze.radio.MainActivity.getMainWebView();
            if (wv != null) {
                wv.evaluateJavascript(js, null);
                Log.d(TAG, "📡 JS 已通知: " + finalDisplay);
            }
        });
        // 也更新通知栏
        updateNotificationAndSession(true);
    }

    // ====== 下载文件（Android DownloadManager / 直接写入） ======
    private void downloadFile(String url, String filename) {
        if (url == null || url.isEmpty()) return;
        if (filename == null || filename.isEmpty()) {
            filename = "download_" + System.currentTimeMillis() + ".mp3";
        }
        if (!filename.contains(".")) filename += ".mp3";

        try {
            // 如果是 base64 data URI，直接解码写入
            if (url.startsWith("data:")) {
                String base64 = url.substring(url.indexOf(',') + 1);
                byte[] decoded = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "RadioPWA");
                if (!dir.exists()) dir.mkdirs();
                File outFile = new File(dir, filename);
                FileOutputStream fos = new FileOutputStream(outFile);
                fos.write(decoded);
                fos.close();
                // 通知媒体扫描
                Intent mediaScan = new Intent(Intent.ACTION_MEDIA_SCANNER_SCAN_FILE);
                mediaScan.setData(Uri.fromFile(outFile));
                sendBroadcast(mediaScan);
                Log.d(TAG, "✅ 文件已保存: " + outFile.getAbsolutePath() + " (" + decoded.length + " bytes)");
                return;
            }
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            Uri uri = Uri.parse(url);
            Request req = new Request(uri);
            req.setNotificationVisibility(Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setTitle("寰宇听风");
            req.setDescription("正在下载: " + filename);
            // 【关键】APK 必须显式声明包 MIME：源站对 .apk 返回 application/octet-stream，
            // DownloadManager 会按该类型记录下载项，完成后点击通知栏只会弹「选择打开方式」
            // 而不会拉起系统安装器。显式指定后点击通知即可直接进入安装界面。
            if (filename.toLowerCase(java.util.Locale.ROOT).endsWith(".apk")) {
                req.setMimeType("application/vnd.android.package-archive");
            }
            // 存到公共 Downloads/RadioPWA/ 目录
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "RadioPWA/" + filename);
            // 允许媒体扫描
            req.allowScanningByMediaScanner();
            long enqId = dm.enqueue(req);
            Log.d(TAG, "✅ DownloadManager 已入队: " + filename + " (url=" + url + ")");
            // 【修复 6.0.1】APK 下载完成后主动拉起安装器（不再仅依赖通知栏点击）。
            // 否则 Android 8+ 未授权"安装未知应用"时点击通知栏会静默无反应。
            if (filename.toLowerCase(java.util.Locale.ROOT).endsWith(".apk")) {
                final File apkTarget = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                        "RadioPWA/" + filename);
                final long dlId = enqId;
                BroadcastReceiver apkDone = new BroadcastReceiver() {
                    @Override
                    public void onReceive(Context ctx, Intent intent) {
                        long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                        if (id != dlId) return;
                        try { ctx.unregisterReceiver(this); } catch (Exception ignore) {}
                        new Handler(Looper.getMainLooper()).post(() -> promptInstallApk(apkTarget));
                    }
                };
                registerReceiver(apkDone, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
            }
        } catch (Exception e) {
            Log.e(TAG, "❌ 下载失败: " + e.getMessage());
        }
    }

    // ====== 【修复 6.0.1】APK 下载完成后主动拉起系统安装器 ======
    // 不再依赖用户点击 DownloadManager 通知栏（Android 8+ 未授权"安装未知应用"时会静默无反应）。
    private void promptInstallApk(File apkFile) {
        if (apkFile == null || !apkFile.exists()) {
            Log.e(TAG, "❌ APK 文件不存在: " + (apkFile == null ? "null" : apkFile.getAbsolutePath()));
            return;
        }
        // Android 8+ 必须先获得"安装未知应用"授权，否则主动拉起也会被系统拦截
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            // 跳转到设置页引导用户授权（授权后需重新点一次下载/安装）
            Intent guide = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            guide.setData(Uri.parse("package:" + getPackageName()));
            guide.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                startActivity(guide);
                Log.d(TAG, "⚠️ 未授权安装未知应用，已引导到设置页开启");
            } catch (Exception e) {
                Log.e(TAG, "❌ 跳转授权页失败: " + e.getMessage());
            }
            return;
        }
        // 用 FileProvider 暴露 APK（Android 7+ 禁止 file:// 跨应用传递）
        Intent install = new Intent(Intent.ACTION_INSTALL_PACKAGE);
        Uri apkUri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            apkUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apkFile);
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            apkUri = Uri.fromFile(apkFile);
        }
        install.setData(apkUri);
        install.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(install);
            Log.d(TAG, "🚀 已主动拉起安装器: " + apkFile.getName());
        } catch (Exception e) {
            Log.e(TAG, "❌ 拉起安装器失败: " + e.getMessage());
        }
    }

    // ====== 通知渠道 ======
    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "电台播放", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("寰宇听风后台播放控制");
            channel.setShowBadge(false);
            notificationManager.createNotificationChannel(channel);
        }
    }

    // ====== MediaSession（锁屏 + 蓝牙/耳机控制） ======
    private void setupMediaSession() {
        mediaSession = new MediaSessionCompat(this, TAG);
        mediaSession.setFlags(
                MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS
                        | MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS);
        // 【关键修复】显式注册蓝牙 media button 权限，确保锁屏状态下 skip 按键也能生效
        // 不注册时，部分 Android 版本（尤其华为/小米/OPPO）会在锁屏时拦截 skip 事件
        AudioManager audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null) {
            Intent mediaButtonIntent = new Intent(Intent.ACTION_MEDIA_BUTTON);
            PendingIntent mediaPendingIntent = PendingIntent.getBroadcast(
                    this, 0, mediaButtonIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            audioManager.registerMediaButtonEventReceiver(mediaPendingIntent);
            mMediaButtonPendingIntent = mediaPendingIntent;
            Log.d(TAG, "✅ AudioManager 蓝牙 media button 已注册");
        }

        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                Log.d(TAG, "🎵 MediaSession onPlay 触发");
                resume();
            }

            @Override
            public void onPause() {
                Log.d(TAG, "⏸️ MediaSession onPause 触发");
                pause();
            }

            @Override
            public void onStop() {
                Log.d(TAG, "⏹️ MediaSession onStop 触发");
                stop();
            }

            @Override
            public void onSkipToNext() {
                Log.d(TAG, "⏭️ MediaSession onSkipToNext 触发  [亮屏/黑屏均可触发]");
                skipNext();
            }

            @Override
            public void onSkipToPrevious() {
                Log.d(TAG, "⏮️ MediaSession onSkipToPrevious 触发  [亮屏/黑屏均可触发]");
                skipPrevious();
            }
        });
        mediaSession.setActive(true);
        // 立即设置 PlaybackState + Metadata（在 setActive 之后调用，确保 skip actions 在蓝牙连接时已就绪）
        updatePlaybackState(PlaybackStateCompat.STATE_PAUSED);
        updateMediaMetadata();
    }

    // 更新锁屏显示的电台信息
    private void updateMediaMetadata() {
        MediaMetadataCompat.Builder metaBuilder = new MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE,
                        currentStationName != null ? currentStationName : "寰宇听风")
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentAppName)
                .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, -1);
        // 锁屏封面：优先使用电台图标（等比缩放至最大 128px，保持宽高比）
        // 【修复 code782】位图未就绪时改为下发 App 兜底图标：MediaSession 的 metadata 若缺少
        // ALBUM_ART 键，SystemUI（Android 13+ 媒体卡大图取此处）会沿用上一次封面，
        // 而切台瞬间位图刚被清空 → 锁屏/媒体卡就长期停在上一电台图标。
        // 主动下发中性兜底图，可保证"每切一次台，封面必定换成当前状态"。
        Bitmap artBmp = currentStationIconBitmap;
        if (artBmp == null || artBmp.isRecycled()) {
            artBmp = getAppFallbackIcon();
        }
        if (artBmp != null) {
            // 【修复】锁屏/媒体卡封面同样补成正方形（SystemUI 按正方形渲染，非正方形会被裁剪/拉伸）
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, fitSquareCenter(artBmp, MEDIA_ARTWORK_MAX));
        }
        // 锁屏副标题：显示 EPG 节目信息（如有）
        if (currentSubtitle != null && !currentSubtitle.isEmpty()) {
            metaBuilder.putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, currentSubtitle);
        }
        mediaSession.setMetadata(metaBuilder.build());
    }

    // ====== 播放控制 ======
    public void play(String url, String stationName, String iconUrl, int delayMs) {
        Log.d(TAG, "▶️ 播放: " + (stationName != null ? stationName : "未知") + " | " + url);
        logToFile("▶️ 播放: " + (stationName != null ? stationName : "未知"));

        // 1. 计算本次播放的缓冲档位
        int newLevel = calculateBufferLevel(delayMs);
        Log.d(TAG, "📊 缓冲档位判定: delay=" + delayMs + "ms -> level=" + newLevel);
        logToFile("📊 缓冲档位判定: delay=" + delayMs + "ms -> level=" + newLevel);

        // 每次新播放（无论切台还是首次）都重置容灾链索引
        // 避免前一次播放失败后 fallbackUrlIndex 卡在 1 导致后续播放跳过主 URL
        // 注意：兜底出口 URL（fallbackProxyUrl / mainUrlIsDirect）由 ACTION_PLAY 分支随
        // EXTRA_ORIGINAL_URL 一并设置，切勿在此清空——play() 在 onStartCommand 里晚于该赋值执行，
        // 清空会把刚构建好的容灾链抹掉，导致直连台只剩单出口、降级完全失效（code811 的缺陷）。
        fallbackUrlIndex = 0;
        Log.d(TAG, "🔄 重置容灾链至索引 0");

        // 1675：起播（含播放中切台）= 新播放事件 → 封顶重新计时；顺带撤掉上一条「继续播放」提示。
        // ⚠️ 必须放在这里（play() 入口），不能放到 startPlayback 之前——常见切台路径会走
        // 「ExoPlayer 复用成功 → return」，那条路根本到不了 startPlayback 附近的代码，
        // 会导致「切台后封顶不重置、闹钟还按上一台起算」（1678 实测踩到）。
        armListenCap(getApplicationContext());
        capPauseActive = false;

        // 提前更新电台信息：切台复用 ExoPlayer 的路径也必须同步，
        // 否则通知栏/锁屏的电台名与 EPG 副标题会停留在上一电台。
        this.currentUrl = url;
        this.currentStationName = stationName != null ? stationName : "寰宇听风";
        this.currentStationIcon = iconUrl;
        // 【修复 code782】递增图标代际。6.14.17 起过期判定改由 currentIconRequestUrl
        // URL 匹配承担（代际快照在"预加载先于播放"的意图序下会误杀当前台任务），
        // 代际计数器保留作切台事件标记。
        iconGeneration++;
        // 【修复 v5.31.20/code768】把播放意图里的图标 URL 同步为"当前请求 URL"，
        // 让 URL 加载通道自洽：不再依赖 JS 先调 setStationIcon() 的隐式时序，
        // 即使预加载通道未触发，buildNotification() 触发的加载也能正常落地。
        currentIconRequestUrl = (iconUrl != null && !iconUrl.isEmpty()) ? iconUrl : "";
        // 【修复 6.14.18】空 URL = JS 切台前预写的显式"本台无图标线索"标记：
        // 在 play() 内同步清掉上一台的过渡位图，通知栏/锁屏同帧回落 App 图标，
        // 确定性行为、无意图竞态。"有线索但拉取全败"的场景仍由 6.14.17 的
        // 事后清图通道（ACTION_CLEAR_STATION_ICON）兜底。
        if (iconUrl == null || iconUrl.isEmpty()) {
            // 【1589】不再 recycle：位图由 stationIconCache 持有，回收会让缓存留下已回收对象。
            currentStationIconBitmap = null;
            currentStationIconBitmapSourceUrl = "";
            logToFile("🖼️ 本台无图标（空归属），已清旧位图回落 App 图标");
        } else {
            logToFile("🖼️ 切台图标归属: " + iconUrl.substring(0, Math.min(100, iconUrl.length())));
            // 【1589】缓存命中 → 同步换上本台图标。这是消除「切台后通知栏/锁屏仍是上一台 logo」
            // 的关键：命中时零网络、零等待。
            // 命中即刷新一次通知 + 媒体元数据：play() 后续虽有 reusePlayer/重建两条路径会再刷，
            // 但若紧随其后走了暂停（或重建前用户已看到通知），首次可见时就该是新图 —— 多刷一次
            // 通知的成本远低于"图标滞后"的观感代价。
            Bitmap cached = stationIconCache.get(iconUrl);
            if (cached != null && !cached.isRecycled()) {
                applyStationIconBitmap(cached, iconUrl);
                logToFile("⚡ 图标缓存命中，切台即换图: " + iconUrl.substring(0, Math.min(80, iconUrl.length())));
            } else if (cached != null) {
                // 极端情况：缓存项已失效 → 剔除，走正常下载
                stationIconCache.remove(iconUrl);
                logToFile("⚠️ 缓存位图已失效，已剔除并回退下载");
            }
        }
        // 切台时清空旧 EPG 副标题，等待 JS 侧推送新电台的节目信息
        this.currentSubtitle = "";
        // 【修复 6.12.19】切台时不立刻清空旧图标位图，而是保留作为过渡，
        // 等新台图标异步加载完成后再替换，避免通知栏短暂闪现 App 兜底图标。
        // 若新台图标加载失败，buildNotification() 中的 fallback 逻辑会自动兜底。
        this.playbackRetryCount = 0;
        recoveryDelayIdx = 0;   // 新会话：自愈回退档复位

        // 每次新播放重置 stall 看门狗（reuse 与重建两条路径共用）
        resetStallWatchdog();

        // 2. 档位对比与播放器复用/重建判断
        // 档位相同 → 继续走 reusePlayer() 复用（保留 1-3s 快切优势）
        // 档位变化（如从高速网络切到弱网电台）→ 强制走重建路径，按新档位构建 LoadControl
        if (player != null && !lastPlaybackHadError && newLevel == currentBufferLevel) {
            if (reusePlayer(url)) {
                // 复用成功：字幕切音频源（不断流），再刷新通知栏
                try {
                    LocalSubtitleBridge subBridge = MainActivity.getLocalSubtitleBridge();
                    if (subBridge != null) subBridge.onStationChanged();
                } catch (Exception ignored) {}
                // 立即用新电台信息刷新通知栏（标题/副标题/图标）
                notificationManager.notify(NOTIFICATION_ID, buildNotification());
                return; // 复用成功
            }
            // 复用失败 → 降级销毁重建
            Log.w(TAG, "⚠️ ExoPlayer 复用失败，降级重建");
            logToFile("⚠️ ExoPlayer 复用失败，降级重建");
            stopPlayer(true);   // 换台重建：字幕不断流，只切音频源
        } else {
            if (player != null) {
                if (newLevel != currentBufferLevel) {
                    Log.d(TAG, "🔄 缓冲档位变化 (" + currentBufferLevel + " -> " + newLevel + ")，强制重建播放器");
                    logToFile("🔄 缓冲档位变化 (" + currentBufferLevel + " -> " + newLevel + ")，强制重建播放器");
                }
                stopPlayer(true);   // 换台重建：字幕不断流，只切音频源
            }
        }

        // 获取 WakeLock（防止休眠时播放停止）
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire();
            Log.d(TAG, "✅ WakeLock 已获取");
            logToFile("✅ WakeLock 已获取");
        }

        logToFile("🎯 准备播放 URL: " + (url != null ? url.substring(0, Math.min(url.length(), 150)) : "null"));

        startPlayback(url, newLevel);
    }

    private void startPlayback(String finalUrl, int bufferLevel) {
        // 递增代数计数器，废弃旧的重试回调
        playbackGeneration++;
        userPauseActive = false;
        final int currentGen = playbackGeneration;

        // 新 URL 起播 → 重置 stall 看门狗（重新计时，起播窗口重新计算）
        resetStallWatchdog();

        String urlDisplay = (finalUrl != null ? finalUrl.substring(0, Math.min(finalUrl.length(), 150)) : "null");
        Log.d(TAG, "🎯 startPlayback [idx=" + fallbackUrlIndex + "] URL=" + urlDisplay + " 档位=" + bufferLevel);
        logToFile("🎯 startPlayback [idx=" + fallbackUrlIndex + "]: " + urlDisplay + " 档位=" + bufferLevel);

        // 记录本次尝试的出口类型：只有「直连出口」失败才归因为 host 被墙并记入直连失败表
        // （代理失败说明不了源站直连是否可达，不能污染学习表）
        currentAttemptIsDirect = !isProxyUrl(finalUrl);

        // 释放旧播放器（容灾降级时 player 可能未释放）
        if (player != null) {
            try {
                player.stop();
                player.release();
            } catch (Exception e) {
                Log.w(TAG, "释放旧播放器时出错: " + e.getMessage());
            }
            player = null;
        }

        try {
            // 直播流不需要缓存（HLS segment 缓存会导致重复播放），直接使用 HTTP 数据源
            DefaultHttpDataSource.Factory finalDataSourceFactory =
                    new DefaultHttpDataSource.Factory();
            finalDataSourceFactory
                    .setUserAgent("GlobalBreezeRadio/2.0 (Linux; Android) ExoPlayer");
            // 连接超时 15s，读取超时按档位动态设置（好=30s, 中=35s, 差=45s）
            finalDataSourceFactory.setConnectTimeoutMs(15000);
            finalDataSourceFactory.setReadTimeoutMs(BUFFER_LEVEL_READ_TIMEOUT[Math.max(0, Math.min(bufferLevel, 2))]);

            DefaultMediaSourceFactory mediaSourceFactory =
                    new DefaultMediaSourceFactory(finalDataSourceFactory);

            // 创建 GainAudioProcessor 并注入到 DefaultAudioSink
            if (gainAudioProcessor == null) {
                gainAudioProcessor = new GainAudioProcessor();
            } else {
                gainAudioProcessor.resetGain();
            }

            // 自定义 DefaultRenderersFactory，覆盖 buildAudioSink 注入 AudioProcessor 链。
            // 2026-11-24：加入 LocalSubtitleProcessor（端侧字幕 PCM tap）。自定义 processor
            // 存在时 Media3 会自动禁用 offload（offload 与 audio processor 不兼容），
            // 这正是 tap 能拿到 PCM 的前提；GainAudioProcessor 一直生效也印证了这点。
            final LocalSubtitleProcessor localSubtitleProcessor = LocalSubtitleProcessor.getInstance();
            // 2026-11-24（用户指定）：音频延后 DELAY_MS 以保证与字幕同步。
            // DelayAudioProcessor 把音频压后 DELAY_MS，字幕 tap 挂在它之前 →
            // 识别算完时对应声音刚好播到。预热期输出等长静音（非空数据），
            // 避免播放器饥饿重缓冲（"刹车"根因，真机已验证 AudioTrack 只 start 一次）。
            final DelayAudioProcessor delayAudioProcessor = DelayAudioProcessor.getInstance();
            DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this) {
                @Override
                @Nullable
                protected AudioSink buildAudioSink(
                        Context context,
                        boolean enableFloatOutput,
                        boolean enableAudioTrackPlaybackParams,
                        boolean enableOffload) {
                    return new DefaultAudioSink.Builder(context)
                            .setAudioProcessors(new AudioProcessor[]{
                                    gainAudioProcessor, localSubtitleProcessor, delayAudioProcessor})
                            .setEnableFloatOutput(enableFloatOutput)
                            .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                            .setOffloadMode(DefaultAudioSink.OFFLOAD_MODE_DISABLED)
                            .build();
                }
            };

            player = new ExoPlayer.Builder(this, renderersFactory)
                    .setMediaSourceFactory(mediaSourceFactory)
                    .setLoadControl(buildLoadControl(bufferLevel))
                    .build();
            // 记录本次播放器的档位，供下次切台档位对比使用
            currentBufferLevel = bufferLevel;
            Log.d(TAG, "📦 LoadControl 已按档位 " + bufferLevel
                    + " 构建 (min=" + BUFFER_LEVEL_PARAMS[bufferLevel][0]
                    + " max=" + BUFFER_LEVEL_PARAMS[bufferLevel][1]
                    + " 起播=" + BUFFER_LEVEL_PARAMS[bufferLevel][2]
                    + " 重缓冲=" + BUFFER_LEVEL_PARAMS[bufferLevel][3] + ")");

            // 显式设置音频属性：媒体用途 + 音乐内容类型 + 自动音频焦点管理
            // 确保音频输出到正确的媒体通道（扬声器/耳机），不路由到听筒
            player.setAudioAttributes(
                    new androidx.media3.common.AudioAttributes.Builder()
                            .setUsage(C.USAGE_MEDIA)
                            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                            .build(),
                    true  // handleAudioFocus = true：自动请求和释放音频焦点
            );
            // 确保音量不为 0（防止默认静音状态）
            player.setVolume(1.0f);

            // 构建 MediaItem，若有 MIME type 则传入以跳过 ExoPlayer 流探测
            MediaItem mediaItem;
            if (currentMimeType != null && !currentMimeType.isEmpty()) {
                mediaItem = new MediaItem.Builder()
                        .setUri(finalUrl)
                        .setMimeType(currentMimeType)
                        .build();
            } else {
                mediaItem = MediaItem.fromUri(finalUrl);
            }
            player.setMediaSource(
                    mediaSourceFactory.createMediaSource(mediaItem));

            // 先设置 Listener，再 prepare/play，避免错过回调
            player.addListener(new Player.Listener() {
                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    // 【v5.31.25/code773】已移除通知栏图标旋转，此处仅刷新播放态通知。
                    if (isPlaying) {
                        // 【code790】开始（或恢复）播放 → 起算新的播放片段；
                        // 若上一片段未结算（正常不会）先就地结算，避免丢失或重复计时。
                        accruePlayedMs();
                        if (playSegmentStartMs <= 0) {
                            playSegmentStartMs = SystemClock.elapsedRealtime();
                        }
                        updateNotificationAndSession(true);
                        recoveryDelayIdx = 0;   // 播放正常 → 自愈回退档复位
                    } else {
                        // 【code790】暂停 / 缓冲 / 结束 → 立即结算本片段，挂钟时间不再计入时长
                        accruePlayedMs();
                    }
                }

                @Override
                public void onMediaMetadataChanged(androidx.media3.common.MediaMetadata metadata) {
                    if (metadata == null) return;
                    String title = metadata.title != null ? metadata.title.toString().trim() : "";
                    String artist = metadata.artist != null ? metadata.artist.toString().trim() : "";
                    String combined = title;
                    if (!artist.isEmpty()) combined = artist;
                    if (!title.isEmpty()) combined = artist.isEmpty() ? title : artist + " - " + title;
                    if (combined.isEmpty() || combined.equals(currentStationName)) return;
                    if (!title.isEmpty() && !combined.equals(currentStreamTitle)) {
                        currentStreamTitle = title;
                        currentStreamArtist = artist;
                        Log.d(TAG, "📡 流元数据: " + combined);
                        updateNowplayingDisplay();
                    }
                }

                @Override
                public void onPlayerError(PlaybackException error) {
                    lastPlaybackHadError = true;
                    String errDetail = "播放错误 code=" + error.errorCode
                            + " msg=" + (error.getMessage() != null ? error.getMessage().substring(0, Math.min(error.getMessage().length(), 200)) : "null")
                            + " cause=" + (error.getCause() != null ? error.getCause().getClass().getSimpleName() + ": " + error.getCause().getMessage() : "null")
                            + " url=" + (currentUrl != null ? currentUrl.substring(0, Math.min(currentUrl.length(), 120)) : "null")
                            + " retry=" + playbackRetryCount
                            + " fallbackIdx=" + fallbackUrlIndex;
                    Log.e(TAG, errDetail);
                    logToFile("❌ " + errDetail);

                    // 对可重试错误（连接超时、IO错误、网络错误）自动重试
                    boolean isRetryable = (error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
                            || error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
                            || error.errorCode == PlaybackException.ERROR_CODE_IO_UNSPECIFIED
                            || error.errorCode == PlaybackException.ERROR_CODE_TIMEOUT);

                    // 【2026-09-26】直连出口「网络类」失败 → 记入「直连失败主机表」（对齐 Web brMarkDirectFailed）：
                    // 同一 host 下次播放由 AudioInterface 直接走主代理起步，不再每次都白等一轮直连超时。
                    // 仅在网络类错误时记录（被墙/超时的特征），避免 404/解码类错误把源站本来可达的 host
                    // 误标记成"直连不可达"而锁进代理 7 天。
                    if (isRetryable && currentAttemptIsDirect && fallbackOriginalUrl != null) {
                        DirectFailHosts.markFailed(RadioService.this, fallbackOriginalUrl);
                    }

                    if (isRetryable && playbackRetryCount < MAX_PLAYBACK_RETRIES && player != null) {
                        playbackRetryCount++;
                        long delayMs = RETRY_DELAYS_MS[playbackRetryCount - 1];  // 5s, 15s, 30s：覆盖部署重启空窗
                        Log.d(TAG, "⏳ " + delayMs + "ms 后重试播放 (第 " + playbackRetryCount + " 次)...");
                        final int gen = currentGen;
                        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                // 如果播放代数已变（容灾降级或用户切台），废弃本次重试
                                if (player != null && playbackGeneration == gen) {
                                    player.prepare();
                                    player.play();
                                }
                            }
                        }, delayMs);
                        return;
                    }

                    // ====== 同 URL 重试耗尽 → 尝试容灾 URL ======
                    // 使用 Handler.post 避免在 ExoPlayer 回调中直接修改播放器状态
                    final int gen = currentGen;
                    new Handler(Looper.getMainLooper()).post(new Runnable() {
                        @Override
                        public void run() {
                            // 如果播放代数已变（用户切台），废弃本次降级
                            if (playbackGeneration != gen) return;
                            String nextUrl = getNextFallbackUrl();
                            if (nextUrl != null) {
                                Log.w(TAG, "🔄 降级到容灾URL: " + nextUrl);
                                logToFile("🔄 降级到容灾URL[" + fallbackUrlIndex + "]: " + (nextUrl != null ? nextUrl.substring(0, Math.min(nextUrl.length(), 120)) : "null"));
                                startPlayback(nextUrl, bufferLevel);
                            } else {
                                // 全链路失败 → 转停止态 + 通知 JS（避免页面停留在"假播放中"）
                                handleAllFallbacksFailed();
                            }
                        }
                    });
                }

                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    if (playbackState == Player.STATE_READY) {
                        playbackEverReady = true;
                        cancelStallWatchdog();
                        // 【2026-09-26】直连出口正常起播 → 清除该 host 的直连失败记录
                        // （对齐 Web brClearDirectFailed：用户网络恢复后可重新享受直连）
                        if (currentAttemptIsDirect && fallbackOriginalUrl != null) {
                            DirectFailHosts.clearFailed(RadioService.this, fallbackOriginalUrl);
                        }
                        // 缓冲结束但仍未播放（出错或暂停）→ 刷新为暂停态通知
                        if (!player.isPlaying()) {
                            updateNotificationAndSession(false);
                        }
                    } else if (playbackState == Player.STATE_BUFFERING) {
                        // 进入缓冲 → 启动看门狗：停滞超时则主动降级
                        scheduleStallWatchdog();
                    } else {
                        cancelStallWatchdog();
                    }
                }
            });

            // 立即更新锁屏元数据 + 显示"准备中"通知
            updateMediaMetadata();
            startForeground(NOTIFICATION_ID, buildNotification());

            player.prepare();
            player.play();
            Log.d(TAG, "✅ 播放开始");
            logToFile("✅ player.prepare() + play() 调用完成");

            // 启动自动上报定时器（每 5 分钟上报一次累计时长）
            startAutoReportTimer();
            // 挂上自动暂停探测（音频焦点丢失静默暂停 → 同步通知/JS）
            scheduleAutoPauseCheck();
        } catch (Exception e) {
            Log.e(TAG, "❌ 播放失败: " + e.getMessage());
            logToFile("❌ 播放异常: " + e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    /**
     * 复用 ExoPlayer 实例切换电台（避免销毁重建，减少 1-3s 启动延迟）。
     * 原理：stop() 清解码器缓冲区 → clearMediaItems() 移除旧源 → setMediaItem() 挂新源。
     * 如果复用失败（如解码器不可恢复），返回 false 让调用方降级重建。
     */
    private boolean reusePlayer(String finalUrl) {
        try {
            lastPlaybackHadError = false;
            // 复用路径也要标注出口类型，否则直连失败会被误判成代理失败而不记入学习表
            currentAttemptIsDirect = !isProxyUrl(finalUrl);
            player.stop();
            player.clearMediaItems();

            // 构建带 MIME type 的 MediaItem（跳过流探测）
            MediaItem mediaItem;
            if (currentMimeType != null && !currentMimeType.isEmpty()) {
                mediaItem = new MediaItem.Builder()
                        .setUri(finalUrl)
                        .setMimeType(currentMimeType)
                        .build();
            } else {
                mediaItem = MediaItem.fromUri(finalUrl);
            }
            player.setMediaItem(mediaItem);

            // 更新通知
            updateMediaMetadata();
            startAutoReportTimer();

            player.prepare();
            player.play();

            Log.d(TAG, "✅ ExoPlayer 复用成功");
            logToFile("✅ ExoPlayer 复用成功");
            return true;
        } catch (Exception e) {
            Log.w(TAG, "⚠️ ExoPlayer 复用异常: " + e.getMessage());
            logToFile("⚠️ ExoPlayer 复用异常: " + e.getMessage());
            return false;
        }
    }

    // ====== 多 URL 容灾降级 ======
    /**
     * 获取下一个可用的容灾 URL。
     * 降级链（直连优先入口）：直连（index=0）→ 主代理（index=1，可达兜底）
     * 降级链（代理优先入口）：主代理（index=0）→ 源站直连（index=1，仅国内可直连域）
     * @return 下一个 URL，若无可用容灾则返回 null
     */
    @Nullable
    private String getNextFallbackUrl() {
        fallbackUrlIndex++;
        Log.d(TAG, "🔍 尝试容灾降级，当前索引: " + fallbackUrlIndex);

        if (fallbackUrlIndex == 1) {
            if (mainUrlIsDirect) {
                // 直连失败 → 主代理兜底。
                if (fallbackProxyUrl != null) {
                    Log.d(TAG, "🔄 降级到主代理容灾: " + fallbackProxyUrl.substring(0, Math.min(fallbackProxyUrl.length(), 120)));
                    return fallbackProxyUrl;
                }
            } else {
                // 主 URL 已是主代理 → 降级 CF Worker（独立主机，主代理空窗不带走整条链）。
                if (fallbackCfWorkerUrl != null) {
                    Log.d(TAG, "🔄 降级到 CF Worker 出口: " + fallbackCfWorkerUrl.substring(0, Math.min(fallbackCfWorkerUrl.length(), 120)));
                    return fallbackCfWorkerUrl;
                }
            }
        } else if (fallbackUrlIndex == 2) {
            if (mainUrlIsDirect) {
                // 直连 → 主代理 都失败 → CF Worker（第三个主机）
                if (fallbackCfWorkerUrl != null) {
                    Log.d(TAG, "🔄 降级到 CF Worker 出口(第二级): " + fallbackCfWorkerUrl.substring(0, Math.min(fallbackCfWorkerUrl.length(), 120)));
                    return fallbackCfWorkerUrl;
                }
            } else {
                // 主代理 → CF Worker 都失败 → 兜底源站直连。该级仅对国内可直连域有效：国外台 native 直连
                // 基本不可达（被墙/连接超时），多挂一级只会白等一轮。
                // 注：此处不因「直连失败表里有记录」而跳过——表只用于决定"起步用哪个出口"，
                // 全部代理出口都失败时直连仍值得一试（与 Web 端出口链语义一致），
                // 否则一次网络抖动就会把 host 锁死在代理出口 7 天。
                if (fallbackOriginalUrl != null && isDomesticStreamUrl(fallbackOriginalUrl)) {
                    // 与 WebView 端 getAudioUrl Mixed Content 防护对称：直连原 URL 是明文 http 时升级 https
                    String domesticDirect = fallbackOriginalUrl.startsWith("http://")
                            ? fallbackOriginalUrl.replace("http://", "https://")
                            : fallbackOriginalUrl;
                    Log.d(TAG, "🔄 降级到源站直连: " + domesticDirect);
                    return domesticDirect;
                }
            }
        }
        // 无更多容灾
        fallbackUrlIndex = 0; // 重置供下次播放使用
        return null;
    }

    /**
     * 通知 JS 层播放状态变化（通知栏/锁屏/耳机控制后，页面迷你播放栏与浮动播放页保持同步）。
     * 必须在主线程调用 evaluateJavascript，否则可能失败。
     * JS 侧 window._onNativePlaybackState 内部幂等：与当前 UI 一致时直接忽略。
     */
    private void notifyJsPlaybackState(final boolean playing) {
        final String js = "javascript:(function(){try{var f=window._onNativePlaybackState;" +
                "if(typeof f==='function'){f(" + playing + ");}}catch(e){}})();";
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            android.webkit.WebView wv = com.globalbreeze.radio.MainActivity.getMainWebView();
            if (wv != null) {
                try { wv.evaluateJavascript(js, null); } catch (Exception ignored) {}
            }
        });
    }

    // ====== Native stall 看门狗实现 ======

    /** 进入缓冲时启动看门狗：停滞超时后推进容灾链，避免无限 BUFFERING 假死 */
    private void scheduleStallWatchdog() {
        cancelStallWatchdog();
        if (player == null) return;
        if (stallWatchdogHandler == null) {
            stallWatchdogHandler = new Handler(Looper.getMainLooper());
        }
        // 起播窗口：FOREIGN_HLS_HOSTS 直连优先用 8s（TCP 挂起型），其余用 20s
        final long timeout = playbackEverReady ? STALL_WATCHDOG_RESUME_MS
                : ((mainUrlIsDirect && isForeignHlsHost(fallbackOriginalUrl))
                        ? STALL_WATCHDOG_STARTUP_FOREIGN_MS : STALL_WATCHDOG_STARTUP_MS);
        final int gen = playbackGeneration;
        stallWatchdogRunnable = new Runnable() {
            @Override
            public void run() {
                // 播放代数已变（用户切台/已降级）或已离开缓冲态 → 废弃本次触发
                if (player == null || playbackGeneration != gen) return;
                try {
                    if (player.getPlaybackState() != Player.STATE_BUFFERING) return;
                } catch (Exception e) { return; }
                Log.w(TAG, "⏱️ 看门狗: 缓冲停滞 >" + timeout + "ms，主动降级/重试 (fallbackIdx=" + fallbackUrlIndex + ")");
                logToFile("⏱️ 看门狗: 缓冲停滞 >" + timeout + "ms，主动降级/重试 (fallbackIdx=" + fallbackUrlIndex + ")");
                // 【2026-09-26】直连出口停滞（多为被墙 TCP 挂起）→ 记入直连失败表，
                // 与 Web 端 player-core.js 启动看门狗 brMarkDirectFailed 的行为对齐
                if (currentAttemptIsDirect && fallbackOriginalUrl != null) {
                    DirectFailHosts.markFailed(RadioService.this, fallbackOriginalUrl);
                }
                playbackRetryCount = 0; // 每个 URL 独立重试预算
                String nextUrl = getNextFallbackUrl();
                if (nextUrl != null) {
                    String disp = nextUrl.substring(0, Math.min(nextUrl.length(), 120));
                    Log.w(TAG, "🔄 看门狗容灾降级: " + disp);
                    logToFile("🔄 看门狗容灾降级[" + fallbackUrlIndex + "]: " + disp);
                    startPlayback(nextUrl, currentBufferLevel);
                } else {
                    handleAllFallbacksFailed();
                }
            }
        };
        stallWatchdogHandler.postDelayed(stallWatchdogRunnable, timeout);
    }

    /** 启动自动暂停探测（每 5s）：READY/ENDED 但 isPlaying()==false 且非用户暂停 → 疑似焦点丢失静默暂停 */
    private void scheduleAutoPauseCheck() {
        cancelAutoPauseCheck();
        if (stallWatchdogHandler == null) {
            stallWatchdogHandler = new Handler(Looper.getMainLooper());
        }
        autoPauseCheckRunnable = new Runnable() {
            @Override
            public void run() {
                if (player != null) {
                    try {
                        int state = player.getPlaybackState();
                        if (!userPauseActive && !player.isPlaying()
                                && (state == Player.STATE_READY || state == Player.STATE_ENDED)) {
                            if (!autoPauseSynced) {
                                autoPauseSynced = true;
                                Log.w(TAG, "⏸️ 自动暂停探测: READY 但未播放且非用户暂停（疑似音频焦点丢失）→ 同步通知/JS 为暂停态");
                                logToFile("⏸️ 自动暂停探测: READY 但未播放且非用户暂停（疑似音频焦点丢失）→ 同步通知/JS 为暂停态");
                                updateNotificationAndSession(false);
                                notifyJsPlaybackState(false);
                            }
                        } else {
                            autoPauseSynced = false;
                        }
                    } catch (Exception e) { /* 忽略瞬时异常，下一轮再查 */ }
                }
                if (player != null) {
                    stallWatchdogHandler.postDelayed(this, 5000);
                }
            }
        };
        stallWatchdogHandler.postDelayed(autoPauseCheckRunnable, 5000);
    }

    /** 取消自动暂停探测（停止/销毁时调用） */
    private void cancelAutoPauseCheck() {
        if (autoPauseCheckRunnable != null) {
            if (stallWatchdogHandler != null) stallWatchdogHandler.removeCallbacks(autoPauseCheckRunnable);
            autoPauseCheckRunnable = null;
        }
        autoPauseSynced = false;
    }

    /** 取消看门狗计时（READY/停止/销毁时调用） */
    private void cancelStallWatchdog() {
        if (stallWatchdogRunnable != null) {
            if (stallWatchdogHandler != null) {
                stallWatchdogHandler.removeCallbacks(stallWatchdogRunnable);
            }
            stallWatchdogRunnable = null;
        }
    }

    /** 完全重置看门狗（切台/新播放时调用） */
    private void resetStallWatchdog() {
        cancelStallWatchdog();
        if (stallWatchdogHandler != null) {
            stallWatchdogHandler.removeCallbacksAndMessages(null);
        }
        playbackEverReady = false;
    }

    /** 全链路容灾均失败：转停止态 + 通知 JS（页面不再停留在"假播放中"） */
    private void handleAllFallbacksFailed() {
        Log.e(TAG, "❌ 所有播放尝试均失败，无可用容灾URL");
        logToFile("❌ 所有播放尝试均失败，无可用容灾URL");
        cancelStallWatchdog();
        updateNotificationAndSession(false);
        notifyJsPlaybackState(false);
        notifyJsPlaybackFailed();
        scheduleFailedRecovery();
    }

    /** 通知 JS 全链路播放失败（JS 侧做最后一次出口切换尝试 / UI 反馈）。 */
    private void notifyJsPlaybackFailed() {
        final String js = "javascript:(function(){try{var f=window._onNativePlaybackFailed;" +
                "if(typeof f==='function'){f();}}catch(e){}})();";
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            android.webkit.WebView wv = com.globalbreeze.radio.MainActivity.getMainWebView();
            if (wv != null) {
                try { wv.evaluateJavascript(js, null); } catch (Exception ignored) {}
            }
        });
    }

    /** 全链失败自愈回退间隔（ms）：60s → 120s → 300s → 600s（之后恒 600s） */
    private static final long[] FAILED_RECOVERY_DELAYS_MS = {60000L, 120000L, 300000L, 600000L};

    /**
     * 全链失败后的低频自愈：流是临时断了（源站故障 / 出口空窗 / 网络抖动），
     * 但用户意图是"继续听" → 按回退间隔重放整条容灾链，直到恢复。
     * 作废条件：切台（播放代数变化）/ 用户主动暂停 / 显式 stop。
     */
    private void scheduleFailedRecovery() {
        cancelFailedRecovery();
        if (lastMainExitUrl == null) return;   // 无主出口可重放（异常态）
        final int gen = playbackGeneration;
        final int idx = recoveryDelayIdx;
        long delay = FAILED_RECOVERY_DELAYS_MS[Math.min(idx, FAILED_RECOVERY_DELAYS_MS.length - 1)];
        recoveryDelayIdx++;
        Log.w(TAG, "🔁 自愈调度: " + (delay / 1000) + "s 后重放整条容灾链（回退档 " + (idx + 1) + "）");
        logToFile("🔁 自愈调度: " + (delay / 1000) + "s 后重放整条容灾链（回退档 " + (idx + 1) + "）");
        failedRecoveryRunnable = new Runnable() {
            @Override
            public void run() {
                failedRecoveryRunnable = null;
                if (playbackGeneration != gen) return;   // 已切台/新播放开始 → 旧自愈作废
                if (userPauseActive) return;             // 用户已接管
                String disp = lastMainExitUrl.substring(0, Math.min(80, lastMainExitUrl.length()));
                Log.w(TAG, "🔁 自愈: 重放整条容灾链（主出口 " + disp + "）");
                logToFile("🔁 自愈: 重放整条容灾链（主出口 " + disp + "）");
                try {
                    play(lastMainExitUrl, currentStationName, currentStationIcon, lastPlayDelayMs);
                } catch (Exception e) {
                    Log.e(TAG, "🔁 自愈异常: " + e.getMessage());
                    logToFile("🔁 自愈异常: " + e.getMessage());
                    scheduleFailedRecovery();
                }
            }
        };
        new Handler(Looper.getMainLooper()).postDelayed(failedRecoveryRunnable, delay);
    }

    /** 取消自愈（stop / 用户接管时调用） */
    private void cancelFailedRecovery() {
        if (failedRecoveryRunnable != null) {
            new Handler(Looper.getMainLooper()).removeCallbacks(failedRecoveryRunnable);
            failedRecoveryRunnable = null;
        }
    }

    /** 国外 HLS 源站白名单判定：真源 AudioInterface.FOREIGN_HLS_HOSTS（2026-09-27 收敛，
     *  原先本类持有一份副本，存在与真源漂移的风险，故改为直接委托）。
     *  命中此名单的台走【直连优先】（2026-09-25 三出口实测结论），容灾链 [直连 → 主代理]；
     *  起播看门狗相应收敛到 8s（直连被墙时表现为 TCP 挂起，无错误回调）。 */
    private boolean isForeignHlsHost(String url) {
        return AudioInterface.isForeignHlsHost(url);
    }

    /** 国内可直连域名判定：真源 AudioInterface.DOMESTIC_DIRECT_HOSTS（2026-09-27 收敛，
     *  原先本类持有一份副本，正是 814/816 两次「改一处漏一处」的事故来源，故改为直接委托）。
     *  native 源站直连仅对这些域名有意义；其余（国外）一律跳过直连容灾级。
     *  （qingting.fm 为何不在表内，见 AudioInterface.DOMESTIC_DIRECT_HOSTS 注释） */
    private boolean isDomesticStreamUrl(String url) {
        return AudioInterface.isDomesticDirectHost(url);
    }

    public void pause() {
        if (player != null) {
            userPauseActive = true;
            cancelFailedRecovery();   // 用户接管：取消可能挂着的低频自愈
            player.pause();
            // 【code790】暂停即结算：先把本片段累加进 playedMs，再按真实播放时长上报本次会话，
            // 避免「暂停后挂钟继续跑」被计入时长（原实现要到 stop() 才结算）。
            accruePlayedMs();
            updateNotificationAndSession(false);
            notifyJsPlaybackState(false);
            reportListeningHistory();
            // 1675：暂停即结束本次「播放事件」→ 清掉封顶，下次播放（含恢复播放）重新起算
            clearListenCap(getApplicationContext());
            Log.d(TAG, "⏸️ 暂停");
        }
    }

    public void resume() {
        if (player != null) {
            userPauseActive = false;
            player.play();
            // 【code790】会话已在暂停时结算 → 恢复播放视为新会话，重新开始计时与上报
            if (currentStationId != null && playStartTime <= 0) {
                playStartTime = System.currentTimeMillis();
                playedMs = 0;
                playSegmentStartMs = 0;
                logToFile("📊 恢复播放，重开收听会话: " + currentStationId);
            }
            // 1675：恢复播放 = 新播放事件 → 重新挂 2 小时封顶
            armListenCap(getApplicationContext());
            capPauseActive = false;
            updateNotificationAndSession(true);
            notifyJsPlaybackState(true);
            Log.d(TAG, "▶️ 恢复播放");
            // 确保定时器已启动（防止暂停期间定时器被意外清除）
            if (playStartTime > 0 && autoReportHandler == null) {
                startAutoReportTimer();
            }
        }
    }

    // ====== 1675 单台连续收听上限（封顶）======

    /** 播放事件开始（起播 / 播放中切台 / 恢复播放）→ 封顶 = now + 配置分钟数。 */
    void armListenCap(Context c) {
        int min = WidgetStateStore.getListenCapMinutes(c);
        if (min <= 0) {
            WidgetStateStore.saveCapEnd(c, 0L);
        } else {
            WidgetStateStore.saveCapEnd(c, System.currentTimeMillis() + min * 60000L);
        }
        // 闹钟按 min(手动, 封顶) 重排；手动定时的 mm:ss 滴答由 applySleepTimer 内部处理
        long eff = WidgetStateStore.effectiveStopEnd(c);
        RadioWidgetProvider.applySleepTimer(c, eff);
        Log.d(TAG, "⏳ 封顶起算 " + min + " 分钟，实际停播剩余 "
                + (eff > 0 ? (eff - System.currentTimeMillis()) / 1000 + "s" : "无"));
    }

    /** 播放事件结束（暂停 / 停止 / 离开）→ 清封顶，只留手动定时。 */
    void clearListenCap(Context c) {
        WidgetStateStore.saveCapEnd(c, 0L);
        long eff = WidgetStateStore.effectiveStopEnd(c);
        RadioWidgetProvider.applySleepTimer(c, eff);
        Log.d(TAG, "⏳ 封顶清除，剩余手动定时 "
                + (eff > 0 ? (eff - System.currentTimeMillis()) / 1000 + "s" : "无"));
    }

    /**
     * 封顶到点：暂停播放 + 把播放通知切成「已暂停 · 继续播放」（点击续听并重新计 2 小时）。
     * 不清除手动定时——用户设的定时仍然有效。
     */
    private void onListenCapReached() {
        int min = WidgetStateStore.getListenCapMinutes(this);
        logToFile("⏳ 单台连续收听到达上限 " + min + " 分钟，暂停播放");
        Log.d(TAG, "⏳ 封顶到点，暂停播放（" + min + " 分钟）");
        // 先置标志再 pause()：pause() 内部的 updateNotificationAndSession 会重建通知，
        // 那时就要带上「继续播放」按钮与原因文案。
        capPauseActive = true;
        pause();
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
                logToFile("✅ 封顶暂停：WakeLock 已释放");
            }
        } catch (Exception e) {
            Log.w(TAG, "封顶暂停释放 WakeLock 失败: " + e.getMessage());
        }
    }

    /**
     * 停止播放器但不释放前台通知 / WakeLock。
     * 用于切台场景：保留 foreground 状态避免 Android 12+ IllegalStateException。
     */
    private void stopPlayer() {
        stopPlayer(false);
    }

    /**
     * @param forStationSwitch true = 换台重建播放器（字幕采集不断流，只切音频源）；
     *                         false = 真正停止播放（字幕采集一起停）。
     *
     * 用户 2026-11-24 指定：换台时音频不暂停、字幕采集不中断，只把音频源切到新电台。
     * 之前这里无条件 stopFromService()，换台要等前端 700ms 重启，音频源有断档。
     */
    private void stopPlayer(boolean forStationSwitch) {
        // 停止时清掉 stall 看门狗，避免残留计时器在停播/销毁后误触发
        resetStallWatchdog();
        cancelAutoPauseCheck();

        // 端侧字幕：换台 → 切源不断流；真停止 → 清采集避免会话悬挂/PCM 串台
        try {
            LocalSubtitleBridge subBridge = MainActivity.getLocalSubtitleBridge();
            if (subBridge != null) {
                if (forStationSwitch) subBridge.onStationChanged();
                else subBridge.stopFromService();
            }
        } catch (Exception ignored) {}

        if (player != null) {
            try {
                player.stop();
                player.release();
            } catch (Exception e) {
                Log.e(TAG, "stopPlayer error: " + e.getMessage());
            }
            player = null;
        }
        currentUrl = null;
        // 【code790】播放器已停 → 丢弃当前片段（会话此时已由 stop()/JS 侧结算，不应再累加）
        playSegmentStartMs = 0;
        Log.d(TAG, "⏹️ 播放器已停止（保留前台通知）");
    }

    public void stop() {
        logToFile("⏹️ stop() 调用");
        cancelFailedRecovery();
        // 先停止自动上报定时器
        stopAutoReportTimer();
        reportListeningHistory(); // 上报收听记录
        stopPlayer();
        notifyJsPlaybackState(false); // 通知栏/锁屏"停止"后同步页面 UI
        // stop() 不经过 updateNotificationAndSession（ACTION_EXIT/onDestroy 都走这里），
        // 必须单独清播放态，否则服务停止后桌面小部件均衡器仍亮、图标停在「暂停」。
        try {
            WidgetStateStore.savePlayIntent(getApplicationContext(), false);
        } catch (Throwable t) {
            Log.w(TAG, "stop 播放态落盘失败: " + t);
        }

        // 1675：停止 = 播放事件结束 → 清封顶（手动定时保留），并撤掉续听提示
        clearListenCap(getApplicationContext());
        capPauseActive = false;

        // 释放 WakeLock
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
            Log.d(TAG, "✅ WakeLock 已释放");
            logToFile("✅ WakeLock 已释放");
        }

        // Android 12+ 在 Service 已停止后调用 stopForeground 会抛 IllegalStateException
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception e) {
            Log.w(TAG, "stopForeground 失败（Service 可能已销毁）: " + e.getMessage());
        }
        try {
            notificationManager.cancel(NOTIFICATION_ID);
        } catch (Exception e) {
            Log.w(TAG, "cancel 通知失败: " + e.getMessage());
        }
        Log.d(TAG, "⏹️ 完全停止并释放");
    }

    // ====== 上一首 / 下一首（通知栏 & 耳机控制） ======
    private void skipNext() {
        Log.d(TAG, "⏭️ 下一首");
        logToFile("⏭️ 下一首");
        // 优先走原生选台（持有当前视图有序列表 + 已解析播放 URL，黑屏即时生效，不依赖 WebView）
        if (com.globalbreeze.radio.AudioInterface.attemptNativeSkip(true)) {
            return;
        }
        // 列表未就绪时退回 WebView 桥接（前台即时；黑屏走命令队列轮询后备）
        com.globalbreeze.radio.AudioInterface.setPendingMediaCommand("skip_next");
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            WebView wv = com.globalbreeze.radio.MainActivity.getMainWebView();
            if (wv != null) {
                wv.evaluateJavascript("javascript:window.playNextStation()", null);
            }
        });
    }

    private void skipPrevious() {
        Log.d(TAG, "⏮️ 上一首");
        logToFile("⏮️ 上一首");
        // 优先走原生选台
        if (com.globalbreeze.radio.AudioInterface.attemptNativeSkip(false)) {
            return;
        }
        // 列表未就绪时退回 WebView 桥接
        com.globalbreeze.radio.AudioInterface.setPendingMediaCommand("skip_prev");
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            WebView wv = com.globalbreeze.radio.MainActivity.getMainWebView();
            if (wv != null) {
                wv.evaluateJavascript("javascript:window.playPreviousStation()", null);
            }
        });
    }

    /**
     * 线程安全的 isPlaying() — 确保从主线程访问 ExoPlayer
     * 因为 @JavascriptInterface 可能从 WebView 线程调用
     */
    public boolean isPlaying() {
        if (player == null) return false;
        // 如果已在主线程，直接查询
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return player.isPlaying();
        }
        // 从其他线程访问：用 CountDownLatch 同步到主线程
        final AtomicBoolean result = new AtomicBoolean(false);
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    result.set(player != null && player.isPlaying());
                } catch (Exception e) {
                    Log.w(TAG, "isPlaying 查询异常: " + e.getMessage());
                } finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            // 超时则返回 false
        }
        return result.get();
    }

    /**
     * 线程安全的「播放意图」查询 —— 读 ExoPlayer.getPlayWhenReady()。
     *
     * 与 isPlaying() 的区别：isPlaying() 在 buffering/preparing 阶段为 false，
     * 桌面小组件点击起播后立刻刷新图标会误显示成「播放」（用户看到的「状态反了」）；
     * playWhenReady 反映用户意图，起播瞬间即为 true、暂停后为 false，
     * 正是小部件图标该跟随的值。
     */
    public boolean isPlayIntent() {
        if (player == null) return false;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try { return player.getPlayWhenReady(); } catch (Exception e) { return false; }
        }
        final AtomicBoolean result = new AtomicBoolean(false);
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    result.set(player != null && player.getPlayWhenReady());
                } catch (Exception e) {
                    Log.w(TAG, "isPlayIntent 查询异常: " + e.getMessage());
                } finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            // 超时则返回 false
        }
        return result.get();
    }

    /**
     * 线程安全的 getPlayerState — 返回 "playing"/"paused"/"idle"/"buffering"
     */
    public String getPlayerState() {
        if (player == null) return "idle";
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return getPlayerStateInternal();
        }
        final String[] result = new String[]{"unknown"};
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    result[0] = getPlayerStateInternal();
                } catch (Exception e) {
                    result[0] = "error:" + e.getMessage();
                } finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            return "timeout";
        }
        return result[0];
    }

    private String getPlayerStateInternal() {
        if (player == null) return "no_player";
        int state = player.getPlaybackState();
        switch (state) {
            case Player.STATE_IDLE: return "idle";
            case Player.STATE_BUFFERING: return "buffering";
            case Player.STATE_READY: return player.isPlaying() ? "playing" : "paused";
            case Player.STATE_ENDED: return "ended";
            default: return "state_" + state;
        }
    }

    public void setVolume(float volume) {
        if (player == null) return;

        // ExoPlayer 标准 setVolume（clamp 到 0~1）
        // 增益补偿已由 GainAudioProcessor 处理，此处只控制用户音量（0~1 范围）
        player.setVolume(Math.max(0f, Math.min(1.0f, volume)));
    }

    /**
     * 设置 GainAudioProcessor 的增益值 (dB)。
     * 由 JS 侧在切台时调用，基于服务器测量的 gain_db。
     *
     * @param gainDb 增益分贝值，例如 +2.4 放大，-4.1 衰减
     */
    public void setGainDb(float gainDb) {
        if (gainAudioProcessor != null) {
            gainAudioProcessor.setGainDb(gainDb);
            logToFile("🎚️ GainAudioProcessor setGainDb=" + gainDb + "dB");
        } else {
            Log.w(TAG, "gainAudioProcessor 未初始化，忽略 setGainDb(" + gainDb + ")");
            logToFile("⚠️ gainAudioProcessor 未初始化，忽略 setGainDb(" + gainDb + ")");
        }
    }

    /**
     * 启用/禁用 GainAudioProcessor 的 AGC 自动增益控制。
     * 当电台无预置响度数据时，JS 侧可调用此方法启用 AGC，
     * 让处理器在 PCM 层面自动测量 RMS 并动态调节增益。
     *
     * @param enable true 启用 AGC，false 禁用（恢复增益 1.0）
     */
    public void enableAGC(boolean enable) {
        if (gainAudioProcessor != null) {
            gainAudioProcessor.enableAGC(enable);
            logToFile("🎚️ GainAudioProcessor enableAGC=" + enable);
        } else {
            Log.w(TAG, "gainAudioProcessor 未初始化，忽略 enableAGC(" + enable + ")");
            logToFile("⚠️ gainAudioProcessor 未初始化，忽略 enableAGC(" + enable + ")");
        }
    }

    /**
     * 重置 GainAudioProcessor 增益为 1.0（无增益）。
     * 由 JS 侧在切台时调用。
     */
    public void resetGain() {
        if (gainAudioProcessor != null) {
            gainAudioProcessor.resetGain();
            logToFile("🎚️ GainAudioProcessor resetGain");
        }
    }

    // ====== 更新应用名（通知栏 + 锁屏） ======
    private void updateAppName() {
        if (!isPlaying()) return; // 没播放时不需要更新
        updateMediaMetadata();
        Notification notification = buildNotification();
        notificationManager.notify(NOTIFICATION_ID, notification);
    }

    /**
     * 通知栏/锁屏副标题：优先显示 EPG 节目信息，无则显示 App 名。
     */
    private String getNotificationSubText() {
        // 1675：封顶到点暂停时，副标题改成明确的原因说明。
        // ⚠️ 为什么不用独立通知：Android 13+ 的普通通知需要 POST_NOTIFICATIONS 运行时权限，
        // 本应用未申请/未授予（真机实测 granted=false），独立通知会被系统**静默丢弃**，
        // 而前台服务通知豁免该权限——所以「继续播放」必须挂在播放通知自身这条上。
        if (capPauseActive) return "已暂停：单台连续收听已达上限，点「继续播放」可续听";
        if (currentSubtitle != null && !currentSubtitle.isEmpty()) {
            return currentSubtitle;
        }
        return currentAppName;
    }

    // ====== MediaSession 元数据 & 状态 ======
    private void updatePlaybackState(int state) {
        long actions = PlaybackStateCompat.ACTION_PLAY_PAUSE
                | PlaybackStateCompat.ACTION_STOP
                | PlaybackStateCompat.ACTION_SKIP_TO_NEXT
                | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS;
        if (state == PlaybackStateCompat.STATE_PLAYING) {
            actions |= PlaybackStateCompat.ACTION_PAUSE;
        } else {
            actions |= PlaybackStateCompat.ACTION_PLAY;
        }
        mediaSession.setPlaybackState(new PlaybackStateCompat.Builder()
                .setState(state, 0, 1.0f)
                .setActions(actions)
                .build());
    }

    // ====== 通知 ======
    // 占位通知（Service 启动但未播放时显示，防止 Android 12+ 杀掉 Service）
    private Notification buildPlaceholderNotification() {
        Bitmap icon = getAppFallbackIcon();
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_radio)
                .setContentTitle(currentAppName)
                .setContentText("准备播放...")
                .setContentIntent(PendingIntent.getActivity(this, 0,
                        getPackageManager().getLaunchIntentForPackage(getPackageName()),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW);
        if (icon != null) builder.setLargeIcon(icon);
        return builder.build();
    }

    private Notification buildNotification() {
        return buildNotificationWithIcon(null);
    }

    private Notification buildNotificationWithIcon(Bitmap customIcon) {
        boolean playing = isPlaying();
        updatePlaybackState(playing
                ? PlaybackStateCompat.STATE_PLAYING
                : PlaybackStateCompat.STATE_PAUSED);

        // 使用标准通知布局（避免自定义 RemoteViews 在 Android 12+ 渲染不稳定）
        NotificationCompat.Builder builder = new NotificationCompat.Builder(
                this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_radio)
                .setContentTitle(currentStationName != null ? currentStationName : "寰宇听风")
                .setContentText(getNotificationSubText())
                .setStyle(new MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2)
                        .setShowCancelButton(true)
                        .setCancelButtonIntent(
                                PendingIntent.getService(this, 2,
                                        new Intent(this, RadioService.class).setAction(ACTION_STOP),
                                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)))
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW);

        // 大图标（通知栏展开 + 锁屏）— 优先电台图标，降级 App 图标
        Bitmap icon = customIcon;
        // 【1589】加 isRecycled 守卫：位图现由 stationIconCache 持有、不再主动 recycle，
        // 但系统在极端低内存下仍可能回收，直接塞给 setLargeIcon 会抛
        // "Canvas: trying to use a recycled bitmap" 或画出空白。回收态按"无图"处理。
        if (icon == null && currentStationIconBitmap != null && !currentStationIconBitmap.isRecycled()) {
            icon = currentStationIconBitmap;
        }
        if (icon == null && currentStationIcon != null && !currentStationIcon.isEmpty()) {
            // 未缓存 → 触发异步加载（加载完成后自动刷新通知）
            loadIconFromUrlSafe(currentStationIcon);
        }
        if (icon == null) {
            icon = getAppFallbackIcon();
        }
        if (icon != null) {
            // 【修复】大图标按正方形渲染：先等比缩放到长边 ≤128，再居中补成正方形，
            // 避免非正方形台标（如 128x82 宽幅 logo）在展开大窗被拉伸/裁剪。
            icon = fitSquareCenter(icon, MEDIA_ARTWORK_MAX);
            builder.setLargeIcon(icon);
        }

        // 操作按钮
        // 点击通知 → 回到 App
        Intent openIntent = getPackageManager()
                .getLaunchIntentForPackage(getPackageName());
        PendingIntent openPendingIntent = PendingIntent.getActivity(
                this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        builder.setContentIntent(openPendingIntent);

        // 上一首
        builder.addAction(new NotificationCompat.Action(
                android.R.drawable.ic_media_previous, "上一首",
                PendingIntent.getService(this, 4,
                        new Intent(this, RadioService.class).setAction(ACTION_SKIP_PREVIOUS),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));
        // 1675 封顶暂停态：「继续播放」放在第一个动作位（compact view 也可见），
        // 点击 = RESUME，resume() 内会重新起算封顶。
        if (capPauseActive) {
            builder.addAction(new NotificationCompat.Action(
                    android.R.drawable.ic_media_play, "继续播放",
                    PendingIntent.getService(this, 6,
                            new Intent(this, RadioService.class).setAction(ACTION_RESUME),
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));
        }
        // 播放/暂停
        builder.addAction(new NotificationCompat.Action(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放",
                PendingIntent.getService(this, 1,
                        new Intent(this, RadioService.class).setAction(ACTION_PLAY_PAUSE),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));
        // 下一首
        builder.addAction(new NotificationCompat.Action(
                android.R.drawable.ic_media_next, "下一首",
                PendingIntent.getService(this, 5,
                        new Intent(this, RadioService.class).setAction(ACTION_SKIP_NEXT),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));
        // 停止
        builder.addAction(new NotificationCompat.Action(
                android.R.drawable.ic_media_ff, "停止",
                PendingIntent.getService(this, 2,
                        new Intent(this, RadioService.class).setAction(ACTION_STOP),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));
        // 退出
        builder.addAction(new NotificationCompat.Action(
                android.R.drawable.ic_menu_close_clear_cancel, "退出",
                PendingIntent.getActivity(this, 3,
                        new Intent(this, ExitConfirmActivity.class),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)));

        return builder.build();
    }

    private void updateNotificationAndSession(boolean playing) {
        // 权威播放态落盘：所有播放态变化（App 点播/暂停、锁屏、耳机、通知栏、切台）
        // 都汇到本方法，这里写入后桌面小部件即使 Service 单例未就位也能读到正确状态。
        // 必须先写再 refreshAllWidgets，否则 widget 读到旧值。
        try {
            WidgetStateStore.savePlayIntent(getApplicationContext(), playing);
        } catch (Throwable t) {
            Log.w(TAG, "播放态落盘失败(不影响播放): " + t);
        }
        updatePlaybackState(playing
                ? PlaybackStateCompat.STATE_PLAYING
                : PlaybackStateCompat.STATE_PAUSED);
        Notification notification = buildNotification();
        notificationManager.notify(NOTIFICATION_ID, notification);
        // 桌面小部件播放图标同步：这是所有播放态变化的统一出口
        // （App 内点播/暂停、锁屏、耳机、通知栏都汇到这里）。
        try {
            RadioWidgetProvider.refreshAllWidgets(getApplicationContext());
            // 1674：播放中起「小组件分钟 tick」（每整分刷一次，日常时钟与手机同步），
            // 暂停/停止即撤——不播放不刷，零开销。
            if (playing) startWidgetMinuteTick(); else stopWidgetMinuteTick();
        } catch (Throwable t) {
            Log.w(TAG, "刷新小部件失败: " + t);
        }
    }

    /**
     * App 兜底图标（电台图标未就绪时用）：解码一次后缓存复用，并等比缩放至最大 128px。
     * 注意：R.mipmap.ic_launcher 在 Android 8+ 是自适应图标 XML，
     * BitmapFactory.decodeResource() 会返回 null，必须用 _foreground。
     * 本方法主要在主线程调用（通知构建 / 锁屏 metadata）；updateAppName() 可能来自
     * JS bridge 线程，故对缓存读写加锁，避免并发解码与脏读。
     */
    private synchronized Bitmap getAppFallbackIcon() {
        if (appFallbackIcon != null && !appFallbackIcon.isRecycled()) {
            return appFallbackIcon;
        }
        Bitmap bmp = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher_foreground);
        if (bmp == null) {
            Log.e(TAG, "ic_launcher_foreground decode failed, trying drawable");
            bmp = BitmapFactory.decodeResource(getResources(), R.drawable.ic_launcher_foreground);
        }
        if (bmp == null) return null;
        bmp = scaleToFit(bmp, 128);
        appFallbackIcon = bmp;
        return appFallbackIcon;
    }
    /**
     * 等比缩放图标：fit inside maxSide x maxSide，保持宽高比不 deform。
     */
    private static Bitmap scaleToFit(Bitmap src, int maxSide) {
        if (src == null) return null;
        int w = src.getWidth();
        int h = src.getHeight();
        if (w <= maxSide && h <= maxSide) return src;
        float ratio = (float) maxSide / Math.max(w, h);
        int newW = Math.max(1, Math.round(w * ratio));
        int newH = Math.max(1, Math.round(h * ratio));
        return Bitmap.createScaledBitmap(src, newW, newH, true);
    }

    /**
     * 【修复】等比缩放并居中补成正方形（透明补边），保证不变形、不裁剪。
     *
     * 通知栏大图标与锁屏/媒体卡封面在 SystemUI 里都是按「正方形」渲染的：非正方形源图
     * 在展开大窗/媒体卡会被拉伸或居中裁剪，表现为「小窗正常、大窗拉伸失控/看不完整」。
     * 这里先把源图等比缩放到长边不超过 maxSide，再居中画到 side×side 的画布上，
     * 让三个渲染面（通知小窗 / 通知大窗 / 锁屏封面）拿到同一张不变形的正方形位图。
     * 已是正方形则原样返回，避免无谓拷贝。
     */
    // 媒体封面（通知大窗/锁屏媒体卡）的目标画布上限。
    // 【口径】384×384 ARGB = 576KB：既明显大于小窗图标（部分厂商 SystemUI 按位图
    // 固有像素渲染大窗封面，给 256 会渲染得跟小窗差不多大），又必须低于 Binder
    // 单次事务 1MB 上限（512×512 ARGB 恰好 1MB，必抛 TransactionTooLargeException，
    // 表现为图标到不了通知栏、全部退回 APP 兜底图标）。
    public static final int MEDIA_ARTWORK_MAX = 384;

    public static Bitmap fitSquareCenter(Bitmap src, int maxSide) {
        if (src == null) return null;
        int w = src.getWidth();
        int h = src.getHeight();
        if (w <= 0 || h <= 0) return src;
        // 内容长边目标 = 画布 95%：允许放大（等比，宽高比不变 → 不会变形）。
        // 小图不放大时只占画布 ~20%，SystemUI 大窗会把位图整张渲染，图标就只剩小窗大小；
        // 尺寸观感必须以窗口为准，插值模糊只能靠服务端源图质量改善。
        int target = Math.max(1, Math.round(maxSide * 0.95f));
        float ratio = (float) target / Math.max(w, h);
        int dw = Math.max(1, Math.round(w * ratio));
        int dh = Math.max(1, Math.round(h * ratio));
        Bitmap scaled = (dw == w && dh == h)
                ? src : Bitmap.createScaledBitmap(src, dw, dh, true);
        Bitmap out = Bitmap.createBitmap(maxSide, maxSide, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawBitmap(scaled, (maxSide - dw) / 2f, (maxSide - dh) / 2f,
                new Paint(Paint.FILTER_BITMAP_FLAG));
        if (scaled != src) scaled.recycle();
        return out;
    }



    // ================================================================

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        stop();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        // 清理蓝牙 media button 注册
        AudioManager audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audioManager != null && mMediaButtonPendingIntent != null) {
            try {
                audioManager.unregisterMediaButtonEventReceiver(mMediaButtonPendingIntent);
                Log.d(TAG, "✅ AudioManager 蓝牙 media button 已清理");
            } catch (Exception e) {
                Log.w(TAG, "AudioManager unregister 失败: " + e.getMessage());
            }
            mMediaButtonPendingIntent = null;
        }
        // 【1589】不再 recycle 当前图标（归 stationIconCache 持有），只断引用 + 清空缓存。
        // 服务即将销毁，缓存对象随之被 GC，无需逐张回收。
        try {
            currentStationIconBitmap = null;
            stationIconCache.evictAll();
        } catch (Exception e) { /* 不可逆，忽略 */ }
        // 关闭图标加载线程池
        if (iconLoadExecutor != null && !iconLoadExecutor.isShutdown()) {
            iconLoadExecutor.shutdownNow();
        }
        // 等待历史上报完成
        if (reportExecutor != null && !reportExecutor.isShutdown()) {
            reportExecutor.shutdown();
            try {
                reportExecutor.awaitTermination(2, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                reportExecutor.shutdownNow();
            }
        }
        instance = null;
        super.onDestroy();
        Log.d(TAG, "RadioService 已销毁");
    }

    // ====== 收听历史上报 /api/v2/me/history ======
    /** 【code790】结算当前播放片段：把片段耗时累加进 playedMs；仍在播放则从此刻无缝续算 */
    private void accruePlayedMs() {
        long now = SystemClock.elapsedRealtime();
        if (playSegmentStartMs > 0) {
            long delta = now - playSegmentStartMs;
            if (delta > 0) playedMs += delta;
        }
        // 仍在播放 → 续算；已暂停/停止 → 归零，等待下次 onIsPlayingChanged(true) 重新起算
        playSegmentStartMs = (player != null && player.isPlaying()) ? now : 0;
        if (playedMs > MAX_LISTEN_SESSION_MS) playedMs = MAX_LISTEN_SESSION_MS;
    }

    /** 【code790】本会话真实播放毫秒（含正在进行的片段），已按单会话硬上限封顶 */
    private long currentPlayedMs() {
        long total = playedMs;
        if (playSegmentStartMs > 0) {
            total += SystemClock.elapsedRealtime() - playSegmentStartMs;
        }
        if (total < 0) total = 0;
        return Math.min(total, MAX_LISTEN_SESSION_MS);
    }

    /** 【code790】结束会话：清空计时状态，防止暂停/停止后旧会话继续累加 */
    private void endListenSession() {
        playStartTime = 0;
        playedMs = 0;
        playSegmentStartMs = 0;
    }

    /**
     * 【code803】极简 JSON 字符串字面量转义。
     * 历史上报 body 长期靠手拼引号，曾被误写成多余反斜杠导致 body 非法、上报 100% 422，
     * 故此后再拼 JSON 一律走本方法，不再直接手写引号。
     */
    private static String jsonStr(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder(s.length() + 2);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') sb.append("\\\"");
            else if (c == '\\') sb.append("\\\\");
            else if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
            else sb.append(c);
        }
        sb.append('"');
        return sb.toString();
    }

    /**
     * 上报当前收听会话到服务器（仅当时长 >= 30s 且有有效 token 时上报）。
     * 
     * @param resetSession true=上报后重置会话（用于最终上报），false=上报但不重置（用于定时上报）
     */
    private void reportListeningHistory(boolean resetSession) {
        if (currentStationId == null || playStartTime <= 0) return;
        if (authToken == null || authToken.isEmpty()) return;

        // 【code790】按「真实播放时长」上报（不再用挂钟差值），并封顶单会话上限
        final long duration = currentPlayedMs() / 1000;
        if (duration < 30) {
            logToFile("📊 收听太短(" + duration + "s)，跳过上报");
            if (resetSession) {
                endListenSession();
            }
            return;
        }

        final String sid = currentStationId;
        final String token = authToken;
        final long dur = duration;
        // 【2026-11-23 修复】同一段连续播放必须复用同一个 session_id。
        // 原实现每次上报都现场生成随机 UUID 截 10 位，服务端（2026-11-22 起按
        // session 合并同一段连续播放）永远命中不了上一行 → 每 5 分钟的累计上报
        // 都新插一行，用户总时长按累计值成倍重复累计（实测单用户一天 32.5h）。
        // 改用会话起点时间戳：同步一次会话内恒定，playStartTime 归零即换新会话，
        // 保证「一次收听事件（用户+电台）= 一条记录」。
        final String sessionId = "n" + playStartTime;

        // 客户端版本号（versionName/versionCode）：原生后台上报此前不带版本，
        // 导致后台「客户端版本」列对安卓用户永远为空（JS 兜底被原生上报抑制）。
        String clientVersion = "";
        try {
            android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            long vc = (android.os.Build.VERSION.SDK_INT >= 28) ? pi.getLongVersionCode() : pi.versionCode;
            clientVersion = pi.versionName + "/" + vc;
        } catch (Exception ignored) {
            // 取不到版本号时保持空字符串，不影响历史上报
        }
        final String clientVer = clientVersion;

        // 仅最终上报时重置会话，定时上报不重置
        if (resetSession) {
            endListenSession();
        }

        reportExecutor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    // 【修复 code803】原实现把引号写成三反斜杠+引号，运行时 body 里每个引号前多一个反斜杠，
                    // 服务端 json.loads 直接抛 JSONDecodeError → 每条上报都被拒（HTTP 422），
                    // 而下面又无条件置 nativeReported=true 抑制了 JS 兜底上报 → 历史记录成片丢失。
                    // 改为统一走 jsonStr() 转义，杜绝再次手拼引号出错。
                    // source 统一为 "Android"（与 JS 端一致），后台播放场景不再单列 "app"
                    String json = "{\"station_id\":" + jsonStr(sid)
                            + ",\"duration\":" + dur
                            + ",\"source\":\"Android\""
                            + ",\"session_id\":" + jsonStr(sessionId)
                            + ",\"client_version\":" + jsonStr(clientVer)
                            + ",\"client\":" + jsonStr("寰宇听风") + "}";
                    logToFile("📊 上报收听历史: " + sid + " " + dur + "s");

                    java.net.URL url = new java.net.URL("https://breezeradio.com.cn/api/v2/me/history");
                    java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Content-Type", "application/json");
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                    conn.setDoOutput(true);
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);

                    java.io.OutputStream os = conn.getOutputStream();
                    os.write(json.getBytes("UTF-8"));
                    os.close();

                    int code = conn.getResponseCode();
                    logToFile("📊 历史上报完成: code=" + code);
                    conn.disconnect();

                    // 【修复 code803】只有服务端真正收下（2xx）才算「已由原生代报」，否则不能置位：
                    // 一旦置位，JS finalizeListenSession 会跳过兜底上报，一次失败就整段会话丢失
                    // （此前 422 已让 APP 端近 2 个月没有原生历史记录）。
                    if (code >= 200 && code < 300) {
                        com.globalbreeze.radio.AudioInterface.setNativeReported(true);
                    } else {
                        logToFile("⚠️ 历史上报被服务端拒绝 code=" + code + "，不置 nativeReported，交给 JS 兜底");
                    }
                } catch (Exception e) {
                    logToFile("⚠️ 历史上报失败: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                }
            }
        });
    }

    /**
     * 上报当前收听会话到服务器（仅当时长 >= 30s 且有有效 token 时上报）。
     * 上报后重置会话状态，避免重复上报。
     */
    private void reportListeningHistory() {
        reportListeningHistory(true);  // 默认行为：上报后重置会话
    }

    // 从 URL 加载图标（同步，不可在主线程调用 → NetworkOnMainThreadException）
    private Bitmap loadIconSync(String urlString) {
        java.net.HttpURLConnection conn = null;
        try {
            java.net.URL url = new java.net.URL(urlString);
            conn = (java.net.HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setDoInput(true);
            // 【修复 code782】favicon 源站需跟随跳转：countryradio.cz 的图标是明文 http
            // 302 到 https，不跟随必然拿不到图；UA 缺失也会被源站直接 403。
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", ICON_BROWSER_UA);
            conn.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
            int code = conn.getResponseCode();
            if (code != 200) {
                Log.w(TAG, "⚠️ 图标源返回 " + code + " : " + urlString);
                return null;
            }
            // 先整包读入再解码：下一步要用 inJustDecodeBounds 预读尺寸做下采样，
            // 而 HttpURLConnection 的流不可重复读取。图标体量小，限制 3MB 防被重定向到大文件。
            byte[] data = readBytesCapped(conn.getInputStream(), 3 * 1024 * 1024);
            if (data == null || data.length == 0) return null;
            // 【修复 code782】按需下采样再解码：如 Tatafo FM 的 favicon 达 1533x1533，
            // 全尺寸 ARGB_8888 解码约 9.4MB，低端机易 OOM / GC 抖动导致图标应用失败。
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, opts);
            int sample = 1;
            // 解码上限与最终封面同尺寸（256px，Binder 事务安全上限）：
            // 源位图 ≥ 输出，避免 fitSquareCenter 二次放大模糊。
            int maxEdge = Math.max(opts.outWidth, opts.outHeight);
            while (maxEdge / sample > MEDIA_ARTWORK_MAX) sample *= 2;
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(data, 0, data.length, opts);
            if (bmp != null) {
                // 【修复】统一补成正方形（等比缩放 + 居中），与通知大图标/锁屏封面的渲染口径一致
                return fitSquareCenter(bmp, MEDIA_ARTWORK_MAX);
            }
            Log.w(TAG, "⚠️ 图标解码失败（格式不支持，如 .ico/svg）: " + urlString);
        } catch (Exception e) {
            Log.w(TAG, "加载图标失败: " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    /** 读取全部字节；超过上限（说明不是图标，可能被重定向到 HTML/音频流）则放弃。 */
    private static byte[] readBytesCapped(java.io.InputStream in, int maxBytes) throws java.io.IOException {
        if (in == null) return null;
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n, total = 0;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) return null;
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    // 安全的图标加载（避免主线程网络请求崩溃）
    private Bitmap loadIconFromUrlSafe(String urlString) {
        if (urlString == null || urlString.isEmpty()) return null;
        // 在主线程上禁止网络请求，直接返回 null → 使用默认图标
        if (Looper.myLooper() == Looper.getMainLooper()) {
            Log.w(TAG, "主线程跳过网络图标加载，使用默认图标");
            // 【修复 v5.31.20/code768】同一 URL 已有在途下载时不再重复入队：
            // 线程池排队会让后到的请求干等，切台时表现为图标迟迟不更新。
            if (urlString.equals(pendingIconUrl.get())) {
                Log.d(TAG, "⏭️ 图标已在下载中，跳过重复请求: " + urlString);
                return null;
            }
            pendingIconUrl.set(urlString);
            // 【修复 6.14.17】过期判定改为 URL 匹配：代际只在 play() 时递增，预加载意图
            // 先于播放意图处理时（或通知重建路径再次触发加载时），任务快照代际恒小于当前
            // 代际 → 当前台的下载被跳过、结果被丢弃，URL 通道整体失效。
            // currentIconRequestUrl 随 play()/PRELOAD 同步更新，才是"当前电台是谁"的权威判据。
            iconLoadExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (!urlString.equals(currentIconRequestUrl)) {
                            Log.d(TAG, "⏭️ 图标已非当前请求，跳过下载: " + urlString);
                            return;
                        }
                        // 【1589】下载前先查缓存（双检）：base64 通道/别的任务可能已放入同一张图，
                        // 避免重复网络请求；命中则直接走结果落地分支。
                        Bitmap bmp = stationIconCache.get(urlString);
                        if (bmp != null && !bmp.isRecycled()) {
                            Log.d(TAG, "⚡ 背线程缓存命中，跳过下载: " + urlString);
                        } else {
                            if (bmp != null) stationIconCache.remove(urlString);
                            // 【图标下载顺序优化 2026-11-20】
                            // 旧逻辑先直连原 URL、失败才降级代理。对外网直连源（如 streemlion 这类
                            // favicon 字段为空、按 <域名>/favicon.ico 猜测的台），首次切台直连跨境/被墙/
                            // 挂起 5s 超时后才降级，图标 2–3s 才出（用户感知"卡顿"）。
                            // 新逻辑：外网源优先走腾讯云 /proxy/icon 代理（命中服务端已落盘库则 ~1s、
                            // immutable 长缓存；未落盘由服务端现抓+转 PNG+落盘，此后永久直出），失败再
                            // 回退直连原 URL。本地固化库源（breezeradio 域名的 /icons/<hash>.png）本身
                            // 直连极快且无 CORS，保持直连优先、不走代理绕路。
                            boolean isLocalLib = urlString.contains("/icons/")
                                    && urlString.toLowerCase().contains("breezeradio");
                            if (isLocalLib) {
                                bmp = loadIconSync(urlString);
                                if (bmp == null) {
                                    logToFile("🔁 本地库图标直连失败，改用腾讯云代理重试图标: " + urlString);
                                    bmp = loadIconSync(proxyUrlFor(urlString));
                                }
                            } else if (urlString.contains(ICON_PROXY_MARKER)) {
                                bmp = loadIconSync(urlString);
                            } else {
                                logToFile("☁️ 外网图标优先走腾讯云代理: " + urlString);
                                bmp = loadIconSync(proxyUrlFor(urlString));
                                if (bmp == null) {
                                    logToFile("🔁 代理取图失败，回退直连原 URL: " + urlString);
                                    bmp = loadIconSync(urlString);
                                }
                            }
                            // 【1589】成功即入缓存：同一台下次切回可同步命中、零延迟。
                            // 注意 key 用原始 urlString（代理重试成功也归到原始 URL 名下），
                            // 与 play() 里 stationIconCache.get(iconUrl) 的键保持同一口径。
                            if (bmp != null) stationIconCache.put(urlString, bmp);
                        }
                        final Bitmap result = bmp;
                        if (result == null) {
                            // 【修复 6.14.20】本台图标取图全败（直连+代理均失败）且上一台
                            // 过渡位图仍在：不能只依赖 JS 事后清图通道（JS canvas 拉图在代理
                            // 挂起时可能无限期卡住），这里在有界时间（~20s）内主动清图回落
                            // App 图标。守卫：① URL 仍为当前请求；② 当前位图不是从该 URL
                            // 加载来的（不破坏随后 base64 通道成功）；③ 位图尚未被清（避免
                            // 通知重建反复触发时重复 notify）。
                            if (urlString.equals(currentIconRequestUrl)
                                    && currentStationIconBitmap != null
                                    && !urlString.equals(currentStationIconBitmapSourceUrl)) {
                                final String failUrl = urlString;
                                new Handler(Looper.getMainLooper()).post(new Runnable() {
                                    @Override
                                    public void run() {
                                        if (!failUrl.equals(currentIconRequestUrl)) return;
                                        if (currentStationIconBitmap == null || failUrl.equals(currentStationIconBitmapSourceUrl)) return;
                                        // 【1589】不 recycle：位图归 stationIconCache 持有（见字段注释）。
                                        currentStationIconBitmap = null;
                                        currentStationIconBitmapSourceUrl = "";
                                        logToFile("🖼️ 电台图标取图全败，已清旧位图回落 App 图标: "
                                                + failUrl.substring(0, Math.min(80, failUrl.length())));
                                        notificationManager.notify(NOTIFICATION_ID, buildNotification());
                                        updateMediaMetadata();
                                    }
                                });
                            }
                            return;
                        }
                        new Handler(Looper.getMainLooper()).post(new Runnable() {
                            @Override
                            public void run() {
                                // 结果落地时 URL 仍须是"当前请求"：切台后到达的旧台结果一律丢弃
                                if (!urlString.equals(currentIconRequestUrl)) {
                                    Log.d(TAG, "⏭️ 跳过过期的图标加载: " + urlString);
                                    return;
                                }
                                applyStationIconBitmap(result, urlString);
                            }
                        });
                    } finally {
                        // 仅当自己仍是在途 URL 时才清空，避免误清后到的请求
                        pendingIconUrl.compareAndSet(urlString, null);
                    }
                }
            });
            return null;
        }
        return loadIconSync(urlString);
    }

    /** 把图标 URL 包成自家腾讯云代理地址（第一级兜底；已经是代理地址则原样返回）。 */
    private String proxyUrlFor(String iconUrl) {
        if (iconUrl == null || iconUrl.isEmpty()) return iconUrl;
        if (iconUrl.contains("/proxy/icon")) return iconUrl;
        return ICON_CLOUD_PROXY_BASE + android.net.Uri.encode(iconUrl);
    }

    /** 应用电台图标位图：同步刷新通知栏大图与锁屏 MediaSession 封面。 */
    private void applyStationIconBitmap(Bitmap iconBmp, String sourceUrl) {
        if (iconBmp == null || iconBmp.isRecycled()) return;
        // 【1589】不再回收旧位图 —— 旧位图可能仍在 stationIconCache 里（缓存命中路径会直接
        // 把缓存对象赋给 currentStationIconBitmap），回收它会让缓存留下已回收对象，
        // 下次命中即崩。位图生命周期统一交给 LruCache + GC。
        currentStationIconBitmap = iconBmp;
        currentStationIconBitmapSourceUrl = sourceUrl != null ? sourceUrl : "";
        // 入缓存（重复 put 幂等；按字节容量自动淘汰最久未用的）
        if (sourceUrl != null && !sourceUrl.isEmpty()) {
            stationIconCache.put(sourceUrl, iconBmp);
        }
        notificationManager.notify(NOTIFICATION_ID, buildNotificationWithIcon(iconBmp));
        updateMediaMetadata();
        logToFile("🖼️ 通知栏图标已更新: " + iconBmp.getWidth() + "x" + iconBmp.getHeight());
    }

    // 后台线程加载电台图标（通知栏用）
    private volatile Bitmap currentStationIconBitmap = null;
    // 当前位图来源的电台图标 URL（供"无图"清图通道区分"本台图标已加载"与"上一台残留"；""=无）
    private volatile String currentStationIconBitmapSourceUrl = "";
    // 当前请求的图标 URL（用于防止异步回调覆盖更新后的图标；""=本台无图标 URL）
    static volatile String currentIconRequestUrl = "";
    // 【修复 code782】图标代际：每次新播放/切台递增，用于作废在途任务与迟到的 base64 结果
    private volatile int iconGeneration = 0;
    // 在途图标下载 URL（同 URL 去重，避免线程池重复排队）
    private final java.util.concurrent.atomic.AtomicReference<String> pendingIconUrl =
            new java.util.concurrent.atomic.AtomicReference<>(null);

    /**
     * 【1589】电台图标内存缓存：key = 图标 URL，value = 已补成正方形的位图。
     *
     * 解决的问题（用户报「通知栏播放器上的图标变换严重滞后」）：
     *   原实现每次切台都现下载图标（connect 5s + read 5s，直连失败再走代理重试一轮，
     *   最坏约 20s），而 play() 又刻意保留上一台位图作过渡（见 play() 内注释），
     *   于是新台已开播、通知栏/锁屏/媒体卡上仍是上一台的 logo，直到下载完成才替换。
     *   JS 侧早有 window._stationIconCache（player-core.js），所以"重复的台快、首次打开慢"，
     *   原生这边完全没有缓存，正是滞后的根因。
     *
     * 命中路径：play() 里同步查一次，命中就直接 applyStationIconBitmap()，
     *   通知首次构建时就已经是新台 logo —— 零网络、零等待。
     *
     * 容量：按字节计上限 8MB。图标统一 384×384 ARGB_8888 ≈ 590KB/张，约可存 13 张，
     *   覆盖用户常在收藏里来回切的几个台绰绰有余，也不会撑爆 Service 内存。
     *
     * 归属约定（重要）：所有电台图标位图都由本缓存持有，
     *   currentStationIconBitmap 只是借用引用。因此**任何地方都不再 recycle 这些位图**——
     *   一旦回收，缓存里留下的就是已回收对象，下次命中直接抛
     *   "Canvas: trying to use a recycled bitmap" 或画出空白。
     *   淘汰交给 LruCache + GC 处理（现代 Android 不 recycle 也能正常回收）。
     */
    private final android.util.LruCache<String, Bitmap> stationIconCache =
            new android.util.LruCache<String, Bitmap>(8 * 1024 * 1024) {
                @Override
                protected int sizeOf(String key, Bitmap value) {
                    return value == null ? 0 : value.getByteCount();
                }
            };
}
