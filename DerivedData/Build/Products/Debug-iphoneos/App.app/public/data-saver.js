/**
 * BR Data Saver — 省流量模式（弱网体验优化）
 * 
 * 功能：
 *   1. 设置面板开关（radioDataSaver）
 *   2. 弱网自动检测（navigator.connection.effectiveType）：slow-2g/2g 自动开启 + 提示
 *   3. 开启后：
 *      - body 加 data-saver class（CSS 全局停动画/过渡）
 *      - 播放器 HLS 强制最低码率（station-hls.js 读取 isDataSaverEnabled）
 *      - 可扩展：降低刷新频率等
 * 
 * 存储键：radioDataSaver（'1' 开启）
 */
(function() {
    var KEY = 'radioDataSaver';
    var ASK_KEY = 'radioDataSaverAutoAsked';

    function isEnabled() {
        try { return localStorage.getItem(KEY) === '1'; } catch(e) { return false; }
    }

    function apply() {
        try {
            document.body.classList.toggle('data-saver', isEnabled());
        } catch(e) {}
        // 通知其他模块（播放器码率等）省流量状态变化
        try {
            document.dispatchEvent(new CustomEvent('datasaverchange', {
                detail: { enabled: isEnabled() }
            }));
        } catch(e) {}
    }

    function setEnabled(on) {
        try { localStorage.setItem(KEY, on ? '1' : '0'); } catch(e) {}
        apply();
    }

    // 弱网自动检测：slow-2g / 2g 自动开启（仅提示一次），3g 只提示不自动开
    function autoDetect() {
        try {
            if (localStorage.getItem(ASK_KEY)) return;
        } catch(e) { return; }
        var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (!conn || !conn.effectiveType) return;
        var et = conn.effectiveType;
        if (et !== 'slow-2g' && et !== '2g' && et !== '3g') return;
        try { localStorage.setItem(ASK_KEY, '1'); } catch(e) {}

        var autoOn = (et === 'slow-2g' || et === '2g');
        setTimeout(function() {
            if (autoOn && !isEnabled()) setEnabled(true);
            if (typeof window.showToast === 'function') {
                window.showToast(
                    window.t ? window.t('dataSaverAutoHint') : '检测到网络较慢，已开启省流量模式（可在设置中关闭）',
                    'warning', 6000
                );
            }
        }, 2500);
    }

    window.isDataSaverEnabled = isEnabled;
    window.setDataSaver = setEnabled;
    window.settingsDataSaverEnable = setEnabled;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() { apply(); autoDetect(); });
    } else {
        apply();
        autoDetect();
    }
})();
