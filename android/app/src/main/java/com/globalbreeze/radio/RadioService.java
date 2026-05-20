package com.globalbreeze.radio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.widget.RemoteViews;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.cache.Cache;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;

import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;

import java.io.File;

/**
 * 寰宇听风 - 前台播放服务
 *
 * 独立于 Activity 生命周期运行，提供：
 * - ExoPlayer 后台持续播放
 * - MediaSession 锁屏控制 + 蓝牙/耳机按键
 * - 前台通知（旋转图标 + 电台名 + 播放/暂停/停止/退出）
 */
public class RadioService extends Service {
    private static final String TAG = "RadioService";
    private static final int NOTIFICATION_ID = 1001;
    private static final String CHANNEL_ID = "radio_playback";

    // ====== Intent Actions ======
    public static final String ACTION_PLAY       = "com.globalbreeze.radio.PLAY";
    public static final String ACTION_PAUSE      = "com.globalbreeze.radio.PAUSE";
    public static final String ACTION_RESUME     = "com.globalbreeze.radio.RESUME";
    public static final String ACTION_STOP       = "com.globalbreeze.radio.STOP";
    public static final String ACTION_EXIT       = "com.globalbreeze.radio.EXIT";
    public static final String ACTION_PLAY_PAUSE = "com.globalbreeze.radio.PLAY_PAUSE";
    public static final String ACTION_SET_VOLUME = "com.globalbreeze.radio.SET_VOLUME";
    public static final String ACTION_UPDATE_APP_NAME = "com.globalbreeze.radio.UPDATE_APP_NAME";

    public static final String EXTRA_URL         = "extra_url";
    public static final String EXTRA_STATION_NAME = "extra_station_name";
    public static final String EXTRA_VOLUME      = "extra_volume";
    public static final String EXTRA_APP_NAME    = "extra_app_name";
    public static final String EXTRA_STATION_ICON = "extra_station_icon";

    // ====== Singleton（供 AudioInterface 查询 isPlaying） ======
    private static RadioService instance;

    private ExoPlayer player;
    private MediaSessionCompat mediaSession;
    private NotificationManager notificationManager;
    private static final long CACHE_SIZE = 100 * 1024 * 1024; // 100MB
    private SimpleCache simpleCache;

    private String currentStationName = "寰宇听风";
    private String currentAppName = "寰宇听风";
    private String currentUrl = null;
    private String currentStationIcon = null;

    // 图标旋转
    private Handler iconRotationHandler;
    private Runnable iconRotationRunnable;
    private int rotationAngle = 0;
    private Bitmap currentRotatedIcon = null;

    // WakeLock：防止休眠时 CPU 睡眠导致播放停止
    private PowerManager.WakeLock wakeLock;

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
        setupCache();

        // 初始化 WakeLock（防止休眠时 CPU 停止导致播放中断）
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RadioService:WakeLock");
        wakeLock.setReferenceCounted(false);

        Log.d(TAG, "RadioService 已创建");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Android 12+ 要求：Service 启动后 5 秒内必须调用 startForeground()
        if (intent == null || intent.getAction() == null) {
            Log.w(TAG, "空 Intent 或无 Action，显示占位通知");
            startForeground(NOTIFICATION_ID, buildPlaceholderNotification());
            return START_STICKY;
        }

        String action = intent.getAction();
        Log.d(TAG, "收到命令: " + action);

        switch (action) {
            case ACTION_PLAY:
                String url = intent.getStringExtra(EXTRA_URL);
                String name = intent.getStringExtra(EXTRA_STATION_NAME);
                String icon = intent.getStringExtra(EXTRA_STATION_ICON);
                play(url, name, icon);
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
        }

        return START_STICKY;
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

    // ====== 缓存初始化 ======
    private void setupCache() {
        if (simpleCache != null) return;
        try {
            LeastRecentlyUsedCacheEvictor evictor =
                    new LeastRecentlyUsedCacheEvictor(CACHE_SIZE);
            File cacheDir = new File(getCacheDir(), "exoplayer-cache");
            simpleCache = new SimpleCache(cacheDir, evictor);
            Log.d(TAG, "✅ ExoPlayer 缓存初始化完成，大小: " + CACHE_SIZE / 1024 / 1024 + "MB");
        } catch (Exception e) {
            Log.e(TAG, "❌ 缓存初始化失败: " + e.getMessage());
        }
    }

    // ====== MediaSession（锁屏 + 蓝牙/耳机控制） ======
    private void setupMediaSession() {
        mediaSession = new MediaSessionCompat(this, TAG);
        mediaSession.setFlags(
                MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS
                        | MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS);
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                resume();
            }

            @Override
            public void onPause() {
                pause();
            }

            @Override
            public void onStop() {
                stop();
            }
        });
        mediaSession.setActive(true);

        // 立即设置 PlaybackState + Metadata，锁屏才能立刻显示控制按钮
        updatePlaybackState(PlaybackStateCompat.STATE_PAUSED);
        updateMediaMetadata();
    }

    // 更新锁屏显示的电台信息
    private void updateMediaMetadata() {
        MediaMetadataCompat metadata = new MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE,
                        currentStationName != null ? currentStationName : "寰宇听风")
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentAppName)
                .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, -1)
                .build();
        mediaSession.setMetadata(metadata);
    }

    // ====== 播放控制 ======
    public void play(String url, String stationName, String iconUrl) {
        Log.d(TAG, "▶️ 播放: " + (stationName != null ? stationName : "未知") + " | " + url);

        stop();

        this.currentUrl = url;
        this.currentStationName = stationName != null ? stationName : "寰宇听风";
        this.currentStationIcon = iconUrl;

        // 获取 WakeLock（防止休眠时播放停止）
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire();
            Log.d(TAG, "✅ WakeLock 已获取");
        }

        startPlayback(url);
    }

    private void startPlayback(String finalUrl) {
        try {
            // 配置数据源（带缓存，缓存可用时使用缓存）
            DataSource.Factory upstreamFactory =
                    new DefaultHttpDataSource.Factory();
            ((DefaultHttpDataSource.Factory) upstreamFactory)
                    .setUserAgent("GlobalBreezeRadio/2.0 (Linux; Android) ExoPlayer");

            DataSource.Factory finalDataSourceFactory;
            if (simpleCache != null) {
                finalDataSourceFactory = new CacheDataSource.Factory()
                        .setCache(simpleCache)
                        .setUpstreamDataSourceFactory(upstreamFactory);
                Log.d(TAG, "✅ 使用缓存数据源");
            } else {
                Log.w(TAG, "⚠️ 缓存不可用，使用无缓存直连");
                finalDataSourceFactory = upstreamFactory;
            }

            DefaultMediaSourceFactory mediaSourceFactory =
                    new DefaultMediaSourceFactory(finalDataSourceFactory);

            player = new ExoPlayer.Builder(this)
                    .setMediaSourceFactory(mediaSourceFactory)
                    .build();

            player.setMediaSource(
                    mediaSourceFactory.createMediaSource(MediaItem.fromUri(finalUrl)));

            // 先设置 Listener，再 prepare/play，避免错过回调
            player.addListener(new Player.Listener() {
                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    // 开始实际播放时停止旋转，更新为正常图标
                    if (isPlaying) {
                        stopIconRotation();
                        updateNotificationAndSession(true);
                    }
                }

                @Override
                public void onPlayerError(PlaybackException error) {
                    Log.e(TAG, "播放错误 code=" + error.errorCode
                            + " msg=" + error.getMessage());
                    stopIconRotation();
                    updateNotificationAndSession(false);
                }

                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    // 缓冲结束但仍未播放（出错或暂停）→ 停止旋转
                    if (playbackState == Player.STATE_READY && !player.isPlaying()) {
                        stopIconRotation();
                        updateNotificationAndSession(false);
                    }
                }
            });

            // 立即更新锁屏元数据 + 显示"准备中"通知 + 启动旋转图标
            updateMediaMetadata();
            startForeground(NOTIFICATION_ID, buildNotification());
            startIconRotation();

            player.prepare();
            player.play();
            Log.d(TAG, "✅ 播放开始");
        } catch (Exception e) {
            Log.e(TAG, "❌ 播放失败: " + e.getMessage());
            stopIconRotation();
        }
    }

    public void pause() {
        if (player != null) {
            player.pause();
            stopIconRotation();
            updateNotificationAndSession(false);
            Log.d(TAG, "⏸️ 暂停");
        }
    }

    public void resume() {
        if (player != null) {
            player.play();
            // 恢复播放时启动旋转，等到 onIsPlayingChanged 再停止
            startIconRotation();
            updateNotificationAndSession(true);
            Log.d(TAG, "▶️ 恢复播放");
        }
    }

    public void stop() {
        stopIconRotation();
        currentRotatedIcon = null;

        // 释放 WakeLock
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
            Log.d(TAG, "✅ WakeLock 已释放");
        }

        if (player != null) {
            try {
                player.stop();
                player.release();
            } catch (Exception e) {
                Log.e(TAG, "stop error: " + e.getMessage());
            }
            player = null;
        }

        currentUrl = null;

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
        Log.d(TAG, "⏹️ 停止并释放");
    }

    public boolean isPlaying() {
        return player != null && player.isPlaying();
    }

    public void setVolume(float volume) {
        if (player != null) {
            player.setVolume(volume);
            Log.d(TAG, "音量: " + volume);
        }
    }

    // ====== 更新应用名（通知栏 + 锁屏） ======
    private void updateAppName() {
        if (!isPlaying()) return; // 没播放时不需要更新
        updateMediaMetadata();
        Notification notification = buildNotification();
        notificationManager.notify(NOTIFICATION_ID, notification);
    }

    // ====== MediaSession 元数据 & 状态 ======
    private void updatePlaybackState(int state) {
        long actions = PlaybackStateCompat.ACTION_PLAY_PAUSE
                | PlaybackStateCompat.ACTION_STOP;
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
        RemoteViews remoteViews = new RemoteViews(getPackageName(), R.layout.notification_radio);
        remoteViews.setTextViewText(R.id.app_name, currentAppName);
        remoteViews.setTextViewText(R.id.station_name, "准备播放...");
        remoteViews.setImageViewResource(R.id.notification_icon, R.mipmap.ic_launcher);

        Intent openIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent openPendingIntent = PendingIntent.getActivity(
                this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_radio)
                .setCustomContentView(remoteViews)
                .setContentIntent(openPendingIntent)
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private Notification buildNotification() {
        return buildNotificationWithIcon(null);
    }

    private Notification buildNotificationWithIcon(Bitmap customIcon) {
        boolean playing = isPlaying();
        updatePlaybackState(playing
                ? PlaybackStateCompat.STATE_PLAYING
                : PlaybackStateCompat.STATE_PAUSED);

        // 自定义布局
        RemoteViews remoteViews = new RemoteViews(getPackageName(),
                R.layout.notification_radio);
        remoteViews.setTextViewText(R.id.app_name, currentAppName);
        remoteViews.setTextViewText(R.id.station_name,
                currentStationName != null ? currentStationName : "正在播放...");
        if (customIcon != null) {
            remoteViews.setImageViewBitmap(R.id.notification_icon, customIcon);
        } else if (currentStationIcon != null && !currentStationIcon.isEmpty()) {
            // 尝试加载电台图标（异步加载到缓存后通知栏刷新）
            Bitmap icon = loadIconFromUrlSafe(currentStationIcon);
            if (icon != null) {
                remoteViews.setImageViewBitmap(R.id.notification_icon, icon);
            } else {
                remoteViews.setImageViewResource(R.id.notification_icon, R.mipmap.ic_launcher_foreground);
            }
        } else {
            // 必须用 _foreground，不能用 ic_launcher（自适应图标 XML 无法解码为 Bitmap）
            remoteViews.setImageViewResource(R.id.notification_icon, R.mipmap.ic_launcher_foreground);
        }

        // 点击通知 → 回到 App
        Intent openIntent = getPackageManager()
                .getLaunchIntentForPackage(getPackageName());
        PendingIntent openPendingIntent = PendingIntent.getActivity(
                this, 0, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | PendingIntent.FLAG_IMMUTABLE);

        // 播放/暂停按钮
        Intent ppIntent = new Intent(this, RadioService.class);
        ppIntent.setAction(ACTION_PLAY_PAUSE);
        PendingIntent ppPendingIntent = PendingIntent.getService(
                this, 1, ppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | PendingIntent.FLAG_IMMUTABLE);

        // 停止按钮
        Intent stopIntent = new Intent(this, RadioService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPendingIntent = PendingIntent.getService(
                this, 2, stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | PendingIntent.FLAG_IMMUTABLE);

        // 退出按钮 → 启动确认对话框 Activity
        Intent exitIntent = new Intent(this, ExitConfirmActivity.class);
        PendingIntent exitPendingIntent = PendingIntent.getActivity(
                this, 3, exitIntent,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
                this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_radio)
                .setCustomContentView(remoteViews)
                .setStyle(new MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        .setShowActionsInCompactView(0, 1) // 紧凑模式显示播放/暂停 + 停止
                        .setShowCancelButton(true)
                        .setCancelButtonIntent(stopPendingIntent))
                .setContentIntent(openPendingIntent)
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .addAction(new NotificationCompat.Action(
                        playing
                                ? android.R.drawable.ic_media_pause
                                : android.R.drawable.ic_media_play,
                        playing ? "暂停" : "播放",
                        ppPendingIntent))
                .addAction(new NotificationCompat.Action(
                        android.R.drawable.ic_media_ff,
                        "停止",
                        stopPendingIntent))
                .addAction(new NotificationCompat.Action(
                        android.R.drawable.ic_menu_close_clear_cancel,
                        "退出",
                        exitPendingIntent));

        // 大图标（锁屏显示）
        Bitmap largeIcon = BitmapFactory.decodeResource(
                getResources(), R.mipmap.ic_launcher);
        if (largeIcon != null) {
            builder.setLargeIcon(largeIcon);
        }

        return builder.build();
    }

    private void updateNotificationAndSession(boolean playing) {
        updatePlaybackState(playing
                ? PlaybackStateCompat.STATE_PLAYING
                : PlaybackStateCompat.STATE_PAUSED);
        Notification notification = buildNotification();
        notificationManager.notify(NOTIFICATION_ID, notification);
    }

    // ====== 图标旋转（每 200ms +18°） ======
    private void startIconRotation() {
        stopIconRotation();
        rotationAngle = 0;
        iconRotationHandler = new Handler(Looper.getMainLooper());
        iconRotationRunnable = new Runnable() {
            @Override
            public void run() {
                rotationAngle = (rotationAngle + 18) % 360;
                updateRotatingIcon();
                iconRotationHandler.postDelayed(this, 200);
            }
        };
        iconRotationHandler.post(iconRotationRunnable);
    }

    private void stopIconRotation() {
        if (iconRotationHandler != null && iconRotationRunnable != null) {
            iconRotationHandler.removeCallbacks(iconRotationRunnable);
        }
        iconRotationRunnable = null;
        iconRotationHandler = null;
    }

    private void updateRotatingIcon() {
        try {
            // 注意：R.mipmap.ic_launcher 在 Android 8+ 是自适应图标 XML，
            // BitmapFactory.decodeResource() 会返回 null，必须用 _foreground
            Bitmap original = BitmapFactory.decodeResource(
                    getResources(), R.mipmap.ic_launcher_foreground);
            if (original == null) {
                Log.e(TAG, "ic_launcher_foreground decode failed, trying drawable");
                original = BitmapFactory.decodeResource(
                        getResources(), R.drawable.ic_launcher_foreground);
            }
            if (original == null) return;

            Matrix matrix = new Matrix();
            matrix.postRotate(rotationAngle,
                    original.getWidth() / 2f, original.getHeight() / 2f);
            currentRotatedIcon = Bitmap.createBitmap(
                    original, 0, 0,
                    original.getWidth(), original.getHeight(), matrix, true);

            // 使用完整通知（包含 MediaStyle、操作按钮、大图标）
            Notification notification = buildNotificationWithIcon(currentRotatedIcon);
            notificationManager.notify(NOTIFICATION_ID, notification);
        } catch (Exception e) {
            Log.e(TAG, "旋转图标更新失败: " + e.getMessage());
        }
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
        // 释放缓存
        if (simpleCache != null) {
            try {
                simpleCache.release();
                simpleCache = null;
                Log.d(TAG, "✅ ExoPlayer 缓存已释放");
            } catch (Exception e) {
                Log.e(TAG, "❌ 缓存释放失败: " + e.getMessage());
            }
        }
        instance = null;
        super.onDestroy();
        Log.d(TAG, "RadioService 已销毁");
    }

    // 从 URL 加载图标（同步，不可在主线程调用 → NetworkOnMainThreadException）
    private Bitmap loadIconSync(String urlString) {
        try {
            java.net.URL url = new java.net.URL(urlString);
            java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setDoInput(true);
            conn.connect();
            if (conn.getResponseCode() == 200) {
                Bitmap bmp = BitmapFactory.decodeStream(conn.getInputStream());
                if (bmp != null) {
                    return Bitmap.createScaledBitmap(bmp, 128, 128, true);
                }
            }
            conn.disconnect();
        } catch (Exception e) {
            Log.w(TAG, "加载图标失败: " + e.getMessage());
        }
        return null;
    }

    // 安全的图标加载（避免主线程网络请求崩溃）
    private Bitmap loadIconFromUrlSafe(String urlString) {
        if (urlString == null || urlString.isEmpty()) return null;
        // 在主线程上禁止网络请求，直接返回 null → 使用默认图标
        if (Looper.myLooper() == Looper.getMainLooper()) {
            Log.w(TAG, "主线程跳过网络图标加载，使用默认图标");
            // 异步后台加载图标，加载成功后再更新通知栏
            new Thread(() -> {
                Bitmap bmp = loadIconSync(urlString);
                if (bmp != null) {
                    new Handler(Looper.getMainLooper()).post(() -> {
                        currentStationIconBitmap = bmp;
                        notificationManager.notify(NOTIFICATION_ID, buildNotificationWithIcon(bmp));
                    });
                }
            }).start();
            return null;
        }
        return loadIconSync(urlString);
    }

    // 后台线程加载电台图标（通知栏用）
    private volatile Bitmap currentStationIconBitmap = null;
}
