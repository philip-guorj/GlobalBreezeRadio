package com.globalbreeze.radio;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebSettings;
import android.util.Log;
import android.os.Build;
import java.util.List;
import java.util.ArrayList;
import android.graphics.Rect;
import android.view.View;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import android.content.ContentResolver;
import android.widget.Toast;
import java.io.OutputStream;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "RadioApp";
    private static WebView mainWebView = null;
    public static MainActivity instance = null;
    private static byte[] pendingSaveBytes = null;
    private static String pendingSaveName = null;
    private ActivityResultLauncher<String> createDocumentLauncher;

    // ============ 拦截系统返回键 ============
    // 配合系统手势排除：排除区域内边缘滑动→JS 触摸处理；区域外/硬件返回键→这里处理
    // 2026-11-28（用户报「极简页边缘一滑 App 直接没了」）：Android 13+ 手势返回在部分 ROM
    // （OPPO/ColorOS 实测）会绕过 onBackPressed 直接在系统层把任务收回后台。这里同时注册
    // OnBackInvokedCallback（配合 manifest 的 enableOnBackInvokedCallback="true"），
    // 保证任何返回手势都先交给 JS 决策，App 只有 JS 明确调 exitApp 才退出。
    private void dispatchBackToJs() {
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) {
            wv.evaluateJavascript(
                "(function() { " +
                "  if (typeof window.handleBackButton === 'function') { " +
                "    window.handleBackButton(); " +
                "  } else { " +
                "    window.history.back(); " +
                "  } " +
                "})();",
                null
            );
        } else {
            Log.w(TAG, "dispatchBackToJs: WebView 为空，忽略本次返回（不关闭 Activity）");
        }
    }

    @Override
    public void onBackPressed() {
        dispatchBackToJs();
    }

    /** Android 13+（API 33）预测性返回：注册回调，返回手势不再由系统直接收任务 */
    private void registerBackCallback() {
        if (Build.VERSION.SDK_INT < 33) return;
        try {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                this::dispatchBackToJs
            );
            Log.d(TAG, "✅ OnBackInvokedCallback 已注册（返回手势一律交给 JS）");
        } catch (Throwable t) {
            Log.w(TAG, "OnBackInvokedCallback 注册失败: " + t.getMessage());
        }
    }

    // ============ 排除边缘区域系统手势（Android 10+/API 29+）============
    // 左右边缘各 50px 内的滑动不会被系统拦截，触摸事件到达 WebView
    // 同时阻止系统返回手势动画（页面变暗滑走）
    private void excludeSystemGestureEdges() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int width = getResources().getDisplayMetrics().widthPixels;
            int height = getResources().getDisplayMetrics().heightPixels;
            List<Rect> exclusionRects = new ArrayList<>();
            exclusionRects.add(new Rect(0, 0, 50, height));                         // 左侧边缘
            exclusionRects.add(new Rect(width - 50, 0, width, height));             // 右侧边缘
            getWindow().setSystemGestureExclusionRects(exclusionRects);
            Log.d(TAG, "✅ 系统手势排除区域已设置（左右边缘各 50px）");
        }
    }

    /** RadioService 通过此方法获取 WebView 以 evaluateJavascript */
    public static WebView getMainWebView() { return mainWebView; }

    private AudioInterface audioInterface;
    private boolean audioInterfaceSetup = false;
    private boolean webViewConfigured = false;

    // 端侧字幕 JS 桥（2026-11-24）：静态暴露供 RadioService 停播/换台时停止采集
    private static LocalSubtitleBridge localSubtitleBridge = null;
    public static LocalSubtitleBridge getLocalSubtitleBridge() { return localSubtitleBridge; }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;

        // 注册文件保存位置选择器（Storage Access Framework）
        createDocumentLauncher = registerForActivityResult(
            new ActivityResultContracts.CreateDocument("*/*"),
            uri -> {
                if (uri != null && pendingSaveBytes != null) {
                    try {
                        ContentResolver cr = getContentResolver();
                        try (OutputStream os = cr.openOutputStream(uri)) {
                            if (os != null) {
                                os.write(pendingSaveBytes);
                                os.flush();
                            }
                        }
                        final String name = pendingSaveName != null ? pendingSaveName : "文件";
                        runOnUiThread(() ->
                            Toast.makeText(this, "✅ " + name + " 已保存", Toast.LENGTH_SHORT).show()
                        );
                    } catch (Exception e) {
                        Log.e(TAG, "保存文件失败: " + e.getMessage());
                        runOnUiThread(() ->
                            Toast.makeText(this, "❌ 保存失败: " + e.getMessage(), Toast.LENGTH_LONG).show()
                        );
                    }
                    pendingSaveBytes = null;
                    pendingSaveName = null;
                }
            }
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
            Log.d(TAG, "✅ WebView 调试已启用");
        }

        Log.d(TAG, "onCreate: Activity 创建");
        registerBackCallback();   // 2026-11-28：Android 13+ 返回手势 → JS
    }

    /** 从 JS 层调用：弹出系统文件选择器让用户选择保存位置 */
    public static void saveFileWithChooser(String filename, byte[] data) {
        pendingSaveBytes = data;
        pendingSaveName = filename;
        if (instance != null && instance.createDocumentLauncher != null) {
            String safeName = filename != null ? filename.replaceAll("[/\\\\:*?\"<>|]", "_") : "download";
            instance.runOnUiThread(() ->
                instance.createDocumentLauncher.launch(safeName)
            );
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        Log.d(TAG, "onResume: Activity 恢复");
        
        if (!audioInterfaceSetup) {
            setupAudioInterface();
            audioInterfaceSetup = true;
        }
        
        if (!webViewConfigured) {
            configureWebView();
        }
    }

    // ============ 保持 WebView JS 在后台存活（耳机/蓝牙按键需要） ============
    // 默认 WebView.onPause() 会暂停 JS timers，导致 evaluateJavascript 被排队不执行，
    // 熄屏时耳机上一首/下一首命令无法即时响应。
    // 重写 onPause：父类暂停后立即恢复 WebView timers，确保 JS 始终可执行。
    @Override
    public void onPause() {
        super.onPause();
        Log.d(TAG, "onPause: Activity 暂停，恢复 WebView timers（后台媒体控制需要）");
        WebView wv = getBridge().getWebView();
        if (wv != null) {
            wv.resumeTimers();
            // 进后台前给前端 200ms 把「字幕使用时长」等增量埋点 flush 出去
            // （JS 在 visibilitychange → BRSub.onAppBackground() 里发请求）。
            wv.evaluateJavascript(
                "try{window.BRSub&&window.BRSub.onAppBackground&&window.BRSub.onAppBackground();}"
                + "catch(e){}", null);
        }
    }
    
    private void configureWebView() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                mainWebView = webView;
                WebSettings settings = webView.getSettings();
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setAllowFileAccess(true);
                settings.setAllowContentAccess(true);
                
                // 添加缓存配置
                settings.setCacheMode(WebSettings.LOAD_DEFAULT);
                // setAppCacheEnabled / setAppCachePath 在 Android 12+ 已移除，不再调用
                settings.setDatabaseEnabled(true);
                settings.setDomStorageEnabled(true);
                
                Log.d(TAG, "✅ WebView 配置完成（混合内容+媒体播放+缓存）");
                webViewConfigured = true;

                // 禁止 Android 自动暗化：App 已用 CSS @media (prefers-color-scheme: dark) +
                // JS matchMedia 自建完整主题系统，FORCE_DARK 会破坏渐变/颜色/对比度。
                // 系统深色模式通过 CSS 媒体查询自动触发，无需原生强制。
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    webView.getSettings().setForceDark(WebSettings.FORCE_DARK_OFF);
                }

                // 禁用长按文本选择 — 修复长按电台卡片后触摸事件被系统选择器拦截导致页面卡死
                webView.setOnLongClickListener(new View.OnLongClickListener() {
                    @Override
                    public boolean onLongClick(View v) {
                        return true; // 消费长按事件，阻止文本选择
                    }
                });

                // 在布局完成后设置手势排除区域
                webView.post(new Runnable() {
                    @Override
                    public void run() {
                        excludeSystemGestureEdges();
                    }
                });
            }
        } catch (Exception e) {
            Log.e(TAG, "❌ WebView 配置失败: " + e.getMessage());
        }
    }

    private void setupAudioInterface() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                audioInterface = new AudioInterface(this);
                webView.addJavascriptInterface(audioInterface, "RadioPlayer");
                // 注入 RadioPlayer bridge 后立即通知前端（前端 _waitForRadioPlayer 据此瞬时解除等待，避免盲等最多 20s）
                try {
                    webView.post(() -> webView.evaluateJavascript("if(window.__brOnRadioPlayerReady)window.__brOnRadioPlayerReady();", null));
                } catch (Exception e) { /* ignore */ }

                // 端侧字幕桥（2026-11-24）：注入 window.BRLocalSubtitle，并绑定 PCM tap
                try {
                    localSubtitleBridge = new LocalSubtitleBridge(webView);
                    localSubtitleBridge.attachProcessor(LocalSubtitleProcessor.getInstance());
                    webView.addJavascriptInterface(localSubtitleBridge, "BRLocalSubtitle");
                    webView.post(() -> webView.evaluateJavascript(
                        "if(window.__brOnLocalSubtitleReady)window.__brOnLocalSubtitleReady();", null));
                    Log.d(TAG, "✅ LocalSubtitleBridge 注入成功");
                    // 后台预加载端侧字幕模型：点 CC 时省掉约 5 秒模型加载
                    localSubtitleBridge.preload();
                } catch (Exception e) {
                    Log.e(TAG, "❌ LocalSubtitleBridge 注入失败: " + e.getMessage());
                }

                Log.d(TAG, "✅ AudioInterface 设置成功");
            } else {
                Log.e(TAG, "❌ WebView 为空，无法设置 AudioInterface");
            }
        } catch (Exception e) {
            Log.e(TAG, "❌ AudioInterface 设置失败: " + e.getMessage());
            e.printStackTrace();
        }
    }

    @Override
    public void onDestroy() {
        // 不停止播放 — 由 RadioService 独立管理
        // 用户按返回键时需要显式调用 RadioPlayer.stop() 来停止
        Log.d(TAG, "onDestroy: Activity 销毁，播放继续（若后台有服务）");
        // 端侧字幕引擎释放（ML Kit client 占 AICore 绑定，页面退出应释放）
        if (localSubtitleBridge != null) {
            try { localSubtitleBridge.release(); } catch (Exception ignored) {}
            localSubtitleBridge = null;
        }
        audioInterface = null;
        super.onDestroy();
    }
}
