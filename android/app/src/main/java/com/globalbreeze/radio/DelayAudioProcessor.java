package com.globalbreeze.radio;

import androidx.media3.common.C;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;

import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * 音频延时缓冲（2026-11-24）：让字幕与声音真正对齐。
 *
 * 【为什么需要】字幕必须先听到音频才能识别，天然在声音之后（4 秒分段 + 推理 ≈ 4~5 秒）。
 * 若要「看着同步」，唯一的办法是把音频也压后同样的时长：本 processor 把音频延迟
 * {@link #DEFAULT_DELAY_MS} 秒输出，而字幕 tap 挂在它**之前**，于是 tap 拿到的音频
 * 比耳朵听到的早 6 秒——识别、翻译算完时声音刚好播到那一句。
 *
 * 【链路位置】gain → LocalSubtitleProcessor(tap) → DelayAudioProcessor → AudioTrack
 *   开启字幕时 tap 在 T 时刻拿到音频，该音频 T+6s 才出声；
 *   字幕约在 T+4+1=T+5s 算完，前端按时间戳压到 T+6s 显示 → 严丝合缝。
 *
 * 【开关语义】字幕关闭时 enabled=false，纯透传（零延迟、零内存占用），
 * 不影响正常听电台；开启字幕时先攒满 6 秒缓冲（此间静音），随后一直保持对齐。
 */
public class DelayAudioProcessor extends BaseAudioProcessor {

    private static final String TAG = "DelayAudioProcessor";

    /** 延时长度：须 ≥ 分段(4s) + 推理/翻译(~1s)，留 1 秒余量。 */
    public static final int DEFAULT_DELAY_MS = 6000;

    private static final DelayAudioProcessor INSTANCE = new DelayAudioProcessor();
    public static DelayAudioProcessor getInstance() { return INSTANCE; }

    private volatile boolean enabled = false;

    private byte[] ring = new byte[0];
    private int capacity = 0;
    private int readPos = 0;
    private int writePos = 0;
    private int fill = 0;

    public void setEnabled(boolean enabled) {
        if (this.enabled == enabled) return;
        this.enabled = enabled;
        // 切换时清空缓冲：开启→从零攒满 6s；关闭→立刻透传（不回放旧音频）
        synchronized (this) { resetBuffer(); }
    }

    public boolean isEnabled() { return enabled; }

    private void resetBuffer() {
        readPos = 0;
        writePos = 0;
        fill = 0;
        if (ring.length > 0) Arrays.fill(ring, (byte) 0);
    }

    @Override
    public AudioProcessor.AudioFormat onConfigure(AudioProcessor.AudioFormat inputAudioFormat) {
        int bytesPerSample;
        switch (inputAudioFormat.encoding) {
            case C.ENCODING_PCM_8BIT:
                bytesPerSample = 1;
                break;
            case C.ENCODING_PCM_FLOAT:
                bytesPerSample = 4;
                break;
            case C.ENCODING_PCM_16BIT:
            default:
                bytesPerSample = 2;
                break;
        }
        int bytesPerSecond = inputAudioFormat.sampleRate
                * inputAudioFormat.channelCount * bytesPerSample;
        capacity = (int) ((long) bytesPerSecond * DEFAULT_DELAY_MS / 1000L);
        ring = new byte[capacity];
        synchronized (this) { resetBuffer(); }
        // 透传格式，只做时间上的推迟
        return inputAudioFormat;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        // 【必须保留】Media3 所有 BaseAudioProcessor 初始共享静态 EMPTY_BUFFER，
        // 零长度输入时若走下面的 put 会变成 EMPTY_BUFFER.put(EMPTY_BUFFER) 崩溃
        // （7.7.0 每次起播必崩的根因）。零长度直接返回。
        if (!inputBuffer.hasRemaining()) {
            return;
        }

        int n = inputBuffer.remaining();

        if (!enabled || capacity <= 0) {
            // 字幕关闭：纯透传，零延迟
            ByteBuffer out = replaceOutputBuffer(n);
            out.put(inputBuffer);
            inputBuffer.position(inputBuffer.limit());
            out.flip();
            return;
        }

        synchronized (this) {
            if (ring.length != capacity) {
                ring = new byte[capacity];
                resetBuffer();
            }

            if (fill < capacity) {
                // 预热阶段：攒满 6 秒，此间输出 0 字节（静音），保证之后延迟恒定
                int space = capacity - fill;
                int take = Math.min(n, space);
                for (int i = 0; i < take; i++) {
                    ring[writePos] = inputBuffer.get();
                    writePos = (writePos + 1) % capacity;
                }
                fill += take;
                // 理论上不会溢出；万一单次输入大于容量，剩余丢弃，避免越界
                while (inputBuffer.hasRemaining()) inputBuffer.get();
                inputBuffer.position(inputBuffer.limit());
                replaceOutputBuffer(0);
                return;
            }

            // 稳态：读最老的 n 字节（即 6 秒前写入的），再把新的 n 字节写进去
            int outN = Math.min(n, fill);
            ByteBuffer out = replaceOutputBuffer(outN);
            for (int i = 0; i < outN; i++) {
                out.put(ring[readPos]);
                readPos = (readPos + 1) % capacity;
            }
            for (int i = 0; i < n; i++) {
                ring[writePos] = inputBuffer.get();
                writePos = (writePos + 1) % capacity;
            }
            inputBuffer.position(inputBuffer.limit());
            out.flip();
        }
    }

    @Override
    protected void onFlush() {
        // Media3 的 flush() 是 final，只能复写钩子 onFlush() 来清空缓冲。
        // 换台/seek 后必须重置，否则会把上一路的旧音频当延时内容播出去。
        synchronized (this) { resetBuffer(); }
    }

    @Override
    public boolean isActive() {
        // 始终 true：否则 Media3 会跳过 queueInput，延时链失效
        return true;
    }
}
