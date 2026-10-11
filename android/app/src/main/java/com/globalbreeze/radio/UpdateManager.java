package com.globalbreeze.radio;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.widget.Toast;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 热更新管理器（Web 资源 OTA）
 *
 * 原理：利用 Capacitor 官方的 serverBasePath 机制。
 *  - 把 www 打包成 zip 下载到 filesDir/bundles/{versionCode}/
 *  - 解压校验后把路径写入 SharedPreferences("CapWebViewSettings").serverBasePath
 *  - 用户确认重启后 recreate()，Capacitor Bridge 启动时自动从该目录加载网页
 *  - 若 APK 本身升级（versionCode 变化），Capacitor 的 isNewBinary() 自动清空
 *    serverBasePath 回退到内置资源 —— 官方自带回滚，无需额外处理
 */
public class UpdateManager {
    private static final String TAG = "UpdateManager";

    // 与 com.getcapacitor.plugin.WebView 保持一致
    private static final String PREFS_NAME = "CapWebViewSettings";
    private static final String CAP_SERVER_PATH = "serverBasePath";

    private static final int BUFFER_SIZE = 64 * 1024;

    /** 进度回调节流：进度百分比变化不足 1 时不推送（避免刷屏 WebView JS 调用） */
    private static final int PROGRESS_THROTTLE_PCT = 1;

    private final Context context;

    /**
     * 热更下载进度回调（回调发生在后台下载线程，调用方需自行切主线程后再操作 UI/WebView）。
     */
    public interface ProgressListener {
        /** 下载进度：pct 0-100（服务器未返回 Content-Length 时为 -1）；loaded/total 为字节数 */
        void onProgress(int pct, long loaded, long total);

        /** 阶段变化："unzip"（下载完成开始解压） */
        void onPhase(String phase);

        /** 结果：success=true 表示下载+解压+校验通过（即将弹窗重启）；false 为失败 */
        void onResult(boolean success, String versionName);
    }

    public UpdateManager(Context context) {
        this.context = context;
    }

    /**
     * 后台下载更新包 → 解压 → 校验 → 写入 serverBasePath → 弹窗确认重启
     *
     * @param url         zip 下载地址（完整 URL）
     * @param versionCode 版本号（用于 bundle 目录命名）
     * @param versionName 版本名（展示用）
     */
    public void downloadUpdate(final String url, final int versionCode, final String versionName) {
        downloadUpdate(url, versionCode, versionName, null);
    }

    /**
     * 带进度回调的版本：下载过程中通过 listener 上报进度与阶段，JS 桥可据此刷新 UI。
     */
    public void downloadUpdate(final String url, final int versionCode, final String versionName,
                               final ProgressListener listener) {
        if (url == null || url.isEmpty()) {
            toast("更新包地址无效");
            if (listener != null) listener.onResult(false, versionName);
            return;
        }
        toast("正在后台下载更新包 v" + versionName + " ...");

        new Thread(() -> {
            try {
                final File bundleDir = getBundleDir(versionCode);
                downloadZip(url, bundleDir, listener);

                // 校验解压结果
                if (!new File(bundleDir, "index.html").exists()) {
                    throw new IOException("更新包缺少 index.html");
                }

                // 写入 Capacitor serverBasePath，下次启动自动加载 bundle
                SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Activity.MODE_PRIVATE);
                prefs.edit().putString(CAP_SERVER_PATH, bundleDir.getAbsolutePath()).apply();
                Log.i(TAG, "serverBasePath -> " + bundleDir.getAbsolutePath());

                if (listener != null) listener.onResult(true, versionName);
                new Handler(Looper.getMainLooper()).post(() -> showRestartDialog(versionName));
            } catch (Exception e) {
                Log.e(TAG, "热更新失败: " + url, e);
                toast("更新包下载失败，请稍后重试");
                if (listener != null) listener.onResult(false, versionName);
            }
        }, "update-download").start();
    }

    private void showRestartDialog(String versionName) {
        if (!(context instanceof Activity) || ((Activity) context).isFinishing()) return;
        new AlertDialog.Builder(context)
                .setTitle("更新就绪")
                .setMessage("新版本 v" + versionName + " 已下载完成，重启应用即可生效。\n是否立即重启更新？")
                .setPositiveButton("重启更新", (d, w) -> {
                    if (context instanceof Activity) {
                        // 先停止当前播放再重建 WebView：recreate() 只重建 WebView，
                        // RadioService（独立前台服务）不会随之销毁，若正在播放会导致
                        // 重启后"声音在播但页面显示未播放"的状态不一致
                        stopPlayback();
                        ((Activity) context).recreate();
                    }
                })
                .setNegativeButton("稍后再说", null)
                .setCancelable(true)
                .show();
    }

    /**
     * 热更重启前停止当前播放（若有）。
     * RadioService 是独立前台服务，recreate() 不会销毁它，
     * 不主动停止会导致重启后页面 UI 与后台播放状态不一致。
     */
    private void stopPlayback() {
        try {
            Intent intent = new Intent(context, RadioService.class);
            intent.setAction(RadioService.ACTION_STOP);
            context.startForegroundService(intent);
            Log.i(TAG, "已发送停止播放指令（热更重启前）");
        } catch (Exception e) {
            Log.w(TAG, "热更重启前停止播放失败: " + e.getMessage());
        }
    }

    private void toast(final String msg) {
        new Handler(Looper.getMainLooper()).post(() ->
                Toast.makeText(context, msg, Toast.LENGTH_SHORT).show());
    }

    private File getBundleDir(int versionCode) {
        return new File(context.getFilesDir(), "bundles" + File.separator + versionCode);
    }

    private void downloadZip(String urlStr, File targetDir, ProgressListener listener) throws IOException {
        // 清空旧 bundle 目录
        if (targetDir.exists()) {
            deleteRecursive(targetDir);
        }
        if (!targetDir.mkdirs()) {
            throw new IOException("无法创建目录: " + targetDir);
        }

        File tmpZip = new File(context.getCacheDir(), "update-" + System.currentTimeMillis() + ".zip");
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(60000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "HuanyuTingfeng/" + System.currentTimeMillis());

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + code);
            }

            // 服务器可能未返回 Content-Length（如 chunked），此时 percent 用 -1，UI 只显示字节数
            final long contentLength = conn.getContentLengthLong();
            long downloaded = 0;
            int lastPct = -1;
            long lastReported = 0;
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 OutputStream out = new BufferedOutputStream(new FileOutputStream(tmpZip))) {
                byte[] buf = new byte[BUFFER_SIZE];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    downloaded += n;

                    // 进度上报（节流：有 Content-Length 按 1% 粒度；无 Content-Length 按 256KB 增量）
                    if (listener != null) {
                        int pct;
                        boolean shouldReport;
                        if (contentLength > 0) {
                            pct = (int) (downloaded * 100 / contentLength);
                            if (pct > 100) pct = 100;
                            shouldReport = pct != lastPct;
                        } else {
                            pct = -1;
                            shouldReport = downloaded - lastReported >= BUFFER_SIZE * 4L;
                        }
                        if (shouldReport) {
                            lastPct = pct;
                            lastReported = downloaded;
                            listener.onProgress(pct, downloaded, contentLength);
                        }
                    }
                }
            }
            if (downloaded == 0) {
                throw new IOException("下载内容为空");
            }
            Log.i(TAG, "zip 已下载: " + downloaded + " bytes");

            if (listener != null) listener.onPhase("unzip");
            unzip(tmpZip, targetDir);
        } finally {
            if (conn != null) conn.disconnect();
            if (tmpZip.exists() && !tmpZip.delete()) {
                Log.w(TAG, "临时 zip 清理失败: " + tmpZip);
            }
        }
    }

    private void unzip(File zipFile, File targetDir) throws IOException {
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[BUFFER_SIZE];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                // 防 zip 路径穿越
                if (name.startsWith("/") || name.contains("..")) {
                    Log.w(TAG, "跳过可疑 zip 条目: " + name);
                    continue;
                }
                File outFile = new File(targetDir, name);
                if (entry.isDirectory()) {
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null) parent.mkdirs();
                    try (OutputStream out = new BufferedOutputStream(new FileOutputStream(outFile))) {
                        int n;
                        while ((n = zis.read(buf)) != -1) {
                            out.write(buf, 0, n);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        if (!f.delete()) {
            Log.w(TAG, "删除失败: " + f);
        }
    }
}
