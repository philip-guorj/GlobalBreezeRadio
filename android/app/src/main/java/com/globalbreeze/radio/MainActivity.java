package com.globalbreeze.radio;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebSettings;
import android.util.Log;
import android.os.Build;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "RadioApp";
    private static WebView mainWebView = null;

    /** RadioService 通过此方法获取 WebView 以 evaluateJavascript */
    public static WebView getMainWebView() { return mainWebView; }

    private AudioInterface audioInterface;
    private SubtitleBridge subtitleBridge;
    private boolean audioInterfaceSetup = false;
    private boolean subtitleBridgeSetup = false;
    private boolean webViewConfigured = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
            Log.d(TAG, "✅ WebView 调试已启用");
        }
        
        Log.d(TAG, "onCreate: Activity 创建");
    }

    @Override
    public void onResume() {
        super.onResume();
        Log.d(TAG, "onResume: Activity 恢复");
        
        if (!audioInterfaceSetup) {
            setupAudioInterface();
            audioInterfaceSetup = true;
        }
        
        if (!subtitleBridgeSetup) {
            setupSubtitleBridge();
            subtitleBridgeSetup = true;
        }
        
        if (!webViewConfigured) {
            configureWebView();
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
                Log.d(TAG, "✅ AudioInterface 设置成功");
            } else {
                Log.e(TAG, "❌ WebView 为空，无法设置 AudioInterface");
            }
        } catch (Exception e) {
            Log.e(TAG, "❌ AudioInterface 设置失败: " + e.getMessage());
            e.printStackTrace();
        }
    }

    private void setupSubtitleBridge() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                subtitleBridge = new SubtitleBridge(this, webView);
                webView.addJavascriptInterface(subtitleBridge, "SubtitleBridge");
                Log.d(TAG, "✅ SubtitleBridge 设置成功");
            } else {
                Log.e(TAG, "❌ WebView 为空，无法设置 SubtitleBridge");
            }
        } catch (Exception e) {
            Log.e(TAG, "❌ SubtitleBridge 设置失败: " + e.getMessage());
            e.printStackTrace();
        }
    }

    @Override
    public void onDestroy() {
        // 不停止播放 — 由 RadioService 独立管理
        // 用户按返回键时需要显式调用 RadioPlayer.stop() 来停止
        Log.d(TAG, "onDestroy: Activity 销毁，播放继续（若后台有服务）");
        audioInterface = null;
        super.onDestroy();
    }
}
