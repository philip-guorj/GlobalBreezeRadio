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
 * 注意：任何创建失败都会重置所有节点为 null，防止下游模块使用"孤儿节点"引发原生层崩溃
 */
function initAudioContext() {
    const audio = document.getElementById('audioPlayer');

    if (!audioContext) {
        try {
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

            let source = audioContext.createMediaElementSource(audio);
            source.connect(compressor);
            compressor.connect(analyserNode);
            analyserNode.connect(gainNode);
            gainNode.connect(audioContext.destination);

            bufferLength = analyserNode.frequencyBinCount;
            dataArray = new Uint8Array(bufferLength);
            timeDataArray = new Float32Array(bufferLength);

            console.log('[audio-context] 音频处理链初始化成功');
        } catch (e) {
            console.warn('[audio-context] 音频链初始化失败，重置所有节点:', e);
            // 重置所有节点为 null 防止下游模块使用"孤儿" AudioNode 触发原生层崩溃
            audioContext = null;
            gainNode = null;
            compressor = null;
            analyserNode = null;
            dataArray = null;
            timeDataArray = null;
            bufferLength = 0;
            return;
        }
    }

    if (audioContext && audioContext.state === 'suspended') {
        try { audioContext.resume(); } catch(e) {}
    }
}

/**
 * 暴露音频上下文
 * @returns {object} 音频处理链各节点
 */
function getAudioContext() {
    return { audioContext, gainNode, compressor, analyserNode };
}

// 旧接口兼容
var _getAudioContext = getAudioContext;

// 导出到全局
window.getAudioContext = getAudioContext;
window.initAudioContext = initAudioContext;

console.log('[audio-context.js] 已加载');
