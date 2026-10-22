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
// 默认走「固定增益」：用服务端量好的 gain_db（= -13 - loudness_db）一次性定好，播放期间不再变。
// 实时 RMS 闭环（_useFixedGain=false）只在电台没有任何服务端响度数据时才可能启用；
// 它每 100ms 按瞬时 RMS 拉一次增益，听感是"呼吸/忽大忽小"，默认关闭。
let _useFixedGain = true;

// 音量稳定参数（常量）
const TARGET_RMS = 0.25;
const SMOOTH_FACTOR = 0.3;
const GAIN_MIN = 0.1;
// 最大增益上限：8x = +18dB。
// 之前是 4x(+12dB)，但全库有 2098 个在播台的 gain_db 落在 12~18dB 区间，
// 被这个上限截断 → 归一化不到位，用户听感就是"有的台还是偏小"。
// 更高的值不再放（>18dB 基本是测量异常/死流，放大会把底噪轰出来）。
const GAIN_MAX = 8.0;       // 最大增益上限（+18dB）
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
    // VIP 权益门控（fail-closed）：非会员即便 isStabilized 被置真也不应用增益
    if (!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip())) return;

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
 * VIP 权益门控：普通用户不能使用音量稳定（fail-closed）
 * @returns {boolean} 仅当 VIP 且开关开启时为 true
 */
function canUseVolumeStabilization() {
    var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
    var on = true;
    try { on = (typeof getSetting === 'function') ? !!getSetting('radioVolumeStabilization', true) : true; } catch (e) {}
    return isVip && on;
}

/**
 * 统一应用音量稳定开关（受 VIP 门控）
 * - VIP 且开启：启用稳定
 * - 否则：强制关闭并把增益复位到用户音量（防止残留稳定增益）
 * @returns {boolean} 最终是否启用
 */
function applyVolumeStabilization() {
    var enabled = canUseVolumeStabilization();
    if (enabled) {
        setIsStabilized(true);
        // 立即生效：开关从「关」切到「开」（或刚开通 VIP）时，定时器可能还没启动、
        // 当前电台的 gain_db 也没重新应用 —— 旧实现表现为「开了没反应 / 要等切台才生效」。
        try {
            startStabilization();
            var _idx = (typeof window.currentStationIndex === 'number') ? window.currentStationIndex : -1;
            var _st = (Array.isArray(window.stations) && _idx >= 0) ? window.stations[_idx] : null;
            if (_st && _st.gain_db != null) setFixedGain(_st.gain_db);
        } catch (e) { /* ignore */ }
        return true;
    }
    setIsStabilized(false);
    try {
        if (typeof saveGainState === 'function') saveGainState();
        if (typeof stopStabilization === 'function') stopStabilization();
        if (typeof smoothedGain !== 'undefined') smoothedGain = 1.0;
        if (typeof _gainInitialized !== 'undefined') _gainInitialized = false;
        // 关闭后回到「固定增益」默认模式（不是实时 RMS），下次开启直接按 gain_db 生效
        if (typeof _useFixedGain !== 'undefined') _useFixedGain = true;
        var vol = (typeof window.savedVolume !== 'undefined' && window.savedVolume != null) ? window.savedVolume : 1.0;
        if (window.isUsingExoPlayer && window.RadioPlayer) {
            // 注意：原生 resetGain() 会重新启用 AGC（导致关不掉），必须用 setGainDb(0) 关 AGC 且增益归 1
            if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(false);
            if (window.RadioPlayer.setGainDb) window.RadioPlayer.setGainDb(0);
            window.RadioPlayer.setVolume(vol);
        } else if (typeof gainNode !== 'undefined' && gainNode && typeof audioContext !== 'undefined' && audioContext) {
            gainNode.gain.setValueAtTime(vol, audioContext.currentTime);
        }
    } catch (e) { /* ignore */ }
    return false;
}

// 暴露到全局，供 station-media.js / station-data.js / 我的页调用
window.canUseVolumeStabilization = canUseVolumeStabilization;
window.applyVolumeStabilization = applyVolumeStabilization;

// VIP 状态变化（登录 / 开通 / 过期）时重新评估门控
if (typeof window !== 'undefined') {
    window.addEventListener('br:auth-changed', function() {
        try { applyVolumeStabilization(); } catch (e) {}
    });
}

/**
 * 使用服务器预测量响度直接初始化增益，跳过收敛期
 * @param {number} estimatedRms - 服务器测量的 RMS 值（与 TARGET_RMS 同一量纲）
 */
function initializeWithPresetGain(estimatedRms) {
    if (estimatedRms == null || estimatedRms <= 0) return;
    // 用户/权益未开启音量稳定时不应用预置增益（修复“关不掉”）；并确保原生 AGC 关闭（每次切台重建处理器时生效）
    if (!window.isStabilized) {
        if (window.isUsingExoPlayer && window.RadioPlayer) {
            if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(false);
            if (window.RadioPlayer.setGainDb) window.RadioPlayer.setGainDb(0);
        }
        return;
    }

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
    // 这是服务端量好的预置值，播放期间保持不动（别让下面的 RMS 闭环再改它）
    _useFixedGain = true;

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
    // 用户/权益未开启音量稳定时不应用预置增益（修复“关不掉”）；并确保原生 AGC 关闭（每次切台重建处理器时生效）
    if (!window.isStabilized) {
        if (window.isUsingExoPlayer && window.RadioPlayer) {
            if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(false);
            if (window.RadioPlayer.setGainDb) window.RadioPlayer.setGainDb(0);
        }
        return;
    }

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
    // 默认固定增益模式：切台后由 setFixedGain(该台 gain_db) 立即定好，
    // 不再回退到实时 RMS 闭环（那会造成播放中的"呼吸感"）。
    _useFixedGain = true;

    if (!window.RadioPlayer) return;
    // OFF：必须关掉原生 AGC 并增益归 1（resetGain 会重新启用 AGC，导致关不掉）
    if (!window.isStabilized) {
        if (window.RadioPlayer.setGainDb) window.RadioPlayer.setGainDb(0);
        return;
    }
    // ON：切台重置为 AGC 默认（随后 setFixedGain 会用预置增益覆盖）
    if (window.RadioPlayer.resetGain) window.RadioPlayer.resetGain();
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
