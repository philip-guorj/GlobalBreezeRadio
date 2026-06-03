/**
 * audio-analyzer.js - 实时音频内容分析模块
 * 分析：语音/音乐分类、音调特征（高/低）、能量特征（有力/舒缓）
 * 依赖 audio-context.js 先加载
 */
'use strict';

// ============ 分析参数 ============
const ANALYZE_INTERVAL = 2000;  // ms，每2秒分析一次
const SMOOTHING = 0.85;
const HISTORY_LENGTH = 12;

// 频段定义 (基于 44.1kHz, fftSize 2048 → 1024 bins @ ~21.5Hz/bin)
const VOICE_FREQ_LOW = 300;    // 人声最低频 (Hz)
const VOICE_FREQ_HIGH = 3400;  // 人声最高频 (Hz)

// ============ 分析状态 ============
let audioAnalyzer = null;
let analyzeRunning = false;
let analysisTimer = null;

const rmsHistory = [];
const centroidHistory = [];

let analysisResult = {
    type: 'silence',       // 'voice' | 'music' | 'mixed' | 'silence'
    energy: 'medium',      // 'low' | 'medium' | 'high'
    pitch: 'medium',       // 'low' | 'medium' | 'high' (brightness)
    character: 'neutral',  // 'calm' | 'energetic' | 'neutral'
    rms: 0
};

// ============ 内部函数 ============

/**
 * 初始化分析器（在 AudioContext 就绪后调用）
 */
function _initAnalyzer() {
    if (audioAnalyzer) return;
    if (!audioContext || audioContext.state === 'closed') return;

    audioAnalyzer = audioContext.createAnalyser();
    audioAnalyzer.fftSize = 2048;               // 1024 个频率 bin，分辨率 ~21.5 Hz
    audioAnalyzer.smoothingTimeConstant = SMOOTHING;

    // 并联到 compressor 输出（不干扰主音频链）
    // 同时检查 analyserNode 确保完整音频链已就绪，防止连接"孤儿节点"触发原生层崩溃
    if (compressor && analyserNode) {
        try {
            compressor.connect(audioAnalyzer);
            console.log('[audio-analyzer] 分析器已连接');
        } catch (e) {
            console.warn('[audio-analyzer] 连接失败:', e);
        }
    } else {
        console.warn('[audio-analyzer] 音频链未就绪，跳过分析器连接');
    }
}

/**
 * 计算频谱质心 (spectral centroid) — 衡量音调高低
 * @param {Uint8Array} freqData - 频谱数据
 * @param {number} sampleRate - 采样率
 * @param {number} binCount - bin 数量
 * @returns {number} 频谱质心 (Hz)
 */
function _calcCentroid(freqData, sampleRate, binCount) {
    const binWidth = sampleRate / audioAnalyzer.fftSize;
    let weightedSum = 0;
    let magSum = 0;

    for (let i = 0; i < binCount; i++) {
        const mag = freqData[i] / 255;
        weightedSum += (i * binWidth) * mag;
        magSum += mag;
    }
    return magSum > 0 ? weightedSum / magSum : 0;
}

/**
 * 计算人声频段能量占比
 */
function _calcVoiceRatio(freqData, sampleRate, binCount) {
    const binWidth = sampleRate / audioAnalyzer.fftSize;
    const vStartBin = Math.floor(VOICE_FREQ_LOW / binWidth);
    const vEndBin = Math.ceil(VOICE_FREQ_HIGH / binWidth);

    let voiceEnergy = 0;
    let totalEnergy = 0;

    for (let i = 0; i < binCount; i++) {
        const mag = Math.pow(freqData[i] / 255, 2);
        totalEnergy += mag;
        if (i >= vStartBin && i <= vEndBin) {
            voiceEnergy += mag;
        }
    }
    return totalEnergy > 0 ? voiceEnergy / totalEnergy : 0;
}

/**
 * 计算 RMS 滚动方差 — 衡量音量波动（有力 vs 舒缓）
 */
function _calcRmsStd(rms) {
    rmsHistory.push(rms);
    if (rmsHistory.length > HISTORY_LENGTH) rmsHistory.shift();
    if (rmsHistory.length < 3) return 0;

    const avg = rmsHistory.reduce((a, b) => a + b, 0) / rmsHistory.length;
    const variance = rmsHistory.reduce((sum, v) => sum + Math.pow(v - avg, 2), 0) / rmsHistory.length;
    return avg > 0.001 ? Math.sqrt(variance) / avg : 0;
}

/**
 * 执行一次音频分析
 */
function _analyze() {
    if (!audioAnalyzer || !audioContext || audioContext.state === 'closed') return;
    if (!analyzeRunning) return;

    const binCount = audioAnalyzer.frequencyBinCount;
    const sampleRate = audioContext.sampleRate;
    const freqData = new Uint8Array(binCount);
    const timeData = new Float32Array(binCount);

    audioAnalyzer.getByteFrequencyData(freqData);
    audioAnalyzer.getFloatTimeDomainData(timeData);

    // ---- 1. RMS ----
    let sumSq = 0;
    for (let i = 0; i < binCount; i++) sumSq += timeData[i] * timeData[i];
    const rms = Math.sqrt(sumSq / binCount);

    // ---- 2. 频谱质心 (pitch/brightness) ----
    const centroid = _calcCentroid(freqData, sampleRate, binCount);

    // ---- 3. 人声能量占比 ----
    const voiceRatio = _calcVoiceRatio(freqData, sampleRate, binCount);

    // ---- 4. RMS 波动率 ----
    const rmsStd = _calcRmsStd(rms);

    // ---- 分类逻辑 ----

    // 类型: voice / music / mixed / silence
    let type = 'silence';
    if (rms < 0.008) {
        type = 'silence';
    } else if (voiceRatio > 0.50) {
        type = 'voice';
    } else if (voiceRatio > 0.28) {
        type = 'mixed';
    } else {
        // 检查低频频谱是否丰富（音乐的标志）
        const binWidth = sampleRate / audioAnalyzer.fftSize;
        const lowEndBin = Math.ceil(200 / binWidth);
        let lowFreqEnergy = 0;
        for (let i = 0; i < lowEndBin && i < binCount; i++) {
            lowFreqEnergy += Math.pow(freqData[i] / 255, 2);
        }
        type = (lowFreqEnergy > 0.01) ? 'music' : 'mixed';
    }

    // 能量
    let energy = 'medium';
    if (rms < 0.03) energy = 'low';
    else if (rms > 0.18) energy = 'high';

    // 音调 (brightness)
    let pitch = 'medium';
    if (centroid < 1200) pitch = 'low';
    else if (centroid > 3500) pitch = 'high';

    // 特征：RMS 变化率
    let character = 'neutral';
    if (rmsStd > 0.45) character = 'energetic';
    else if (rmsStd < 0.15) character = 'calm';

    // ---- 更新结果 ----
    analysisResult = { type, energy, pitch, character, rms };

    // ---- 事件通知 ----
    if (window.eventBus) {
        window.eventBus.emit('audio-analysis', analysisResult);
    }

    // ---- UI 更新 ----
    _updateDisplay(analysisResult);
}

// ============ UI 显示 ============

function _updateDisplay(result) {
    const el = document.getElementById('audioAnalysis');
    if (!el) return;

    // 类型图标
    const typeMap = {
        voice:   { icon: '🎤', zh: '语音', en: 'Voice' },
        music:   { icon: '🎵', zh: '音乐', en: 'Music' },
        mixed:   { icon: '🔉', zh: '混合', en: 'Mixed' },
        silence: { icon: '🤫', zh: '静音', en: 'Silence' }
    };
    const tInfo = typeMap[result.type] || typeMap.silence;

    // 特征
    const energyMap = {
        high:   { zh: '有力', en: 'Loud' },
        medium: { zh: '适中', en: 'Normal' },
        low:    { zh: '轻柔', en: 'Quiet' }
    };
    const pitchMap = {
        high:   { zh: '高音', en: 'Bright' },
        medium: { zh: '中音', en: 'Mid' },
        low:    { zh: '低音', en: 'Warm' }
    };
    const charMap = {
        energetic: { zh: '激昂', en: 'Energetic' },
        calm:      { zh: '舒缓', en: 'Calm' },
        neutral:   { zh: '平稳', en: 'Steady' }
    };

    const lang = (window.getLanguage && window.getLanguage()) || 'zh';
    const isZh = lang === 'zh';

    const typeStr = tInfo.icon + ' ' + (isZh ? tInfo.zh : tInfo.en);
    const energyStr = energyMap[result.energy] ? (isZh ? energyMap[result.energy].zh : energyMap[result.energy].en) : '';
    const pitchStr = pitchMap[result.pitch] ? (isZh ? pitchMap[result.pitch].zh : pitchMap[result.pitch].en) : '';
    const charStr = charMap[result.character] ? (isZh ? charMap[result.character].zh : charMap[result.character].en) : '';

    let text;
    if (result.type === 'silence') {
        text = typeStr;
    } else {
        text = typeStr + ' · ' + charStr + ' · ' + pitchStr + ' · ' + energyStr;
    }

    el.textContent = text;
}

// ============ 外部接口 ============

/**
 * 启动音频分析（在音频开始播放后调用）
 */
function startAudioAnalysis() {
    if (analyzeRunning) return;

    _initAnalyzer();
    if (!audioAnalyzer) {
        console.warn('[audio-analyzer] 分析器未就绪');
        return;
    }

    analyzeRunning = true;
    rmsHistory.length = 0;
    centroidHistory.length = 0;

    // 显示分析面板
    const el = document.getElementById('audioAnalysis');
    if (el) el.style.display = 'block';

    // 立即分析一次，之后定时
    _analyze();
    if (analysisTimer) clearInterval(analysisTimer);
    analysisTimer = setInterval(_analyze, ANALYZE_INTERVAL);

    console.log('[audio-analyzer] 已启动');
}

/**
 * 停止音频分析（暂停/切换电台时调用）
 */
function stopAudioAnalysis() {
    analyzeRunning = false;
    if (analysisTimer) {
        clearInterval(analysisTimer);
        analysisTimer = null;
    }

    const el = document.getElementById('audioAnalysis');
    if (el) {
        el.textContent = '';
        el.style.display = 'none';
    }

    console.log('[audio-analyzer] 已停止');
}

/**
 * 获取当前分析结果
 * @returns {object}
 */
function getAudioAnalysis() {
    return { ...analysisResult };
}

// ============ 暴露到全局 ============
window.startAudioAnalysis = startAudioAnalysis;
window.stopAudioAnalysis = stopAudioAnalysis;
window.getAudioAnalysis = getAudioAnalysis;

console.log('[audio-analyzer.js] 已加载');
