# 寰宇听风 ProGuard 规则

# WebView JavaScript 接口（AudioInterface 所有 @JavascriptInterface 方法）
-keepclassmembers class com.globalbreeze.radio.AudioInterface {
    @android.webkit.JavascriptInterface <methods>;
}

# RadioService（Foreground Service，通过 Intent 调用）
-keep class com.globalbreeze.radio.RadioService { *; }

# GainAudioProcessor（自定义 AudioProcessor，ExoPlayer 音频线程直接调用）
-keep class com.globalbreeze.radio.GainAudioProcessor { *; }

# DelayAudioProcessor（字幕同步用的音频起播延迟，ExoPlayer 音频线程直接调用）
-keep class com.globalbreeze.radio.DelayAudioProcessor { *; }



# LocalSubtitleProcessor（字幕 PCM tap，同上）
-keep class com.globalbreeze.radio.LocalSubtitleProcessor { *; }

# ExitConfirmActivity（通知栏退出按钮的对话框 Activity）
-keep class com.globalbreeze.radio.ExitConfirmActivity { *; }

# RadioService 所有内部/匿名类（保护 DefaultRenderersFactory 等匿名子类）
-keep class com.globalbreeze.radio.RadioService$* { *; }

# Media3 ExoPlayer（防止混淆导致播放异常）
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**

# ===== 端侧字幕 LiteRT / MediaPipe（2026-11-24）=====
# JNI 回调 + AutoValue 生成类 + 通过反射构造的 TaskOptions，R8 混淆会导致
# UnsatisfiedLinkError / ClassNotFoundException，必须整包保留。
-keep class com.google.mediapipe.tasks.** { *; }
-dontwarn com.google.mediapipe.tasks.**
-keep class com.google.auto.value.** { *; }
-dontwarn com.google.auto.value.**
-dontwarn com.google.common.**
-keep class com.google.mediapipe.framework.** { *; }
-dontwarn com.google.mediapipe.framework.**

# 端侧字幕 JS 桥（@JavascriptInterface 方法不能被混淆，否则前端调不到）
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.globalbreeze.radio.LocalSubtitleBridge { *; }
-keep class com.globalbreeze.radio.LocalSubtitleEngine { *; }
# Moonshine 相关类 2026-11-27 起暂不打包（.so 已摘除，桥层不再引用）：
# 不写 keep 规则，让 R8 把 MoonshineSubtitleEngine 与 ai.moonshine.voice.** 整个删掉。
# 恢复时需同时放回 jniLibs 三个 .so，并补回 ai.moonshine.voice 的 keep 规则。

# 保护通过 RemoteViews（反射）引用的资源
-keep class com.globalbreeze.radio.R$drawable { *; }
-keep class com.globalbreeze.radio.R$mipmap { *; }
-keep class com.globalbreeze.radio.R$layout { *; }
-keep class com.globalbreeze.radio.R$id { *; }

# 保留所有 R 资源引用（防止 shrinkResources 误删）
-keepclassmembers class com.globalbreeze.radio.R$* {
    public static <fields>;
}
