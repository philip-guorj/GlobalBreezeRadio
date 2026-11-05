/**
 * BR Server Status — 服务器心跳检测模块 v3.12.0
 * 
 * 功能：
 *   1. 每 10s 探测服务器健康状态（页面可见时），切回前台立即检测
 *   2. 记录服务器失联状态于 window._brServerStatus
 *   3. 区分"网络不通 (no-internet)"和"服务器失联 (server-offline)"
 *   4. v3.12.0: 双层降级检测（jsDelivr + 百度），解决中国移动网络误判断网
 * 
 * 全局状态：
 *   window._brServerStatus.get() → 'online' | 'server-offline' | 'no-internet' | 'unknown'
 *   window._brServerStatus.isOnline() → boolean (true = 一切正常)
 * 
 * 注意：不再弹连接状态消息，但保留 server-status-change 事件广播（仅用于数据刷新）。
 */
(function() {
    'use strict';

    const CHECK_INTERVAL = 10000; // 10s（缩短间隔，更快感知网络恢复）
    const SERVER_TIMEOUT = 5000;  // 5s
    const CDN_TIMEOUT = 5000;     // 5s（弱网下避免误判）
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

    // stats-source.js 缺失（加载异常）时的兜底探针：保留原直连 fetch 行为，
    // 并补 brStatsCode 标记使下方失败分支语义不变
    async function _legacyStatsProbe() {
        const controller = new AbortController();
        const timeoutId = setTimeout(function() { controller.abort(); }, SERVER_TIMEOUT);
        try {
            const resp = await fetch('https://breezeradio.com.cn/api/v1/stats', {
                method: 'GET',
                cache: 'no-store',
                signal: controller.signal
            });
            if (!resp.ok) {
                const he = new Error('HTTP ' + resp.status);
                he.brStatsCode = 'http';
                throw he;
            }
        } finally {
            clearTimeout(timeoutId);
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
                // P2-③ stats 单一真源：探针改走 window._BRStats（60s TTL 缓存 + Promise 去重）。
                // 在线期与 station-data 共享同一份 1 次/分钟的 stats 请求（缓存命中不发网络）；
                // 失败不写缓存，断线后本 10s 探针每 10s 自动重试，恢复感知仍保持 10s 节奏。
                const statsP = (typeof window._BRStats === 'object' && window._BRStats)
                    ? window._BRStats.get()
                    : _legacyStatsProbe();
                await statsP;
                _failCount = 0;
                setStatus(STATUS.ONLINE);
            } catch (e) {
                if (e && e.brStatsCode === 'http') {
                    // HTTP 非 2xx：服务器可达但异常（与原 resp.ok=false 分支同语义）
                    fail(STATUS.SERVER_OFFLINE);
                    return;
                }
                // 网络层失败/超时 → 原双层降级判断：
                // 第一层降级：尝试国际 CDN (jsDelivr) — 国际用户正常，中国可能被墙
                var cdnOk = false;
                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(function() { controller.abort(); }, CDN_TIMEOUT);
                    await fetch('https://cdn.jsdelivr.net/npm/hls.js@latest/dist/hls.min.js', {
                        method: 'HEAD',
                        cache: 'no-cache',
                        signal: controller.signal
                    });
                    clearTimeout(timeoutId);
                    cdnOk = true;
                } catch (_) {}
                if (cdnOk) {
                    fail(STATUS.SERVER_OFFLINE);
                    return;
                }
                // 第二层降级：尝试国内可达的 URL (百度) — 解决中国移动网络误判问题
                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(function() { controller.abort(); }, CDN_TIMEOUT);
                    await fetch('https://www.baidu.com/', {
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
        // 页面从后台切回前台时立即检测（用户可能刚从 WiFi 切回）
        document.addEventListener('visibilitychange', function() {
            if (document.visibilityState === 'visible') {
                console.log('[server-status] 页面回到前台，立即检测');
                checkServer();
            }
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
