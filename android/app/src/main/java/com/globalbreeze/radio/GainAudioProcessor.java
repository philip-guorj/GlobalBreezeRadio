package com.globalbreeze.radio;

import android.util.Log;

import androidx.media3.common.audio.BaseAudioProcessor;
import androidx.media3.common.audio.AudioProcessor;

import java.nio.ByteBuffer;

/**
 * 自定义 AudioProcessor — 在 ExoPlayer PCM 音频数据层面施加增益。
 * <p>
 * <b>双模式设计：</b>
 * <ul>
 *   <li><b>固定增益模式</b>：JS 侧通过 {@link #setGainDb(float)} 传入服务器测量的 gain_db，
 *       处理器使用该固定增益值（省力，有数据时首选）</li>
 *   <li><b>AGC 自动模式</b>：无预置数据时默认启用。处理器自行测量 PCM RMS，
 *       动态调节增益使音量收敛到目标响度（兜底方案）</li>
 * </ul>
 * <p>
 * 两种模式自动切换：调用 {@code setGainDb()} 自动禁用 AGC 进入固定模式，
 * 调用 {@code resetGain()} 自动重新启用 AGC。
 */
public class GainAudioProcessor extends BaseAudioProcessor {

    private static final String TAG = "GainAudioProcessor";

    // ==================== 固定增益 ====================

    /**
     * 当前使用的线性增益。在固定模式下由 setGainDb 直接设置，
     * 在 AGC 模式下被 {@code agcGain} 持续更新。
     * <p>【2026-11-04 停顿修复】volatile：ExoPlayer 渲染线程在 queueInput 热路径上
     * 无锁读写本字段（原先每帧抢 gainLock 与 JS 桥线程互斥，UI 线程持锁抖动会直接
     * 阻塞渲染线程 → 可闻卡顿）；JS 桥线程写多字段组合时仍走 gainLock 保序。
     */
    private volatile float linearGain = 1.0f;

    /** 线程安全锁：仅 JS 桥线程的多字段状态切换（enableAGC/resetGain）使用；渲染线程不再进入 */
    private final Object gainLock = new Object();

    // ==================== AGC 参数 ====================

    /** 目标 RMS（归一化 0~1），约 -12 dBFS */
    private static final float AGC_TARGET_RMS = 0.25f;

    /** RMS 指数平滑系数（值越小，RMS 变化越慢） */
    private static final float RMS_SMOOTH_ALPHA = 0.15f;

    /** AGC 增益平滑系数（值越小，增益变化越慢，避免可听突变） */
    private static final float AGC_GAIN_SMOOTH = 0.08f;

    /** AGC 最小 / 最大增益 */
    private static final float AGC_GAIN_MIN = 0.3f;
    private static final float AGC_GAIN_MAX = 8.0f;

    // ==================== AGC 状态 ====================

    /** AGC 是否启用（默认 true — 无预置数据时自动工作） */
    private volatile boolean agcEnabled = true;

    /** 是否已设置固定增益（setGainDb 调用后为 true，禁用 AGC） */
    private volatile boolean hasFixedGain = false;

    /** 指数平滑后的 RMS 值 */
    private volatile float smoothedRms = 0.0f;

    /** AGC 当前维护的线性增益 */
    private volatile float agcGain = 1.0f;

    /** RMS 是否已初始化（首次收到非零数据后设置为 true） */
    private volatile boolean rmsInitialized = false;

    /** 日志计数器（约每秒打印一次 AGC 状态） */
    private volatile int logCounter = 0;

    // ============================================================
    //  外部控制接口
    // ============================================================

    /**
     * 显式开启/关闭 AGC。
     * 通常情况下不需要手动调用，因为 {@link #setGainDb(float)} 和
     * {@link #resetGain()} 会自动切换模式。
     *
     * @param enable true 启用 AGC，false 禁用并恢复到 1.0
     */
    public void enableAGC(boolean enable) {
        synchronized (gainLock) {
            agcEnabled = enable;
            if (!enable) {
                hasFixedGain = false;
                linearGain = 1.0f;
                Log.d(TAG, "AGC 已禁用，增益重置为 1.0");
            } else {
                hasFixedGain = false;
                linearGain = 1.0f;
                agcGain = 1.0f;
                smoothedRms = 0.0f;
                rmsInitialized = false;
                Log.d(TAG, "AGC 已启用");
            }
        }
    }

    /**
     * 应用固定增益 (dB)，自动禁用 AGC。
     * 有预置响度数据时应调用此方法，省力。
     *
     * @param gainDb 增益值 (dB)，如 +2.4 放大，-4.1 衰减
     */
    public void setGainDb(float gainDb) {
        synchronized (gainLock) {
            hasFixedGain = true;
            agcEnabled = false;
            linearGain = (float) Math.pow(10, gainDb / 20.0);
            if (linearGain < 0.01f) linearGain = 0.01f;
            if (linearGain > 10.0f) linearGain = 10.0f;
            Log.d(TAG, "固定增益: gainDb=" + gainDb + "dB → linearGain=" + linearGain + " (AGC 已关闭)");
        }
    }

    /**
     * 重置增益为 1.0，并重新启用 AGC。
     * 切台时由 JS 侧调用，让新电台从默认状态开始。
     */
    public void resetGain() {
        synchronized (gainLock) {
            hasFixedGain = false;
            agcEnabled = true;
            linearGain = 1.0f;
            agcGain = 1.0f;
            smoothedRms = 0.0f;
            rmsInitialized = false;
            logCounter = 0;
            Log.d(TAG, "AGC 已启用，增益重置为 1.0");
        }
    }

    /** 获取当前线性增益（仅用于日志/调试） */
    public float getLinearGain() {
        synchronized (gainLock) {
            return linearGain;
        }
    }

    /** 获取 AGC 是否启用 */
    public boolean isAgcEnabled() {
        synchronized (gainLock) {
            return agcEnabled && !hasFixedGain;
        }
    }

    // ============================================================
    //  BaseAudioProcessor 实现
    // ============================================================

    @Override
    public AudioFormat onConfigure(AudioFormat inputAudioFormat) {
        // 透传所有格式，不作重采样或通道转换
        return inputAudioFormat;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        // 【2026-11-24 播放崩溃修复】Media3 BaseAudioProcessor 的所有实例初始共享静态
        // EMPTY_BUFFER。零长度输入时 replaceOutputBuffer(0) 因 capacity(0) < 0 为假，
        // 直接 clear() 后返回的仍是 EMPTY_BUFFER；若 input 也是它（pipeline 第二级在
        // flush/首帧边界会收到 EMPTY_BUFFER），下面快路径的 outputBuffer.put(inputBuffer)
        // 就是 EMPTY_BUFFER.put(EMPTY_BUFFER)，抛 "The source buffer is this buffer" →
        // ExoPlayer 每次起播必崩、所有容灾 URL 全挂。真机 logcat 已证实。
        // 零长度输入没有任何数据要处理，直接返回即可。
        if (!inputBuffer.hasRemaining()) {
            return;
        }

        // 渲染线程热路径：全部走 volatile 读，不进锁（锁只留给 JS 桥线程的多字段切换）
        float currentGain = linearGain;
        boolean agcActive = agcEnabled && !hasFixedGain;

        int remaining = inputBuffer.remaining();
        ByteBuffer outputBuffer = replaceOutputBuffer(remaining);

        // 捷径：AGC 关闭 且 增益 ≈ 1.0 → 批量拷贝，避免逐采样开销
        if (!agcActive && Math.abs(currentGain - 1.0f) < 0.001f) {
            outputBuffer.put(inputBuffer);
            outputBuffer.flip();
            return;
        }

        int shortCount = remaining / 2;

        // 用于 AGC RMS 计算的累加器
        float rmsSumSq = 0f;
        int rmsCount = 0;

        // 一遍循环：先测 RMS（原始值），再施加增益（clamp 后写输出）
        for (int i = 0; i < shortCount; i++) {
            short sample = inputBuffer.getShort();

            // AGC：从原始采样计算 RMS（归一化到 -1.0 ~ 1.0）
            if (agcActive) {
                float normalized = sample / 32768.0f;
                rmsSumSq += normalized * normalized;
                rmsCount++;
            }

            // 施加增益
            float amplified = sample * currentGain;
            if (amplified > Short.MAX_VALUE) {
                outputBuffer.putShort(Short.MAX_VALUE);
            } else if (amplified < Short.MIN_VALUE) {
                outputBuffer.putShort(Short.MIN_VALUE);
            } else {
                outputBuffer.putShort((short) Math.round(amplified));
            }
        }

        // ===== AGC 更新 =====
        if (agcActive && rmsCount > 0) {
            float currentRms = (float) Math.sqrt(rmsSumSq / rmsCount);

            // 指数平滑 RMS（首次直接赋值以快速收敛）
            if (!rmsInitialized) {
                smoothedRms = currentRms;
                rmsInitialized = true;
            } else {
                smoothedRms += RMS_SMOOTH_ALPHA * (currentRms - smoothedRms);
            }

            // 计算目标增益（避免除零）
            float targetGain;
            if (smoothedRms < 0.0001f) {
                // 接近静音 → 维持当前增益不变
                targetGain = agcGain;
            } else {
                targetGain = AGC_TARGET_RMS / smoothedRms;
                targetGain = Math.max(AGC_GAIN_MIN, Math.min(AGC_GAIN_MAX, targetGain));
            }

            // 平滑增益变化（防止可听到的突变）
            agcGain += AGC_GAIN_SMOOTH * (targetGain - agcGain);

            // 写回 linearGain 供下一帧使用（volatile 写；JS 桥线程持锁写入同样可见）
            linearGain = agcGain;

            // 【2026-11-04 停顿修复】原实现在音频渲染线程上约每秒执行 String.format + Log.d：
            // logd 管道拥塞/调试连接时渲染线程被系统调用阻塞，直接表现为播放「偶发性停顿」。
            // 现降为约每 10s 一条、isLoggable 前置、纯字符串拼接（无 Formatter 分配）。
            if (++logCounter % 100 == 0 && Log.isLoggable(TAG, Log.DEBUG)) {
                Log.d(TAG, "AGC: rms=" + smoothedRms + " agcG=" + agcGain);
            }
        }

        outputBuffer.flip();
    }

    @Override
    public boolean isActive() {
        // 始终活跃 — 即使 gain=1.0 时也需要透传数据（若 AGC 关闭则走批量拷贝捷径）
        return true;
    }
}
