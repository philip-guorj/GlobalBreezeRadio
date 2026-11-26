package com.globalbreeze.radio;

/**
 * 端侧字幕 ASR 引擎的统一接口（2026-11-27）。
 *
 * 存在两套实现，按设备/模型可用性二选一，上层 LocalSubtitleBridge 不感知差异：
 *   · LocalSubtitleEngine  —— LiteRT/MediaPipe Whisper-Tiny（40MB，3 秒分段）
 *   · MoonshineSubtitleEngine —— Moonshine Streaming Tiny（~51MB，0.5s 流式增量）
 *
 * 两者对外契约完全一致：状态机（initializing/downloading/ready/active/…）、
 * 原文回调（onOriginal）、译文回调（onTranslated）、错误回调（onError）。
 * 前端 window.BRLocalSubtitle 的 JS 协议因此不需要任何改动。
 */
public interface SubtitleAsrEngine {

    /** 两套引擎共用的回调契约（桥层只认这一份）。 */
    interface Listener {
        void onState(String state, String detail);
        void onOriginal(String text, boolean isFinal);
        void onTranslated(String text);
        void onError(String message);
    }

    /** 设备是否具备本引擎的运行条件（本地判断，零 IO / 零 IPC，可在任意线程调用）。 */
    boolean isDeviceSupported();

    /** 校验/加载模型，完成后回调 onState("ready")。 */
    void ensureReady(String srcLang, String dstLang);

    /** ready 之后真正开始采集 + 流式识别。 */
    void start();

    /**
     * ExoPlayer 音频渲染线程回调：16kHz mono float[-1,1]。
     * 实现必须只做非阻塞入队，绝不可在此做推理/IO。
     */
    void onPcm(float[] samples);

    /** App 启动后后台预热（模型已在本地时省掉首点 CC 的加载等待）。 */
    void preload();

    /** 换台：清屏、丢弃旧台残留音频，但保持采集不断流。 */
    void onStationChanged();

    /** 关闭字幕（保留已加载模型，便于秒开）。 */
    void stop();

    /** 页面退出，彻底释放。 */
    void release();
}
