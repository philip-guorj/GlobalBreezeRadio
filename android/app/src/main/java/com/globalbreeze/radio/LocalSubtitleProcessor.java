package com.globalbreeze.radio;

import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;

import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * 端侧字幕 PCM tap（2026-11-24）
 *
 * 挂在 ExoPlayer DefaultAudioSink 的 AudioProcessor 链上（与 GainAudioProcessor 并列），
 * 在渲染线程旁路采集 16bit PCM，**不修改输出音频**（纯透传），降采样到 16kHz mono 后
 * 送给 LocalSubtitleEngine。字幕关闭时 tap 关闭，零拷贝捷径直接透传，零性能开销。
 *
 * 关键：offload 模式与自定义 AudioProcessor 不兼容；RadioService 在开启字幕时
 * 需确保 offload 关闭（详见 RadioService 注入处）。本 processor isActive() 始终
 * 返回 false——Media3 对 isActive()==false 的 processor 仍会调用 onConfigure，
 * 但 queueInput 可能被跳过。故采用「始终 active + 内部开关」策略（见 enabled）。
 */
public class LocalSubtitleProcessor extends BaseAudioProcessor {

    private static final String TAG = "LocalSubtitleProc";
    private static final int TARGET_RATE = 16000;

    /** 全局单例：ExoPlayer 与 JS 桥共用同一实例（换台重建 player 时复用） */
    private static final LocalSubtitleProcessor INSTANCE = new LocalSubtitleProcessor();
    public static LocalSubtitleProcessor getInstance() { return INSTANCE; }

    /** 由 JNI/Java 桥设置的 PCM 接收器（通常是 LocalSubtitleBridge） */
    public interface PcmSink {
        void onPcm(short[] pcm, int offset, int length);
    }

    private volatile PcmSink sink = null;
    private volatile boolean enabled = false;

    // onConfigure 提供的输入格式
    private int inputSampleRate = 48000;
    private int inputChannels = 2;

    // 降采样状态：跨 buffer 累积的相位 + 上次左右声道样本（用于简单线性抽取）
    private double resamplePhase = 0.0;
    private int prevLeft = 0;
    private int prevRight = 0;
    private boolean hasPrev = false;

    // 输出帧累积缓冲（16k mono short），攒够 3200 样本（200ms）回调一次
    private final short[] outChunk = new short[3200];
    private int outCount = 0;

    public void setSink(PcmSink sink) {
        this.sink = sink;
    }

    /** 开启/关闭采集。关闭时立即清空降采样状态，避免残留音频串入下次会话。 */
    public void setEnabled(boolean enabled) {
        this.enabled = enabled;
        if (!enabled) {
            resetResampler();
        }
    }

    public boolean isEnabled() {
        return enabled;
    }

    private void resetResampler() {
        resamplePhase = 0.0;
        hasPrev = false;
        outCount = 0;
        Arrays.fill(outChunk, (short) 0);
    }

    @Override
    public AudioProcessor.AudioFormat onConfigure(AudioProcessor.AudioFormat inputAudioFormat) {
        inputSampleRate = inputAudioFormat.sampleRate;
        inputChannels = inputAudioFormat.channelCount;
        resetResampler();
        // 透传格式，不改声道/采样率（音频输出完全不受影响）
        return inputAudioFormat;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        // 【2026-11-24 播放崩溃修复】Media3 BaseAudioProcessor 所有实例初始共享静态
        // EMPTY_BUFFER。零长度输入时 replaceOutputBuffer(0) 返回的还是 EMPTY_BUFFER，
        // 若 input 也是它（pipeline 第二级在 flush/首帧边界会收到），下面快路径的
        // outputBuffer.put(inputBuffer) 就成了 EMPTY_BUFFER.put(EMPTY_BUFFER)，抛
        // "The source buffer is this buffer"（真机 logcat 证实，每次起播必崩）。
        // 零长度输入无数据要处理，直接返回。
        if (!inputBuffer.hasRemaining()) {
            return;
        }

        int remaining = inputBuffer.remaining();
        ByteBuffer outputBuffer = replaceOutputBuffer(remaining);

        PcmSink activeSink = sink;
        if (!enabled || activeSink == null) {
            // 字幕关闭：纯拷贝透传（快路径）
            outputBuffer.put(inputBuffer);
        } else {
            // 字幕开启：逐帧读取以采集，同时原样写入输出
            int frames = remaining / (2 * inputChannels);
            double step = (double) inputSampleRate / TARGET_RATE;
            for (int f = 0; f < frames; f++) {
                int left = inputBuffer.getShort();
                int right = inputChannels > 1 ? inputBuffer.getShort() : left;
                outputBuffer.putShort((short) left);
                if (inputChannels > 1) outputBuffer.putShort((short) right);

                // 降采样：按 step 间隔抽取 + 线性插值，立体声取均值
                resamplePhase += 1.0;
                if (resamplePhase >= step) {
                    resamplePhase -= step;
                    int monoCur = (left + right) / 2;
                    int mono = hasPrev ? (prevLeft + prevRight + monoCur) / 3 : monoCur;
                    prevLeft = left;
                    prevRight = right;
                    hasPrev = true;
                    outChunk[outCount++] = (short) mono;
                    if (outCount >= outChunk.length) {
                        activeSink.onPcm(outChunk, 0, outCount);
                        outCount = 0;
                    }
                }
            }
        }
        inputBuffer.position(inputBuffer.limit());
        outputBuffer.flip();
    }

    /**
     * 取出不足一块的尾部样本（停止字幕时调用），避免最后 <200ms 音频丢失。
     * 直接复制已累积部分，不共享内部数组。
     */
    public short[] drain() {
        if (outCount <= 0) return new short[0];
        short[] tail = Arrays.copyOf(outChunk, outCount);
        outCount = 0;
        return tail;
    }

    @Override
    public boolean isActive() {
        // 必须始终 true：否则 Media3 可能跳过 queueInput，tap 拿不到数据。
        // 内部用 enabled 控制是否采集，关闭时走拷贝捷径，开销可忽略。
        return true;
    }
}
