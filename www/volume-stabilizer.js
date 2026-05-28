/**
 * volume-stabilizer.js - 音量稳定模块
 * 自动调节音量使不同电台音量一致，依赖 audio-context.js 先加载
 */

'use strict';

// ============ 模块变量 ============
// isStabilized 由 station-manager.js 声明并挂载到 window，这里不重复声明
let stabilizeInterval = null;
let smoothedGain = 1.0;
let _gainInitialized = false;  // 是否由 initializeWithPresetGain / setFixedGain 设置过
let _useFixedGain = false;     // 是否处于固定增益模式（跳过 RMS 分析）

// 音量稳定参数（常量）
const TARGET_RMS = 0.25;
const SMOOTH_FACTOR = 0.3;
const GAIN_MIN = 0.1;
const GAIN_MAX = 4.0;       // 最大增益上限
const MEASURE_INTERVAL = 100;
const SILENCE_THRESHOLD = 0.001;

// 保存/恢复增益状态（用于稳定化开关 OFF→ON 时恢复电台的 gain_db）
let _savedGainState = null;

/**
 * 从 window 读取共享变量（由其他模块设置）
 * @returns {object} 共享变量对象
 */
function getSharedVars() {
    return {
        savedVolume: window.savedVolume != null ? window.savedVolume : 1.0,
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

    // ExoPlayer 模式：增益已由 GainAudioProcessor 在 PCM 层面处理，此处只设置用户音量
    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        window.RadioPlayer.setVolume(vars.savedVolume);
        return;
    }

    // 固定增益模式：跳过 RMS 分析，直接应用增益（省 CPU）
    if (_useFixedGain) {
        if (!analyserNode || !gainNode || !audioContext) return;
        const finalGain = smoothedGain * vars.savedVolume;
        gainNode.gain.setTargetAtTime(finalGain, audioContext.currentTime, 0.1);
        return;
    }

    // 动态稳定模式：通过 analyserNode 测 RMS 并动态调节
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
        // ExoPlayer: 将目标增益转为 dB 后交给 GainAudioProcessor
        const gainDb = 20 * Math.log10(targetGain);
        if (window.RadioPlayer.setGainDb) {
            window.RadioPlayer.setGainDb(gainDb);
        }
        window.RadioPlayer.setVolume(vars.savedVolume);
    } else if (analyserNode && gainNode && audioContext) {
        const finalGain = smoothedGain * vars.savedVolume;
        gainNode.gain.setValueAtTime(finalGain, audioContext.currentTime);
    }

    console.log('[volume-stabilizer] 预置增益: targetGain=' + targetGain.toFixed(2) + ' (RMS=' + estimatedRms.toFixed(4) + ')');
}

/**
 * 设置固定增益（基于服务器测量的 loudness_db 计算 gain_db）
 * 停用实时 RMS 分析，直接使用预计算增益值，省 CPU
 * @param {number} gainDb - 增益量 (dB)，如 +2.4 表示放大，-4.1 表示衰减
 */
function setFixedGain(gainDb) {
    if (gainDb == null) return;

    const linearGain = Math.pow(10, gainDb / 20);
    smoothedGain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, linearGain));
    _useFixedGain = true;
    _gainInitialized = true;

    // 立即应用增益
    const vars = getSharedVars();

    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        // ExoPlayer: gain_db 由 GainAudioProcessor 处理，volume 只传递用户音量
        if (window.RadioPlayer.setGainDb) {
            window.RadioPlayer.setGainDb(gainDb);
        }
        window.RadioPlayer.setVolume(vars.savedVolume);
    } else if (analyserNode && gainNode && audioContext) {
        const finalGain = smoothedGain * vars.savedVolume;
        gainNode.gain.setValueAtTime(finalGain, audioContext.currentTime);
    }

    console.log('[volume-stabilizer] 固定增益: gainDb=' + gainDb.toFixed(1) + 'dB → linear=' + linearGain.toFixed(3) + 'x');
}

/**
 * 切换电台时重置增益状态，让新电台从默认值重新开始
 */
function resetVolumeGain() {
    smoothedGain = 1.0;
    _gainInitialized = false;
    _useFixedGain = false;

    // ExoPlayer: 重置 GainAudioProcessor 增益
    if (window.RadioPlayer && window.RadioPlayer.resetGain) {
        window.RadioPlayer.resetGain();
    }
}

/**
 * 保存当前增益状态（在稳定化开关 OFF 前调用，以便恢复）
 */
function saveGainState() {
    _savedGainState = {
        smoothedGain: smoothedGain,
        _useFixedGain: _useFixedGain,
        _gainInitialized: _gainInitialized
    };
}

/**
 * 恢复之前保存的增益状态（在稳定化开关 ON 时调用）
 * @returns {boolean} 是否成功恢复
 */
function restoreStationGain() {
    if (!_savedGainState) return false;
    smoothedGain = _savedGainState.smoothedGain;
    _useFixedGain = _savedGainState._useFixedGain;
    _gainInitialized = _savedGainState._gainInitialized;
    _savedGainState = null;

    // 立即应用恢复后的增益
    const vars = getSharedVars();
    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        // ExoPlayer: 恢复 GainAudioProcessor 增益
        if (_gainInitialized && window.RadioPlayer.setGainDb) {
            const gainDb = 20 * Math.log10(smoothedGain);
            window.RadioPlayer.setGainDb(gainDb);
        }
        window.RadioPlayer.setVolume(vars.savedVolume);
    } else if (analyserNode && gainNode && audioContext) {
        const finalGain = smoothedGain * vars.savedVolume;
        gainNode.gain.setValueAtTime(finalGain, audioContext.currentTime);
    }
    return true;
}

// 暴露到全局，供 station-manager.js 和 settings.js 调用
window.initializeWithPresetGain = initializeWithPresetGain;
window.setFixedGain = setFixedGain;
window.resetVolumeGain = resetVolumeGain;
window.saveGainState = saveGainState;
window.restoreStationGain = restoreStationGain;

console.log('[volume-stabilizer.js] 已加载');
