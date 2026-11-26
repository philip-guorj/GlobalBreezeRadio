package com.globalbreeze.radio;

import androidx.media3.common.C;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;

import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * 音频起播延迟（2026-11-24）：新台先静音 DELAY_MS，随后音频与字幕一起出来。
 *
 * 【为什么】Whisper 4 秒分段 + 推理约 1 秒，字幕天生比声音晚约 5 秒。要让它"同步出现"，
 * 唯一的办法是把音频也压后同样的时长：本 processor 把音频延迟 {@link #DELAY_MS}，
 * 而字幕 tap 挂在它**之前**，于是 tap 拿到的音频比耳朵听到的早 DELAY_MS，
 * 识别算完时对应的声音刚好播到 —— 字幕与音频同时出现。
 *
 * 【不"刹车"的关键】预热期（缓冲未满的 DELAY_MS）必须输出**等长静音**，
 * 而不是 0 字节。上一版返回空 buffer，导致 AudioSink 长时间拿不到数据、
 * 播放器判定饥饿并反复重缓冲，听感就是"刹车"。输出静音能让 sink 持续匀速消费，
 * 预热结束后无缝接上真实音频。
 *
 * 【链路】gain → LocalSubtitleProcessor(tap) → DelayAudioProcessor → AudioTrack
 * 【开关】字幕关闭时 enabled=false，纯透传（零延迟、零内存开销），正常听台不受影响。
 */
public class DelayAudioProcessor extends BaseAudioProcessor {

    private static final String TAG = "DelayAudioProcessor";

    /**
     * 音频延后时长（毫秒）—— 用来"缩短字幕相对声音的滞后"。
     *
     * 【原理】字幕是"先听到才能识别"，天然滞后：滞后 = 分段 + 推理 ≈ 3.5 秒。
     * 把音频压后 D 毫秒后，字幕相对声音的滞后就变成 (3.5 - D) 秒。
     * 代价是点开字幕时会有 D 毫秒静音（之后完全不受影响）。
     *
     * 【当前取值】5000 —— 用户 2026-11-25 要求"字幕比音频再超前 2 秒"，
     * 沿用上次口径（2000→3000 记作"再提前 3 秒(2+1)"），在 3000 基础上再 +2000。
     * 注意：3500 已到"滞后 0（完全同步）"；displayAt 有 Math.max 下限，
     * 字幕不会早于声音，本版把余量留足到 5000，确保推理波动时也贴住声音，
     * 实际效果是消除残余的约 0.5 秒滞后。启动静音 5 秒。
     *
     * 【调参参考（分段 3 秒 + 推理 ~0.5 秒）】
     *   0    → 滞后 3.5s，零启动静音（最自然，但字幕偏慢）
     *   2000 → 滞后 1.5s，静音 2s
     *   3000 → 滞后 0.5s，静音 3s
     *   3500 → 滞后 0（完全同步），静音 3.5s
     *   5000 → 滞后 0（同步，留 1.5s 推理余量），静音 5s  ← 当前
     */
    public static final int DELAY_MS = 5000;

    /**
     * 当前生效的延后时长（2026-11-27 起按引擎动态设置）。
     *
     * 【为什么需要可变】延迟量必须 ≥ ASR 的端到端滞后，否则字幕会比声音晚：
     *   · Whisper-Tiny（3 秒整段 + 推理）≈ 3.5s → 需 5000ms 留余量
     *   · Moonshine Streaming（100ms 块 + 0.5s 更新 + 推理）≈ 0.7s → 只需 ~1500ms
     * 固定 5000 会让 Moonshine 白白多静音 3.5 秒（体验倒退），
     * 固定 1500 又会让 Whisper 字幕滞后 2 秒。故由引擎在 start() 前设定。
     *
     * 默认取 {@link #DELAY_MS}，保证未显式设置时行为与历史一致。
     */
    private volatile int delayMs = DELAY_MS;

    private static final DelayAudioProcessor INSTANCE = new DelayAudioProcessor();
    public static DelayAudioProcessor getInstance() { return INSTANCE; }

    /** 设置当前延后时长（毫秒）。会重置缓冲，需在 setEnabled(true) 前后立即调用。 */
    public void setDelayMs(int ms) {
        int next = Math.max(0, ms);
        if (this.delayMs == next) return;
        this.delayMs = next;
        synchronized (this) { resetBuffer(); }
    }

    public int getDelayMs() { return delayMs; }

    private volatile boolean enabled = false;

    private byte[] ring = new byte[0];
    private int capacity = 0;
    /** onConfigure 算出的每秒字节数，用于 delayMs 运行时变化后重算 capacity */
    private int bytesPerSecond = 0;
    /** capacity 是按哪个 delayMs 算出来的（变化时需重建 ring） */
    private int capacityDelayMs = -1;
    private int readPos = 0;
    private int writePos = 0;
    private int fill = 0;

    public void setEnabled(boolean enabled) {
        if (this.enabled == enabled) return;
        this.enabled = enabled;
        synchronized (this) { resetBuffer(); }
    }

    public boolean isEnabled() { return enabled; }

    /**
     * 换台时清空延时缓冲：里面还是旧台的音频，若不清会先播 DELAY_MS 旧台声音。
     * 清空后重新攒 DELAY_MS 新台音频（期间输出静音，保持 sink 匀速消费不饥饿）。
     */
    public void clearBuffer() {
        // 注意：不能叫 reset() —— BaseAudioProcessor.reset() 是 final，无法覆盖
        synchronized (this) { resetBuffer(); }
    }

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
        this.bytesPerSecond = bytesPerSecond;
        capacity = (int) ((long) bytesPerSecond * delayMs / 1000L);
        capacityDelayMs = delayMs;
        ring = new byte[capacity];
        synchronized (this) { resetBuffer(); }
        return inputAudioFormat;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        // 【必须保留】Media3 所有 BaseAudioProcessor 初始共享静态 EMPTY_BUFFER；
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
            // delayMs 在运行时可被引擎切换（Whisper 5000 ↔ Moonshine 1500）：
            // capacity 是按旧时长算的就地重建，避免延时链时序错乱。
            if (bytesPerSecond > 0 && capacityDelayMs != delayMs) {
                capacity = (int) ((long) bytesPerSecond * delayMs / 1000L);
                capacityDelayMs = delayMs;
            }
            if (ring.length != capacity) {
                ring = new byte[capacity];
                resetBuffer();
            }

            if (fill < capacity) {
                // 预热期：把输入塞进缓冲，同时输出**等长静音**保持 sink 匀速消费。
                // 这样既攒够 DELAY_MS 音频，又不会让播放器饿死（上一版空输出的"刹车"根因）。
                int space = capacity - fill;
                int take = Math.min(n, space);
                for (int i = 0; i < take; i++) {
                    ring[writePos] = inputBuffer.get();
                    writePos = (writePos + 1) % capacity;
                }
                fill += take;
                while (inputBuffer.hasRemaining()) inputBuffer.get();
                inputBuffer.position(inputBuffer.limit());

                ByteBuffer silent = replaceOutputBuffer(take);
                for (int i = 0; i < take; i++) silent.put((byte) 0);
                silent.flip();
                return;
            }

            // 稳态：读出 DELAY_MS 前的音频，写入当前音频
            ByteBuffer out = replaceOutputBuffer(n);
            for (int i = 0; i < n; i++) {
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
        // Media3 的 flush() 是 final，只能复写钩子 onFlush() 清缓冲。
        // 换台/seek 后必须重置，否则会把上一路的旧音频当延时内容播出去。
        synchronized (this) { resetBuffer(); }
    }

    @Override
    public boolean isActive() {
        // 始终 true：否则 Media3 会跳过 queueInput，延时链失效
        return true;
    }
}
