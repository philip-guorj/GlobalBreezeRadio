/**
 * user-behavior.js — 寰宇听风用户行为追踪
 * 自动记录页面访问时长 + 支持主动上报功能事件
 * 数据发送到 /api/v2/usage/page-view 和 /api/v2/usage/event
 */
(function () {
    'use strict';

    var _pageStart = null;
    var _currentPage = '';
    var _sendTimer = null;
    var _flushQueue = [];
    var _sessionId = '';

    // 会话 ID（sessionStorage 持久，刷新页面保持同一会话）
    function _getSessionId() {
        if (_sessionId) return _sessionId;
        try {
            _sessionId = sessionStorage.getItem('br_usage_session');
            if (!_sessionId) {
                _sessionId = 's' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
                sessionStorage.setItem('br_usage_session', _sessionId);
            }
        } catch (e) {
            _sessionId = '';
        }
        return _sessionId;
    }

    // P2-③ heartbeat 收口：心跳统一走 window._BRHeartbeat 单例（心跳实现、30s 节奏、
    // 后台抑制/前台补发语义全部在 heartbeat-beacon.js 内）；本模块只负责启停时机。
    // 单例 start() 幂等——无论本模块被调用几次，全应用只有一个心跳 timer。
    function _hbStart(immediate) {
        if (typeof window._BRHeartbeat === 'object' && window._BRHeartbeat) {
            window._BRHeartbeat.start(immediate);
        }
    }

    function _hbStop() {
        if (typeof window._BRHeartbeat === 'object' && window._BRHeartbeat) {
            window._BRHeartbeat.stop();
        }
    }

    // 延迟发送，攒一批再送
    function _scheduleFlush() {
        if (_sendTimer) return;
        _sendTimer = setTimeout(_doFlush, 3000);
    }

    function _doFlush() {
        _sendTimer = null;
        var batch = _flushQueue.splice(0);
        if (!batch.length) return;
        for (var i = 0; i < batch.length; i++) {
            _sendPageView(batch[i]);
        }
    }

    function _sendPageView(record) {
        try {
            if (navigator.sendBeacon) {
                var blob = new Blob([JSON.stringify(record)], { type: 'application/json' });
                navigator.sendBeacon('/api/v2/usage/page-view', blob);
            } else {
                var xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/v2/usage/page-view');
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.send(JSON.stringify(record));
            }
        } catch (e) {}
    }

    function _getUserId() {
        if (typeof window.isLoggedIn === 'function' && window.isLoggedIn()) {
            // 用户身份由 user-auth.js 统一维护：优先用它暴露的 getter，
            // 避免硬编码 key（历史上误用 'br_user'，实际是 'brUserInfo' + 字段 userId，
            // 导致所有登录用户事件都被记成匿名）。
            try {
                if (typeof window.getUserInfo === 'function') {
                    var info = window.getUserInfo();
                    if (info) return info.userId || info.id || info.uid || '';
                }
            } catch (e) {}
            try {
                var u = localStorage.getItem('brUserInfo') || sessionStorage.getItem('brUserInfo');
                if (u) { var p = JSON.parse(u); return p.userId || p.id || p.uid || ''; }
            } catch (e) {}
        }
        return '';
    }

    function _getDeviceId() {
        try {
            if (typeof window.getOrCreateDeviceId === 'function') return window.getOrCreateDeviceId() || '';
        } catch (e) {}
        return '';
    }

    function _getBrowser() {
        var ua = navigator.userAgent || '';
        if (/BreezeRadio|Capacitor/.test(ua)) return 'APK';
        if (/Chrome/.test(ua)) return 'Chrome';
        if (/Safari/.test(ua) && !/Chrome/.test(ua)) return 'Safari';
        if (/Firefox/.test(ua)) return 'Firefox';
        if (/Edg/.test(ua)) return 'Edge';
        return 'Other';
    }

    /**
     * 上报一次页面访问
     * @param {string} url 页面路径
     * @param {string} title 页面标题
     * @param {number} duration 停留秒数
     * @param {object} extra 额外字段
     */
    function trackPageView(url, title, duration, extra) {
        url = url || location.pathname + location.search;
        title = title || document.title;
        duration = Math.max(0, Math.round(duration || 0));
        if (duration < 3 && _currentPage === url) return; // 太短忽略
        var record = {
            user_id: _getUserId(),
            device_id: _getDeviceId(),
            ip_address: '',
            page_url: url.substring(0, 500),
            page_title: title.substring(0, 200),
            duration_seconds: duration,
            browser: _getBrowser(),
            ua: (navigator.userAgent || '').substring(0, 300),
            ts: Date.now()
        };
        if (extra) {
            for (var k in extra) {
                if (extra.hasOwnProperty(k)) record[k] = extra[k];
            }
        }
        _flushQueue.push(record);
        _scheduleFlush();
    }

    /**
     * 主动上报功能事件
     * @param {string} feature 功能标识，如 'favorite_add', 'search', 'share'
     * @param {string} [targetId] 目标ID（电台UUID等）
     * @param {object} [meta] 额外信息
     */
    function trackEvent(feature, targetId, meta) {
        if (!feature) return;
        var record = {
            user_id: _getUserId(),
            device_id: _getDeviceId(),
            feature: String(feature).substring(0, 50),
            target_id: targetId ? String(targetId).substring(0, 100) : null,
            meta: meta ? JSON.stringify(meta).substring(0, 1000) : null,
            browser: _getBrowser(),
            ua: (navigator.userAgent || '').substring(0, 300),
            ts: Date.now()
        };
        try {
            if (navigator.sendBeacon) {
                var blob = new Blob([JSON.stringify(record)], { type: 'application/json' });
                navigator.sendBeacon('/api/v2/usage/event', blob);
            } else {
                var xhr = new XMLHttpRequest();
                xhr.open('POST', '/api/v2/usage/event');
                xhr.send(JSON.stringify(record));
            }
        } catch (e) {}
    }

    // 页面可见性变化时上报 + 启停心跳
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
            var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
            trackPageView(_currentPage, document.title, dur);
            _pageStart = null;
            _hbStop();
        } else {
            _hbStart(true); // 回到前台立即补一次心跳，快速恢复在线（start 幂等，不叠加 timer）
        }
    });

    // 页面卸载时上报
    window.addEventListener('beforeunload', function () {
        var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
        trackPageView(_currentPage, document.title, dur);
        _hbStop();
    });

    // 开始计时
    function _startTracking() {
        _currentPage = location.pathname + location.search;
        _pageStart = Date.now();
    }

    // SPA 路由支持：监听 hash 变化和 history pushState
    var origPushState = history.pushState;
    var origReplaceState = history.replaceState;
    history.pushState = function () {
        origPushState.apply(history, arguments);
        var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
        trackPageView(_currentPage, document.title, dur);
        _currentPage = location.pathname + location.search;
        _pageStart = Date.now();
    };
    history.replaceState = function () {
        origReplaceState.apply(history, arguments);
        _currentPage = location.pathname + location.search;
    };
    window.addEventListener('hashchange', function () {
        var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
        trackPageView(_currentPage, document.title, dur);
        _currentPage = location.pathname + location.search;
        _pageStart = Date.now();
    });

    // 暴露全局 API
    window.trackBehavior = {
        pageView: trackPageView,
        event: trackEvent,
        _start: _startTracking
    };

    // 初始化
    _startTracking();
    _hbStart(false); // 进入页面 30 秒后开始心跳上报（首个 tick 在 30s，节奏由单例维护）

    // 登录状态变化时重置计时
    var _lastLoginState = window.isLoggedIn ? window.isLoggedIn() : false;
    setInterval(function () {
        var cur = window.isLoggedIn ? window.isLoggedIn() : false;
        if (cur !== _lastLoginState) {
            _lastLoginState = cur;
            var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
            trackPageView(_currentPage, document.title, dur);
            _pageStart = Date.now();
        }
    }, 5000);

})();
