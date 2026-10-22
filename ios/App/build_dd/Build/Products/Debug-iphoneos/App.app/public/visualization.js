/**
 * visualization.js - 音频可视化模块
 * 播放图标发光效果，依赖 audio-context.js 先加载
 */

'use strict';

// ============ 模块变量 ============
let visualizationRunning = false;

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
window.stopVisualization = stopVisualization;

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

console.log('[visualization.js] 已加载');
