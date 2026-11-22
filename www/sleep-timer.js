/**
 * sleep-timer.js — 定时关闭的统一管理器（1592）
 *
 * 背景：此前「定时关闭」有两套完全独立的实现，互不相通：
 *   ① 标准模式 settings.js —— 状态只在内存、到点退出 App、会调原生兜底；
 *   ② 极简模式 pure-listen.js —— 状态存 brPureSleepEnd、到点仅暂停、**不调原生**
 *      → 熄屏后 JS 定时器被挂起，极简模式下定时实际失效。
 * 两处档位也曾不一致（15/30/45/60 vs 30/60/90）。
 *
 * 本模块是**唯一真源**：状态、计时、持久化、原生桥、到点行为全在这里。
 * 两处 UI 降为薄适配层：只负责渲染 + 调用本模块，不再各自维护定时状态。
 *
 * 对外 API：
 *   SleepTimer.setMinutes(15|30|45|60)  设定定时
 *   SleepTimer.setMs(ms)                按毫秒设定
 *   SleepTimer.cancel()                 取消
 *   SleepTimer.remainingMs()            剩余毫秒（0 = 未激活）
 *   SleepTimer.totalMs()                本次设定的总时长（用于回显所选档位）
 *   SleepTimer.isActive()               是否生效中
 *   SleepTimer.onChange(fn)             订阅状态变化，返回取消订阅函数
 *   SleepTimer.fire()                   供原生回调触发（自带去重）
 */
(function () {
    'use strict';

    var STORE_KEY = 'brSleepEnd';
    var LEGACY_KEY = 'brPureSleepEnd';   // 旧极简页的键，首次运行时迁移一次
    var TICK_MS = 1000;
    // 过期多久之内仍视为「刚刚到点」→ 正常触发停播+退出；
    // 超过则视为「App 已关闭期间的旧定时」（如 22:00 设 60 分钟、23:30 才重开），
    // 只静默清除，否则会在用户重开 App 时莫名弹提示并直接关掉应用。
    var STALE_GRACE_MS = 120000;

    var _endAt = 0;      // 到点时间戳（epoch ms），0 = 未激活
    var _totalMs = 0;    // 本次设定的总时长
    var _tick = null;
    var _firing = false; // 到点去重：原生停播与 JS 到点可能各触发一次
    var _subs = [];

    function _now() { return Date.now(); }

    function remainingMs() {
        if (!_endAt) return 0;
        var left = _endAt - _now();
        return left > 0 ? left : 0;
    }

    function isActive() { return remainingMs() > 0; }

    function _persist() {
        try {
            if (_endAt > _now()) localStorage.setItem(STORE_KEY, String(_endAt));
            else localStorage.removeItem(STORE_KEY);
        } catch (e) { /* 隐私模式/配额满，忽略 */ }
    }

    function _notify() {
        var left = remainingMs();
        for (var i = 0; i < _subs.length; i++) {
            try { _subs[i](left, _totalMs); } catch (e) { /* 单个订阅者出错不影响其它 */ }
        }
    }

    function _ensureTick() {
        if (_tick) return;
        _tick = setInterval(_onTick, TICK_MS);
    }

    function _stopTick() {
        if (_tick) { clearInterval(_tick); _tick = null; }
    }

    function _onTick() {
        if (!_endAt) { _stopTick(); return; }
        if (remainingMs() > 0) { _notify(); return; }
        _fire();
    }

    // 原生兜底：WebView 熄屏后 JS 定时器会被挂起，必须由常驻前台音频服务真正停播。
    // 两端接口同名：Android AudioInterface.setSleepTimer(int seconds)、
    // iOS RadioPlayerBridge "setSleepTimer" 消息。网页端无桥，自动跳过。
    function _syncNative() {
        var rp = window.RadioPlayer;
        if (!rp) return;
        try {
            if (isActive() && typeof rp.setSleepTimer === 'function') {
                rp.setSleepTimer(Math.ceil(remainingMs() / 1000));
            } else if (!isActive() && typeof rp.cancelSleepTimer === 'function') {
                rp.cancelSleepTimer();
            }
            // 1664：桌面小组件定时区（台名行右端时钟/倒计时）与 App 共享同一到点时间戳。
            // widget 侧点击循环 15→30→45→60→取消 走同一份 prefs；App 内设定/取消时
            // 同步写入并刷新桌面实例。旧版 APK 无该接口，忽略。
            if (typeof rp.syncSleepEndToWidget === 'function') {
                rp.syncSleepEndToWidget(_endAt || 0);
            }
        } catch (e) { /* 旧版 APK 无该接口，忽略 */ }
    }

    function setMs(ms) {
        ms = Math.round(Number(ms) || 0);
        if (ms <= 0) { cancel(); return; }
        _firing = false;
        _totalMs = ms;
        _endAt = _now() + ms;
        _persist();
        _syncNative();
        _ensureTick();
        _notify();
    }

    function setMinutes(mins) { setMs((Number(mins) || 0) * 60000); }

    function cancel() {
        _endAt = 0;
        _totalMs = 0;
        _firing = false;
        _persist();
        _stopTick();
        _syncNative();
        _notify();
    }

    /**
     * 到点：停播 → 提示 → 退出 App
     * 与标准模式原有行为一致（用户 2026-11-17 确认统一为「停播并退出」）。
     */
    function _fire() {
        if (_firing) return;
        _firing = true;

        _endAt = 0;
        _stopTick();
        _persist();
        _notify();

        var t = window.t || function (k) { return k; };
        try {
            if (typeof window.showToast === 'function') {
                window.showToast(t('timerTriggered', '定时关闭已触发，播放已停止'), 'info', 4000);
            }
        } catch (e) { /* 忽略 */ }

        setTimeout(function () {
            try {
                if (typeof window.stopPlayback === 'function') window.stopPlayback();
                else if (window.RadioPlayer && typeof window.RadioPlayer.stop === 'function') window.RadioPlayer.stop();
            } catch (e) { /* 忽略 */ }

            var _totalMsReset = function () { _totalMs = 0; _firing = false; };
            setTimeout(function () {
                _totalMsReset();
                try {
                    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
                        window.Capacitor.Plugins.App.closeApp();
                    } else {
                        window.close();
                    }
                } catch (e) { /* 网页端常被浏览器拦截，属预期 */ }
            }, 300);
        }, 200);
    }

    function onChange(fn) {
        if (typeof fn !== 'function') return function () {};
        _subs.push(fn);
        try { fn(remainingMs(), _totalMs); } catch (e) {}
        return function () {
            var i = _subs.indexOf(fn);
            if (i >= 0) _subs.splice(i, 1);
        };
    }

    // ---------- 初始化：迁移旧键 + 恢复未到点的定时 ----------
    (function _boot() {
        var saved = 0;
        try {
            saved = parseInt(localStorage.getItem(STORE_KEY) || '0', 10) || 0;
            if (!saved) {
                // 迁移极简页旧键，避免用户已设的定时在升级后丢失
                var legacy = parseInt(localStorage.getItem(LEGACY_KEY) || '0', 10) || 0;
                if (legacy > _now()) {
                    saved = legacy;
                    localStorage.setItem(STORE_KEY, String(legacy));
                }
                try { localStorage.removeItem(LEGACY_KEY); } catch (e2) {}
            }
        } catch (e) {}

        if (!saved) return;

        if (saved - _now() > STALE_GRACE_MS) {
            // 仍在有效期内（如热更/重启后继续计时）→ 接着走，并补设原生兜底
            // 剩余时长未知，按「到点时间」反推总时长不可行；UI 只显示倒计时，不显示档位回选。
            _endAt = saved;
            _totalMs = 0;
            _syncNative();
            _ensureTick();
        } else {
            // 已过期且超出宽限 → 静默清除，不打扰用户
            try { localStorage.removeItem(STORE_KEY); } catch (e3) {}
        }
    })();

    // 回到前台立即校准：熄屏期间 tick 被节流，回前台时可能已越过到点时间
    document.addEventListener('visibilitychange', function () {
        if (document.hidden || !_endAt) return;
        if (remainingMs() > 0) { _notify(); return; }
        if (_endAt && (_now() - _endAt) > STALE_GRACE_MS) {
            // 长时间离开后才回前台：视为旧定时，静默清除（原生多半已停播）
            _endAt = 0; _totalMs = 0; _persist(); _stopTick(); _notify();
            return;
        }
        _fire();
    });

    window.SleepTimer = {
        setMinutes: setMinutes,
        setMs: setMs,
        cancel: cancel,
        remainingMs: remainingMs,
        totalMs: function () { return _totalMs; },
        isActive: isActive,
        onChange: onChange,
        fire: _fire
    };

    // 兼容旧钩子：历史上 settings.js 曾把 onTimerComplete 挂在这里但无人调用，
    // 现在指向统一实现的到点处理，保持语义一致。
    window.PlayerCore = window.PlayerCore || {};
    window.PlayerCore.onSleepTimerFired = _fire;
})();
