/**
 * volume-stabilizer.js - 音量稳定模块
 * 自动调节音量使不同电台音量一致，依赖 audio-context.js 先加载
 */

'use strict';

// ============ 模块变量 ============
// isStabilized 由 station-manager.js 声明并挂载到 window，这里不重复声明
let stabilizeInterval = null;
let smoothedGain = 1.0;
let _gainInitialized = false;  // 是否由 initializeWithPresetGain 设置过

// 音量稳定参数（常量）
const TARGET_RMS = 0.3;
const SMOOTH_FACTOR = 0.3;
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

    const vars = getSharedVars();

    // ExoPlayer 模式：无法通过 Web Audio 测 RMS，保留预设增益不变
    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        // 若服务器没有 loudness_db 数据，用默认 2.0x 增益，至少让偏静电台可听
        if (!_gainInitialized && smoothedGain === 1.0) {
            smoothedGain = 2.0;
        }
        window.RadioPlayer.setVolume(smoothedGain * vars.savedVolume);
        return;
    }

    // Web Audio 模式：通过 analyserNode 测 RMS 并动态调节
    const rms = calculateRMS();
    if (rms < 0 || rms < SILENCE_THRESHOLD) return;

    // 静音电台单独抬升，不影响中等/响亮电台
    let adjustedTarget = TARGET_RMS;
    if (rms < 0.12) {
        adjustedTarget = 0.5;    // RMS<0.12 → 目标抬到 0.5
    } else if (rms < 0.2) {
        adjustedTarget = 0.4;   // RMS 0.12~0.2 → 目标抬到 0.4
    }
    let targetGain = adjustedTarget / (rms + 1e-10);
    targetGain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, targetGain));

    smoothedGain += SMOOTH_FACTOR * (targetGain - smoothedGain);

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

/**
 * 使用服务器预测量响度直接初始化增益，跳过收敛期
 * @param {number} estimatedRms - 服务器测量的 RMS 值（与 TARGET_RMS 同一量纲）
 */
function initializeWithPresetGain(estimatedRms) {
    if (estimatedRms == null || estimatedRms <= 0) return;

    // 静音电台单独抬升
    let adjustedTarget = TARGET_RMS;
    if (estimatedRms < 0.12) {
        adjustedTarget = 0.5;
    } else if (estimatedRms < 0.2) {
        adjustedTarget = 0.4;
    }
    const targetGain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, adjustedTarget / (estimatedRms + 1e-10)));
    smoothedGain = targetGain;
    _gainInitialized = true;

    // 立即应用增益，不等 100ms 定时器
    const vars = getSharedVars();

    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        window.RadioPlayer.setVolume(smoothedGain * vars.savedVolume);
    } else if (analyserNode && gainNode && audioContext) {
        const finalGain = smoothedGain * vars.savedVolume;
        gainNode.gain.setValueAtTime(finalGain, audioContext.currentTime);
    }

    console.log('[volume-stabilizer] 预置增益: targetGain=' + targetGain.toFixed(2) + ' (RMS=' + estimatedRms.toFixed(4) + ')');
}

/**
 * 切换电台时重置增益状态，让新电台从默认值重新开始
 */
function resetVolumeGain() {
    smoothedGain = 1.0;
    _gainInitialized = false;
}

// 暴露到全局，供 station-manager.js 调用
window.initializeWithPresetGain = initializeWithPresetGain;
window.resetVolumeGain = resetVolumeGain;

console.log('[volume-stabilizer.js] 已加载');
