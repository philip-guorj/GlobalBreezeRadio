/**
 * volume-stabilizer.js - 音量稳定模块
 * 自动调节音量使不同电台音量一致，依赖 audio-context.js 先加载
 */

'use strict';

// ============ 模块变量 ============
// isStabilized 由 station-manager.js 声明并挂载到 window，这里不重复声明
let stabilizeInterval = null;
let smoothedGain = 1.0;

// 音量稳定参数（常量）
const TARGET_RMS = 0.3;
const SMOOTH_FACTOR = 0.05;
const GAIN_MIN = 0.1;
const GAIN_MAX = 5.0;
const MEASURE_INTERVAL = 100;
const SILENCE_THRESHOLD = 0.001;

/**
 * 从 window 读取共享变量（由其他模块设置）
 * @returns {object} 共享变量对象
 */
function getSharedVars() {
    return {
        savedVolume: window.savedVolume || 0.5,
        isUsingExoPlayer: window.isUsingExoPlayer || false,
        testedStationUrls: window.testedStationUrls || new Set()
    };
}

/**
 * 计算当前音频的 RMS（均方根）值
 * @returns {number} RMS 值，失败返回 -1
 */
function calculateRMS() {
    if (!analyserNode || !timeDataArray) return -1;

    analyserNode.getFloatTimeDomainData(timeDataArray);

    let sum = 0;
    let validSamples = 0;
    for (let i = 0; i < bufferLength; i++) {
        const sample = timeDataArray[i];
        if (isNaN(sample)) continue;
        sum += sample * sample;
        validSamples++;
    }

    if (validSamples === 0) return -1;
    return Math.sqrt(sum / validSamples);
}

/**
 * 更新音量稳定（定时调用）
 */
function updateStabilization() {
    if (!window.isStabilized) return;

    const rms = calculateRMS();
    if (rms < 0 || rms < SILENCE_THRESHOLD) return;

    const vars = getSharedVars();
    let targetGain = TARGET_RMS / (rms + 1e-10);
    targetGain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, targetGain));

    smoothedGain += SMOOTH_FACTOR * (targetGain - smoothedGain);

    // ExoPlayer 模式：只能用 setVolume()，只支持衰减（≤1.0）
    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        if (smoothedGain <= 1.0) {
            window.RadioPlayer.setVolume(smoothedGain * vars.savedVolume);
        } else {
            window.RadioPlayer.setVolume(vars.savedVolume);
        }
        return;
    }

    // Web Audio 模式：使用 gainNode，支持放大和衰减
    if (!analyserNode || !gainNode || !audioContext) return;
    const finalGain = smoothedGain * vars.savedVolume;
    gainNode.gain.setTargetAtTime(finalGain, audioContext.currentTime, 0.1);
}

/**
 * 启动音量稳定
 */
function startStabilization() {
    if (stabilizeInterval) clearInterval(stabilizeInterval);
    stabilizeInterval = setInterval(updateStabilization, MEASURE_INTERVAL);
}

/**
 * 停止音量稳定
 */
function stopStabilization() {
    if (stabilizeInterval) {
        clearInterval(stabilizeInterval);
        stabilizeInterval = null;
    }
}

/**
 * 设置音量稳定开关
 * @param {boolean} value - 是否启用音量稳定
 */
function setIsStabilized(value) {
    window.isStabilized = value;
}

/**
 * 获取音量稳定开关状态
 * @returns {boolean} 是否启用音量稳定
 */
function getIsStabilized() {
    return window.isStabilized;
}

console.log('[volume-stabilizer.js] 已加载');
