/**
 * audio-context.js - 音频上下文模块
 * 负责 AudioContext 初始化和音频处理链构建
 * 必须在 visualization.js 和 volume-stabilizer.js 之前加载
 */

'use strict';

// ============ 全局变量（供其他模块访问）============
let audioContext = null;
let gainNode = null;
let compressor = null;
let analyserNode = null;
let dataArray = null;
let bufferLength = 0;
let timeDataArray = null;

/**
 * 初始化 AudioContext 和音频处理链
 * 首次调用时创建，后续调用只恢复挂起的上下文
 */
function initAudioContext() {
    const audio = document.getElementById('audioPlayer');

    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        gainNode = audioContext.createGain();
        compressor = audioContext.createDynamicsCompressor();
        analyserNode = audioContext.createAnalyser();
        analyserNode.fftSize = 256;
        analyserNode.smoothingTimeConstant = 0.8;

        compressor.threshold.setValueAtTime(-50, audioContext.currentTime);
        compressor.knee.setValueAtTime(0, audioContext.currentTime);
        compressor.ratio.setValueAtTime(20, audioContext.currentTime);
        compressor.attack.setValueAtTime(0.003, audioContext.currentTime);
        compressor.release.setValueAtTime(0.25, audioContext.currentTime);

        let source;
        try {
            source = audioContext.createMediaElementSource(audio);
        } catch (e) {
            console.warn('[audio-context] createMediaElementSource 失败 (音频链已连接或 AudioContext 已关闭):', e);
            return;
        }
        source.connect(compressor);
        compressor.connect(analyserNode);
        analyserNode.connect(gainNode);
        gainNode.connect(audioContext.destination);

        bufferLength = analyserNode.frequencyBinCount;
        dataArray = new Uint8Array(bufferLength);
        timeDataArray = new Float32Array(bufferLength);
    }

    if (audioContext.state === 'suspended') {
        audioContext.resume();
    }
}

/**
 * 暴露音频上下文（供调试或其他模块需要时访问）
 * @returns {object} 音频处理链各节点
 */
function _getAudioContext() {
    return { audioContext, gainNode, compressor, analyserNode };
}

console.log('[audio-context.js] 已加载');
