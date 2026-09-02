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
    var _hbTimer = null;
    var _hbInterval = 30000; // 心跳间隔：进入页面 30 秒后开始，每 30 秒一次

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

    function _sendHeartbeat() {
        if (document.visibilityState === 'hidden') return; // 后台不心跳
        var record = {
            session_id: _getSessionId(),
            user_id: _getUserId(),
            device_id: _getDeviceId(),
            page_url: (location.pathname + location.search).substring(0, 500),
            browser: _getBrowser(),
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
        } catch (e) {}
    }

    function _startHeartbeat() {
        _stopHeartbeat();
        _hbTimer = setInterval(_sendHeartbeat, _hbInterval);
    }

    function _stopHeartbeat() {
        if (_hbTimer) { clearInterval(_hbTimer); _hbTimer = null; }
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
            try {
                var u = localStorage.getItem('br_user') || sessionStorage.getItem('br_user');
                if (u) { var p = JSON.parse(u); return p.id || p.uid || ''; }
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
            _stopHeartbeat();
        } else {
            _startHeartbeat();
            _sendHeartbeat(); // 回到前台立即补一次心跳，快速恢复在线
        }
    });

    // 页面卸载时上报
    window.addEventListener('beforeunload', function () {
        var dur = _pageStart ? (Date.now() - _pageStart) / 1000 : 0;
        trackPageView(_currentPage, document.title, dur);
        _stopHeartbeat();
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
    _startHeartbeat(); // 进入页面 30 秒后开始心跳上报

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
