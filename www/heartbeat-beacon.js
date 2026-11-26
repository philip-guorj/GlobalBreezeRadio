/**
 * heartbeat-beacon.js — /api/v2/usage/heartbeat 单路上报（P2-③ 轮询治理）
 *
 * 治理前：心跳逻辑内嵌在 js/user-behavior.js（单一 timer）。体检报告"heartbeat ×4
 *   并发"经沙箱实测与全仓审计澄清：单页面内始终只有 1 路心跳（30s 一次），"×4"
 *   是 2 分钟窗口内累计 4 条；但全局层缺少收口机制，无法防未来多发起方各建 timer。
 * 治理后：心跳收口到 window._BRHeartbeat 单例：
 *   - start() 幂等：无论多少调用方（含重复调用），全应用只有一个 30s timer
 *   - 上报字段/语义与原实现完全一致：session/user/device/page/browser/ua，30s 节奏，
 *     后台（visibilityState=hidden）不心跳，回前台立即补一次
 *   - stop() 幂等；页面前台→后台/卸载时调用
 *
 * API：
 *   window._BRHeartbeat.start(immediate?)  immediate=true 时立即发一次
 *   window._BRHeartbeat.stop()
 *   window._BRHeartbeat.isRunning()        → boolean
 */
(function () {
    'use strict';

    var INTERVAL = 30000; // 30s 节奏（与原实现一致）
    var _timer = null;

    // 会话 ID：与 user-behavior.js 同键同格式（sessionStorage 持久，刷新保持同一会话）
    function _sessionId() {
        try {
            var id = sessionStorage.getItem('br_usage_session');
            if (id) return id;
            id = 's' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
            sessionStorage.setItem('br_usage_session', id);
            return id;
        } catch (e) {
            return '';
        }
    }

    function _userId() {
        if (typeof window.isLoggedIn === 'function' && window.isLoggedIn()) {
            // 与 js/user-behavior.js 保持一致：优先用 user-auth.js 暴露的 getter，
            // 历史硬编码 'br_user' 与实际 'brUserInfo'/userId 不符，导致在线用户记成匿名。
            try {
                if (typeof window.getUserInfo === 'function') {
                    var info = window.getUserInfo();
                    if (info) return info.userId || info.id || info.uid || '';
                }
            } catch (e) { /* 忽略 */ }
            try {
                var u = localStorage.getItem('brUserInfo') || sessionStorage.getItem('brUserInfo');
                if (u) {
                    var p = JSON.parse(u);
                    return p.userId || p.id || p.uid || '';
                }
            } catch (e) { /* 忽略 */ }
        }
        return '';
    }

    function _deviceId() {
        try {
            if (typeof window.getOrCreateDeviceId === 'function') return window.getOrCreateDeviceId() || '';
        } catch (e) { /* 忽略 */ }
        return '';
    }

    function _browser() {
        var ua = navigator.userAgent || '';
        if (/BreezeRadio|Capacitor/.test(ua)) return 'APK';
        if (/Chrome/.test(ua)) return 'Chrome';
        if (/Safari/.test(ua) && !/Chrome/.test(ua)) return 'Safari';
        if (/Firefox/.test(ua)) return 'Firefox';
        if (/Edg/.test(ua)) return 'Edge';
        return 'Other';
    }

    function _send() {
        if (document.visibilityState === 'hidden') return; // 后台不心跳
        var record = {
            session_id: _sessionId(),
            user_id: _userId(),
            device_id: _deviceId(),
            page_url: (location.pathname + location.search).substring(0, 500),
            browser: _browser(),
            ua: (navigator.userAgent || '').substring(0, 300)
        };
        try {
            if (navigator.sendBeacon) {
                var blob = new Blob([JSON.stringify(record)], { type: 'application/json' });
                navigator.sendBeacon('/api/v2/usage/heartbeat', blob);
            } else {
                var xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/v2/usage/heartbeat');
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.send(JSON.stringify(record));
            }
        } catch (e) { /* 静默：上报失败不影响主流程 */ }
    }

    function start(immediate) {
        if (!_timer) {
            _timer = setInterval(_send, INTERVAL);
        }
        if (immediate) _send();
    }

    function stop() {
        if (_timer) {
            clearInterval(_timer);
            _timer = null;
        }
    }

    window._BRHeartbeat = {
        start: start,
        stop: stop,
        isRunning: function () { return !!_timer; }
    };
})();
