# 寰宇听风 ProGuard 规则

# WebView JavaScript 接口（AudioInterface 所有 @JavascriptInterface 方法）
-keepclassmembers class com.globalbreeze.radio.AudioInterface {
    @android.webkit.JavascriptInterface <methods>;
}

# RadioService（Foreground Service，通过 Intent 调用）
-keep class com.globalbreeze.radio.RadioService { *; }

# GainAudioProcessor（自定义 AudioProcessor，ExoPlayer 音频线程直接调用）
-keep class com.globalbreeze.radio.GainAudioProcessor { *; }

# ExitConfirmActivity（通知栏退出按钮的对话框 Activity）
-keep class com.globalbreeze.radio.ExitConfirmActivity { *; }

# RadioService 所有内部/匿名类（保护 DefaultRenderersFactory 等匿名子类）
-keep class com.globalbreeze.radio.RadioService$* { *; }

# Media3 ExoPlayer（防止混淆导致播放异常）
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**

# 保护通过 RemoteViews（反射）引用的资源
-keep class com.globalbreeze.radio.R$drawable { *; }
-keep class com.globalbreeze.radio.R$mipmap { *; }
-keep class com.globalbreeze.radio.R$layout { *; }
-keep class com.globalbreeze.radio.R$id { *; }

# 保留所有 R 资源引用（防止 shrinkResources 误删）
-keepclassmembers class com.globalbreeze.radio.R$* {
    public static <fields>;
}
