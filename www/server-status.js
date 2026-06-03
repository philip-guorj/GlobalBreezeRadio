/**
 * BR Server Status — 服务器心跳检测模块
 * 
 * 功能：
 *   1. 每 30s 探测服务器健康状态
 *   2. 记录服务器失联状态于 window._brServerStatus
 *   3. 区分"网络不通 (no-internet)"和"服务器失联 (server-offline)"
 * 
 * 全局状态：
 *   window._brServerStatus.get() → 'online' | 'server-offline' | 'no-internet' | 'unknown'
 *   window._brServerStatus.isOnline() → boolean (true = 一切正常)
 * 
 * 注意：不再弹连接状态消息，但保留 server-status-change 事件广播（仅用于数据刷新）。
 */
(function() {
    'use strict';

    const CHECK_INTERVAL = 30000; // 30s
    const SERVER_TIMEOUT = 5000;  // 5s
    const CDN_TIMEOUT = 3000;     // 3s
    const CONSECUTIVE_FAILS = 10;  // 连续失败 N 次才弹横幅

    const STATUS = {
        ONLINE: 'online',
        SERVER_OFFLINE: 'server-offline',
        NO_INTERNET: 'no-internet',
        UNKNOWN: 'unknown'
    };

    let _status = STATUS.UNKNOWN;   // 内部状态（isOnline/get 立刻反映真实情况）
    let _emittedStatus = STATUS.UNKNOWN; // 已广播的状态（控制横幅显隐）
    let _timer = null;
    let _checking = false;
    let _failCount = 0;    // 连续失败计数

    function get() { return _status; }

    function isOnline() { return _status === STATUS.ONLINE; }

    /**
     * 更新内部状态（立刻生效，影响 isOnline/get）
     * 但只有满足条件时才广播事件（影响横幅显隐）
     */
    function setStatus(newStatus) {
        const oldStatus = _status;
        _status = newStatus;
        console.log('[server-status] ' + (oldStatus !== newStatus ? oldStatus + ' → ' + newStatus : '保持 ' + newStatus));

        // 决定是否广播事件
        var shouldEmit = false;
        if (newStatus === STATUS.ONLINE) {
            // 恢复联机 → 立即广播（关闭横幅）
            shouldEmit = true;
        } else if (newStatus === STATUS.NO_INTERNET) {
            // 本机断网 → 立即广播（用户需要知道）
            shouldEmit = true;
        } else if (newStatus === STATUS.SERVER_OFFLINE && _failCount >= CONSECUTIVE_FAILS) {
            // 服务器失联 → 连续 N 次后才广播（避免频繁弹横幅）
            shouldEmit = true;
        }

        if (shouldEmit && _emittedStatus !== newStatus) {
            _emittedStatus = newStatus;
            console.log('[server-status] 状态变化: ' + _emittedStatus + ' (不弹消息，仅触发数据刷新)');
            // 广播事件供 station-manager 重新拉取电台数据
            if (typeof window.eventBus !== 'undefined') {
                window.eventBus.emit('server-status-change', {status: newStatus, oldStatus: oldStatus});
            }
        }
    }

    /**
     * 探测服务器是否可达
     */
    async function checkServer() {
        if (_checking) return;
        _checking = true;
        try {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                _failCount = 0;
                setStatus(STATUS.NO_INTERNET);
                return;
            }

            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(function() { controller.abort(); }, SERVER_TIMEOUT);
                const resp = await fetch('https://breezeradio.com.cn/proxy/health', {
                    method: 'GET',
                    cache: 'no-store',
                    signal: controller.signal
                });
                clearTimeout(timeoutId);
                if (resp.ok) {
                    _failCount = 0;
                    setStatus(STATUS.ONLINE);
                } else {
                    fail(STATUS.SERVER_OFFLINE);
                }
            } catch (e) {
                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(function() { controller.abort(); }, CDN_TIMEOUT);
                    await fetch('https://cdn.jsdelivr.net/npm/hls.js@latest/dist/hls.min.js', {
                        method: 'HEAD',
                        cache: 'no-cache',
                        signal: controller.signal
                    });
                    clearTimeout(timeoutId);
                    fail(STATUS.SERVER_OFFLINE);
                } catch (e2) {
                    _failCount = 0;
                    setStatus(STATUS.NO_INTERNET);
                }
            }
        } finally {
            _checking = false;
        }
    }

    /** 记录一次失败，累计到阈值才广播事件 */
    function fail(which) {
        _failCount++;
        console.log('[server-status] 失败 #' + _failCount + '/' + CONSECUTIVE_FAILS);
        setStatus(which);
    }

    function start() {
        stop();
        checkServer(); // 立即执行首次检测
        _timer = setInterval(checkServer, CHECK_INTERVAL);
    }

    function stop() {
        if (_timer) {
            clearInterval(_timer);
            _timer = null;
        }
    }

    // 监听浏览器 online/offline 事件
    if (typeof window !== 'undefined') {
        window.addEventListener('online', function() {
            console.log('[server-status] Browser online event — 立即检测');
            setTimeout(checkServer, 500); // 稍作延迟，等网络稳定
        });
        window.addEventListener('offline', function() {
            console.log('[server-status] Browser offline event');
            setStatus(STATUS.NO_INTERNET);
        });
    }

    // 暴露全局接口
    window._brServerStatus = {
        get: get,
        isOnline: isOnline,
        STATUS: STATUS,
        start: start,
        stop: stop,
        checkNow: checkServer
    };

    console.log('[server-status.js] 已加载');
})();
