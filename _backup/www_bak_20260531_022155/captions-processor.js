/**
 * captions-processor.js — AudioWorkletProcessor
 *
 * 运行在独立音频线程：
 * 1. 捕获 compressor 旁路的 PCM 数据（48kHz）
 * 2. 降采样 48k→16k（取每第 3 个样本）
 * 3. 累积 ~1365 个 16kHz 样本后通过 port.postMessage 零拷贝发送到主线程
 */
class CaptionsProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._buffer = [];
        // 48kHz → 16kHz 降采样率
        this._downsampleRatio = 3;
        // 目标大小：约 85ms 的 16kHz 音频
        // 过低 → postMessage 太频繁，过高 → 首字幕延迟增加
        this._targetSamples = 1365;
    }

    /**
     * 每个音频回调触发（约 128 samples @ 48kHz ≈ 2.7ms）
     * @param {Float32Array[][]} inputs  - [channel][sample] 格式的输入音频
     * @param {Float32Array[][]} outputs - 未使用，输出静音
     * @param {Object} parameters       - AudioParam 值
     * @returns {boolean} true 保持处理器存活
     */
    process(inputs, outputs, parameters) {
        const input = inputs[0];
        if (!input || !input.length) return true;

        const channelData = input[0];
        if (!channelData || channelData.length === 0) return true;

        // 降采样：取每第 3 个样本（48k → 16k）
        for (let i = 0; i < channelData.length; i += this._downsampleRatio) {
            this._buffer.push(channelData[i]);
        }

        // 累积到目标大小后发送到主线程
        if (this._buffer.length >= this._targetSamples) {
            const samples = new Float32Array(this._buffer);
            // Transferable 零拷贝传递，避免主线程阻塞
            this.port.postMessage(samples, [samples.buffer]);
            this._buffer = [];
        }

        return true;
    }
}

registerProcessor('captions-processor', CaptionsProcessor);
