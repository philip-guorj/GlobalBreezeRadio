/**
 * captions-core.js — 实时字幕（Live Captions）核心模块 v5.25
 *
 * 链路：AudioWorklet(48k→16k) → AudioWorkletNode.port → 主线程 → captions-worker.js(Whisper)
 * 平台：仅网页端/PWA 可用；安卓 App(Capacitor) 在「我的」页可见入口但提示"仅限网页端"。
 * UI：
 *   1)「我的」页 mineCaptionsInfo — 开关 + 状态 + 下载进度（renderMineCard）
 *   2) 浮动播放器 SPP #sppCaptions — 实时字幕条（运行期间显示）
 *   3) 全局下载进度药丸（模型下载中）
 * 自动流程：开启开关且模型未缓存 → 自动从服务器下载 whisper-tiny 量化模型（无手动下载按钮）；
 *           播放电台且已开启 → 自动 start；暂停/停止 → 自动 stop。
 *
 * 依赖：audioPlayer(#audioPlayer) 的 play/pause 事件；getAudioContext() 返回 {audioContext, compressor,...}。
 */
(function() {
    'use strict';

    var IS_NATIVE_APP = typeof window.RadioPlayer !== 'undefined';
    var AUDIO_EL_ID = 'audioPlayer';

    // 服务器资源（模型库文件位于 js/vendor_v2/：@xenova/transformers@2.17.2 ESM + 配套 ort-wasm，
    // 与模型 Xenova/whisper-tiny 量化权重均需在线）
    var REMOTE_HOST = 'https://breezeradio.com.cn/';
    // captions-worker.js 为 ESM module worker（内部 import 加载 transformers.min.js），
    // 必须用 {type:'module'} 创建；版本参数需与 worker 内 import 的 ?v= 同步递增
    var WORKER_SRC = 'captions-worker.js?v=8';
    var PROCESSOR_SRC = 'captions-processor.js';

    var STORAGE = { enabled: 'radioCaptionsEnabled', cached: 'radioCaptionsReady' };
    var MODEL_INIT_TIMEOUT = 600000; // 弱网大模型下载，进度事件会持续重置
    var IDB_NAME = 'radio-captions-v2';

    // ============ 能力探测 ============
    var _featureSupported = !IS_NATIVE_APP
        && (typeof window.AudioContext !== 'undefined' || typeof window.webkitAudioContext !== 'undefined')
        && typeof window.AudioWorkletNode !== 'undefined'
        && typeof window.Worker !== 'undefined';

    // ============ 状态 ============
    var _enabled = (function() {
        var v = localStorage.getItem(STORAGE.enabled);
        return v !== null ? v === 'true' : false;
    })();
    var _cached = localStorage.getItem(STORAGE.cached) === 'true';
    var _workerReady = false;
    var _active = false;
    var _downloading = false;
    var _downloadPromise = null;
    var _pending = {};            // _pending.resolve / _pending.reject（init 挂起）
    var _worker = null;
    var _audioNode = null;
    var _ctxKey = null;           // 已 addModule 的 AudioContext 引用
    var _moduleReady = false;
    var _stopRequested = false;
    var _lastCaption = '';
    var _lastFailAt = 0;
    var _initTimer = null;
    var _lastActivity = Date.now();

    // ============ 工具 ============
    function _t(key, fallback) {
        if (window.t && typeof window.t === 'function') {
            var v = window.t(key);
            if (v && v !== key) return v;
        }
        return fallback || key;
    }
    function _el(id) { return document.getElementById(id); }
    function _audio() { return _el(AUDIO_EL_ID); }
    function _isAudioPlaying() {
        var a = _audio();
        return !!(a && a.currentSrc && !a.paused && !a.ended && a.readyState >= 2);
    }
    function _currentStation() {
        var idx = parseInt(window.currentStationIndex, 10);
        var list = window.stations;
        return (list && !isNaN(idx) && idx >= 0 && idx < list.length) ? list[idx] : null;
    }

    // ============ Worker / 模型生命周期 ============
    function _resetWatchdog() {
        _lastActivity = Date.now();
        if (_initTimer) clearTimeout(_initTimer);
        _initTimer = setTimeout(function() {
            if (_workerReady || _pending.reject == null) return;
            if (Date.now() - _lastActivity < MODEL_INIT_TIMEOUT / 2) { _resetWatchdog(); return; }
            var r = _pending.reject;
            _pending.resolve = null; _pending.reject = null;
            r(new Error('模型初始化超时'));
        }, MODEL_INIT_TIMEOUT);
    }

    function _clearWatchdog() {
        if (_initTimer) { clearTimeout(_initTimer); _initTimer = null; }
    }

    function _createWorker() {
        if (_worker) return Promise.resolve(_worker);
        return new Promise(function(resolve, reject) {
            var w;
            try {
                // module worker：worker 内部以 import 加载 transformers ESM bundle
                w = new Worker(WORKER_SRC, { type: 'module' });
            } catch (e) {
                reject(e);
                return;
            }
            w.onmessage = _onWorkerMessage;
            w.onerror = function(e) {
                console.warn('[captions] worker 错误:', e && e.message);
                _worker = null;
                _workerReady = false;
                if (_pending.reject) {
                    var r = _pending.reject;
                    _pending.resolve = null; _pending.reject = null;
                    r(new Error(e && e.message ? e.message : 'worker 加载失败'));
                } else if (_downloading) {
                    // 非 init 挂起阶段的加载失败：复位下载态，避免 UI 卡死在「下载 0%」
                    _downloading = false;
                    if (_downloadPromise) _downloadPromise = null;
                }
                if (_active) { _active = false; _teardownAudioNode(); }
                _clearWatchdog();
                _updateAllUI();
            };
            _worker = w;
            resolve(w);
        });
    }

    function _initModel() {
        if (_workerReady) return Promise.resolve();
        if (_downloadPromise) return _downloadPromise;
        _downloading = true;
        _downloadPromise = _createWorker().then(function(w) {
            return new Promise(function(resolve, reject) {
                _pending.resolve = resolve;
                _pending.reject = reject;
                _resetWatchdog();
                w.postMessage({
                    type: 'init',
                    remoteHost: REMOTE_HOST,
                    cdnPrefix: REMOTE_HOST + 'js/vendor_v2/',
                });
            });
        }).then(function() {
            _downloading = false;
            _cached = true;
            try { localStorage.setItem(STORAGE.cached, 'true'); } catch (e) {}
            _updateAllUI();
        }).catch(function(err) {
            _downloading = false;
            _downloadPromise = null;
            _lastFailAt = Date.now();
            _updateAllUI();
            throw err;
        });
        return _downloadPromise;
    }

    function download() {
        if (IS_NATIVE_APP) return Promise.reject(new Error('仅网页端'));
        if (!_featureSupported) return Promise.reject(new Error('浏览器不支持'));
        return _initModel();
    }

    function _onWorkerMessage(e) {
        var msg = e.data;
        if (!msg || !msg.type) return;
        _lastActivity = Date.now();
        switch (msg.type) {
            case 'progress':
                _updateProgressState(msg);
                break;
            case 'ready':
                _clearWatchdog();
                _workerReady = true;
                if (_pending.resolve) {
                    var r = _pending.resolve;
                    _pending.resolve = null; _pending.reject = null;
                    r();
                }
                break;
            case 'transcription':
                if (msg.text) _showCaption(msg.text);
                break;
            case 'error':
                console.warn('[captions] 引擎错误:', msg.message);
                if (_pending.reject) {
                    var rj = _pending.reject;
                    _pending.resolve = null; _pending.reject = null;
                    rj(new Error(msg.message || '字幕引擎错误'));
                }
                break;
        }
    }

    // ============ 下载进度 ============
    var _progress = { status: '', file: '', pct: null, loaded: 0, total: 0 };
    function _updateProgressState(msg) {
        _progress.status = msg.status || 'downloading';
        _progress.file = msg.file || _progress.file;
        _progress.pct = typeof msg.progress === 'number' ? msg.progress : null;
        _progress.loaded = msg.loaded || 0;
        _progress.total = msg.total || 0;
        var finished = msg.status === 'ready' || msg.status === 'done';
        if (finished) {
            _progress = { status: '', file: '', pct: null, loaded: 0, total: 0 };
            _downloading = false;
        }
        _updateAllUI();
    }

    // ============ AudioWorklet ============
    function _ensureAudioModule() {
        var acInfo = window.getAudioContext ? window.getAudioContext() : null;
        var ac = acInfo && acInfo.audioContext ? acInfo.audioContext : null;
        if (!ac || !ac.audioWorklet) return Promise.reject(new Error('AudioWorklet 不可用'));
        if (_ctxKey === ac && _moduleReady) return Promise.resolve();
        _ctxKey = ac;
        _moduleReady = false;
        return ac.audioWorklet.addModule(PROCESSOR_SRC).then(function() {
            _moduleReady = true;
        });
    }

    function _ensureAudioNode() {
        if (_audioNode) return Promise.resolve(_audioNode);
        return _ensureAudioModule().then(function() {
            var acInfo = window.getAudioContext ? window.getAudioContext() : null;
            var ac = acInfo && acInfo.audioContext;
            var compressor = acInfo && acInfo.compressor;
            if (!ac || !compressor) throw new Error('音频图未就绪');
            var node = new AudioWorkletNode(ac, 'captions-processor');
            node.port.onmessage = function(e) {
                var samples = e.data; // AudioWorklet 直接 post 原始 Float32Array
                if (samples && samples.buffer && samples.length && _worker && _active) {
                    try { _worker.postMessage({ type: 'audio', samples: samples }, [samples.buffer]); } catch (err) {}
                }
            };
            compressor.connect(node);
            node.connect(ac.destination);
            _audioNode = node;
            return node;
        });
    }

    function _teardownAudioNode() {
        if (_audioNode) {
            try {
                _audioNode.port.onmessage = null;
                _audioNode.disconnect();
            } catch (e) {}
            _audioNode = null;
        }
    }

    // ============ 启停 ============
    function start(station) {
        if (IS_NATIVE_APP || !_featureSupported) return Promise.resolve();
        if (!_enabled) return Promise.resolve();
        if (_active) return Promise.resolve();
        var modelP = _initModel();
        var nodeP = _ensureAudioNode();
        _stopRequested = false;
        return Promise.all([modelP, nodeP]).then(function(results) {
            if (_stopRequested || !_enabled) {
                _teardownAudioNode();
                return;
            }
            var n = results[1];
            _audioNode = n;
            _active = true;
            if (_worker) {
                try { _worker.postMessage({ type: 'start' }); } catch (e) {}
            }
            _updateAllUI();
            return null;
        }).catch(function(err) {
            if (_active) { _active = false; _teardownAudioNode(); }
            _updateAllUI();
            _notifyError(err && err.message ? err.message : '字幕启动失败');
        });
    }

    function stop() {
        _stopRequested = true;
        if (!_active && !_audioNode) { _teardownAudioNode(); return; }
        _active = false;
        _teardownAudioNode();
        if (_worker) {
            try { _worker.postMessage({ type: 'stop' }); } catch (e) {}
        }
        _lastCaption = '';
        _updateAllUI();
    }

    // ============ 主事件 ============
    function _onAudioPlay() {
        if (!_enabled || IS_NATIVE_APP) return;
        if (!_featureSupported) return;
        start(_currentStation());
    }
    function _onAudioPause() {
        stop();
    }

    var _audioHooked = false;
    function _hookAudio() {
        if (_audioHooked) return;
        var a = _audio();
        if (!a) return;
        _audioHooked = true;
        a.addEventListener('play', _onAudioPlay);
        a.addEventListener('playing', _onAudioPlay);
        a.addEventListener('pause', _onAudioPause);
        a.addEventListener('emptied', _onAudioPause);
        a.addEventListener('ended', _onAudioPause);
    }

    // ============ 开启/关闭 ============
    function setEnabled(on) {
        if (on && IS_NATIVE_APP) return false;
        if (on && !_featureSupported) return false;
        _enabled = !!on;
        try { localStorage.setItem(STORAGE.enabled, _enabled ? 'true' : 'false'); } catch (e) {}
        if (!_enabled) {
            stop();
        } else {
            if (!_workerReady && Date.now() - _lastFailAt > 20000) {
                download().catch(function() {});
            }
            if (_isAudioPlaying()) start(_currentStation());
        }
        _updateAllUI();
        return _enabled;
    }

    function isEnabled() { return _enabled; }
    function isReady() { return _workerReady; }
    function isDownloaded() { return _cached; }
    function isActive() { return _active; }
    function isSupported() { return _featureSupported; }

    function clearModelCache() {
        stop();
        _workerReady = false;
        _cached = false;
        try { localStorage.removeItem(STORAGE.cached); } catch (e) {}
        try { localStorage.removeItem(STORAGE.enabled); } catch (e) {}
        _enabled = false;
        if (_worker) {
            try { _worker.terminate(); } catch (e) {}
            _worker = null;
        }
        if (window.indexedDB) {
            try {
                var req = indexedDB.deleteDatabase(IDB_NAME);
                req.onsuccess = function() {};
                req.onerror = function() {};
                req.onblocked = function() { try { req.onsuccess && req.onsuccess(); } catch (e) {} };
            } catch (e) {}
        }
        _updateAllUI();
    }

    // ============ 字幕显示（SPP 条 / 我的卡） ============
    function _sppEls() {
        return {
            box: _el('sppCaptions'),
            text: _el('sppCaptionsText'),
        };
    }
    function _sppStripHidden() {
        var s = _sppEls();
        return !s.box || !s.text;
    }

    function _showCaption(text) {
        if (IS_NATIVE_APP) return;
        _lastCaption = text;
        if (!_active) return;
        var s = _sppEls();
        if (!s.text) return;
        s.box.classList.remove('hidden', 'spp-captions-idle');
        s.text.textContent = text;
    }

    function _sppIdle() {
        var s = _sppEls();
        if (!s.text) return;
        s.box.classList.add('spp-captions-idle');
        if (_downloading) {
            s.text.textContent = _progressText();
        } else {
            s.text.textContent = _t('captionsListening', '聆听中…');
        }
    }

    function _progressText() {
        var p = _progress.pct;
        var s = (p == null) ? '0' : Math.floor(Math.max(0, Math.min(100, p)));
        return _t('captionsModelDownloading', '下载识别模型中 {0}%').replace('{0}', s);
    }

    function _updateStrip() {
        var s = _sppEls();
        if (_sppStripHidden()) return;
        if (IS_NATIVE_APP || !_enabled) {
            s.box.classList.add('hidden');
            return;
        }
        if (_active && _lastCaption) {
            s.box.classList.remove('hidden', 'spp-captions-idle');
            s.text.textContent = _lastCaption;
        } else if (_active) {
            s.box.classList.remove('hidden');
            _sppIdle();
        } else if (_downloading && _workerReady === false && _cached === false) {
            s.box.classList.remove('hidden');
            _sppIdle();
        } else {
            s.box.classList.add('hidden');
        }
    }

    // ============ 「我的」页卡片 ============
    function renderMineCard() {
        if (!_el('mineCaptionsInfo')) return;
        _el('mineCaptionsInfo').dataset.cc = '1';
        var appMode = IS_NATIVE_APP;
        if (appMode) {
            _el('mineCaptionsInfo').innerHTML =
                '<div style="display:flex;align-items:center;gap:10px;justify-content:space-between;padding:2px 0;">' +
                '<div style="flex:1;min-width:0;font-size:12px;line-height:1.5;color:#8a8f99;">' +
                _esc(_t('captionsAppUnavailable', '安卓 App 暂不支持实时字幕，请使用手机/电脑浏览器打开')) +
                '</div>' +
                '<span style="flex-shrink:0;font-size:11px;color:#8a8f99;border:0.5px solid rgba(138,143,153,0.4);padding:3px 10px;border-radius:999px;white-space:nowrap;">🔒 ' +
                _esc(_t('captionsWebOnly', '仅限网页端')) + '</span></div>';
            return;
        }
        if (!_featureSupported) {
            _el('mineCaptionsInfo').innerHTML =
                '<div style="font-size:12px;line-height:1.6;color:#8a8f99;">' +
                _esc(_t('captionsUnsupported', '当前浏览器不支持实时字幕')) + '</div>';
            return;
        }
        var on = _enabled;
        _el('mineCaptionsInfo').innerHTML =
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">' +
            '<span id="mineCaptionsStatus" style="flex:1;min-width:0;font-size:12px;line-height:1.6;color:#8a8f99;"></span>' +
            '<label class="br-toggle" style="flex-shrink:0;"><input type="checkbox" id="mineCaptionsToggle"' +
            (on ? ' checked' : '') + '><span class="br-toggle-slider"></span></label></div>' +
            '<div id="mineCaptionsBarWrap" style="display:none;margin-top:6px;align-items:center;gap:8px;">' +
            '<div style="flex:1;height:4px;border-radius:2px;background:rgba(96,165,250,0.18);overflow:hidden;">' +
            '<div id="mineCaptionsBarFill" style="height:100%;width:0%;border-radius:2px;background:linear-gradient(90deg,#60a5fa,#a78bfa);transition:width .3s;"></div></div>' +
            '<span id="mineCaptionsPct" style="font-size:11px;color:#8a8f99;min-width:36px;text-align:right;">0%</span></div>';
        var tg = _el('mineCaptionsToggle');
        if (tg) {
            tg.onchange = function() {
                var on2 = this.checked;
                if (!on2 && IS_NATIVE_APP) { this.checked = false; return; }
                if (on2 && !_featureSupported) { this.checked = false; _toast(_t('captionsUnsupported', '当前浏览器不支持')); return; }
                setEnabled(on2);
                if (window.showToast) {
                    window.showToast(on2 ? _t('captionsOn', '实时字幕已开启') : _t('captionsOff', '实时字幕已关闭'), 'success', 2000);
                }
            };
        }
        _updateMineState();
    }

    function _esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function _updateMineState() {
        var status = _el('mineCaptionsStatus');
        var wrap = _el('mineCaptionsBarWrap');
        var fill = _el('mineCaptionsBarFill');
        var pctEl = _el('mineCaptionsPct');
        var tg = _el('mineCaptionsToggle');
        if (IS_NATIVE_APP || !_featureSupported) return;
        if (tg) tg.checked = _enabled;
        if (!status) return;
        var downloading = _downloading || (!_workerReady && !_cached);
        if (!_enabled) {
            status.textContent = _t('captionsOffHint', '开启后，播放电台时将实时显示 AI 字幕');
            status.style.color = '#8a8f99';
            if (wrap) wrap.style.display = 'none';
        } else if (downloading) {
            status.textContent = _t('captionsModelDownloading', '下载识别模型中 {0}%').replace('{0}', (_progress.pct == null ? 0 : Math.floor(_progress.pct)));
            status.style.color = '#4b5563';
            if (wrap) wrap.style.display = 'flex';
            if (fill) fill.style.width = (_progress.pct == null ? 0 : Math.min(100, _progress.pct)) + '%';
            if (pctEl) pctEl.textContent = (_progress.pct == null ? 0 : Math.floor(_progress.pct)) + '%';
        } else if (!_workerReady && _cached) {
            status.textContent = _t('captionsModelPreparing', '准备识别模型中…');
            status.style.color = '#4b5563';
            if (wrap) wrap.style.display = 'none';
        } else if (_workerReady && _active) {
            status.textContent = _t('captionsStatusRunning', '实时识别中');
            status.style.color = '#16a34a';
            if (wrap) wrap.style.display = 'none';
        } else {
            status.textContent = _t('captionsWaitingPlay', '播放电台后自动开始识别');
            status.style.color = '#4b5563';
            if (wrap) wrap.style.display = 'none';
        }
    }

    function refreshTexts() {
        if (_el('mineCaptionsInfo')) renderMineCard();
        _updateStrip();
    }

    // ============ 全局 UI 刷新 ============
    function _updateAllUI() {
        _updateStrip();
        _updateMineState();
        _updatePill();
    }

    function _mineCardVisible() {
        var info = _el('mineCaptionsInfo');
        return !!(info && info.offsetParent !== null && info.offsetParent.offsetParent);
    }

    function _updatePill() {
        var pill = _el('captionsPill');
        var show = _downloading && !_mineCardVisible();
        if (show) {
            if (!pill) {
                pill = document.createElement('div');
                pill.id = 'captionsPill';
                pill.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:100px;z-index:9999;display:flex;align-items:center;gap:8px;padding:7px 14px;border-radius:999px;background:rgba(30,32,40,.9);color:#fff;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,.25);backdrop-filter:blur(6px);';
                pill.innerHTML = '<span style="display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;animation:ccSpin .8s linear infinite;"></span>' +
                    '<span id="captionsPillText"></span>';
                document.body.appendChild(pill);
            }
            _el('captionsPillText').textContent = _progressText();
        } else if (pill) {
            pill.remove();
        }
    }

    function _notifyError(msg) {
        if (window.showToast) {
            window.showToast(_t('captionsError', '字幕服务出错：{0}').replace('{0}', msg || ''), 'error', 3500);
        }
        _updateAllUI();
    }
    function _toast(text, type, ms) {
        if (window.showToast) window.showToast(text, type, ms || 2000);
    }

    // ============ 启动 ============
    function boot() {
        try {
            document.addEventListener('DOMContentLoaded', _hookAudio);
        } catch (e) {}
        if (document.readyState === 'complete' || document.readyState === 'interactive') {
            setTimeout(_hookAudio, 50);
        }
        // 兜底：mine 页若先被渲染（无 captions 注入），此处补渲染（APP 端锁定提示同样适用）
        setTimeout(function() {
            if (_el('mineCaptionsInfo') && !_el('mineCaptionsToggle') && !_el('mineCaptionsInfo').dataset.cc) {
                renderMineCard();
            }
        }, 300);
        // 自动下载：仅网页端 + 已开启 + 未缓存（启动即自动下载）
        if (!IS_NATIVE_APP && _enabled && _featureSupported && !_cached) {
            setTimeout(function() {
                download().then(function() {
                    if (window.showToast) window.showToast(_t('captionsAutoDownloaded', '实时字幕模型下载完成'), 'success', 2000);
                }).catch(function() {
                    if (window.showToast) window.showToast(_t('captionsAutoFailed', '实时字幕模型下载失败，请检查网络'), 'error', 3000);
                });
            }, 800);
        }
        _updateAllUI();
    }

    // ============ 暴露接口 ============
    var api = {
        isEnabled: isEnabled,
        isReady: isReady,
        isDownloaded: isDownloaded,
        isActive: isActive,
        isSupported: isSupported,
        isNativeApp: function() { return IS_NATIVE_APP; },
        setEnabled: setEnabled,
        download: download,
        start: start,
        stop: stop,
        clearModel: clearModelCache,
        renderMineCard: renderMineCard,
        refreshTexts: refreshTexts,
        boot: boot,
    };
    window.captions = api;
    boot();
})();
