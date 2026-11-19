// player-core.js - 播放核心模块 v1.0
// 从 station-manager.js 提取的播放相关函数（简单函数）
// playStation/playNextStation/playPreviousStation/togglePlay 仍留在 station-manager.js
(function() {
    'use strict';
    // window.__BR 由 station-manager.js 在运行时设置，player-core 先创建空对象兜底
    window.__BR = window.__BR || {};
    var BR = window.__BR;
    // 初始化 BR 私有变量（station-manager.js 会合并此对象）
    if (BR._lpSkipClick === undefined) BR._lpSkipClick = false;
    if (BR._playStationLock === undefined) BR._playStationLock = false;
    if (BR._hasShownError === undefined) BR._hasShownError = false;
    if (BR._playbackStartTime === undefined) BR._playbackStartTime = 0;
    // 换台撞死站时自动跳过：_skipInProgress 防并发换台，_skipKeepPlaying 跳过期间保持
    // mediaSession.playbackState='playing'（否则 iOS 锁屏判定“暂停”而不再派发 prev/next）
    if (BR._skipInProgress === undefined) BR._skipInProgress = false;
    // 置位时刻：仅靠 <audio> play/playing 事件清除，安卓原生 ExoPlayer 路径不清 →
    // 一旦某次换台撞死站后由原生接走播放，标志位残留会让之后每次换台静默失效
    if (BR._skipInProgressAt === undefined) BR._skipInProgressAt = 0;
    if (BR._skipKeepPlaying === undefined) BR._skipKeepPlaying = false;
    // 双通道换台去重状态（iOS）：锁屏/耳机 next/prev 可能被「原生 MPRemoteCommandCenter
    // （NowPlayingManager 注册，evaluateJS 进来）」和「WebKit 内建 mediaSession 动作处理器
    // （station-share.js 注册）」两条通道对同一次物理按键各派发一次 → 一次按键跳两台。
    if (BR._lastSkipCmdAt === undefined) BR._lastSkipCmdAt = 0;
    if (BR._lastSkipCmdDir === undefined) BR._lastSkipCmdDir = '';
    // 换台遍历位置记忆：换台撞死站失败后 playDirectUrl 回滚会把 currentStationIndex 置 -1，
    // 下一按若无条件「从头播放」会从列表第 0 条把同一段死台链重新烧一遍 —— 表现为
    // 「换台只在少数能反复试活的台之间循环，未播放过的台永远轮不到」。这里记住
    // 上次尝试的显示列表位置与列表引用（引用失配说明列表已被换，记忆作废），
    // 下一次从该位置继续环绕。
    if (BR._skipLastRef === undefined) BR._skipLastRef = null;
    if (BR._skipLastDisplayIdx === undefined) BR._skipLastDisplayIdx = -1;

    // ==================== 行为埋点：用户播放电台（P0）====================
    // 每次成功开始播放新台上报一次 'play' 事件；同台 30 秒内去重（防自动恢复/重试重复计数）
    var _lastPlaySid = '';
    var _lastPlayTs = 0;
    function trackPlay(station) {
        if (!station) return;
        try {
            var sid = station.station_uuid || station.stationuuid || station.id || station.uuid || '';
            if (!sid) return;
            var now = Date.now();
            if (sid === _lastPlaySid && now - _lastPlayTs < 30000) return;
            _lastPlaySid = sid;
            _lastPlayTs = now;
            var meta = { name: String(station.name || '').substring(0, 100) };
            if (window.trackBehavior && window.trackBehavior.event) {
                window.trackBehavior.event('play', sid, meta);
            }
        } catch (e) {}
    }


    // ==================== 真实播放时长（媒体时钟采样）====================
    // 背景：原实现上报 Date.now() - _currentListenStartTime 的「挂钟时长」，
    // 暂停/缓冲/流已断/页面挂后台忘关 时挂钟照走，曾产生 6 小时乃至 24 小时的虚高记录。
    // 现改为由 audio 的 timeupdate（媒体时钟）驱动累加：只有音频真正在推进时才计时。
    // timeupdate 在熄屏/后台同样触发（与「定时关闭」倒计时用的是同一机制）。
    var MAX_LISTEN_SESSION_SEC = 2 * 3600;        // 单会话上报时长硬上限（2 小时），最后一道保险
    var LONG_LISTEN_GUARD_MS = 1 * 3600 * 1000;   // 「还在收听吗」确认阈值，默认 1 小时，0=关闭
    var LONG_LISTEN_GUARD_WAIT_MS = 180 * 1000;   // 弹窗无响应自动停止的等待时间

    // 允许用 localStorage 覆盖阈值（单位：小时），便于按需调整
    try {
        var _guardH = parseFloat(localStorage.getItem('br_long_listen_guard_h') || '');
        if (!isNaN(_guardH) && _guardH >= 0) LONG_LISTEN_GUARD_MS = _guardH * 3600 * 1000;
    } catch (e) {}

    var _guardNotifiedTier = 0;  // 已确认过的阈值档位（ms），避免同一档反复弹窗
    var _guardTimer = null;      // 弹窗倒计时
    var _guardOverlay = null;    // 弹窗 DOM

    // timeupdate 采样：累加 currentTime 增量。暂停/缓冲时 currentTime 不推进 → 不计时。
    function onListenTimeUpdate() {
        if (!BR._currentListenStation) return;
        var audio = document.getElementById('audioPlayer');
        if (!audio || audio.paused || audio.ended) return;
        var ct = audio.currentTime;
        if (typeof ct !== 'number' || !isFinite(ct)) return;
        var prev = BR._listenLastMediaTime;
        if (typeof prev === 'number' && isFinite(prev)) {
            var d = ct - prev;
            // d<=0：换流/重载把 currentTime 归零，只重设基线不计时
            // d>10 ：跳变（seek/分片跳转），不计入，防止虚增
            if (d > 0 && d <= 10) {
                BR._listenPlayedMs = (BR._listenPlayedMs || 0) + d * 1000;
            }
        }
        BR._listenLastMediaTime = ct;
        checkLongListenGuard();
    }

    function bindListenSampler() {
        if (BR._listenSamplerBound) return;
        var audio = document.getElementById('audioPlayer');
        if (!audio) return;
        audio.addEventListener('timeupdate', onListenTimeUpdate);
        BR._listenSamplerBound = true;
    }

    // 上报用的「真实播放秒数」
    function listenPlayedSec() {
        var ms = BR._listenPlayedMs || 0;
        // 兜底：极个别流不触发 timeupdate，此时退回挂钟，但仍受单会话硬上限约束，
        // 保证不会再出现数小时乃至一天的虚高时长
        if (ms <= 0 && BR._currentListenStartTime > 0) {
            ms = Date.now() - BR._currentListenStartTime;
        }
        return Math.max(0, Math.min(Math.round(ms / 1000), MAX_LISTEN_SESSION_SEC));
    }

    // ==================== 长时间收听二次确认（防「忘关」空耗）====================
    // 真实播放累计达到阈值（默认 1h）时问一次「还在收听吗」，
    // 在等待时间内无任何响应则自动停止播放，避免用户离开后长时间空耗流量/电量/代理带宽。
    function checkLongListenGuard() {
        if (!LONG_LISTEN_GUARD_MS || _guardOverlay) return;
        if (!BR._currentListenStation) return;
        var playedMs = BR._listenPlayedMs || 0;
        var tier = Math.floor(playedMs / LONG_LISTEN_GUARD_MS) * LONG_LISTEN_GUARD_MS;
        if (tier <= 0 || tier <= _guardNotifiedTier) return;
        showLongListenGuard(tier);
    }

    function dismissLongListenGuard() {
        if (_guardTimer) { clearInterval(_guardTimer); _guardTimer = null; }
        if (_guardOverlay) { try { _guardOverlay.remove(); } catch (e) {} _guardOverlay = null; }
    }
    window.brDismissLongListenGuard = dismissLongListenGuard;

    function showLongListenGuard(tier) {
        _guardNotifiedTier = tier;
        var t = window.t || function(k) { return k; };
        var deadline = Date.now() + LONG_LISTEN_GUARD_WAIT_MS;

        var overlay = document.createElement('div');
        overlay.className = 'cache-picker-overlay';
        overlay.innerHTML = '\
            <div class="cache-picker br-long-listen" role="dialog" aria-modal="true">\
                <h3>' + (t('longListenTitle') || '还在收听吗？') + '</h3>\
                <p class="br-long-listen-desc">' + (t('longListenDesc') || '检测到已连续播放较长时间。若您已离开，将自动停止播放以节省流量与电量。') + '</p>\
                <p class="br-long-listen-count" id="brLongListenCount"></p>\
                <button class="cache-confirm-btn" id="brLongListenKeep">' + (t('longListenKeep') || '继续收听') + '</button>\
                <button class="cache-cancel-btn" id="brLongListenStop">' + (t('longListenStop') || '停止播放') + '</button>\
            </div>';
        document.body.appendChild(overlay);
        _guardOverlay = overlay;

        var countEl = overlay.querySelector('#brLongListenCount');
        function tick() {
            var left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
            if (countEl) {
                var mmss = Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2);
                countEl.textContent = (t('longListenCountdown') || '无响应将在 mm:ss 后自动停止').replace('mm:ss', mmss);
            }
            if (left <= 0) {
                dismissLongListenGuard();
                if (typeof window.showToast === 'function') {
                    window.showToast(t('longListenStopped') || '长时间无响应，已自动停止播放', 'info', 4000);
                }
                if (typeof window.stopPlayback === 'function') window.stopPlayback();
            }
        }
        tick();
        _guardTimer = setInterval(tick, 1000);

        overlay.querySelector('#brLongListenKeep').onclick = function() {
            dismissLongListenGuard();
            // 用户确认续听：把阈值档位对齐到当前播放量，下次需再播满一个周期才提示
            _guardNotifiedTier = Math.floor((BR._listenPlayedMs || 0) / LONG_LISTEN_GUARD_MS) * LONG_LISTEN_GUARD_MS;
        };
        overlay.querySelector('#brLongListenStop').onclick = function() {
            dismissLongListenGuard();
            if (typeof window.stopPlayback === 'function') window.stopPlayback();
        };
        overlay.onclick = function(e) { if (e.target === overlay) dismissLongListenGuard(); };
    }

    // ==================== 自动上报收听时长 ====================
    function autoReportDuration() {
        if (!BR._currentListenStation || !BR._currentListenStartTime) return;
        // ExoPlayer（APK 原生播放）由原生层按真实播放时长上报，JS 侧不再重复上报。
        // 否则两边同时写库，服务端按 6 分钟窗口取 max() 会留下数值更大的挂钟口径值。
        if (BR.isUsingExoPlayer) return;
        if (!window.recordListeningHistory) return;
        var elapsed = listenPlayedSec();
        if (elapsed >= 30) {
            window.recordListeningHistory(BR._currentListenStation.id, elapsed, 'auto', BR._currentSessionId, BR._currentListenStation.name, BR._currentListenStation);
            console.log('📡 自动上报收听时长: ' + Math.round(elapsed / 60) + ' 分钟（真实播放累计）');
        }
    }

    // ==================== 自动检测并上报延迟 ====================
    // 【2026-11-04 停顿修复】旧实现三个问题：
    //  ① fetch(HEAD) 成功回调里调用的 handleResult 在 autoReportDelay 作用域并不存在
    //     （同名函数定义在 doAudioFallback 内部）→ HEAD 成功也必然经 catch 落入 <audio> 探针；
    //  ② audioTest._done 只在 10s 超时分支置位 → 探针成功后定时器再次触发
    //     handleResult(0, true)，多投一条 delay_ms=0 / success=false 的 checkin，
    //     污染服务端 7 天多数表决（stations.lastcheckok / delay_ms 聚合）；
    //  ③ 探针在「主播放链路正在播同一台」时又开了第二条活连接（HEAD 直连 + 第二个 <audio> 管道）。
    //     对 listener 有上限的 icecast/shoutcast 源，额外连接挤占槽位、超限可能被源踢老连接，
    //     被踢到主链路即用户看到的「偶发性停顿」（会话开始 + 每 300s 各一次）。
    // 新逻辑：主链路正在播本台（媒体时钟推进中）→ 用「主链路已记录的 TTFB / 台站既有 delay_ms」
    // 做 checkin 健康心跳，零新开连接；仅主链路已停/出错才走探针路径，且探针单次终态（_done 全路径置位）。
    function autoReportDelay() {
        if (!BR._currentPlayingStation) return;
        var station = BR._currentPlayingStation;
        var stationUrl = resolveStreamUrl(station);
        if (!stationUrl) return;
        var oldDelayMs = station.delay_ms || 0;
        var oldLastcheckok = station.lastcheckok;
        var oldLastchecktime = station.lastchecktime;

        function _hostOfUrl(u) {
            try { return new URL(u, location.href).hostname.toLowerCase(); } catch (e) { return ''; }
        }
        // 主播放元素当前实际指向的源（代理 URL 解码回源；原生 exoplayer:// 不算 Web 主链路）
        function _mainAudioSrcAudio() {
            var a = document.getElementById('audioPlayer');
            if (!a || !a.src || String(a.src).indexOf('exoplayer://') === 0) return '';
            var s = String(a.src);
            try {
                if (s.indexOf('/proxy/audio?url=') !== -1) return decodeURIComponent(s.split('url=')[1] || '');
            } catch (e) {}
            return s;
        }
        // 上报 + 本地字段刷新（探针与心跳共用）；ok=false 时恢复旧值（与旧语义一致）
        function _sendDelayCheckin(delayMs, ok, note) {
            var sid = station.station_uuid || station.stationuuid || station.id;
            var _uuidRe = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            if (!sid || !_uuidRe.test(String(sid))) return;
            fetch('https://breezeradio.com.cn/api/v1/checkin', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ station_id: String(sid), delay_ms: Math.round(delayMs || 0), success: !!ok })
            }).catch(function () {});
            console.log('📡 自动上报延迟: ' + Math.round(delayMs || 0) + 'ms' + (note || ''));
            if (ok && delayMs > 0) {
                station.delay_ms = Math.round(delayMs);
                station.lastcheckok = true;
                station.lastchecktime = new Date().toISOString().slice(0, 19).replace('T', ' ');
            } else {
                station.delay_ms = oldDelayMs;
                station.lastcheckok = oldLastcheckok;
                station.lastchecktime = oldLastchecktime;
            }
            if (typeof window.updateStationDelayDisplay === 'function') window.updateStationDelayDisplay(station);
        }

        // ---- 主链路正在播本台 → 零连接心跳（TTFB 取主链路首帧记录，其次台站既有值）----
        var mainSrc = _mainAudioSrcAudio();
        var mainActive = !!mainSrc && mainSrc === stationUrl
            && (document.getElementById('audioPlayer') || {}).readyState >= 2;
        var exoActive = BR.isUsingExoPlayer && window.RadioPlayer && !!BR.currentExoPlayerUrl;
        if ((mainActive || exoActive)) {
            var _host = _hostOfUrl(stationUrl);
            var ttfb = (typeof window.brGetExitTtfb === 'function') ? window.brGetExitTtfb(_host) : null;
            var hb = (typeof ttfb === 'number' && ttfb > 0) ? ttfb : oldDelayMs;
            _sendDelayCheckin(hb, true, hb > 0 ? '' : '（心跳，无 TTFB 记录）');
            return;
        }

        // ---- 探针路径（主链路已停/出错时才开新连接；单次终态防双发）----
        console.log('🔄 开始检测延迟: ' + (station.name || stationUrl));
        var startTime = Date.now();
        var _abortCtrl = new AbortController();
        var _fetchTimeout = setTimeout(function () { try { _abortCtrl.abort(); } catch (e) {} }, 8000);
        var _probeDone = false;
        var _audioRelease = null;
        function finishProbe(actualDelayMs, corsIssue) {
            if (_probeDone) return;
            _probeDone = true;
            try { clearTimeout(_fetchTimeout); } catch (e) {}
            if (_audioRelease) { try { _audioRelease(); } catch (e) {} _audioRelease = null; }
            _sendDelayCheckin(actualDelayMs, !corsIssue, corsIssue ? ' (CORS 限制)' : '');
        }
        fetch(stationUrl, { method: 'HEAD', signal: _abortCtrl.signal, cache: 'no-cache' })
        .then(function (_r) {
            finishProbe(Date.now() - startTime, false);
        }).catch(function () {
            doAudioFallback();
        });
        var _audioFallbackDone = false;
        function doAudioFallback() {
            if (_audioFallbackDone) return;
            _audioFallbackDone = true;
            var audioTest = new Audio();
            audioTest.preload = 'none';
            _audioRelease = function () {
                try { audioTest.pause(); } catch (e) {}
                try { audioTest.src = ''; } catch (e) {}
            };
            audioTest.addEventListener('loadedmetadata', function () {
                finishProbe(Date.now() - startTime, false);
            }, { once: true });
            audioTest.addEventListener('error', function (e) {
                var elapsed = Date.now() - startTime;
                var isCors = !!(e.target.error && e.target.error.code === e.target.error.ABORT_ERR);
                finishProbe(elapsed < 2000 ? 0 : elapsed, isCors);
            }, { once: true });
            setTimeout(function () {
                finishProbe(0, true);   // 超时兜底；finishProbe 幂等（_probeDone 终态），旧版 _done 缺失导致的二次误报已消除
            }, 10000);
            try { audioTest.src = stationUrl; audioTest.load(); } catch (e) { finishProbe(0, true); }
        }
    }

    // ==================== 启动自动上报 ====================
    function startAutoReport() {
        if (BR._autoReportTimer) return;
        BR._autoReportTimer = setInterval(autoReportDuration, 300000);
    }

    function startAutoDelayCheck() {
        if (BR._autoDelayTimer) return;
        BR._autoDelayTimer = setInterval(autoReportDelay, 300000);
    }

    function stopAutoDelayCheck() {
        if (BR._autoDelayTimer) { clearInterval(BR._autoDelayTimer); BR._autoDelayTimer = null; }
    }

    function stopAutoReport() {
        if (BR._autoReportTimer) { clearInterval(BR._autoReportTimer); BR._autoReportTimer = null; }
    }

    // ==================== 结束收听会话 ====================
    function finalizeListenSession() {
        stopAutoReport();
        stopAutoDelayCheck();
        if (BR._currentListenStation && BR._currentListenStartTime > 0) {
            var nativeDone = BR.isUsingExoPlayer && window.RadioPlayer
                && typeof window.RadioPlayer.consumeNativeReported === 'function'
                && window.RadioPlayer.consumeNativeReported();
            if (!nativeDone) {
                var duration = listenPlayedSec();
                if (duration >= 30 && window.recordListeningHistory) {
                    window.recordListeningHistory(BR._currentListenStation.id, duration, 'play', BR._currentSessionId, BR._currentListenStation.name, BR._currentListenStation);
                }
            }
        }
        dismissLongListenGuard();
        BR._listenPlayedMs = 0;
        BR._listenLastMediaTime = null;
        _guardNotifiedTier = 0;
        BR._currentListenStation = null;
        BR._currentListenStartTime = 0;
        BR._currentSessionId = null;
        BR._currentPlayingStation = null;
        window._stopRecommendTimer();
        if (window.LoudnessCollector && typeof window.LoudnessCollector.onStop === 'function') {
            try { window.LoudnessCollector.onStop(); } catch (e) {}
        }
    }

    // ==================== 开始收听会话 ====================
    function startListenSession(station) {
        if (!station) return;
        var sid = station.id || station.station_uuid || station.name || '';
        if (!sid) return;
        // 一并保留 url/图标/国家：匿名收听历史写进本地，
        // 供「猜你喜欢」在 window.stations 反查不到该电台时直接复用
        BR._currentListenStation = {
            id: sid,
            name: station.name || '',
            url: resolveStreamUrl(station) || '',
            favicon: station.favicon || '',
            countrycode: station.countrycode || ''
        };
        BR._currentListenStartTime = Date.now();
        BR._currentSessionId = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
        // 真实播放计时归零（会话级），并确保媒体时钟采样已绑定
        BR._listenPlayedMs = 0;
        BR._listenLastMediaTime = null;
        _guardNotifiedTier = 0;
        dismissLongListenGuard();
        bindListenSampler();
        startAutoReport();
        autoReportDelay();
        startAutoDelayCheck();
        window._startRecommendTimer();
        if (window.LoudnessCollector && typeof window.LoudnessCollector.onPlay === 'function') {
            try { window.LoudnessCollector.onPlay(station); } catch (e) {}
        }
    }

    // ==================== 停止播放 ====================
    function stopPlayback() {
        var audio = document.getElementById('audioPlayer');
        var playIcon = document.getElementById('playIcon');
        finalizeListenSession();
        if (audio && audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
        if (audio && audio._hls) { try { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); } catch(e) {} audio._hls = null; }
        if (audio) {
            if (!audio.paused) { try { audio.pause(); } catch(e) {} }
            try { audio.removeAttribute('src'); audio.load(); } catch(e) {}
        }
        if (BR.isUsingExoPlayer && window.RadioPlayer) { try { window.RadioPlayer.pause(); } catch(e) {} }
        window.stopVisualization();
        if (typeof window.NowPlaying !== 'undefined' && window.NowPlaying.stop) window.NowPlaying.stop();
        if (playIcon) playIcon.classList.remove('playing', 'paused', 'pulse-simulated');
        BR._wasPlayingBeforeOffline = false;
        BR._wasPlayingStationUrl = null;
        BR._autoResumeRetries = 0;
        window.currentStationIndex = -1;
        BR._currentPlayingStation = null;
        BR.currentExoPlayerUrl = '';
        BR.isUsingExoPlayer = false;
        window.isUsingExoPlayer = false;
        window.updateStationHighlight();
        var mq = document.getElementById('stationMarquee');
        if (mq) { mq.classList.add('stopped'); mq.textContent = '正在播放: 未选择电台'; mq.style.animation = 'none'; }
        window.currentStationName = '';
    }

    // ==================== 自动恢复播放 ====================
    function _tryAutoResume() {
        if (!BR._wasPlayingBeforeOffline || !BR._wasPlayingStationUrl) return;
        var a = document.getElementById('audioPlayer');
        if (a) {
            a._networkRetryCount = 0;
            if (a._retryTimers && a._retryTimers.length) {
                a._retryTimers.forEach(function(id) { clearTimeout(id); });
                a._retryTimers = [];
            }
        }
        BR._autoResumeRetries++;
        var _NETWORK_STABLE_DELAY = window._NETWORK_STABLE_DELAY || 5000;
        setTimeout(function() {
            var sts = window.stations || [];
            var idx = -1;
            for (var j = 0; j < sts.length; j++) {
                if (sts[j].url === BR._wasPlayingStationUrl || sts[j].url_resolved === BR._wasPlayingStationUrl) { idx = j; break; }
            }
            if (idx < 0) {
                var maxRetries = window._MAX_AUTO_RESUME_RETRIES || 5;
                if (BR._autoResumeRetries < maxRetries) { setTimeout(function() { _tryAutoResume(); }, 3000); }
                else { BR._wasPlayingBeforeOffline = false; BR._wasPlayingStationUrl = null; BR._autoResumeRetries = 0; }
                return;
            }
            window.playStation(idx, true).then(function() {
                BR._wasPlayingBeforeOffline = false;
                BR._wasPlayingStationUrl = null;
                BR._autoResumeRetries = 0;
            }).catch(function(err) {
                console.warn('[auto-resume] 续播失败（第' + BR._autoResumeRetries + '次）:', err);
                var maxRetries = window._MAX_AUTO_RESUME_RETRIES || 5;
                if (BR._autoResumeRetries < maxRetries) { setTimeout(function() { _tryAutoResume(); }, 3000); }
                else { BR._wasPlayingBeforeOffline = false; BR._wasPlayingStationUrl = null; BR._autoResumeRetries = 0; }
            });
        }, _NETWORK_STABLE_DELAY);
    }

    // ==================== 回传统计上报 ====================
    function reportPlayback(station, delayMs, success) {
        if (!station) return;
        var sid = station.station_uuid || station.stationuuid || station.id;
        if (!sid) return;
        var UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
        if (!UUID_RE.test(String(sid))) return;
        var ok = (typeof success === 'boolean') ? success : true;
        try {
            var body = JSON.stringify({station_id: String(sid), delay_ms: Math.round(delayMs || 0), success: ok});
            var checkinTimeout = new Promise(function(_, reject) { setTimeout(function() { reject(new Error('Timeout')); }, 5000); });
            Promise.race([
                fetch('https://breezeradio.com.cn/api/v1/checkin', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: body }),
                checkinTimeout
            ]).catch(function(){});
        } catch(e) {}
    }

    // ==================== 导出 ====================

    // ==================== 4个复杂播放函数（已提取） ====================


    function _findCurrentInDisplayList() {
        if (!window._currentDisplayList || window._currentDisplayList.length === 0) return -1;
        if (window.currentStationIndex < 0 || window.currentStationIndex >= window.stations.length) return -1;
        const current = window.stations[window.currentStationIndex];
        if (!current) return -1;
        return window._currentDisplayList.findIndex(s =>
            s && current && (
                (s.url && current.url && s.url === current.url) ||
                (s.url_resolved && current.url_resolved && s.url_resolved === current.url_resolved)
            )
        );
    }

    function _findInStationsByDisplayIdx(displayIdx) {
        if (!window._currentDisplayList || displayIdx < 0 || displayIdx >= window._currentDisplayList.length) return -1;
        const target = window._currentDisplayList[displayIdx];
        if (!target) return -1;
        return window.stations.findIndex(s =>
            s && target && (
                (s.url && target.url && s.url === target.url) ||
                (s.url_resolved && target.url_resolved && s.url_resolved === target.url_resolved)
            )
        );
    }


    // ==================== 流看门狗：启动等待 / 卡顿 → 自动切换容灾出口 ====================
    // 背景（2026-09-25 实测）：海外台经主代理(Cloudflare 回源腾讯)取流 TTFB 达 20s+，
    // 而 BBC/Akamai 系直连仅 0.83s；美国源站则直连被墙（TCP 挂起、readyState 长期 <2）。
    // 看门狗同时管两件事：
    //   ① 启动等待：6s 内没拿到任何数据 → 多为直连被墙 → 记入直连失败表并切下一出口；
    //   ② 播放卡顿：currentTime 15s(直连)/30s(代理) 不推进 → 切下一出口。
    // 出口链由 BR_FAILOVER 决定（直连 → 主代理 → CF Worker）；确无出口可切时才退回
    // 「重载同一地址」。HLS 走 MSE（audio.src 是 blob）无法直接换出口，仍走 recoverMediaError。
    function _armStreamWatchdog(audio) {
        if (!audio) return;
        if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }

        var TICK_MS = 3000;
        var STARTUP_TICKS = 2;          // 2×3s = 6s 启动等待
        var STALL_MAX_RELOADS = 8;      // 连续无进展超过此值 → 转入指数退避（不再判定"流已失效"）

        var lastTime = audio.currentTime;
        var lastSrc = audio.src;
        var stallCount = 0;
        var startupTicks = 0;
        var failCount = 0;
        var clearedDirect = false;
        // 持续重连状态：不放弃，只退避；网络恢复 / 回到前台立即重试
        var lastAttemptTs = 0;
        var persistentToasted = false;
        var netOfflineToasted = false;
        // 供 network/visibility 恢复路径清零计数（重连同一 URL 时 audio.src 不变，
        // 靠 src 变化复位的那套逻辑不会触发，必须显式复位）
        audio._brResetWatchdog = function() {
            stallCount = 0;
            startupTicks = 0;
            failCount = 0;
            lastAttemptTs = 0;
            persistentToasted = false;
            netOfflineToasted = false;
        };
        // 出口学习表计时：记录 load() 时刻，首帧到后算 TTFB（只记一次/次 src）
        var _brLoadStartTs = 0;
        var _brTtfbRecorded = false;
        var _brFirstPlayHandled = false;

        function _isHlsNow() {
            return typeof Hls !== 'undefined' && Hls.isSupported() && audio._hls;
        }
        function _hostOf(u) {
            try { return new URL(u, location.href).hostname.toLowerCase(); } catch (e) { return ''; }
        }
        // 切换容灾出口；成功返回 true（HLS 无法在此路径切换）
        function _switchExit(reason) {
            if (_isHlsNow()) return false;
            if (window.BR_FAILOVER && window.BR_FAILOVER.trySwitch(audio)) {
                console.warn('[看门狗] ' + reason + ' → 切换容灾出口');
                // 记录当前出口为失败，后续学习表会据此降低权重
                if (typeof window.brInvalidateExit === 'function' && typeof window._exitIndexOf === 'function') {
                    var _failedHost = _hostOf(lastSrc);
                    var _failedExit = window._exitIndexOf(lastSrc);
                    if (_failedHost && _failedExit >= 0) window.brInvalidateExit(_failedHost, _failedExit);
                }
                return true;
            }
            return false;
        }
        function _stopWatchdog() {
            if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
        }

        audio._stallMonitor = setInterval(function() {
            if (!audio.src || audio.paused || audio.ended) { stallCount = 0; startupTicks = 0; return; }
            if (audio.src.indexOf('exoplayer://') === 0) { stallCount = 0; startupTicks = 0; return; }

            // 换源（容灾切换 / 重载）→ 重置基线，重新计启动等待
            if (audio.src !== lastSrc) {
                lastSrc = audio.src;
                lastTime = audio.currentTime;
                stallCount = 0;
                startupTicks = 0;
                _brLoadStartTs = Date.now();   // 新 src 从此刻开始计时 TTFB
                _brTtfbRecorded = false;
                _brFirstPlayHandled = false;
                return;
            }

            var proxied = audio.src.indexOf('/proxy/audio?url=') >= 0;

            // ① 启动看门狗：还没拿到任何数据（多为直连被墙 TCP 挂起）
            if (audio.readyState < 2) {
                stallCount = 0;
                if (_isHlsNow()) return;             // HLS 交由 hls.js 自身错误恢复
                startupTicks++;
                if (startupTicks < STARTUP_TICKS) return;
                startupTicks = 0;
                if (!proxied && typeof window.brMarkDirectFailed === 'function') {
                    window.brMarkDirectFailed(_hostOf(audio.src));
                }
                var upLabel = '启动 ' + (STARTUP_TICKS * TICK_MS / 1000) + 's 未取到数据';
                if (_switchExit(upLabel)) return;
                // 无更多出口可切：停止监控，交给浏览器自行重试，避免误杀慢连中的流
                _stopWatchdog();
                console.warn('[看门狗] ' + upLabel + '，且无更多出口可切，停止监控');
                return;
            }
            startupTicks = 0;

            // 首帧到达：计算 TTFB 并写入学习表（每个 src 只记一次）
            if (!_brTtfbRecorded && !_isHlsNow() && _brLoadStartTs > 0) {
                _brTtfbRecorded = true;
                if (typeof window.brRecordExit === 'function') {
                    var _ttfbMs = Date.now() - _brLoadStartTs;
                    var _exitForRecord = window._exitIndexOf(audio.src);
                    window.brRecordExit(_hostOf(audio.src), _exitForRecord, _ttfbMs);
                }
            }

            var ct = audio.currentTime;
            if (Math.abs(ct - lastTime) < 0.1) {
                stallCount++;
                var threshold = proxied ? 10 : 5;    // 10×3s=30s 代理流 / 5×3s=15s 直连流
                if (stallCount < threshold) return;
                stallCount = 0;

                // 离线：不空转、不消耗重试额度，等 online / 回到前台再继续
                if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                    if (!netOfflineToasted) {
                        netOfflineToasted = true;
                        if (typeof window.showToast === 'function') {
                            window.showToast((window.t && window.t('streamNetOffline'))
                                || '网络已断开，恢复后自动继续', 'info', 3000);
                        }
                    }
                    return;
                }

                failCount++;
                // 连续无进展 → 指数退避（5s→10s→20s→30s 封顶），但**永不放弃**：
                // 只要用户在听（没暂停/没切台/没点停止），有网就一直重连。
                // （旧实现 8 次后 stopPlayback + "已停止重连"，用户必须手动点 —— 本次修复的问题）
                if (failCount > STALL_MAX_RELOADS) {
                    var backoffMs = Math.min(30000,
                        5000 * Math.pow(2, Math.min(3, failCount - STALL_MAX_RELOADS - 1)));
                    if (Date.now() - lastAttemptTs < backoffMs) return;
                    if (!persistentToasted) {
                        persistentToasted = true;
                        if (typeof window.showToast === 'function') {
                            window.showToast((window.t && window.t('streamReconnecting'))
                                || '信号中断，正在自动重连…', 'info', 4000);
                        }
                    }
                }
                lastAttemptTs = Date.now();

                // HLS：前 8 次走 recoverMediaError；持续失败后整条重新 loadSource（更彻底）
                if (_isHlsNow()) {
                    console.warn('[看门狗] HLS 流卡顿（第 ' + failCount + ' 次），执行 recoverMediaError');
                    BR._wasPlayingBeforeOffline = true;
                    var _playingSt = window.stations[window.currentStationIndex] || null;
                    if (_playingSt) BR._wasPlayingStationUrl = _playingSt.url || _playingSt.url_resolved || '';
                    var curUrlForHls = (window.stations[window.currentStationIndex] &&
                        window.getAudioUrl(window.stations[window.currentStationIndex])) || audio.src;
                    try {
                        if (failCount > STALL_MAX_RELOADS) {
                            console.warn('[看门狗] HLS 多次恢复失败，重新加载播放列表');
                            audio._hls.loadSource(curUrlForHls);
                            audio._hls.startLoad();
                        } else {
                            audio._hls.recoverMediaError();
                            setTimeout(function() { try { audio._hls.startLoad(); } catch (e) {} }, 100);
                        }
                    } catch (e) {
                        try { audio._hls.loadSource(curUrlForHls); audio._hls.startLoad(); } catch (e2) {}
                    }
                    return;
                }

                // 非 HLS：先切容灾出口（直连慢 → 主代理），确无出口可切才重载同一地址
                var stallLabel = '卡顿 ' + (threshold * TICK_MS / 1000) + 's 无进展';
                if (_switchExit(stallLabel)) return;

                console.warn('[看门狗] ' + stallLabel + '，重载同一地址（第 ' + failCount + ' 次）');
                var curUrl = (window.stations[window.currentStationIndex] &&
                    window.getAudioUrl(window.stations[window.currentStationIndex])) || audio.src;
                if (curUrl && curUrl.indexOf('exoplayer://') !== 0) {
                    audio.src = curUrl;
                    audio.load();
                    audio.play().catch(function(e) { console.error('重播失败:', e); });
                }
            } else {
                stallCount = 0;
                failCount = 0;                       // 恢复推进，视为有效播放
                lastAttemptTs = 0;
                persistentToasted = false;
                netOfflineToasted = false;
                lastTime = ct;
                // 直连已正常播放 → 清除「直连失败」记录（每个流只查一次，避免每 3s 读 localStorage）
                if (!clearedDirect && !proxied && typeof window.brClearDirectFailed === 'function') {
                    clearedDirect = true;
                    window.brClearDirectFailed(_hostOf(audio.src));
                }
                // 数据正常推进（currentTime 在动）→ 视作播放成功，可顺带清掉学习表里的失败计数
                // 这样用户网络恢复后，之前被作废的记录有机会重新被尝试
                if (!_brFirstPlayHandled && _brLoadStartTs > 0 && typeof window.brRecordExit === 'function') {
                    _brFirstPlayHandled = true;
                    // 已经在 readyState>=2 里记过 TTFB，这里只需确保 failCount 清零
                    // （brRecordExit 内部已经会把 failCount 重置为 0）
                }
            }
        }, TICK_MS);
    }
    window.__brArmStreamWatchdog = _armStreamWatchdog;

    // ==================== 流事件驱动即时重连（Tier2-①）====================
    // 看门狗是 3s 轮询 + 15/30s 阈值才动作；此处补一层「响应式」：audio 的 error/ended
    // 事件立刻触发重连，把掉线恢复延迟从 15-30s 降到近秒级。复用既有出口容灾
    // （BR_FAILOVER.trySwitch / __brResetFailover）与 getAudioUrl 解析，不另起炉灶。
    var _RECONNECT_DEBOUNCE_MS = 2500;   // 防 error 风暴：同一音频元素 2.5s 内只重连一次

    function _bindStreamEvents(audio) {
        if (!audio || audio._streamEventsBound) return;
        audio._streamEventsBound = true;
        audio.addEventListener('error', _onStreamError);
        audio.addEventListener('ended', _onStreamEnded);
        audio.addEventListener('waiting', _onStreamBuffering);
        audio.addEventListener('playing', _onStreamPlaying);
        audio.addEventListener('canplay', _onStreamPlaying);
    }

    // 立即重连：优先旋转到下一容灾出口（与看门狗 _switchExit 同套逻辑），无更多出口则复位容灾集后重解析主出口。
    // 原生 ExoPlayer 路径交给原生重播（看门狗对此路径 early-return，本就不覆盖）。
    function _reconnectStream(reason) {
        var audio = document.getElementById('audioPlayer');
        if (!audio || audio.paused) return;       // 用户/主动暂停 → 不重连
        if (BR._playStationLock) return;          // 切换中（playStation 持有锁）→ 让主流程处理
        // 【2026-11-05 P0-2】playStation catch 的「即时失败→降级重入」正在进行（3s 窗口）
        // → 让重入流程独家处理，避免与本函数争抢换 src / play()
        if (audio._brFallbackReentry && Date.now() - audio._brFallbackReentry < 3000) return;
        var st = window.stations[window.currentStationIndex];
        if (!st) return;

        if (BR.isUsingExoPlayer && window.RadioPlayer) {
            try { window.RadioPlayer.play(BR.currentExoPlayerUrl); } catch (e) {}
            return;
        }

        var switched = false;
        if (window.BR_FAILOVER && typeof window.BR_FAILOVER.trySwitch === 'function') {
            try { switched = window.BR_FAILOVER.trySwitch(audio); } catch (e) { switched = false; }
        }
        if (!switched) {
            if (window.__brResetFailover) window.__brResetFailover();
            var url = (typeof window.getAudioUrl === 'function')
                ? window.getAudioUrl(st) : (resolveStreamUrl(st) || '');
            if (!url) return;
            audio.src = url;
        }
        try {
            audio.load();
            audio.play().then(function() {
                startListenSession(st);
                if (typeof window.startVisualization === 'function') window.startVisualization();
            }).catch(function(e) { console.error('[stream] 重连播放失败:', e); });
        } catch (e) { console.error('[stream] 重连异常:', e); }
    }

    function _onStreamError() {
        var audio = document.getElementById('audioPlayer');
        if (!audio || audio.paused || BR._playStationLock) return;
        var now = Date.now();
        if (audio._lastReconnectTs && now - audio._lastReconnectTs < _RECONNECT_DEBOUNCE_MS) return;
        audio._lastReconnectTs = now;
        console.warn('[stream] audio error 事件 → 立即重连');
        _reconnectStream('audio-error');
    }

    function _onStreamEnded() {
        // 直播流空闲断连会发 ended；看门狗对此仅重置 stallCount 不重连。若用户仍想听该台则重启 src。
        var audio = document.getElementById('audioPlayer');
        if (!audio || audio.paused || BR._playStationLock) return;
        var now = Date.now();
        if (audio._lastReconnectTs && now - audio._lastReconnectTs < _RECONNECT_DEBOUNCE_MS) return;
        audio._lastReconnectTs = now;
        console.warn('[stream] 流 ended（疑似直播断连）→ 重启');
        _reconnectStream('audio-ended');
    }

    // 缓冲/播放状态钩子：仅供 Phase③ 的可见指示消费，此处只置标志，不碰 UI
    function _onStreamBuffering() {
        BR._streamBuffering = true;
        var a = document.getElementById('audioPlayer'); if (a) a._streamState = 'buffering';
    }
    function _onStreamPlaying() {
        BR._streamBuffering = false;
        var a = document.getElementById('audioPlayer'); if (a) a._streamState = 'playing';
    }

    // ==================== 环境恢复（联网 / 回前台）→ 立即续播 ====================
    // 看门狗负责「卡住就重连」，这里负责「环境刚恢复」的即时反应：不等下一个 3s tick，
    // 也不等退避窗口。目标：只要网络可用，用户不用再手动点一次。
    function _onEnvRecovered(reason) {
        var audio = document.getElementById('audioPlayer');
        if (!audio) return;
        if (BR._playStationLock) return;                 // 正在切台，交给主流程
        var icon = document.getElementById('playIcon');
        var shouldPlay = !!(icon && icon.classList.contains('playing'));
        if (audio.paused) {
            // 系统把流挂起了（后台 / 来电 / 音频会话被抢占）：本该在播才尝试续播
            if (!shouldPlay) return;                      // 用户主动暂停 → 不打扰
            console.warn('[stream] ' + reason + ' → 尝试续播被系统挂起的流');
            try {
                audio.play().catch(function(e) {
                    console.warn('[stream] 续播被拒（可能需要用户点一下）:', e && e.message);
                });
            } catch (e) { /* ignore */ }
            return;
        }
        // 环境恢复 → 先清零退避计数，再按需立即重连
        if (typeof audio._brResetWatchdog === 'function') audio._brResetWatchdog();
        var stuck = (audio.readyState < 2) || audio._streamState === 'buffering';
        if (!stuck) return;                               // 正常推进中：交给看门狗继续盯
        console.warn('[stream] ' + reason + ' → 立即重连');
        _reconnectStream(reason);
    }
    if (!window.__brEnvRecoveryBound) {
        window.__brEnvRecoveryBound = true;
        window.addEventListener('online', function() { _onEnvRecovered('network-online'); });
        document.addEventListener('visibilitychange', function() {
            if (document.visibilityState === 'visible') _onEnvRecovered('app-visible');
        });
    }

    // 等待原生 WebView bridge（window.RadioPlayer）注入就绪。
    // 冷启动自动播放可能早于 bridge 注入（5.40.7+ 注入时机变晚），
    // 此刻若直接播放会误入 Web Audio 分支导致无声。
    // 原生注入 RadioPlayer bridge 后回调：桥一就绪立即解除等待，避免盲等最多 20s。
    // 多个等待可并行挂起，信号到达时一并唤醒。
    var _radioPlayerReadyResolvers = [];
    window.__brOnRadioPlayerReady = function() {
        var rs = _radioPlayerReadyResolvers;
        _radioPlayerReadyResolvers = [];
        rs.forEach(function(r) { try { r(); } catch (e) {} });
        _migrateWebAudioToNative();
    };

    // 桥注入晚于冷启动自动播放时：把当前正在出声的 WebView <audio> 迁到原生 AVPlayer。
    // 否则这一轮播放全程走 Web Audio → 息屏/后台被系统节流 → 直播流停供（Moonrise 等渐进流必停）。
    var _migratingToNative = false;
    function _migrateWebAudioToNative() {
        if (_migratingToNative || !window.RadioPlayer) return;
        if (typeof BR !== 'undefined' && BR.isUsingExoPlayer) return;
        var audio = document.querySelector('audio');
        if (!audio || audio.paused || !(audio.currentUrl || audio.currentSrc || audio.src)) return;
        var idx = (typeof window.currentStationIndex === 'number') ? window.currentStationIndex : -1;
        var st = (window.stations && idx >= 0) ? window.stations[idx] : null;
        if (!st) return;
        _migratingToNative = true;
        try {
            console.log('[native] 桥就绪 → 迁移当前电台到原生播放:', (st.name || '').substring(0, 40));
            var p = (typeof window.playStation === 'function') ? window.playStation(idx) : null;
            if (p && typeof p.finally === 'function') p.finally(function() { _migratingToNative = false; });
            else _migratingToNative = false;
        } catch (e) {
            _migratingToNative = false;
            console.warn('[native] 迁移失败:', e);
        }
    }
    // 注入早于本脚本执行时，定义即自检一次，确保已就绪的 bridge 不漏触发
    if (window.RadioPlayer && window.__brOnRadioPlayerReady) {
        window.__brOnRadioPlayerReady();
    }
    async function _waitForRadioPlayer(timeoutMs) {
        if (window.RadioPlayer) return true;
        var _to = timeoutMs || 5000;
        return new Promise(function(resolve) {
            var _done = false;
            function _finish() {
                if (_done) return;
                _done = true;
                _cleanup();
                resolve(!!window.RadioPlayer);
            }
            function _cleanup() {
                clearInterval(_iv);
                clearTimeout(_to2);
                var _idx = _radioPlayerReadyResolvers.indexOf(_finish);
                if (_idx >= 0) _radioPlayerReadyResolvers.splice(_idx, 1);
            }
            _radioPlayerReadyResolvers.push(_finish);
            // 轮询兜底（每 100ms 检测，覆盖原生未发信号的情形）
            var _iv = setInterval(function() { if (window.RadioPlayer) _finish(); }, 100);
            // 超时兜底：保留 20s 上限，绝不降级到 Web Audio（exoplayer:// 目标直接报错返回）
            var _to2 = setTimeout(_finish, _to);
        });
    }

    /**
     * 计算电台图标 URL 候选（切台前"预写"与切台后"下发"的共用真源）：
     *  - primary：首选图标 URL（本地固化图标 > 原始 favicon > 猜测的 <域名>/favicon.ico）；
     *    "" = 本台完全无图标线索（favicon/icon 字段与可猜域名都没有）。
     *  - cands：按优先级的候选数组，canvas 拉图逐个回退。
     * 【修复 6.14.18】切台前 JS 把 primary 预写给原生（setStationIcon）：play 意图从此携带
     * 本台正确归属（或 "" 显式"无图标"标记），原生在 play() 内同步决定"立即清旧台过渡图"
     * 还是"保留过渡等异步加载"，不再依赖切台后的异步补发时序（旧时序下归属性状窗口会让
     * 通知栏/锁屏卡在旧台 logo，且后续电台图标也可能被误判丢弃）。
     */
    function stationIconCandidates(station) {
        if (!station) return { primary: '', cands: [] };
        // 优先用服务端预下载的本地固化图标（与迷你播放条 _faviconBindImg 同源），
        // 避免远程 favicon 在手机端不可达时落到默认图标。
        // faviconLocalUrl 仅按 hash 猜测本地 PNG 地址、不校验文件是否真实存在；未预下载成功的
        // 电台（含 .ico 未被 worker 转 PNG 的）会拿到 404，故按 [本地固化图标, 原始 favicon]
        // 顺序回退，任一成功即生成 PNG 下发。
        var iconUrl = (window.faviconLocalUrl ? window.faviconLocalUrl(station.favicon) : '')
            || station.favicon || station.icon || '';
        var originalFavicon = station.favicon || station.icon || '';
        var cands = [];
        if (iconUrl) cands.push(iconUrl);
        if (originalFavicon && cands.indexOf(originalFavicon) === -1) cands.push(originalFavicon);
        // favicon 为空的台（全库实测 38%，中文热门台如 CCTV-13/CNR-1/AsiaFM/德云社都在内）：
        // 按 homepage/流地址的域名猜测 <域名>/favicon.ico 兜底，交给 proxyBase 代理抓取
        // （canvas 与原生 URL 快速通与列表同受服务端三出口加持）。
        if (!originalFavicon) {
            var _hosts = [];
            var _srcUrl = station.url_resolved || station.url || '';
            var _homeUrl = station.homepage || _srcUrl;
            var _mh = /^https?:\/\/([^\/:?#]+)/i.exec(_homeUrl || '');
            if (_mh) _hosts.push(_mh[1]);
            var _ms = /^https?:\/\/([^\/:?#]+)/i.exec(_srcUrl || '');
            if (_ms && _hosts.indexOf(_ms[1]) === -1) _hosts.push(_ms[1]);
            for (var _hi = 0; _hi < _hosts.length && cands.length < 2; _hi++) {
                var _guessed = 'https://' + _hosts[_hi] + '/favicon.ico';
                if (cands.indexOf(_guessed) === -1) cands.push(_guessed);
            }
            if (!iconUrl && cands.length) iconUrl = cands[0];
        }
        return { primary: iconUrl, cands: cands };
    }
    window._stationIconCandidates = stationIconCandidates;

    /**
     * 收敛（2026-11-20）：读"页面上当前台标 <img> 的真实 src"作为原生图标下载 URL，
     * 让通知栏台标与页面渲染的台标用同一 URL 源，不再由 stationIconCandidates 另猜一套
     * （猜出的 URL 常与页面实际渲染的不一致 → 原生先按错 URL 下载/清图 → 台标卡住或闪跳）。
     * 返回：页面台标当前 src（已渲染、非 app-icon 兜底），或 ''（页面还没渲染出本台台标）。
     * 只认"已渲染成真实图标"的 <img>；src 是 app-icon.png（页面已判无图）返回 ''。
     */
    /**
     * 收敛（2026-11-20 终版，用户拍板）：通知栏图标**只读页面台标**，去掉其它来源。
     *
     * 即：原生该下载的图标 URL = 页面上当前台台标 <img> 实际渲染的 src。不再：
     *   - 用 stationIconCandidates 另猜一套 URL；
     *   - 用 faviconLocalUrl 同步 hash 另算本地库路径；
     *   - 查 _BRFavMem mono 记忆短路。
     * 页面台标 <img> 的 src 由渲染层统一决定（本地库 → 代理 → 候选 → app-icon 兜底），
     * 取它即"通知栏跟随页面显示的那张台标"，三处（页面/迷你栏/通知栏）天然同源一致。
     *
     * 取图优先级：迷你播放条 sppMiniLogo（恒为当前台）→ 极简页大图 plArt → 当前台归属卡片。
     * 排除 app-icon.png（页面已判本台无图标 → 原生据此清图回落 App 图标）。
     * 返回 '' = 页面无可用台标（原生清图回落 App 图标）。
     *
     * 已知取舍（用户接受）：极简页/小部件切台时，若页面台标 <img> 尚未渲染到新台，
     * 这里读到的是旧台 src，通知栏会"晚一拍"跟随——这是"以页面为准"的固有代价，
     * 换取的是不再有"通知栏图标与页面台标不一致"的多套来源。
     */
    function _pageIconUrlFor(station) {
        try {
            // 【1651 根因修复】权威槽位「存在即终结」：
            // 迷你条/极简大图恒为当前台，页面渲染什么就取什么；src 是 app-icon.png
            // 即页面已判本台无图 → 返回 ''（原生清图回落 App 图标），绝不再往下扫列表卡片。
            // 旧实现遇到 app-icon 就 continue，空 favicon 台（want=''）又命中 !want，
            // 把第一张任意电台卡片的 src 当成本台台标 —— 真机实测无图标台显示上一台 logo 的根因。
            var authorities = [];
            var mini = document.getElementById('sppMiniLogo');
            if (mini && mini.tagName === 'IMG') authorities.push(mini);
            var art = document.getElementById('plArt');
            if (art && art.tagName === 'IMG') authorities.push(art);
            for (var a = 0; a < authorities.length; a++) {
                var src0 = authorities[a].currentSrc || authorities[a].src || '';
                if (!src0) continue;
                if (/app-icon\.png(\?|$)/i.test(src0)) return '';
                return src0;
            }
            // 权威槽位不在 DOM（如极简页未渲染）时的兜底：必须能明确归属本台才采信。
            // 空 favicon 台一律不猜——宁可回落 App 图标，也不拿别的台卡片冒充。
            var want = (station || {}).favicon || (station || {}).icon || '';
            if (!want) return '';
            var cards = document.querySelectorAll('img[data-fav-orig]');
            for (var c = 0; c < cards.length; c++) {
                var im = cards[c];
                if (!im || im.tagName !== 'IMG') continue;
                var orig = '';
                try { orig = im.getAttribute('data-fav-orig') || ''; } catch (e2) { orig = ''; }
                if (!orig || orig !== want) continue;
                var src = im.currentSrc || im.src || '';
                if (!src || /app-icon\.png(\?|$)/i.test(src)) return '';
                return src;
            }
        } catch (e) { /* ignore */ }
        return '';
    }
    window._pageIconUrlFor = _pageIconUrlFor;

    /**
     * 把当前电台的图标下发给原生（安卓通知栏 / iOS 锁屏·控制中心封面）。
     *
     * 两端共用同一份 canvas 产物：经服务端 /proxy/audio 代理拉图（响应带 ACAO:*，
     * canvas 不被跨域污染）→ 等比缩放居中补透明边 → 128×128 PNG dataURL。
     *  - 安卓：window.RadioPlayer.setStationIconBitmapFor(url, data)（旧 APK 回退 setStationIconBitmap）
     *  - iOS ：window.webkit.messageHandlers.nowPlayingBridge.postMessage({type:'icon', ...})
     * 与页面上显示的图标同源；原生不再自己直连/代理取图——那正是 iOS 缺图的根因：
     * iOS 直连原始 favicon（如 NBC 的 https://iscale.iheart.com/catalog/live/6043）常常
     * 不可达，而安卓一直吃的就是这份 dataURL，所以安卓一直好、iOS 一直缺。
     */
    /**
     * 从**页面上已渲染的台标 img** 直接取图（1591）。
     *
     * 动机（用户建议「直接读取页面上的图标」+ 报「无图标电台卡住了」）：
     *   原实现只走 stationIconCandidates 猜 URL 再联网，问题有二：
     *     ① 猜的 URL 常常是死的 —— 实测 `/icons/<hash>.png` 直接 404（本地固化图标
     *        大量未预下载），而 `/proxy/icon?url=` 才 200。每个死候选要干等 8s 超时，
     *        两个候选就是 16s，期间通知栏一直是旧台 logo；
     *     ② 判定与页面**不同源** —— 页面走 _stationIconResolve（会查 _favIsFailed /
     *        _BRFavMem 记忆，已知无图就秒落 app-icon.png），通知栏这边却不知道，
     *        仍按 favicon 死等超时。这就是"无图标电台卡住"的直接原因。
     *
     * 做法：页面上当前电台的台标（极简页 .pl-art 优先）早已加载好了，直接读它：
     *   · 已渲染且非同源污染 → crossOrigin 重载同一 URL（两个代理端点实测都带
     *     `access-control-allow-origin: *`，且 URL 相同会命中 HTTP 缓存 → 几乎零耗时）
     *     → canvas 出 dataURL；
     *   · img 当前就是 app-icon.png（= 页面已判定本台无图标）→ 返回 'none'，
     *     调用方立即清图，不再空等网络。
     * 失败/超时一律返回 null，交回原候选链兜底（不削弱既有能力）。
     *
     * @returns {Promise<{kind:'ok',url:string,data:string}|{kind:'none'}|null>}
     */
    function readIconFromPage(station) {
        var st = station || {};
        return new Promise(function (resolve) {
            var done = false;
            var finish = function (v) { if (!done) { done = true; resolve(v); } };
            var guard = setTimeout(function () { finish(null); }, 3000);
            var img = null;
            var resolveImg = function () {
                try {
                    var src = img.currentSrc || img.src || '';
                    if (!src) { clearTimeout(guard); finish(null); return; }
                    // 页面已落到兜底 App 图标 → 本台确实无图，秒回 'none'（这是"无图标台卡住"的正解）
                    if (/app-icon\.png(\?|$)/i.test(src)) { clearTimeout(guard); finish({ kind: 'none' }); return; }
                    // 等待结束后仍未加载成功（多半是 404/推进到下一候选）→ 交回候选链
                    if (!img.complete || !img.naturalWidth) { clearTimeout(guard); finish(null); return; }

                    var toDataUrl = function (source) {
                        var c = document.createElement('canvas');
                        c.width = 512; c.height = 512;
                        var ctx = c.getContext('2d');
                        var iw = source.naturalWidth || source.width, ih = source.naturalHeight || source.height;
                        if (!iw || !ih) return null;
                        // 与原生 fitSquareCenter 同口径：等比缩放至画布 95%，居中补透明边
                        var target = 512 * 0.95;
                        var sc = Math.min(target / iw, target / ih);
                        var dw = Math.max(1, Math.round(iw * sc)), dh = Math.max(1, Math.round(ih * sc));
                        ctx.clearRect(0, 0, 512, 512);
                        ctx.drawImage(source, Math.round((512 - dw) / 2), Math.round((512 - dh) / 2), dw, dh);
                        return c.toDataURL('image/png');
                    };

                    // 先试直接读（生产网页版同源，不污染，毫秒级、拿到 128px 原图）
                    try {
                        var d0 = toDataUrl(img);
                        if (d0) { clearTimeout(guard); finish({ kind: 'ok', url: src, data: d0 }); return; }
                    } catch (e) { /* 跨域污染 → 走下面的 URL 交付路径 */ }

                    /* 跨域场景（沙箱 dev→prod、以及 **真机 App**：Capacitor 用
                       https://localhost / capacitor://localhost 作 origin，图标在
                       breezeradio.com.cn，必然跨域）无法在 JS 里读像素。实测 CORS 头：
                         /icons/<hash>.png   200 但**无 ACAO** → crossOrigin 重载必失败
                         /proxy/icon?url=…   200 + ACAO:*，但返回的是源站原图（实测仅 16px）
                                            且要 1.8–3.5s，放大到 512 必然糊
                       所以这里**不强行读像素**，改为把「页面已验证有效的那张图的 URL」
                       交给原生去下载 —— 原生走 HttpURLConnection，没有 CORS 概念，
                       能直接拿到 128px 的原图，且我已在 RadioService 加了 LruCache，
                       第二次切回零延迟。这正是用户说的「直接读取页面上的图标」的可行形态。 */
                    clearTimeout(guard);
                    finish({ kind: 'url', url: src });
                } catch (e) {
                    clearTimeout(guard);
                    finish(null);
                }
            };
            try {
                img = pickRenderedStationImg(station);
                if (!img) { clearTimeout(guard); finish(null); return; }
                if (!img.complete || !img.naturalWidth) {
                    // 【1599】切台瞬间迷你条/卡片刚重绑 src，图往往还在路上：
                    // 等它落地（≤1.2s）再取图，而不是立刻放弃、退回 8s×N 的联网候选链
                    // （后者会让通知栏/锁屏图标滞后十几秒，用户感知为「卡住」）。
                    var settled = false;
                    var onSettle = function () {
                        if (settled) return;
                        settled = true;
                        try { img.removeEventListener('load', onSettle); } catch (e) { /* ignore */ }
                        try { img.removeEventListener('error', onSettle); } catch (e) { /* ignore */ }
                        resolveImg();
                    };
                    img.addEventListener('load', onSettle);
                    img.addEventListener('error', onSettle);
                    setTimeout(onSettle, 1200);
                    return;
                }
                resolveImg();
            } catch (e) {
                clearTimeout(guard);
                finish(null);
            }
        });
    }

    /** 挑出页面上「当前电台」的已渲染台标 img（优先极简页大图，其次相似卡/迷你条）。 */
    function pickRenderedStationImg(station) {
        var st = station || {};
        var wantUrl = st.favicon || st.icon || '';
        var cands = [];
        try {
            var art = document.getElementById('plArt');
            if (art) cands.push(art);
            // 【1599】迷你播放条台标恒为当前台，且带 data-fav-orig 归属。
            // 此前选择器漏了它（实际 id 是 sppMiniLogo / .spp-mini-logo）：
            // 用户从列表/首页点播（极简页未打开）时这里找不到任何图 → 回退到
            // 「猜 URL + 8s×N 候选链」联网取图 → 通知栏/锁屏图标滞后、卡住。
            var mini = document.getElementById('sppMiniLogo');
            if (mini) cands.push(mini);
            var sims = document.querySelectorAll('.pl-sim-art');
            for (var i = 0; i < sims.length; i++) cands.push(sims[i]);
            // 迷你播放条 / 播放页大图（若存在且属于当前台）
            var logos = document.querySelectorAll('.spp-logo, .spp-mini-logo, .mini-logo, #sppLogo, #miniLogo');
            for (var j = 0; j < logos.length; j++) cands.push(logos[j]);
            // 列表/推荐卡片：按 data-fav-orig 归属挑当前台的卡图（同源同图，零网络）
            var cards = document.querySelectorAll('img[data-fav-orig]');
            for (var c = 0; c < cards.length; c++) cands.push(cards[c]);
        } catch (e) { /* ignore */ }
        for (var k = 0; k < cands.length; k++) {
            var im = cands[k];
            if (!im || im.tagName !== 'IMG') continue;
            // 极简页大图恒为当前台，直接采信；其它候选按 data-fav-orig 归属校验
            if (im.id === 'plArt') return im;
            var orig = '';
            try { orig = im.getAttribute('data-fav-orig') || ''; } catch (e) { orig = ''; }
            if (!orig || !wantUrl || orig === wantUrl) return im;
        }
        return null;
    }
    window._readIconFromPage = readIconFromPage;

    function pushStationIconToNative(station) {
        if (!station) return;
        var mh = null;
        try {
            mh = (window.webkit && window.webkit.messageHandlers
                && window.webkit.messageHandlers.nowPlayingBridge) || null;
        } catch (e) { mh = null; }
        var rp = window.RadioPlayer || null;
        var hasAndroidSink = !!(rp && (rp.setStationIconBitmapFor || rp.setStationIconBitmap));
        if (!hasAndroidSink && !mh) return;

        // 收敛（用户拍板）：图标 URL 唯一来源 = 页面台标 <img> 实际 src（_pageIconUrlFor），
        // 与 playStation 的 setStationIcon 预写同一函数同一结果，消除"预写走本地库、_pushStationIcon
        // 走 stationIconCandidates 外网源"两通道打架导致的二次下载 + 图标抖动 + 延迟。
        var iconUrl = (window._pageIconUrlFor ? window._pageIconUrlFor(station) : '');
        // 候选链仅作"页面无台标"时的最终兜底（已弃用主路径）：保留 cands 供 clearStationIcon 口径
        var iconCandidates = [];

        // 安卓「URL 快速通」：原生先拿地址（页面台标 src），命中本地库/代理缓存则瞬间出图
        if (rp && rp.setStationIcon) {
            try { rp.setStationIcon(iconUrl); } catch (e) {}
        }
        // 下发 base64。安卓 setStationIconBitmapFor 会校验该 URL 是否仍是“当前请求的图标”，
        // 快速连续切台时上一台迟到的 dataURL 不会覆盖新台图标。
        var pushIcon = function(url, dataUrl) {
            try {
                if (rp && rp.setStationIconBitmapFor) {
                    rp.setStationIconBitmapFor(url || '', dataUrl);
                } else if (rp && rp.setStationIconBitmap) {
                    rp.setStationIconBitmap(dataUrl);
                }
            } catch (e) {}
            if (mh) {
                try { mh.postMessage({ type: 'icon', url: url || '', name: station.name || '', data: dataUrl }); } catch (e) {}
            }
        };

        window._iconGen = (window._iconGen || 0) + 1;
        var curGen = window._iconGen;
        window._stationIconCache = window._stationIconCache || {};
        if (iconUrl && window._stationIconCache[iconUrl]) {
            // 命中缓存：直接下发（同步执行，不存在代际错位）
            pushIcon(iconUrl, window._stationIconCache[iconUrl]);
            return;
        }
        if (!iconUrl) {
            // 收敛：页面无本台台标 → 清图回落 App 图标，不再猜候选链外网下载
            try { if (rp && rp.clearStationIcon) rp.clearStationIcon(iconUrl || ''); } catch (e) {}
            return;
        }
        /* ===== 1591：优先读页面上已渲染的台标 =====
           用户口径「直接读取页面上的图标」，同时解决「无图标电台卡住」。
           页面当前台的台标早已加载好，不必再猜 URL 联网等超时：
             · ok   → 直接下发，零网络（跨域经 crossOrigin 重载同一 URL，命中 HTTP 缓存）
             · none → 页面已判定本台无图（落 app-icon.png）→ 立即清图，不再空等 8s×N
             · null → 回退下面的原候选链，兜底能力不减 */
        // 【弃用 2026-11-20】候选链下载（猜 URL + 8s×N 联网取图）——用户拍板"通知栏图标只读页面台标、
        // 去掉其它来源"后，此函数已无调用方（页面读不到台标改为清图回落 App 图标）。保留函数体
        // 以最小改动、避免牵连 iconCandidates/pushIcon；如彻底清理可整段删除。
        var runCandidates = function () {
            (function (cands, primaryUrl, gen) {
            // 跨域 favicon 经服务器代理拉取，消除 canvas 污染；代理已支持 SVG→PNG 栅格化
            var proxyBase = (window.RadioConfig && window.RadioConfig.cloudProxyUrl)
                || 'https://breezeradio.com.cn/proxy/audio?url=';
            var settled = false;   // 已有成功结果则忽略迟到回调
            var _idx = 0;
            var _tryNext = function() {
                if (settled || _idx >= cands.length) {
                    if (!settled && _idx >= cands.length && gen === window._iconGen) {
                        // 候选全败且代际未过期：通知安卓本台无可用图标（旧 APK 无接口自动跳过）。
                        // 原生双守卫：归属 URL 须为当前请求，且当前位图不是从同 URL 加载来的
                        // （原生 URL 通道可能后于 JS 成功，那时图标有效，不清）。
                        try { if (rp && rp.clearStationIcon) rp.clearStationIcon(primaryUrl || ''); } catch (e) {}
                    }
                    return;
                }
                var url = cands[_idx++];
                var __img = new Image();
                __img.crossOrigin = 'Anonymous';
                // 【修复 6.14.20】候选级 8s 超时：代理源慢/挂起时，原无超时的 Image 加载
                // 会让候选链无限期卡住，"全败"清图信号永不发出（真机"旧台 logo 残留"主因）。
                // 超时 / 404 / 解码失败统一走 __advance：推进下一候选，或到终态发清图信号。
                var __advancing = false;
                var __advance = function() {
                    if (__advancing || settled) return;
                    __advancing = true;
                    if (_idx < cands.length) _tryNext();
                };
                var __to = setTimeout(__advance, 8000);
                __img.onload = function() {
                    clearTimeout(__to);
                    if (settled) return;
                    var dataUrl = null;
                    try {
                        // 512×512：Android 12+/13+ 展开大窗/锁屏媒体卡由 SystemUI 把位图整张
                        // 放大渲染，128px 小图放大就是「拉伸后不清楚」；与原生
                        // RadioService.MEDIA_ARTWORK_MAX(512) 同口径。
                        var __c = document.createElement('canvas');
                        __c.width = 512; __c.height = 512;
                        var __ctx = __c.getContext('2d');
                        // 【修复】等比缩放 + 居中 + 透明补边，产出「不变形的正方形」。
                        // 原写法 drawImage(__img,0,0,128,128) 会把非正方形台标（如 128x82 的
                        // 宽幅 logo）硬拉成正方形；通知栏小窗只有 64dp 看不出，展开大窗/锁屏
                        // 媒体卡放大后就是「拉伸失控、看不完整」。服务端图标本身是保比的，
                        // 这里改成按原始宽高比缩放到画布内再居中，即可根治。
                        // 小图不放大：源图小于画布时保持原尺寸居中（放大只会带来插值模糊）。
                        // 【口径】等比缩放到画布 95%（长边=512×0.95≈486），允许放大：
                        // 台标源图多为 128×82 级别，若不放大放进 512 画布只占 ~20%，
                        // SystemUI 把画布塞进大窗后图标就只剩小窗那么大。放大带来的
                        // 插值模糊是源图分辨率所限，但尺寸观感必须以窗口为准。
                        // 宽高比始终不变 → 不会出现拉伸变形；内容占比恒 ≤90%。
                        var __PAD = 0.95;
                        var __iw = __img.naturalWidth || __img.width || 512;
                        var __ih = __img.naturalHeight || __img.height || 512;
                        var __target = 512 * __PAD;
                        var __sc = Math.min(__target / __iw, __target / __ih);
                        var __dw = Math.max(1, Math.round(__iw * __sc));
                        var __dh = Math.max(1, Math.round(__ih * __sc));
                        __ctx.clearRect(0, 0, 512, 512);
                        __ctx.drawImage(__img,
                                Math.round((512 - __dw) / 2),
                                Math.round((512 - __dh) / 2),
                                __dw, __dh);
                        dataUrl = __c.toDataURL('image/png');
                        __c = null;
                    } catch(e) { /* 解码失败（如个别 svg）交由下一个候选 */ }
                    if (dataUrl) {
                        settled = true;
                        // 无论最终来自本地固化图标还是原始 favicon，都按 primaryUrl 记账，
                        // 保证下次同台直接复用，且与 native 侧归属校验一致。
                        window._stationIconCache[primaryUrl] = dataUrl;
                        if (gen === window._iconGen) pushIcon(primaryUrl, dataUrl);
                    } else {
                        // 加载成功但解码失败：统一推进——还有候选则试下一个，
                        // 末位候选则进终态分支发清图信号（旧写法 else if (_idx < cands.length)
                        // 让"末位候选解码失败"永远到不了清图出口 → 图标残留）
                        __advance();
                    }
                };
                __img.onerror = function() {
                    clearTimeout(__to);
                    __advance();   // 当前候选 404/不可达 → 下一候选（或终态清图）
                };
                __img.src = url ? (proxyBase + encodeURIComponent(url)) : 'app-icon.png';
            };
            _tryNext();
            })(iconCandidates, iconUrl, curGen);
        };

        // 先试页面（毫秒级），失败才走网络候选链
        readIconFromPage(station).then(function (r) {
            if (curGen !== window._iconGen) return;          // 已切台，结果作废
            if (r && r.kind === 'ok') {
                // 收敛：优先用 iconUrl（_pageIconUrlFor 页面台标 src，与预写同源），r.url 兜底。
                // 记账 + 下发同一 URL，避免与预写 URL 不一致导致原生二次下载。
                var useUrl = iconUrl || r.url || '';
                try { window._stationIconCache[useUrl] = r.data; } catch (e) {}
                pushIcon(useUrl, r.data);
                return;
            }
            if (r && r.kind === 'url') {
                // 跨域环境（真机 App / 沙箱）：拿不到像素，把"页面已验证可用的图 URL"交原生下载。
                // 收敛：URL 统一用 iconUrl（_pageIconUrlFor 页面台标 src），与预写同源，
                // 不再取 readIconFromPage 内部 currentSrc（切台瞬间可能是旧台/占位 → 二次下载抖动）。
                var pageUrl = iconUrl || r.url || '';
                try {
                    if (rp && rp.setStationIconBitmapFor && pageUrl) {
                        // 先把 URL 记为"当前请求"，原生据此做归属校验；位图由原生自己下载
                        if (rp.setStationIcon) rp.setStationIcon(pageUrl);
                        return;
                    }
                } catch (e) { /* ignore */ }
                // 收敛（用户拍板）：页面读不到台标 → 清图回落 App 图标，不再走候选链外网下载。
                try { if (rp && rp.clearStationIcon) rp.clearStationIcon(iconUrl || ''); } catch (e2) { /* ignore */ }
                return;
            }
            if (r && r.kind === 'none') {
                // 页面已确认本台无图 → 立即清图回落 App 图标（原实现要等 16s 超时）
                try { if (rp && rp.clearStationIcon) rp.clearStationIcon(iconUrl || ''); } catch (e) {}
                return;
            }
            // 收敛（用户拍板）：readIconFromPage 返回 null（页面无台标 <img>）→ 清图，不再候选链下载
            try { if (rp && rp.clearStationIcon) rp.clearStationIcon(iconUrl || ''); } catch (e) { /* ignore */ }
        });
    }
    window._pushStationIcon = pushStationIconToNative;

    async function playStation(index, isResume, opts) {
        // 长按已触发收藏切换，跳过本次 click 避免进入播放
        if (BR._lpSkipClick) {
            BR._lpSkipClick = 0;
            return;
        }
        if (BR._playStationLock) {
            console.log('[playStation] 锁定中，跳过并发调用');
            return;
        }
        BR._playStationLock = true;
        BR._hasShownError = false;
        window._sppUserInitiated = false;  // D1：默认非用户主动（页面恢复播放不弹详情页）
        try {
            if (index < 0 || index >= window.stations.length) return;

        const station = window.stations[index];
        const audio = document.getElementById('audioPlayer');
        _bindStreamEvents(audio);   // Tier2-①：一次性绑定 error/ended/waiting/playing 响应式重连
        const playIcon = document.getElementById('playIcon');

        // 预取图标：播放时确保本地图标已就绪（并发安全，已有缓存则直接跳过）
        if (typeof window._prefetchStationIcon === 'function' && station && station.favicon) {
            window._prefetchStationIcon(station.favicon).catch(function(){});
        }

        // 用 URL 判断是否是同一个电台（比 index 更可靠）
        const currentStation = (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length)
            ? window.stations[window.currentStationIndex] : null;
        const isSameStation = currentStation && station &&
            ((currentStation.url && station.url && currentStation.url === station.url) ||
             (currentStation.url_resolved && station.url_resolved && currentStation.url_resolved === station.url_resolved));

        // 核心逻辑：同一个电台，切换播放/暂停
        if (isSameStation) {
            const isPlaying = playIcon.classList.contains('playing');

            if (isPlaying && !isResume) {
                // 当前正在播放 → 暂停（用户手动暂停，清除自动续播标志）
                // isResume=true 时跳过暂停：断网续播时 audio.onerror 的重试可能已恢复播放，
                // 此时 isPlaying=true 但实际应该继续播放，不能切到暂停
                BR._wasPlayingBeforeOffline = false;
                BR._wasPlayingStationUrl = null;
                BR._autoResumeRetries = 0;
                finalizeListenSession();  // 记录本次收听会话
                playIcon.classList.remove('playing', 'pulse-simulated');
                playIcon.classList.add('paused');
                if (BR.isUsingExoPlayer && window.RadioPlayer) {
                    window.RadioPlayer.pause();
                } else if (audio) {
                    audio.pause();
                }
                window.stopVisualization();

                window.updateStationHighlight();
                // 暂停后给当前卡片一个"已暂停"标记（updateStationHighlight 只负责清掉 playing，
                // 不区分"暂停"和"切到别的台"，这里补上台内暂停的视觉）
                if (typeof window.setCardPlayState === 'function') {
                    window.setCardPlayState(station, 'paused');
                }
                return;
            } else {
                // 当前已暂停 → 恢复播放（或续播模式强制恢复）
                // 注意：Android ExoPlayer 的 resume() 可能在 pause() 后不可靠，
                // 改用 play(url) 重新开始播放（支持断点续播）
                if (BR.isUsingExoPlayer && window.RadioPlayer && BR.currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(BR.currentExoPlayerUrl);
                    } catch (e) {
                        console.error('ExoPlayer resume 失败，尝试重新播放:', e);
                    }
                    startListenSession(station);
                    // 等待 ExoPlayer 真正开始播放后再更新 UI
                    window._startExoPlaybackCheck(station, window.currentStationIndex);
                } else if (audio) {
                    // 断网恢复后 audio 可能处于错误状态，直接 play() 会失败
                    // 检查 audio.error 或 networkState 为 NETWORK_NO_SOURCE(3)
                    if (audio.error || audio.networkState === 3) {
                        console.log('[playStation] audio 处于错误状态，重新加载 src');
                        // 恢复重播：清空上一轮出口容灾集合，允许重新从主出口尝试
                        if (window.__brResetFailover) window.__brResetFailover();
                        const url = window.getAudioUrl ? window.getAudioUrl(station) : (resolveStreamUrl(station) || '');
                        if (url) {
                            audio.src = url;
                            audio.load();
                        }
                    }
                    audio.play().then(() => {
                        startListenSession(station);
                        window.startVisualization();
                        playIcon.classList.remove('paused');
                        playIcon.classList.add('playing');
                        window.updateStationHighlight();
                        if (typeof window.showSppMini === 'function') window.showSppMini(station);
                    }).catch(err => console.error('恢复播放失败:', err));
                }
                return;
            }
        }

        // 切换电台→清除自动续播标志
        BR._wasPlayingBeforeOffline = false;
        BR._wasPlayingStationUrl = null;
        BR._autoResumeRetries = 0;
        window._sppUserInitiated = true;  // D1：用户主动切换电台，播放成功后弹详情页
        // 保存当前电台供迷你条显示（安全初始化并通知迷你条即时显示，无需等待音频解码）
        if (!BR._sppState) BR._sppState = { station: station, index: index, opened: false };
        else { BR._sppState.station = station; BR._sppState.index = index; }
        if (typeof _sppState !== 'undefined' && _sppState) {
            _sppState.station = station;
            _sppState.index = index;
        }
        if (typeof window.showSppMini === 'function') {
            try { window.showSppMini(station); } catch(e) {}
        }
        // 电台详情页已打开时，同步刷新页面内容和相似推荐
        if (BR._sppState.opened && typeof window._refreshStationPlayerPage === 'function') {
            window._refreshStationPlayerPage(station);
        }
        // 切换电台前，先结束旧收听会话，再彻底停止上一个播放
        finalizeListenSession();  // 结束上一个电台的收听会话
        if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
        if (audio._hls) { try { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); } catch(e) {} audio._hls = null; }

        // 先同步高亮到新电台（在 pause 之前），避免 audio.onpause 擦除后出现无高亮窗口
        window.currentStationIndex = index;
        BR._playbackStartTime = Date.now();
        BR._currentPlayingStation = station;
        // 持久化「上次播放的电台」（uuid + name + url），供「自动播放：上次播放」模式跨会话读取
        try {
            if (station && station.station_uuid) {
                localStorage.setItem('radioLastPlayed', JSON.stringify({
                    uuid: station.station_uuid,
                    name: station.name || '',
                    url: station.url_resolved || station.url || '',
                    ts: Date.now()
                }));
                // 桌面小部件：同步"当前播放台"给原生持久化（App 未打开时 Widget 起播用）。
                // 复用与 setPlaylist 相同的路由/图标口径，保证 Widget 起播地址与 App 内一致。
                if (window.RadioPlayer && window.RadioPlayer.saveWidgetPlaying) {
                    var _wRaw = (typeof window.getAudioUrl === 'function') ? window.getAudioUrl(station) : '';
                    if (!_wRaw) _wRaw = (resolveStreamUrl(station)) || '';
                    _wRaw = _normalizeRoutePrefix(_wRaw);
                    var _wHls = /\.m3u8(\?|$)/i.test(_wRaw) || String(station.stream_type || '').toLowerCase() === 'hls';
                    var _wIcon = (window.faviconLocalUrl ? window.faviconLocalUrl(station.favicon) : '')
                        || station.favicon || station.icon || '';
                    window.RadioPlayer.saveWidgetPlaying(JSON.stringify({
                        uuid: station.station_uuid || station.id || '',
                        name: station.name || '',
                        url: _wRaw,
                        icon: _wIcon,
                        id: String(station.id || station.station_uuid || ''),
                        delay: station.delay_ms || -1,
                        codec: _wHls ? 'HLS' : (station.codec || station.stream_type || ''),
                        auth: (window.getAuthToken ? window.getAuthToken() : '')
                    }));
                }
            }
        } catch (e) {}
        // 播放真正开始时主动再同步一次原生播放列表：兜住「点击瞬间 _currentDisplayList 已设、
        // 但 currentStationIndex 在防抖窗口内尚未就绪」的时序边界，确保耳机/蓝牙换台拿到正确 cur
        if (typeof syncPlaylistToNative === 'function') syncPlaylistToNative();
        window.updateStationHighlight();

        if (!audio.paused) {
            try { audio.pause(); } catch(e) {}
            // 切换电台时显式进入暂停状态，迷你条停止动画
            playIcon.classList.remove('playing');
            playIcon.classList.add('paused');
        }
        // 给浏览器一个微任务的时间释放资源，同时让暂停状态短暂可见
        await new Promise(r => setTimeout(r, 80));

        window.stopVisualization();
        
        const isFavorited = isFavorite(station);
        
        // 已收藏电台播放时，移到收藏列表第一位
        // 注意：playFavorite() 已先处理了排序，此处检测避免重复 window.saveFavorites()
        if (isFavorited && window.favorites[0] &&
            station.url !== window.favorites[0].url &&
            station.url_resolved !== window.favorites[0].url_resolved) {
            const favIndex = window.favorites.findIndex(f =>
                f.url === station.url || f.url_resolved === station.url_resolved
            );
            if (favIndex > 0) {
                const favStation = window.favorites.splice(favIndex, 1)[0];
                window.favorites.unshift(favStation);
                window.saveFavorites();
            }
        }
        
        // 优先使用缓存版本
        const getUrl = typeof window.getPlaybackUrl === 'function' ? window.getPlaybackUrl : null;
        // 预取：切换电台前先预热流地址，提前建立连接池。
        // 开启「意图预取」后：若预取已把本台预热到底（取自预取记录），点击时不再重复
        // 预取；否则复用预取记录的 exit/ttfb 做最优出口。
        if (typeof window.AudioPrefetch === 'object' && window.AudioPrefetch && station) {
            try {
                var _warmed = window.AudioPrefetch.take(station);
                if (!_warmed) window.AudioPrefetch.warm(station).catch(function () {});
            } catch (e) {}
        }

        // 原生容器：先等桥注入再解析 URL。否则冷启动首播会把地址解析成 Web 直连/代理地址，
        // 整轮走 WebView <audio>，息屏必然被系统节流停播（Moonrise 等渐进流复现点）。
        if (window.Capacitor && window.Capacitor.isNative !== false && window.RadioPlayer) {
            await _waitForRadioPlayer(3000);
        }
        let audioUrl = getUrl ? getUrl(station) : '';
        if (!audioUrl && getUrl) {
            // 首次解析失败多为出口选择/瞬时网络问题：复位出口容灾状态后自动重试一次，
            // 不让用户手动点第二遍（旧行为：静默 warn + return，mini 栏已填但永远不出声）
            console.warn('[playStation] URL 解析失败，1.5s 后自动重试:', station.name);
            if (window.__brResetFailover) window.__brResetFailover();
            await new Promise(function(r) { setTimeout(r, 1500); });
            audioUrl = getUrl(station);
        }
        if (!audioUrl) {
            console.warn('该电台没有有效的播放地址:', station.name);
            if (typeof window.showToast === 'function') {
                window.showToast((window.t && window.t('stationNotPlayable')) || '⚠️ 该电台暂时无法播放，可能是服务器连接问题', 'error', 5000);
            }
            return;
        }
        
        // 切换电台，重置增益状态（让新电台从默认值或 loudness_db 重新计算）
        if (typeof window.resetVolumeGain === 'function') {
            window.resetVolumeGain();
        }

        // 网页端没有原生桥：exoplayer:// 地址不会出现在 Web 播放链路，按道理不进这里。
        // 原生容器里，只有桥还没注入时才等待（最大 20s），保证自动播放也能走原生。
        if (audioUrl.startsWith('exoplayer://') && window.RadioPlayer) {
            await _waitForRadioPlayer(20000);
        }

        if (audioUrl.startsWith('exoplayer://') && window.RadioPlayer) {
            BR.isUsingExoPlayer = true;
            BR.isUsingExoPlayer = true;
            BR.currentExoPlayerUrl = audioUrl.replace('exoplayer://', '');
            console.log('[native] AVPlayer 接管播放:', BR.currentExoPlayerUrl.substring(0, 90));
            // 清理 WebView <audio> 资源，避免音频会话冲突（两个音频输出导致无声）
            try {
                if (audio._hls) { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); audio._hls = null; }
                audio.removeAttribute('src');
                audio.load();
            } catch(e) { /* ignore */ }
            try {
                if (window.RadioPlayer.setStationId) window.RadioPlayer.setStationId(station.id);
                if (window.RadioPlayer.setAuthToken && window.getAuthToken) window.RadioPlayer.setAuthToken(window.getAuthToken());
                if (window.RadioPlayer.setStationDelay) window.RadioPlayer.setStationDelay(station.delay_ms || -1);
                window.RadioPlayer.setStationName(station.name);
                // 传递音频编码类型，ExoPlayer 跳过流探测直接初始化解码器
                // HLS 电台传 'HLS'（v5.31.13/code761）：ExoPlayer 只按 URL 后缀推断媒体类型，
                // 电台走代理后地址末段是 audio（无 .m3u8）→ 会被当渐进流解析 playlist 文本而失败。
                // 传 'HLS' 后新 APK 原生映射为 application/x-mpegURL，代理/直连全通道正确识别。
                if (window.RadioPlayer.setCodec) {
                    var _stype = String(station.stream_type || '').toLowerCase();
                    var _isHlsStation = _stype === 'hls'
                        || /\.m3u8(\?|$)/i.test(String(resolveStreamUrl(station) || ''));
                    window.RadioPlayer.setCodec(_isHlsStation ? 'HLS' : (station.codec || station.stream_type || ''));
                }
                // 【修复 6.14.18】切台前预写本台图标归属："" = 本台无图标线索，原生在 play()
                // 内同步清掉旧台过渡图（确定性行为，不依赖切台后异步补发）；非空则保留过渡。
                // 旧 JS（热更前）不发此调用，play 意图仍携带上一台 URL → 保持旧过渡行为，向后兼容。
                try {
                    // 收敛（用户拍板）：通知栏图标只读页面台标 <img> 的 src，去掉候选链等其它来源。
                    // _pageIconUrlFor 返回 '' 表示页面无本台台标 → 原生据此清图回落 App 图标。
                    var _preIcon = (window._pageIconUrlFor ? window._pageIconUrlFor(station) : '');
                    if (window.RadioPlayer.setStationIcon) {
                        window.RadioPlayer.setStationIcon(_preIcon);
                    }
                } catch (e) { /* ignore */ }
                // 启动播放（先播再异步传图标，确保播放成功后才更新通知栏图标）
                // 【回归修复】6.6.15/1019 的图标通道重构误删了下面这行 play() 调用，
                // 导致点台后只有 UI 更新、原生 ExoPlayer 从未收到播放指令 → 声音停留在旧台。
                window.RadioPlayer.play(BR.currentExoPlayerUrl);
                // 推送播放列表给原生（是否真正下发由 pushPlaylistToNative 内部开关决定）
                if (typeof pushPlaylistToNative === 'function') pushPlaylistToNative();
                // 传递电台图标（安卓 base64 通道 / iOS nowPlayingBridge 同源，见 window._pushStationIcon）
                window._pushStationIcon(station);
                startListenSession(station);  // 新收听会话
                trackPlay(station);  // 行为埋点 P0：ExoPlayer 开始播放新台
                // 启动 ICY+EPG 轮询
                if (typeof window.NowPlaying !== 'undefined' && window.NowPlaying.start) {
                    var _streamUrl = resolveStreamUrl(station) || '';
                    var _uuid = station.station_uuid || station.stationuuid || station.id || '';
                    window.NowPlaying.start(_streamUrl, station.name, _uuid, station);
                }
                // 不立即设置播放视觉效果——等待 ExoPlayer 真正开始播放后再更新
                // 防止电台链接无法播放时仍错误显示太阳旋转+滚动字幕
                // 每次播放都会重建 ExoPlayer 原生处理器（默认 AGC 开），按当前设置应用音量稳定状态（关掉则禁用 AGC）
                if (typeof window.applyVolumeStabilization === 'function') window.applyVolumeStabilization();
                // 使用服务器测量的响度预置增益：有 gain_db 走固定增益，否则用 loudness_db 降级
                if (station.gain_db != null && typeof window.setFixedGain === 'function') {
                    window.setFixedGain(station.gain_db);
                } else if (station.loudness_db != null && typeof window.initializeWithPresetGain === 'function') {
                    window.initializeWithPresetGain(Math.pow(10, station.loudness_db / 20));
                }
            } catch (e) {
                console.error('❌ ExoPlayer.play() 调用失败:', e);
                window.markStationInvalidIcon(index);
            }

            // 延迟确认：等 ExoPlayer 开始播放后更新 UI
            window._startExoPlaybackCheck(station, index);
            return;
        }
        
        BR.isUsingExoPlayer = false;
        const actualUrl = audioUrl.startsWith('exoplayer://') ? audioUrl.replace('exoplayer://', '') : audioUrl;
        // 开始新电台 Web 播放：重置上一台的出口容灾状态（防出口切换串扰）
        if (window.__brResetFailover) window.__brResetFailover();
        window.initAudioContext();
        
        // HLS (.m3u8) 流：委托给 station-hls.js 处理
        const hlsResult = await window.initHlsPlayback(audio, actualUrl, station, index);
        if (hlsResult === 'aborted') {
            return;
        } else if (hlsResult !== 'hls') {
            audio.src = actualUrl;
            audio.load();
        }

        // 【修复 6.14.18】同 ExoPlayer 路径：切台前预写本台图标归属（无原生桥的端自动跳过）
        // 收敛（用户拍板）：只读页面台标 <img> src，去掉候选链等其它来源
        try {
            var _preIcon2 = (window._pageIconUrlFor ? window._pageIconUrlFor(station) : '');
            if (window.RadioPlayer && window.RadioPlayer.setStationIcon) {
                window.RadioPlayer.setStationIcon(_preIcon2);
            }
        } catch (e) { /* ignore */ }
        audio.play().then(() => {
            // window.currentStationIndex 已在前面同步设置
            startListenSession(station);  // 新收听会话
            // 【1599】先把迷你条绑到新台，再推通知栏图标：
            // pushStationIconToNative 优先读「页面上已渲染的台标」，迷你条没换台时
            // 会误判成「找不到图」→ 退回 8s×N 的联网候选链（通知栏图标滞后/卡住）。
            if (typeof window.showSppMini === 'function') {
                try { window.showSppMini(station); } catch (e) { /* ignore */ }
            }
            // 通知栏/锁屏封面：与安卓共用同一套 canvas dataURL 通道
            // （iOS 无 RadioPlayer，走 nowPlayingBridge 交给原生解码）
            window._pushStationIcon(station);
            trackPlay(station);  // 行为埋点 P0：audio 开始播放新台
            window.startMarquee(station.name);
            // 启动 ICY+EPG 轮询
            if (typeof window.NowPlaying !== 'undefined' && window.NowPlaying.start) {
                var _streamUrl = resolveStreamUrl(station) || '';
                var _uuid = station.station_uuid || station.stationuuid || station.id || '';
                window.NowPlaying.start(_streamUrl, station.name, _uuid, station);
            }
            // 立即显示规则推断标签作为副标题（EPG 轮询还会覆盖）
            var initialTag = (typeof window.getContentTag === 'function') ? window.getContentTag(station) : '';
            var sub = document.getElementById('sppMiniSub');
            if (sub && initialTag) sub.textContent = initialTag;
            if (typeof window._syncMiniSubState === 'function') window._syncMiniSubState();

            const playIcon = document.getElementById('playIcon');
            playIcon.classList.remove('paused');
            playIcon.classList.add('playing');
            window.updatePlayerFavoriteBtn();
            window.markStationConnected(station);
            if (typeof window.showSppMini === 'function') window.showSppMini(station);
            window.updateStationHighlight();
            window.startVisualization();
            // 每次播放按当前设置应用音量稳定状态（关掉则禁用 AGC）
            if (typeof window.applyVolumeStabilization === 'function') window.applyVolumeStabilization();
            // 使用服务器测量的响度预置增益：有 gain_db 走固定增益，否则用 loudness_db 降级
            if (station.gain_db != null && typeof window.setFixedGain === 'function') {
                window.setFixedGain(station.gain_db);
            } else if (station.loudness_db != null && typeof window.initializeWithPresetGain === 'function') {
                window.initializeWithPresetGain(Math.pow(10, station.loudness_db / 20));
            }
        }).catch(err => {
            console.error('播放失败:', err, '| url:', (actualUrl || '').substring(0, 120));

            // NotSupportedError + 当前走代理 → 降级直连重试一次
            if (err.name === 'NotSupportedError' && actualUrl && actualUrl.includes('dev.breezeradio.com.cn/proxy')) {
                try {
                    const encoded = actualUrl.split('url=')[1] || '';
                    const directUrl = decodeURIComponent(encoded);
                    if (directUrl && directUrl.startsWith('https://')) {
                        console.warn('[降级] 代理播放失败，尝试直连:', directUrl.substring(0, 80));
                        if (/\.m3u8(\?|$)/i.test(directUrl)) {
                            // HLS 不走代理，直连用 HLS.js
                            const hls = new Hls();
                            hls.loadSource(directUrl);
                            hls.attachMedia(audio);
                            audio._hls = hls;
                            audio.play().then(() => {
                                window.markStationConnected(station);
                                window.updateStationHighlight();
                                window.startVisualization();
                            }).catch(e2 => {
                                console.error('[降级] HLS 直连也失败:', e2);
                                window.currentStationIndex = -1;
                                window.updateStationHighlight();
                                window.markStationInvalidIcon(index);
                            });
                            return;
                        }
                        audio.src = directUrl;
                        audio.load();
                        audio.play().then(() => {
                            window.markStationConnected(station);
                            window.updateStationHighlight();
                            window.startVisualization();
                        }).catch(e2 => {
                            console.error('[降级] 直连也失败:', e2);
                            window.currentStationIndex = -1;
                            window.updateStationHighlight();
                            window.markStationInvalidIcon(index);
                        });
                        return;
                    }
                } catch (eDecode) {
                    console.error('[降级] 解析直连 URL 失败:', eDecode);
                }
            }

            // 自动播放被浏览器策略拦截（用户手势窗口过期 / Mixed Content）：
            // 这不是电台故障，明确提示用户再点一次，且不标记电台无效
            if (err.name === 'NotAllowedError') {
                console.warn('[播放] autoplay 被浏览器策略拒绝，等待用户手势后重试');
                const _pi = document.getElementById('playIcon');
                if (_pi) {
                    _pi.classList.remove('playing', 'pulse-simulated');
                    _pi.classList.add('paused');
                }
                if (typeof window.stopVisualization === 'function') window.stopVisualization();
                window.showStatusMsg(window.t('tapToPlay'), 5000);
                return;
            }

            // 【2026-11-05 P0-2】非代理直连地址「即时失败」：典型场景是 generic http 流
            // http→https 升级后源站并无 TLS（443 拒连 / 证书不符）→ 浏览器立即拒绝 play()，
            // 此时元素已 paused，6s 启动看门狗（依赖非 paused + readyState<2）接不住，
            // 电台会被误判「不可播放」。降级：记该 host 直连失败（下次 getAudioUrl 命中
            // 学习表直达主代理），重解析结果确为代理地址才延后重入 playStation 自动重播
            // （复用完整播放链路含成功副作用）；代理再失败时「URL 已是代理」条件不再成立，
            // 落入下方常规提示，不会成环。
            if ((err.name === 'NotSupportedError' || err.name === 'AbortError') &&
                !BR.isUsingExoPlayer && !audio._hls &&
                actualUrl && actualUrl.indexOf('/proxy/audio?url=') < 0 &&
                window.currentStationIndex === index &&
                typeof window.getAudioUrl === 'function') {
                try {
                    var _fbHost = '';
                    try { _fbHost = new URL(actualUrl, location.href).hostname.toLowerCase(); } catch (eHost) {}
                    if (_fbHost && typeof window.brMarkDirectFailed === 'function') {
                        window.brMarkDirectFailed(_fbHost);
                    }
                    var _fbUrl = window.getAudioUrl(station);
                    if (_fbUrl && _fbUrl !== actualUrl && _fbUrl.indexOf('/proxy/audio?url=') >= 0) {
                        console.warn('[playStation] https 升级直连即时失败，自动降级主代理重播:', _fbUrl.substring(0, 100));
                        // 抑制响应式重连（_reconnectStream）与本回退的竞态：两者同时换 src 会
                        // 互相打断对方的 play()（AbortError），最终留下 paused 残局
                        audio._brFallbackReentry = Date.now();
                        // 图标归位为 paused：此刻确无声音在播；重入 playStation 走「同台恢复」
                        // 分支（该分支用 getAudioUrl 重解析 → 命中失败表直达主代理）
                        try {
                            var _fbIcon = document.getElementById('playIcon');
                            if (_fbIcon) { _fbIcon.classList.remove('playing', 'pulse-simulated'); _fbIcon.classList.add('paused'); }
                        } catch (eIc) {}
                        setTimeout(function() {
                            // 延后执行以规避 playStation 的 finally 释放锁前的并发拦截
                            if (window.currentStationIndex === index) window.playStation(index);
                        }, 80);
                        return;
                    }
                } catch (eFb) { /* 落入下方常规失败处理 */ }
            }

            // 换台（next/prev）撞到死站：自动跳过到下一/上一台，保持 playbackState='playing'
            // 让 iOS 锁屏控件持续可派发 prev/next，避免“卡住换台”；带深度上限防全列表死站时死循环。
            if (opts && opts.skipDir && ((opts.skipDepth | 0) < _maxSkipDepth())) {
                BR._skipKeepPlaying = true;
                BR._skipInProgress = true;
                BR._skipInProgressAt = Date.now();
                setTimeout(function() {
                    // 延后执行以规避 playStation 的 finally 释放锁前的并发拦截
                    _advanceFrom(index, opts.skipDir, (opts.skipDepth | 0) + 1);
                }, 220);
                return;
            }

            // 非换台场景，或候选已全部尝试仍不可播放：给友好提示并停止
            window.showStatusMsg(window.t('stationNotPlayable'));
            BR._skipKeepPlaying = false;
            BR._skipInProgress = false;
            try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'; } catch (e) {}
            window.currentStationIndex = -1;
            window.updateStationHighlight();
            window.markStationInvalidIcon(index);
        });

        // (displayFavoritesList 已在 audio.play().then() 中处理，无需额外 setTimeout)
        // ----- 流看门狗：启动等待 / 卡顿 → 自动切换容灾出口（实现见 _armStreamWatchdog）-----
        _armStreamWatchdog(audio);
        } finally {
            BR._playStationLock = false;
        }
    }

    // 播放列表中某下标对应的电台若不在 window.stations（推荐栏目的外语台常如此），
    // 直接按电台对象播，避免 _findInStationsByDisplayIdx 返回 -1 导致换台/耳机换台跳过该台。
    function _playDisplayEntryByUrl(displayIdx) {
        try {
            var dl = window._currentDisplayList;
            if (!dl || displayIdx < 0 || displayIdx >= dl.length) return false;
            var st = dl[displayIdx];
            if (!st) return false;
            var u = (typeof window.getAudioUrl === 'function') ? window.getAudioUrl(st) : '';
            if (!u) u = resolveStreamUrl(st) || '';
            // 【必须剥净全部路由前缀】getAudioUrl() 产出的是 exoplayer://[direct://|tencent://]<真实URL>，
            // 若只剥 exoplayer://，剩下的 tencent://https://... 会因匹配不上 stations 而落到
            // playDirectUrl 被原样存成 station.url；下次 getAudioUrl 再拼一层前缀 →
            // exoplayer://tencent://tencent://https://... → AudioInterface.buildUrl 的 tencent://
            // 分支会把 "tencent://https://..." 当成真实地址拼进代理 → 请求必然失败 → 静默无声。
            // 这正是「推荐栏目里先前没点播过的电台，耳机/蓝牙换台切过去没声音」的根因
            // （本地热播的台都在 window.stations 里，走的是 playStation(idx) 干净路径，故正常）。
            u = u ? u.replace(/^exoplayer:\/\/(?:direct:\/\/|tencent:\/\/)?/, '') : '';
            if (u) {
                if (typeof window.playStationByUrl === 'function') {
                    var _sid = st.station_uuid || st.stationuuid || st.id || '';
                    window.playStationByUrl(u, st.name || '', st.favicon || '', _sid, st);
                    return true;
                }
                return false;
            }
            // 无 url：云收藏可能只带 station_uuid，按 radio-browser UUID 解析播放地址后再播，
            // 避免队列里这些台无法切到（表现为“收藏没全部进入播放列表 / 只有部分台能换”）。
            var _uuid = st.station_uuid || st.stationuuid || st.id || '';
            if (_uuid && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-/.test(String(_uuid)) && typeof window.playStationByUrl === 'function') {
                _resolveStationUrlById(_uuid).then(function(resolved) {
                    if (resolved) window.playStationByUrl(resolved, st.name || '', st.favicon || '', _uuid, st);
                });
                return true; // 已发起异步解析并尝试播放
            }
        } catch (e) {}
        return false;
    }

    // 按 station_uuid 解析播放地址（走服务器数据库，不连 radio-browser），失败返回 null（8s 超时）
    function _resolveStationUrlById(uuid) {
        return _resolveStationFromServer(uuid).then(function(data) {
            if (data) {
                var u = resolveStreamUrl(data);
                return u ? String(u).replace(/^exoplayer:\/\/(?:direct:\/\/|tencent:\/\/)?/, '') : null;
            }
            return null;
        });
    }

    // 跳过深度上限：至少覆盖整张显示列表 + 余量，避免全列表死站时无限循环
    function _maxSkipDepth() {
        var len = window._currentDisplayList ? window._currentDisplayList.length : 0;
        return Math.max(40, len + 1);
    }

    // 从“刚失败的死站”继续向前/向后找下一台尝试播放（自动跳过死站）
    function _advanceFrom(failedIndex, dir, depth) {
        if (depth >= _maxSkipDepth()) {
            BR._skipKeepPlaying = false;
            BR._skipInProgress = false;
            try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused'; } catch (e) {}
            window.showStatusMsg(window.t('stationNotPlayable'));
            return;
        }
        var len = window._currentDisplayList ? window._currentDisplayList.length : 0;
        var dIdx = -1;
        var cur = (failedIndex >= 0 && failedIndex < window.stations.length) ? window.stations[failedIndex] : null;
        if (cur && len > 0) {
            dIdx = window._currentDisplayList.findIndex(function(s) {
                return s && cur && (
                    (s.url && cur.url && s.url === cur.url) ||
                    (s.url_resolved && cur.url_resolved && s.url_resolved === cur.url_resolved));
            });
        }
        if (dIdx < 0) {
            // 死站不在显示列表（或没有列表）→ 直接按 stations 数组环绕
            if (window.stations.length > 0) {
                var ni = dir === 'next'
                    ? (failedIndex + 1) % window.stations.length
                    : (failedIndex - 1 + window.stations.length) % window.stations.length;
                playStation(ni, false, { skipDir: dir, skipDepth: depth });
            } else {
                BR._skipKeepPlaying = false; BR._skipInProgress = false;
            }
            return;
        }
        var nextD = dir === 'next' ? (dIdx + 1) % len : (dIdx - 1 + len) % len;
        var si = _findInStationsByDisplayIdx(nextD);
        if (si >= 0) {
            playStation(si, false, { skipDir: dir, skipDepth: depth });
        } else {
            // 显示列表里的外语台（不在 stations 中）：尝试直接按对象播放，失败不再续跳
            BR._skipKeepPlaying = false; BR._skipInProgress = false;
            _playDisplayEntryByUrl(nextD);
        }
    }

    /**
     * 同方向换台命令去重（iOS 双通道兜底）：200ms 内同方向的第二次调用视为同一物理按键
     * 被「原生远程命令 + WebKit mediaSession」重复派发，直接忽略。正常手速连按换台的间隔
     * 通常 > 200ms 不受影响；换方向（next 与 prev 交错）从不去重。
     */
    function _isDuplicateSkipCmd(dir) {
        var now = Date.now();
        if (dir === BR._lastSkipCmdDir && now - BR._lastSkipCmdAt < 200) return true;
        BR._lastSkipCmdAt = now;
        BR._lastSkipCmdDir = dir;
        return false;
    }

    /**
     * 换台并发锁读取（带自愈）。_skipInProgress 只在「换台撞死站自动跳过」时置位，
     * 原本只靠 <audio> 的 play/playing 事件清除；安卓原生 ExoPlayer 起播不触发 <audio> 事件，
     * 于是一旦某次换台撞上死站后由原生接走播放，标志位就再没人清除 —— 之后每一次
     * 通知栏/耳机「上一台/下一台」都在入口静默 return（按了完全没反应、标题也不变），
     * 只能重启 App 恢复。这里加 8s 超时自愈，并配合原生播放/原生换台回调显式清除。
     */
    function _skipBlocked() {
        if (!BR._skipInProgress) return false;
        if (!BR._skipInProgressAt || Date.now() - BR._skipInProgressAt > 8000) {
            BR._skipInProgress = false;
            BR._skipKeepPlaying = false;
            BR._skipInProgressAt = 0;
            try { console.warn('[skip] 并发锁残留已自愈（>8s）'); } catch (e) {}
            return false;
        }
        return true;
    }

    function playNextStation() {
        // 自动跳过进行中：忽略锁屏/耳机/迷你条的并发换台，避免叠加多条跳过序列
        if (_skipBlocked()) return;
        if (_isDuplicateSkipCmd('next')) return;
        const dl = window._currentDisplayList;
        let displayIdx = _findCurrentInDisplayList();
        if (displayIdx < 0 && dl && dl.length
            && BR._skipLastRef === dl && BR._skipLastDisplayIdx >= 0 && BR._skipLastDisplayIdx < dl.length) {
            // 当前台定位失败（多半已被失败回滚置 -1）→ 从上次尝试的位置继续环绕
            displayIdx = BR._skipLastDisplayIdx;
        }
        if (displayIdx < 0) {
            // 当前电台不在显示列表 → 从头播放
            if (dl && dl.length > 0) {
                const si = _findInStationsByDisplayIdx(0);
                if (si >= 0) playStation(si, false, { skipDir: 'next', skipDepth: 0 });
                else _playDisplayEntryByUrl(0);
            } else if (window.stations.length > 0) {
                playStation(0, false, { skipDir: 'next', skipDepth: 0 });
            }
            return;
        }
        const nextDisplayIdx = (displayIdx + 1) % dl.length;
        BR._skipLastRef = dl;
        BR._skipLastDisplayIdx = nextDisplayIdx;
        const si = _findInStationsByDisplayIdx(nextDisplayIdx);
        if (si >= 0) playStation(si, false, { skipDir: 'next', skipDepth: 0 });
        else _playDisplayEntryByUrl(nextDisplayIdx);
    }

    function playPreviousStation() {
        if (_skipBlocked()) return;
        if (_isDuplicateSkipCmd('prev')) return;
        const dl = window._currentDisplayList;
        let displayIdx = _findCurrentInDisplayList();
        if (displayIdx < 0 && dl && dl.length
            && BR._skipLastRef === dl && BR._skipLastDisplayIdx >= 0 && BR._skipLastDisplayIdx < dl.length) {
            // 与 playNextStation 对称：失败回滚后从上次尝试位置继续向回环绕
            displayIdx = BR._skipLastDisplayIdx;
        }
        if (displayIdx < 0) {
            // 当前电台不在显示列表 → 从末尾播放
            if (dl && dl.length > 0) {
                const last = dl.length - 1;
                const si = _findInStationsByDisplayIdx(last);
                if (si >= 0) playStation(si, false, { skipDir: 'prev', skipDepth: 0 });
                else _playDisplayEntryByUrl(last);
            } else if (window.stations.length > 0) {
                playStation(window.stations.length - 1, false, { skipDir: 'prev', skipDepth: 0 });
            }
            return;
        }
        const prevDisplayIdx = (displayIdx - 1 + dl.length) % dl.length;
        BR._skipLastRef = dl;
        BR._skipLastDisplayIdx = prevDisplayIdx;
        const si = _findInStationsByDisplayIdx(prevDisplayIdx);
        if (si >= 0) playStation(si, false, { skipDir: 'prev', skipDepth: 0 });
        else _playDisplayEntryByUrl(prevDisplayIdx);
    }

    // url → stations 真实索引 的 Map，把逐位 O(n²) 查表降到 O(1)；
    // 仅在 window.stations 引用变化时重建，避免每次推送都遍历全量电台。
    var _stationIndexByUrl = null;
    var _stationIndexByUrlSrc = null;
    function _buildStationIndexMap() {
        if (_stationIndexByUrlSrc === window.stations && _stationIndexByUrl) return _stationIndexByUrl;
        var m = new Map();
        var arr = window.stations || [];
        for (var i = 0; i < arr.length; i++) {
            var s = arr[i];
            if (!s) continue;
            if (s.url) m.set('u:' + s.url, i);
            if (s.url_resolved) m.set('u:' + s.url_resolved, i);
        }
        _stationIndexByUrl = m;
        _stationIndexByUrlSrc = window.stations;
        return m;
    }
    function _realIndexOfStation(st) {
        if (!st) return -1;
        var m = _buildStationIndexMap();
        if (st.url && m.has('u:' + st.url)) return m.get('u:' + st.url);
        if (st.url_resolved && m.has('u:' + st.url_resolved)) return m.get('u:' + st.url_resolved);
        return -1;
    }

    // 显示列表变化时（翻页/筛选/搜索/切栏目/进收藏）把“当前界面列表”重推给原生，
    // 让通知栏/蓝牙 next/prev 始终在“正在看的列表”里环绕，而不是停留在上次播放时的旧列表
    // （否则会播出当前列表里没有的电台——这正是此前播放列表混乱的根因）。
    var _syncPlaylistTimer = null;
    function syncPlaylistToNative() {
        if (_syncPlaylistTimer) { clearTimeout(_syncPlaylistTimer); _syncPlaylistTimer = null; }
        _syncPlaylistTimer = setTimeout(function() {
            _syncPlaylistTimer = null;
            // 注意：原生 attemptNativeSkip 本身不区分 ExoPlayer/WebView，只要 sPlaylist 非空就用原生换台，
            // 所以普通电台（isUsingExoPlayer=false，走 WebView <audio>）的换台也依赖这份 sPlaylist。
            // 因此这里不能仅在本机用 ExoPlayer 时才同步——否则普通电台的原生播放列表会停在播放时刻那份。
            if (window.currentStationIndex == null || window.currentStationIndex < 0) return;
            var dl = window._currentDisplayList;
            if (!dl || !dl.length) return;
            if (dl.length > 8000) return; // 超大列表（如“全部电台”）跳过实时同步，避免 Bridge 开销
            pushPlaylistToNative();
        }, 150);
    }

    // ====== 原生换台：推送当前视图有序列表给原生（黑屏蓝牙 next/prev 即时生效） ======
    // 与显示列表一一对齐：每一显示槽位都占一个元素（无台/无 URL 的槽位保留空壳），
    // 这样原生 sPlaylistIndex 直接等于显示索引，环绕换台不会因过滤掉站点而错位。
    // 原生换台：推送当前视图有序列表给原生（黑屏蓝牙 next/prev 即时生效）。
    // 与显示列表一一对齐：每一显示槽位都占一个元素（无台/无 URL 的槽位保留空壳），
    // 这样原生 sPlaylistIndex 直接等于显示索引，环绕换台不会因过滤掉站点而错位。
    // 已逐行核对 AudioInterface.setPlaylist：它仅写 sPlaylist/sPlaylistIndex 两个元数据
    // 字段，既不放歌也不触碰播放器，原生侧也只在 attemptNativeSkip 里读取它 —— 不可能
    // 打断播放。故重新启用原生换台，使熄屏蓝牙 next/prev 即时生效，且播放列表恒为当前
    // 栏目列表（window._currentDisplayList 已由卡片点击 / displayStations 写入当前栏目）。
    // 起播宽限期：自动播放启动后 2.5s 内禁止推送，避免任何原生交互与起播争夺时机；
    // 宽限期后 sPlaylist 才写入，之后按键即走原生。
    var NATIVE_PLAYLIST_ENABLED = true;
    var _playlistPushBlockedUntil = 0;
    function _blockPlaylistPush(ms) { _playlistPushBlockedUntil = Date.now() + (ms || 2500); }
    // 正在解析中的收藏 uuid（去重，避免重复发起 radio-browser 请求）
    var _resolvingFavUuids = {};
    var _backfillInFlight = false;

    // 归一化「下发给原生」的播放地址路由前缀：
    //   1) 去掉 exoplayer://（本层只做前缀归一，原生需要的路由前缀保留一层）；
    //   2) 把重复的 direct:// / tencent:// 合并成一层 —— 历史脏数据（曾被 playDirectUrl
    //      原样存成 tencent://https://...）会叠加成 tencent://tencent://https://...，
    //      AudioInterface.buildUrl 的 tencent:// 分支会把 "tencent://https://..." 当真实
    //      地址拼进代理 → 请求失败 → 原生换台切过去静默无声。
    function _normalizeRoutePrefix(u) {
        if (!u) return '';
        var s = String(u);
        if (s.indexOf('exoplayer://') === 0) s = s.substring('exoplayer://'.length);
        var m = s.match(/^(?:(?:direct|tencent):\/\/)+/);
        if (m) {
            var first = m[0].match(/(?:direct|tencent):\/\//)[0];
            s = first + s.substring(m[0].length);
        }
        return s;
    }

    // 判断显示列表里的条目是否就是 favorites[] 中的真实收藏（避免误解析非收藏条目）。
    // 优先按引用比对（同一批对象，最快）；引用失配时退化为按 url / station_uuid / name 语义比对。
    // 为什么必须退化：云同步 mergeFavoritesFromCloud 是 favorites.length=0 + push(localFavs)，
    // localFavs 来自 JSON.parse，是全新对象 —— 于是 _currentDisplayList 早先持有的那批对象
    // 变成「孤儿」，引用比对恒为 false，pushPlaylistToNative 里的补解析整段被静默跳过
    // （pending count=0，无任何报错），表现为「未播放过的收藏耳机/蓝牙一直切不到」。
    function _isActualFavorite(obj) {
        // 委托给统一实现 station-util.js 的 window.isFavorite（含引用/url/uuid/name 兜底）
        return window.isFavorite ? window.isFavorite(obj) : false;
    }

    // 按 station_uuid 解析播放地址，支持「家服关机也能播云收藏」：
    // 优先走 CF 边缘 KV（/resolve/{uuid}，家服宕机仍可用）；命中即返回；
    // 未命中/失败回退家服 API（现状逻辑）。两路都失败返回 null。不依赖 radio-browser。
    function _resolveStationFromServer(uuid) {
        return new Promise(function(resolve) {
            var done = function(v) { try { clearTimeout(timer); } catch (e) {} resolve(v); };
            var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            var timer = setTimeout(function() { if (controller) try { controller.abort(); } catch (e) {} done(null); }, 8000);
            var edgeBase = (window.RadioConfig && window.RadioConfig.cfResolveBase)
                || 'https://globalbreezeradio.com/resolve/';
            var edgeUrl = edgeBase + encodeURIComponent(uuid);
            if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve(edge) GET ' + edgeUrl);
            fetch(edgeUrl, controller ? { signal: controller.signal } : {})
                .then(function(r) {
                    if (!r || !r.ok) { _resolveFromHomeServer(uuid, controller, done); return; }
                    r.json().then(function(data) {
                        if (data && (resolveStreamUrl(data))) {
                            if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve ' + uuid + ' => EDGE OK');
                            done(data);
                        } else {
                            _resolveFromHomeServer(uuid, controller, done);
                        }
                    }).catch(function() { _resolveFromHomeServer(uuid, controller, done); });
                })
                .catch(function() { _resolveFromHomeServer(uuid, controller, done); });
        });
    }

    // 家服 API 解析（现状逻辑，作为边缘 KV 的回退）
    function _resolveFromHomeServer(uuid, controller, done) {
        try {
            var base = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
            var url = base + '/stations/' + encodeURIComponent(uuid);
            if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve(home) GET ' + url);
            fetch(url, controller ? { signal: controller.signal } : {})
                .then(function(resp) {
                    if (!resp || !resp.ok) return null;
                    return resp.json();
                })
                .then(function(data) {
                    var has = !!(data && (resolveStreamUrl(data)));
                    if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve ' + uuid + ' => ' + (has ? 'OK url=' + (resolveStreamUrl(data)) : 'NULL/NO-URL'));
                    done(has ? data : null);
                })
                .catch(function(err) { if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve(home) FETCH-ERR uuid=' + uuid + ' msg=' + (err && err.message)); done(null); });
        } catch (e) { if (window.__BR_DEBUG_PLAYLIST !== false) console.log('[pl-debug] resolve(home) TRY-ERR uuid=' + uuid + ' ' + e); done(null); }
    }
    window._resolveStationFromServer = _resolveStationFromServer;

    // 为单条 url-less 收藏补解析播放地址（走服务器数据库，不连 radio-browser），成功补全返回 true
    function _resolvePlaylistEntry(st) {
        if (!st) return Promise.resolve(false);
        var uuid = st.station_uuid || st.stationuuid || st.id || '';
        if (!uuid) return Promise.resolve(false);
        var key = 'fav:' + uuid;
        if (_resolvingFavUuids[key]) return Promise.resolve(false); // 已在进行
        _resolvingFavUuids[key] = true;
        var fin = function(v) { try { delete _resolvingFavUuids[key]; } catch (e) {} return v; };
        return _resolveStationFromServer(uuid).then(function(data) {
            if (data) {
                if (!st.url_resolved && !st.url) {
                    st.url = data.url || data.url_resolved;
                    st.url_resolved = data.url_resolved || data.url;
                    if (!st.name && data.name) st.name = data.name;
                    if (!st.favicon && data.favicon) st.favicon = data.favicon;
                    if (!st.station_uuid && data.station_uuid) st.station_uuid = data.station_uuid;
                }
                return fin(true);
            }
            return fin(false);
        }).catch(function() { return fin(false); });
    }

    // 由显示列表构建推送给原生的数组（每个槽位一一对应，url 为空即空壳）
    function _buildPlaylistArr(dl) {
        var arr = [];
        for (var i = 0; i < dl.length; i++) {
            var _si = _realIndexOfStation(dl[i]);
            var st = (_si >= 0) ? window.stations[_si] : dl[i];
            var raw = (st && typeof window.getAudioUrl === 'function') ? window.getAudioUrl(st) : '';
            if (!raw) raw = (st && (resolveStreamUrl(st))) || '';
            raw = _normalizeRoutePrefix(raw);
            var _sid = st ? (st.station_uuid || st.stationuuid || st.id || '') : '';
            var _isHls = /\.m3u8(\?|$)/i.test(raw) || (st && String(st.stream_type || '').toLowerCase() === 'hls');
            var _icon = st ? ((window.faviconLocalUrl ? window.faviconLocalUrl(st.favicon) : '') || st.favicon || st.icon || '') : '';
            arr.push({
                id: _sid,
                name: st ? (st.name || '') : '',
                icon: _icon,
                url: raw,
                delay: st ? (st.delay_ms || -1) : -1,
                codec: _isHls ? 'HLS' : (st ? (st.codec || st.stream_type || '') : ''),
                auth: (window.getAuthToken ? window.getAuthToken() : ''),
                displayIndex: i
            });
        }
        return arr;
    }

    // 真正把列表 setPlaylist 给原生（含调试日志）
    function _emitPlaylist(dl) {
        try {
            // 若显示列表已变化（用户已切走栏目），以当前列表为准，避免推送过期列表
            if (window._currentDisplayList && window._currentDisplayList !== dl) {
                dl = window._currentDisplayList;
            }
            if (!window.RadioPlayer || !window.RadioPlayer.setPlaylist) return;
            var arr = _buildPlaylistArr(dl);
            var cur = (window.PlayerCore && window.PlayerCore._findCurrentInDisplayList)
                ? window.PlayerCore._findCurrentInDisplayList() : -1;
            if (cur < 0) cur = 0;
            if (window.__BR_DEBUG_PLAYLIST !== false) {
                var _empty = 0;
                for (var _a = 0; _a < arr.length; _a++) { if (!arr[_a].url) _empty++; }
                console.log('[pl-debug] setPlaylist entries=' + arr.length + ' emptyUrl=' + _empty
                    + ' curIdx=' + cur);
                for (var _b = 0; _b < arr.length; _b++) {
                    console.log('[pl-debug]   #' + _b + ' name=' + (arr[_b].name || '')
                        + ' url=' + (arr[_b].url || '(EMPTY)') + ' id=' + (arr[_b].id || ''));
                }
            }
            window.RadioPlayer.setPlaylist(JSON.stringify(arr), cur);
            // 桌面小部件：同一份列表同步持久化（前后台切换在 App 未打开时仍可用）。
            // 用去掉 displayIndex 的精简数组，减小 SharedPreferences 体积。
            if (window.RadioPlayer.saveWidgetPlaylist) {
                var wArr = [];
                for (var _w = 0; _w < arr.length; _w++) {
                    var _e = arr[_w];
                    wArr.push({ uuid: _e.id, name: _e.name, url: _e.url, icon: _e.icon,
                                id: _e.id, delay: _e.delay, codec: _e.codec, auth: _e.auth });
                }
                window.RadioPlayer.saveWidgetPlaylist(JSON.stringify(wArr), cur);
            }
        } catch (e) {
            console.error('[pushPlaylistToNative] emit error:', e);
        }
    }

    // ====== 原生换台：推送当前视图有序列表给原生（黑屏蓝牙 next/prev 即时生效） ======
    // 与显示列表一一对齐：每一显示槽位都占一个元素（无台/无 URL 的槽位保留空壳），
    // 这样原生 sPlaylistIndex 直接等于显示索引，环绕换台不会因过滤掉站点而错位。
    // 方向 B：若列表中存在 url 为空的真实收藏，推送给原生前先异步补解析，
    // 补完（或 4s 超时兜底）再 setPlaylist，使未播放过的收藏也能进耳机/蓝牙换台列表。
    function pushPlaylistToNative() {
        if (!NATIVE_PLAYLIST_ENABLED) return;
        if (Date.now() < _playlistPushBlockedUntil) return; // 起播宽限期内不推送
        try {
            if (!window.RadioPlayer || !window.RadioPlayer.setPlaylist) return;
            var dl = window._currentDisplayList;
            if (!dl || !dl.length) return;
            // 找出 url 为空的真实收藏条目，准备异步补解析
            var pending = [];
            for (var i = 0; i < dl.length; i++) {
                var _si = _realIndexOfStation(dl[i]);
                var st = (_si >= 0) ? window.stations[_si] : dl[i];
                var raw = (st && typeof window.getAudioUrl === 'function') ? window.getAudioUrl(st) : '';
                if (!raw) raw = (st && (resolveStreamUrl(st))) || '';
                raw = _normalizeRoutePrefix(raw);
                // 只要有可用的解析键（uuid / 整数 id）就纳入补解析，不再强制「必须是收藏」：
                // 收藏页条目可能因云同步替换对象而与 favorites[] 引用失配（见 _isActualFavorite 注释），
                // 放宽后即使判定失败也照救，避免整段补解析静默跳过导致原生跳过该台。
                if (!raw && st && (_isActualFavorite(st) || !!(st.station_uuid || st.stationuuid || st.id))) pending.push(st);
            }
            if (window.__BR_DEBUG_PLAYLIST !== false) {
                var _pu = [];
                for (var _pi = 0; _pi < pending.length; _pi++) _pu.push(pending[_pi].station_uuid || pending[_pi].stationuuid || pending[_pi].id || '(no-uuid)');
                console.log('[pl-debug] pending count=' + pending.length + ' uuids=' + JSON.stringify(_pu));
            }
            if (pending.length) {
                // 登录态额外走云端回填（大陆可达）与 radio-browser 解析互补
                if (window.isLoggedIn && window.isLoggedIn()
                    && typeof window.backfillFavUrlsFromCloud === 'function' && !_backfillInFlight) {
                    _backfillInFlight = true;
                    window.backfillFavUrlsFromCloud()
                        .then(function() { _backfillInFlight = false; })
                        .catch(function() { _backfillInFlight = false; });
                }
                var settled = 0;
                var total = pending.length;
                var _after = function() {
                    settled++;
                    if (settled >= total) _emitPlaylist(dl);
                };
                for (var r = 0; r < pending.length; r++) {
                    _resolvePlaylistEntry(pending[r]).then(_after).catch(_after);
                }
                // 超时兜底：解析迟迟不回也先推一次（含当时已补全的 url），避免播放列表缺条目
                setTimeout(function() { if (settled < total) _emitPlaylist(dl); }, 4000);
                return; // 等补解析完成再 setPlaylist
            }
            _emitPlaylist(dl);
        } catch (e) {
            console.error('[pushPlaylistToNative] error:', e);
        }
    }

    // 原生换台回调：走完整播放流程（与点击电台完全一致），避免中间插入导致 UI 断链。
    // 原生已先切音频（黑屏即时生效），这里从 playStation 开头补齐：
    // 播放栏跑马灯 / 浮动播放页 / 迷你条 / 高亮 / 收听会话 / ICY-EPG 等全部走同一路径。
    function onNativeSkip(displayIndex) {
        try {
            // 原生已切台 = 用户换台意图已成立，立刻解除并发锁，
            // 否则撞死站残留的 _skipInProgress 会让后续每一次换台在入口静默失效
            BR._skipInProgress = false;
            BR._skipKeepPlaying = false;
            BR._skipInProgressAt = 0;
            if (typeof displayIndex !== 'number' || displayIndex < 0) return;
            var si = (window.PlayerCore && window.PlayerCore._findInStationsByDisplayIdx)
                ? window.PlayerCore._findInStationsByDisplayIdx(displayIndex) : -1;
            if (si >= 0 && si < window.stations.length) {
                playStation(si);
                return;
            }
            // 回退：播放列表里的外语台可能不在 window.stations，直接按对象播，避免原生换台跳过
            _playDisplayEntryByUrl(displayIndex);
        } catch (e) {
            console.error('[onNativeSkip] error:', e);
        }
    }

    function togglePlay() {
        const audio = document.getElementById('audioPlayer');
        const playIcon = document.getElementById('playIcon');

        if (BR.isUsingExoPlayer) {
            if (playIcon.classList.contains('playing')) {
                // ExoPlayer 暂停 → 记录收听会话
                finalizeListenSession();
                playIcon.classList.remove('playing', 'pulse-simulated');
                playIcon.classList.add('paused');
                if (window.RadioPlayer) window.RadioPlayer.pause();
                window.stopVisualization();
                window.updateStationHighlight();
            } else {
                // ExoPlayer 恢复播放 → 启动新会话
                if (window.RadioPlayer && BR.currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(BR.currentExoPlayerUrl);
                    } catch (e) {
                        console.error('togglePlay ExoPlayer 恢复失败:', e);
                    }
                }
                if (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length) {
                    startListenSession(window.stations[window.currentStationIndex]);
                }
                // 不立即设置播放视觉效果——等待 ExoPlayer 真正开始播放后再更新
                if (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length) {
                    window._startExoPlaybackCheck(window.stations[window.currentStationIndex], window.currentStationIndex);
                }
            }
            return;
        }

        if (!audio.src || audio.src === location.href) {
            if (window.stations.length > 0) playStation(0);
            return;
        }

        window.initAudioContext();

        if (audio.paused) {
            audio.play().then(() => {
                // Web Audio 恢复播放 → 启动新会话
                if (window.currentStationIndex >= 0 && window.currentStationIndex < window.stations.length) {
                    startListenSession(window.stations[window.currentStationIndex]);
                }
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing');
                window.startVisualization();
                window.updateStationHighlight();
            });
        } else {
            // Web Audio 暂停 → 记录收听会话
            finalizeListenSession();
            audio.pause();
            playIcon.classList.remove('playing');
            playIcon.classList.add('paused');
            window.stopVisualization();
            window.updateStationHighlight();
        }
    }

    window.PlayerCore = {
        autoReportDuration: autoReportDuration,
        autoReportDelay: autoReportDelay,
        playStation: playStation,
        playNextStation: playNextStation,
        playPreviousStation: playPreviousStation,
        onNativeSkip: onNativeSkip,
        togglePlay: togglePlay,
        _findCurrentInDisplayList: _findCurrentInDisplayList,
        _findInStationsByDisplayIdx: _findInStationsByDisplayIdx,
        syncPlaylistToNative: syncPlaylistToNative,
        _blockPlaylistPush: _blockPlaylistPush,
        startAutoReport: startAutoReport,
        startAutoDelayCheck: startAutoDelayCheck,
        stopAutoDelayCheck: stopAutoDelayCheck,
        stopAutoReport: stopAutoReport,
        finalizeListenSession: finalizeListenSession,
        startListenSession: startListenSession,
        stopPlayback: stopPlayback,
        _tryAutoResume: _tryAutoResume,
        reportPlayback: reportPlayback
    };
})();
