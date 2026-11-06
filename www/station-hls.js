/**
 * station-hls.js - HLS 播放控制模块
 * 从 station-manager.js 拆分
 */
// 注意：不使用 'use strict' —— 全局作用域下存在隐式变量赋值（如 origUrl）。

// ============ HLS.js 动态加载 ============
var _hlsPromise = null;
async function _ensureHlsLoaded() {
    if (typeof Hls !== 'undefined') return Promise.resolve();
    if (_hlsPromise) return _hlsPromise;
    _hlsPromise = new Promise(function(resolve, reject) {
        var script = document.createElement('script');
        script.src = 'hls.js?v=3.2.40';
        script.onload = function() { resolve(); };
        script.onerror = function() { reject(new Error('Failed to load hls.js')); };
        document.head.appendChild(script);
    });
    return _hlsPromise;
}

// ============ HLS CORS 受限域名 ============
// 这些服务器不发送正确 CORS 头，浏览器 XHR 会被拦
// 必须通过代理加载，并改写 m3u8 中的相对路径为代理绝对路径
const _CORS_BAD = [
    'ngcdn.cnr.cn', 'ngcdn001.cnr.cn', 'ngcdn002.cnr.cn',
    'satellitepull.cnr.cn', 'lhttp.qtfm.cn',
    'playtv-live.ifeng.com',
    // 2026-09-26 新增（实测依据：reports/backup_playback_scan_812_20260925.md）
    //   · live.ximalaya.com：带 Origin 请求返回 403（防盗链），浏览器直连必失败；主代理实测 200
    //   · ls.qingting.fm：带 Origin 返回 200 但不含 Access-Control-Allow-Origin（跨域被拦）；主代理实测 200
    'live.ximalaya.com', 'ls.qingting.fm'
];
window._CORS_BAD = _CORS_BAD;

function _isCorsRestricted(url) {
    return _CORS_BAD.some(function(d) { return url.indexOf(d) >= 0; });
}
window._isCorsRestricted = _isCorsRestricted;

// 服务端 /proxy/audio 的 HLS 重写标记：/proxy/audio?url=<urlencoded 绝对地址>
// （别名入口 /proxy/audio.m3u8 同理）。响应中出现该标记即表示服务端已重写完毕。
var _SERVER_REWRITE_MARK = /\/proxy\/audio(?:\.m3u8)?\?url=/;
var _SERVER_REWRITE_RE = /\/proxy\/audio(?:\.m3u8)?\?url=([^\s"']+)/g;

// 自定义 Hls.js loader — 拦截 playlist 加载，通过代理拉取并重写 .ts URL
// 解决 Blob URL 快照无法刷新直播 playlist 的问题
function _createHlsProxyLoader(proxyBase) {
    var DefaultLoader = Hls && Hls.DefaultConfig && Hls.DefaultConfig.loader;
    return function HlsProxyLoader(config) {
        var _loader = DefaultLoader ? new DefaultLoader(config) : null;
        return {
            load: function(context, loadConfig, callbacks) {
                var lType = context.type;
                if (_loader && (lType === 'manifest' || lType === 'level')) {
                    if (context.url.indexOf(proxyBase) !== 0) {
                        context.url = proxyBase + encodeURIComponent(context.url);
                    }
                    var origSuccess = callbacks.onSuccess;
                    callbacks.onSuccess = function(response, stats, ctx, details) {
                        if (response && typeof response.data === 'string') {
                            // ⚠️ 服务端 /proxy/audio 已自带 HLS 重写（server/api_server.py
                            //    _rewrite_m3u8）：把每个分片/密钥/子播放列表 URI 改写成
                            //    「相对本代理」的 /proxy/audio?url=<urlencoded 绝对地址>。
                            //    此时客户端若再按【源站】基准重写一次，会把 /proxy/audio?url=x
                            //    解析成「源站/proxy/audio?url=x」再包一层代理 → 代理去请求源站的
                            //    /proxy/audio → 404（"代理套代理"）→ 分片全挂、播不出声。
                            //    故：响应含服务端重写标记时，仅把地址规范化为绝对代理地址
                            //    （消除相对路径解析基准的不确定性，顺带避免嵌套）；否则保留
                            //    客户端重写兜底（本地 dev 代理等未启用服务端重写的场景）。
                            if (_SERVER_REWRITE_MARK.test(response.data)) {
                                response.data = response.data.replace(
                                    _SERVER_REWRITE_RE,
                                    function(m, enc) { return proxyBase + enc; }
                                );
                            } else {
                                var fetchUrl = (ctx ? ctx.url : '') || '';
                                var origUrl = fetchUrl;
                                if (origUrl.indexOf(proxyBase) === 0) {
                                    origUrl = decodeURIComponent(origUrl.substring(proxyBase.length));
                                }
                                var base = origUrl.slice(0, origUrl.lastIndexOf('/') + 1);
                                response.data = response.data.split('\n').map(function(ln) {
                                    var t = ln.trim();
                                    if (!t || t.charAt(0) === '#') return ln;
                                    try {
                                        return proxyBase + encodeURIComponent(new URL(t, base).toString());
                                    } catch(e) { return ln; }
                                }).join('\n');
                            }
                        }
                        origSuccess(response, stats, ctx, details);
                    };
                }
                if (_loader) _loader.load(context, loadConfig, callbacks);
            },
            abort: function() { if (_loader) _loader.abort(); },
            destroy: function() { if (_loader) _loader.destroy(); },
            get stats() { return _loader ? _loader.stats : { aborted: false, loaded: 0, total: 0 }; },
        };
    };
}
window._createHlsProxyLoader = _createHlsProxyLoader;

/**
 * HLS 播放统一配置（弱网优化 v2）：
 *  - lowLatencyMode 关闭：低延迟模式缓冲更少，弱网反而更容易卡顿
 *  - 加大缓冲：maxBufferLength 60s / backBuffer 60s，抗网络抖动
 *  - 放宽超时：分片 20s / 清单 30s，弱网不再频繁误判超时
 *  - 省流量模式联动：强制最低码率起播（_saver）
 */
function _hlsConfig(loader) {
    var _isMobile = /Mobi|Android/i.test(navigator.userAgent);
    var _saver = typeof window.isDataSaverEnabled === 'function' && window.isDataSaverEnabled();
    var cfg = {
        maxRetry: 6,
        retryDelay: 1000,
        maxRetryDelay: 15000,
        enableWorker: true,
        lowLatencyMode: false,
        capLevelToPlayerSize: true,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        backBufferLength: 60,
        startLevel: (_isMobile || _saver) ? 0 : -1,
        manifestLoadingTimeOut: 30000,
        levelLoadingTimeOut: 30000,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 8,
        manifestLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 8,
        nudgeMaxRetry: 5
    };
    if (loader) cfg.loader = loader;
    return cfg;
}
window._hlsConfig = _hlsConfig;

async function _loadHlsViaProxy(m3u8Url, audioEl, index) {
    // 代理基址按 host 分流（2026-11-06）：国外/未知 → CF 边缘，国内 → 腾讯主代理。
    // 见 www/proxy-config.js 的 brHlsProxyBase（含当时实测数据）。
    var pb = (typeof window.brHlsProxyBase === 'function')
        ? window.brHlsProxyBase(m3u8Url)
        : ((window.RadioConfig && window.RadioConfig.cloudProxyUrl) || 'https://breezeradio.com.cn/proxy/audio?url=');
    var _altTried = false;

    function _start(base) {
        var hls = new Hls(_hlsConfig(_createHlsProxyLoader(base)));
        hls.loadSource(m3u8Url);
        hls.attachMedia(audioEl);
        audioEl._hls = hls;
        // CORS 受限台只能走代理（浏览器直连必被跨域拦）。首选出口致命失败时
        // 换另一侧重试一次（CF↔腾讯），两侧都失败才标记该台不可播。
        hls.on(Hls.Events.ERROR, function(ev, data) {
            if (!data.fatal) return;
            if (hls !== audioEl._hls) return;              // 已被新的播放替换
            if (!_altTried && typeof window.brHlsProxyBaseAlt === 'function') {
                var alt = window.brHlsProxyBaseAlt(m3u8Url, base);
                if (alt && alt !== base) {
                    _altTried = true;
                    console.warn('[HLS] 代理出口致命失败(' + data.type + '/' + data.details + ')，换出口重试: ' + alt.substring(0, 80));
                    try { hls.destroy(); } catch (e) {}
                    audioEl._hls = null;
                    setTimeout(function() { if (!audioEl._hls) _start(alt); }, 300);
                    return;
                }
            }
            console.error('[HLS] 代理加载 致命:', data.type, data.details);
            if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
        });
    }
    _start(pb);
}
window._loadHlsViaProxy = _loadHlsViaProxy;

// 刷新电台 URL（HLS 网络错误时获取新 token）
async function _getFreshStationUrl(station) {
    const uuid = station.stationuuid || station.id;
    if (!uuid) return null;
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const resp = await fetch(
            'https://de1.api.radio-browser.info/json/stations/byuuid/' + encodeURIComponent(uuid),
            { signal: controller.signal }
        );
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json();
        if (data && data.length > 0) {
            const newUrl = data[0].url_resolved || data[0].url;
            if (newUrl && typeof newUrl === 'string' && newUrl.length > 10) {
                return newUrl;
            }
        }
    } catch(e) {
        console.warn('[_getFreshStationUrl] 获取失败:', e.message);
    }
    return null;
}
window._getFreshStationUrl = _getFreshStationUrl;

/**
 * 初始化 HLS 播放（含 CORS 代理检测）
 * @param {HTMLAudioElement} audio - audio 元素
 * @param {string} url - 播放 URL
 * @param {object} station - 电台对象（用于错误重试时获取新 URL）
 * @param {number} index - stations 中的索引（用于标记无效）
 * @returns {string|boolean} 'hls'=HLS已就绪, 'aborted'=代理失败已处理（调用方应返回）, false=非HLS需降级audio.src
 */
async function initHlsPlayback(audio, url, station, index) {
    // 确保 hls.js 已加载
    try { await _ensureHlsLoaded(); } catch(e) {
        console.warn('HLS.js 加载失败，降级到原生 audio:', e.message);
        return false;
    }

    // 检查是否是 HLS 流
    const isHls = /\.m3u8(\?|$)/i.test(url);
    if (!isHls || typeof Hls === 'undefined' || !Hls.isSupported()) {
        return false;
    }

    // 清理旧的 HLS 实例
    if (audio._hls) {
        try { audio._hls.destroy(); } catch(e) {}
        audio._hls = null;
    }

    // CORS 受限域名 → 代理加载
    if (_isCorsRestricted(url)) {
        try {
            await _loadHlsViaProxy(url, audio, index);
            return 'hls';
        } catch(e) {
            console.error('HLS 代理加载失败:', e);
            if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            window.currentStationIndex = -1;
            if (window.updateStationHighlight) window.updateStationHighlight();
            return 'aborted';  // 代理失败已还原 UI，调用方应返回
        }
    }

    // 直连 HLS.js
    const hls = new Hls(_hlsConfig());
    hls.loadSource(url);
    hls.attachMedia(audio);
    audio._hls = hls;

    let _hlsRetryCount = 0;
    const _maxHlsRetries = 8;

    // ===== HLS 出口容灾（2026-09-25 首版仅白名单台 → 2026-09-26 扩展到全部直连 HLS 台）=====
    // 背景：hls.js 遇到致命网络错误只会在【同一个】出口上退避重试（manifest 30s ×4 次 ≈ 2 分钟）
    // 才放弃，直连一旦被墙/超时，用户看到的就是长时间无声。这里补一层出口降级：
    // 起播 8s 还没拿到 manifest、或收到致命网络错误 → 立刻按出口链
    // （直连 0 → 主代理 1 → 明文 http 3 → CF Worker 2，见 proxy-config.js BR_FAILOVER.next()）
    // 换出口重新 loadSource。全部直连 HLS 台共用这一条链，白名单/普通台不再区分。
    // 2026-09-26 扩展依据（reports/backup_playback_scan_812_20260925.md）：
    //   26 台「单出口」HLS 台（非白名单）直连失败即整台不可播，其中 Deep House Radio
    //   （明文 http 实测可用）、ROCK FM（主代理实测可用）本可播放却被判死。
    // 注意：MSE 播放时 audio.src 是 blob URL，player-core 的 BR_FAILOVER.trySwitch 无法
    // 工作，因此只能取「下一个出口 URL」后自行 loadSource。
    const _fhHost = (function() {
        try { return new URL(url, location.href).hostname.toLowerCase(); } catch (e) { return ''; }
    })();
    const _FH_SWITCH_MAX = 3;
    const _FH_WATCHDOG_MS = 8000;
    let _fhCurExit = url;      // 当前使用的出口 URL
    let _fhSwitches = 0;       // 已切换出口次数
    let _fhReady = false;      // 当前出口已拿到 manifest（起播成功）
    let _fhWatchdog = null;

    function _fhClearWatchdog() {
        if (_fhWatchdog) { clearTimeout(_fhWatchdog); _fhWatchdog = null; }
    }

    function _fhSwitchExit(reason) {
        if (_fhReady) return false;
        if (_fhSwitches >= _FH_SWITCH_MAX) return false;
        if (audio._hls !== hls) return false;        // 已被新的播放替换
        let nextUrl = null;
        try {
            if (typeof window.brNextExitUrlForHls === 'function') {
                nextUrl = window.brNextExitUrlForHls(url, _fhCurExit);
            }
        } catch (e) {}
        if (!nextUrl) return false;
        // 直连出口失败 → 记入直连失败表（7 天），FOREIGN_HLS 台下次直接走主代理兜底，不再白等
        if (_fhHost && _fhCurExit.indexOf('/proxy/audio?url=') < 0
            && typeof window.brMarkDirectFailed === 'function') {
            try { window.brMarkDirectFailed(_fhHost); } catch (e) {}
        }
        _fhSwitches++;
        _fhCurExit = nextUrl;
        _hlsRetryCount = 0;
        console.warn('[HLS] 出口容灾(' + reason + ') → 切换出口 ' + _fhSwitches + '/' + _FH_SWITCH_MAX
            + ': ' + nextUrl.substring(0, 110));
        try {
            hls.stopLoad();
            hls.loadSource(nextUrl);
        } catch (e) {
            console.error('[HLS] 切换出口失败:', e);
            return false;
        }
        _fhArmWatchdog();
        return true;
    }

    function _fhArmWatchdog() {
        _fhClearWatchdog();
        _fhWatchdog = setTimeout(function() {
            _fhWatchdog = null;
            if (_fhReady || audio._hls !== hls) return;
            _fhSwitchExit('起播 ' + (_FH_WATCHDOG_MS / 1000) + 's 无数据');
        }, _FH_WATCHDOG_MS);
    }

    // manifest 就绪 = 当前出口可用 → 停看门狗、清除该 host 的直连失败记录
    hls.on(Hls.Events.MANIFEST_PARSED, function() {
        _fhReady = true;
        _fhClearWatchdog();
        if (_fhHost && _fhCurExit.indexOf('/proxy/audio?url=') < 0
            && typeof window.brClearDirectFailed === 'function') {
            try { window.brClearDirectFailed(_fhHost); } catch (e) {}
        }
    });
    _fhArmWatchdog();

    hls.on(Hls.Events.ERROR, function(event, data) {
        if (!data.fatal) {
            console.warn('[HLS] 非致命:', data.type, data.details);
            return;
        }
        console.error('[HLS] 致命错误:', data.type, data.details, '|', (station && station.name) || '');

        if (data.type === 'mediaError') {
            _hlsRetryCount++;
            if (_hlsRetryCount <= _maxHlsRetries) {
                console.warn('[HLS] mediaError 恢复，第', _hlsRetryCount, '次');
                hls.recoverMediaError();
            } else {
                console.error('[HLS] mediaError 重试次数耗尽');
                if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            }
        } else if (data.type === 'networkError') {
            // 起播阶段：先换出口（直连 → 主代理 → 明文 → CF Worker），换不动才回到原重试逻辑
            if (_fhSwitchExit('致命网络错误 ' + data.details)) return;
            _hlsRetryCount++;
            if (_hlsRetryCount <= _maxHlsRetries) {
                const delay = Math.min(2000 * Math.pow(1.6, _hlsRetryCount - 1), 30000);
                const scheduledExit = _fhCurExit;   // 本次重试针对的出口
                console.warn('[HLS] 网络错误，' + (delay / 1000) + 's 后重试 (第' + _hlsRetryCount + '次)...');
                setTimeout(async function() {
                    if (audio._hls !== hls) return;
                    // 等待期间已发生出口切换 → 这次重试针对的旧出口已废弃，放弃以免回退到坏出口
                    if (scheduledExit !== _fhCurExit) return;
                    try {
                        const freshUrl = await _getFreshStationUrl(station);
                        if (freshUrl && freshUrl !== _fhCurExit) {
                            console.warn('[HLS] 获取到新 URL，使用新地址重试...');
                            hls.loadSource(freshUrl);
                            return;
                        }
                    } catch (e) {}
                    hls.loadSource(_fhCurExit);
                }, delay);
            } else {
                console.error('[HLS] 网络错误重试次数耗尽');
                if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
            }
        } else {
            if (window.markStationInvalidIcon) window.markStationInvalidIcon(index);
        }
    });

    return 'hls';
}
window.initHlsPlayback = initHlsPlayback;

console.log('[station-hls.js] 已加载');
