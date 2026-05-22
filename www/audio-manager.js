/**
 * audio-manager.js - 音频管理模块
 * 封装 AudioContext、可视化、音量稳定相关逻辑
 * 使用 IIFE 模式，避免污染全局作用域
 * 全局变量挂到 window 供其他模块访问（保持原有耦合方式）
 */
(function() {
    'use strict';

    // ============ 模块私有变量 ============
    let audioContext = null;
    let gainNode = null;
    let compressor = null;
    let analyserNode = null;
    let dataArray = null;
    let bufferLength = 0;
    let visualizationRunning = false;
    let timeDataArray = null;
    let isStabilized = true;
    let stabilizeInterval = null;
    let smoothedGain = 1.0;

    // 音量稳定参数（常量）
    const TARGET_RMS = 0.3;
    const SMOOTH_FACTOR = 0.05;
    const GAIN_MIN = 0.1;
    const GAIN_MAX = 5.0;
    const MEASURE_INTERVAL = 100;
    const SILENCE_THRESHOLD = 0.001;

    // ============ 公开函数 ============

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

            const source = audioContext.createMediaElementSource(audio);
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
     * 启动音频可视化（播放图标发光效果）
     */
    function startVisualization() {
        if (visualizationRunning) return;
        visualizationRunning = true;
        updateGlow();
    }

    /**
     * 停止音频可视化
     */
    function stopVisualization() {
        visualizationRunning = false;
    }

    /**
     * 更新播放图标发光效果（requestAnimationFrame 循环调用）
     */
    function updateGlow() {
        if (!visualizationRunning) return;

        if (analyserNode && dataArray) {
            analyserNode.getByteFrequencyData(dataArray);

            let sum = 0;
            for (let i = 0; i < bufferLength; i++) {
                sum += dataArray[i];
            }
            let average = sum / bufferLength;
            let normalized = average / 255;

            const icon = document.getElementById('playIcon');
            if (icon) {
                icon.style.setProperty('--glow-size', (normalized * 40) + 'px');
                icon.style.setProperty('--glow-alpha-1', (0.5 + normalized * 0.5).toString());
                icon.style.setProperty('--glow-alpha-2', (0.3 + normalized * 0.7).toString());
                icon.style.setProperty('--glow-alpha-3', (0.1 + normalized * 0.4).toString());
            }
        }

        requestAnimationFrame(updateGlow);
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
        if (!isStabilized) return;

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

    // ============ 辅助函数 ============

    /**
     * 从 window 读取共享变量（由其他模块设置）
     */
    function getSharedVars() {
        return {
            savedVolume: window.savedVolume || 0.5,
            isUsingExoPlayer: window.isUsingExoPlayer || false,
            testedStationUrls: window.testedStationUrls || new Set()
        };
    }

    // ============ 暴露到全局 ============
    // station-manager 等模块需要调用这些函数
    window.initAudioContext = initAudioContext;
    window.startVisualization = startVisualization;
    window.stopVisualization = stopVisualization;
    window.startStabilization = startStabilization;
    window.stopStabilization = stopStabilization;

    // 暴露音量稳定控制函数（供外部启用/禁用）
    window.setIsStabilized = function(value) {
        isStabilized = value;
    };
    window.getIsStabilized = function() {
        return isStabilized;
    };

    // 暴露音频上下文（供调试或其他模块需要时访问）
    window._getAudioContext = function() {
        return { audioContext, gainNode, compressor, analyserNode };
    };

    console.log('[audio-manager.js] 已加载');

})();
