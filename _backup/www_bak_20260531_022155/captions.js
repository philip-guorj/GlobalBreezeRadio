/**
 * captions.js - 浏览器端实时语音转文字字幕模块
 *
 * 架构：AudioWorklet（音频线程捕获）+ Web Worker（后台线程推理）
 * 主线程仅做消息转发和 UI 更新，零阻塞。
 *
 * 数据流：
 *   compressor → AudioWorkletNode → port.postMessage → 主线程转发 → Worker
 *   Worker 推理 → postMessage → 主线程更新 #captionsBox
 *
 * 外部接口（与旧版兼容）：
 *   window.captions.isEnabled()       - 设置开关是否开启
 *   window.captions.isReady()         - 模型是否已下载就绪
 *   window.captions.isActive()        - 当前是否正在运行
 *   window.captions.start(station)    - 启动字幕
 *   window.captions.stop()            - 停止字幕
 *   window.captions.download()        - 下载模型（返回 Promise）
 *   window.captions.setEnabled(bool)  - 设置开关
 *   window.captions.clearModel()      - 清除缓存模型
 */
(function() {
    'use strict';

    // ============ 常量 ============
    var STORAGE_KEYS = {
        enabled: 'radioCaptionsEnabled',
        ready: 'radioCaptionsReady',
        downloaded: 'radioCaptionsDownloaded',
    };

    var TRANSFORMERS_URL = 'https://breezeradio.com.cn/js/vendor/transformers.min.js?v=4';
    var WORKER_SRC_URL = 'captions-worker.js?v=4';
    var PROCESSOR_URL = 'captions-processor.js';

    // ============ 状态 ============
    var _enabled = false;
    var _ready = false;
    var _active = false;
    var _initPromise = null;       // Worker 初始化的 Promise
    var _workerReady = false;      // Worker 内的 pipeline 是否就绪
    var _audioWorkletReady = false; // AudioWorklet 模块是否加载就绪
    var _progressEl = null;

    // 跨线程对象
    var _worker = null;
    var _audioWorkletNode = null;

    // 下载状态
    var _downloading = false;
    var _downloadPromise = null;
    var _downloadResolve = null;
    var _downloadReject = null;

    // 第一次使用前延迟 init
    var _lazyInitDone = false;

    // DOM 缓存
    var _captionsBox = null;

    // ============ 工具函数 ============

    /** 检测是否 Android 原生环境 */
    function _isAndroid() {
        return typeof window.RadioPlayer !== 'undefined';
    }

    /** 检测是否 PWA 模式 */
    function _isPWA() {
        return window.matchMedia('(display-mode: standalone)').matches
            || window.navigator.standalone === true;
    }

    /** 检测谈话类电台 */
    function isTalkStation(station) {
        if (!station || !station.tags) return false;
        var tags = String(station.tags).toLowerCase();
        var keywords = [
            'talk', 'news', 'speech', 'public radio', 'talk radio',
            'information', 'npr', 'bbc', 'talk show', 'interview',
            'conversation', 'discussion', 'debate', 'spoken word',
            'news/talk', 'news talk',
        ];
        for (var i = 0; i < keywords.length; i++) {
            if (tags.indexOf(keywords[i]) !== -1) return true;
        }
        return false;
    }

    // ============ Worker 管理 ============

    /** 创建 Web Worker：主线程 fetch transformers.js + worker 代码，通过 Blob URL 嵌入 */
    function _createWorker() {
        if (_worker) return Promise.resolve();

        var cdnPrefix = TRANSFORMERS_URL.substring(0, TRANSFORMERS_URL.lastIndexOf('/') + 1);

        return Promise.all([
            fetch(TRANSFORMERS_URL, { cache: 'no-cache' }).then(function(r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.text();
            }),
            fetch(WORKER_SRC_URL, { cache: 'no-cache' }).then(function(r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.text();
            }),
        ]).then(function(parts) {
            var blob = new Blob([parts[0] + '\n' + parts[1]], { type: 'application/javascript' });
            var url = URL.createObjectURL(blob);
            try {
                _worker = new Worker(url);
                _worker.onmessage = _onWorkerMessage;
                _worker.onerror = function(e) {
                    console.error('[captions] Worker 错误:', e.message);
                };
                console.log('[captions] Blob Worker 创建成功, cdnPrefix:', cdnPrefix);
            } catch(e) {
                console.error('[captions] Blob Worker 创建失败:', e.message);
                _worker = null;
                throw e;
            }
            URL.revokeObjectURL(url);
            return cdnPrefix;  // 返回 wasm 基础路径
        }).catch(function(err) {
            console.error('[captions] 加载 transformers.js 失败:', err.message);
            throw err;
        });
    }

    /** Worker 消息路由 */
    function _onWorkerMessage(e) {
        var msg = e.data;
        if (!msg || !msg.type) return;

        switch (msg.type) {
            case 'progress':
                _onDownloadProgress(msg);
                break;

            case 'ready':
                _workerReady = true;
                _ready = true;
                _downloading = false;
                try { localStorage.setItem(STORAGE_KEYS.ready, 'true'); } catch(ex) {}
                try { localStorage.setItem(STORAGE_KEYS.downloaded, 'true'); } catch(ex) {}
                console.log('[captions] Worker 模型就绪');
                _hideProgress();
                if (_downloadResolve) {
                    _downloadResolve();
                    _downloadResolve = null;
                    _downloadReject = null;
                }
                break;

            case 'transcription':
                _updateUI(msg.text);
                break;

            case 'error':
                console.warn('[captions] Worker 错误:', msg.message);
                if (_downloading && _downloadReject) {
                    _downloadReject(new Error(msg.message));
                    _downloadResolve = null;
                    _downloadReject = null;
                }
                _downloading = false;
                break;
        }
    }

    // ============ AudioWorkletNode 管理 ============

    /** 创建 AudioWorkletNode 并连接音频链 */
    function _createAudioWorkletNode() {
        if (_audioWorkletNode) return Promise.resolve();

        var acInfo = window.getAudioContext && window.getAudioContext();
        if (!acInfo || !acInfo.audioContext || acInfo.audioContext.state === 'closed') {
            return Promise.reject(new Error('AudioContext 不可用'));
        }

        var ac = acInfo.audioContext;

        // 检查 AudioWorklet 支持
        if (!ac.audioWorklet) {
            return Promise.reject(new Error('浏览器不支持 AudioWorklet'));
        }

        return ac.audioWorklet.addModule(PROCESSOR_URL).then(function() {
            _audioWorkletNode = new AudioWorkletNode(ac, 'captions-processor');

            // 音频数据从 AudioWorklet 转发到 Worker
            _audioWorkletNode.port.onmessage = function(e) {
                if (_worker && _active) {
                    _worker.postMessage({ type: 'audio', samples: e.data }, [e.data.buffer]);
                }
            };

            // 旁路连接到 compressor（保持主音频链不变）
            if (acInfo.compressor) {
                acInfo.compressor.connect(_audioWorkletNode);
            }
            // 必须连接 destination 确保 AudioWorkletNode 处于活动音频图
            _audioWorkletNode.connect(ac.destination);

            _audioWorkletReady = true;
            console.log('[captions] AudioWorkletNode 创建并连接');
        });
    }

    /** 断开 AudioWorkletNode */
    function _destroyAudioWorkletNode() {
        if (!_audioWorkletNode) return;
        try {
            _audioWorkletNode.port.onmessage = null;
            _audioWorkletNode.disconnect();
        } catch(e) { /* ignore */ }
        _audioWorkletNode = null;
        _audioWorkletReady = false;
    }

    // ============ 下载管理 ============

    function _onDownloadProgress(progress) {
        var pct = (progress.progress != null) ? progress.progress : null;
        var status = progress.status || 'downloading';
        var fileStr = progress.file || '';
        if (fileStr) {
            var parts = fileStr.split('/');
            fileStr = parts[parts.length - 1];
        }
        var display = fileStr ? '下载 ' + fileStr : status;

        // 隐藏进度条件
        if (status === 'ready' || status === 'done') {
            _hideProgress();
            return;
        }

        _showProgress(display, progress.file, progress.loaded, progress.total, pct);
    }

    /**
     * 创建 Worker 并初始化 transformers pipeline
     * @returns {Promise}
     */
    function _initWorkerModel() {
        if (_workerReady) return Promise.resolve();
        if (_initPromise) return _initPromise;

        _initPromise = _createWorker().then(function(cdnPrefix) {
            return new Promise(function(resolve, reject) {
                var origResolve = _downloadResolve;
                var origReject = _downloadReject;
                _downloadResolve = function() {
                    resolve();
                    if (origResolve) origResolve();
                };
                _downloadReject = function(err) {
                    reject(err);
                    if (origReject) origReject(err);
                };

                // 发送 init 消息到 Worker
                _worker.postMessage({
                    type: 'init',
                    remoteHost: 'https://breezeradio.com.cn/',
                    cdnPrefix: cdnPrefix,
                });
            });
        }).catch(function(err) {
            _initPromise = null;
            throw err;
        });

        return _initPromise;
    }

    // ============ UI（字幕容器） ============

    var _MAX_CAPTION_LINES = 200;

    function _getBox() {
        if (!_captionsBox) _captionsBox = document.getElementById('captionsBox');
        return _captionsBox;
    }

    function _updateUI(text) {
        var box = _getBox();
        if (!box) return;
        box.style.display = 'block';

        var line = document.createElement('div');
        line.className = 'caption-line';
        line.textContent = text;
        box.appendChild(line);

        var prev = line.previousElementSibling;
        if (prev && prev.classList.contains('caption-line')) {
            prev.classList.add('caption-line-old');
        }

        box.scrollTop = box.scrollHeight;

        while (box.children.length > _MAX_CAPTION_LINES) {
            box.removeChild(box.firstChild);
        }
    }

    function _clearUI() {
        var box = _getBox();
        if (box) {
            box.innerHTML = '';
            box.style.display = 'none';
        }
    }

    function _setUI(text) {
        var box = _getBox();
        if (!box) return;
        box.innerHTML = '';
        box.style.display = 'block';
        if (text) {
            var line = document.createElement('div');
            line.className = 'caption-line';
            line.textContent = text;
            box.appendChild(line);
        }
    }

    // ============ 下载进度 UI ============

    function _showProgress(status, file, loaded, total, pct) {
        if (!_progressEl) {
            _progressEl = document.createElement('div');
            _progressEl.id = 'captionsProgress';
            _progressEl.style.cssText = 'position:fixed;bottom:70px;left:50%;transform:translateX(-50%);z-index:9999;background:rgba(30,41,59,0.95);border-radius:10px;padding:10px 16px;min-width:260px;text-align:center;font-size:13px;color:#e2e8f0;box-shadow:0 4px 20px rgba(0,0,0,0.4);';
            _progressEl.innerHTML = '<div id="captionsProgressText" style="margin-bottom:6px;"></div>'
                + '<div style="width:100%;height:6px;background:rgba(255,255,255,0.1);border-radius:3px;overflow:hidden;">'
                + '<div id="captionsProgressBar" style="width:0%;height:100%;background:linear-gradient(90deg,#60a5fa,#a78bfa);border-radius:3px;transition:width 0.3s ease;"></div>'
                + '</div>';
            document.body.appendChild(_progressEl);
        }
        var pctClamped = (pct != null) ? Math.min(Math.max(pct, 0), 100) : 0;
        var pctText = pct != null ? ' ' + pctClamped.toFixed(0) + '%' : '';
        var textEl = document.getElementById('captionsProgressText');
        var barEl = document.getElementById('captionsProgressBar');
        if (textEl) textEl.textContent = status + pctText;
        if (barEl) barEl.style.width = pctClamped + '%';
    }

    function _hideProgress() {
        if (_progressEl) {
            _progressEl.remove();
            _progressEl = null;
        }
    }

    // ============ 外部接口 ============

    var captions = {
        isEnabled: function() { return _enabled; },
        /** 模型是否已加载到内存（Worker 就绪） */
        isReady: function() { return _workerReady || _ready; },
        isDownloaded: function() { return _workerReady || _ready; },
        isActive: function() { return _active; },
        isDownloading: function() { return _downloading; },

        setEnabled: function(val) {
            _enabled = !!val;
            try { localStorage.setItem(STORAGE_KEYS.enabled, _enabled ? 'true' : 'false'); } catch(e) {}
            if (!_enabled) this.stop();
        },

        /**
         * 下载 whisper 模型（通过 Worker 后台下载）
         * @returns {Promise}
         */
        download: function() {
            if (_downloading) return _downloadPromise || Promise.resolve();
            if (_workerReady) return Promise.resolve();

            _downloading = true;

            _downloadPromise = new Promise(function(resolve, reject) {
                _downloadResolve = resolve;
                _downloadReject = reject;
                _initWorkerModel().catch(function(err) {
                    _downloading = false;
                    _workerReady = false;
                    _ready = false;
                    console.error('[captions] 下载/初始化失败:', err.message);
                    try { localStorage.removeItem(STORAGE_KEYS.ready); } catch(e) {}
                    reject(err);
                });
            });

            return _downloadPromise;
        },

        /**
         * 启动字幕
         * 1. 创建/重连 AudioWorkletNode
         * 2. 确保 Worker 模型就绪
         * 3. 发送 start 到 Worker 启动推理循环
         */
        start: function(station) {
            if (!_enabled || _active) return;
            if (!isTalkStation(station)) return;

            var self = this;
            var t = window.t || function(k) { return k; };

            _setUI(t('captionsLoading'));

            // step 1: 创建 AudioWorkletNode（连接音频链，开始捕获音频）
            var workletPromise = _createAudioWorkletNode().catch(function(err) {
                console.warn('[captions] AudioWorklet 创建失败:', err.message);
                _setUI('AudioWorklet 不可用');
                return Promise.reject(err);
            });

            // step 2: 确保模型就绪
            var modelPromise = _workerReady
                ? Promise.resolve()
                : self.download();

            Promise.all([workletPromise, modelPromise]).then(function() {
                if (!_enabled) {
                    _destroyAudioWorkletNode();
                    _clearUI();
                    return;
                }
                _active = true;
                // 通知 Worker 启动推理
                if (_worker) {
                    _worker.postMessage({ type: 'start' });
                }
                _setUI('');
                console.log('[captions] 字幕已启动');
            }).catch(function(err) {
                console.error('[captions] 字幕启动失败:', err);
                _active = false;
                _destroyAudioWorkletNode();
                _clearUI();
            });
        },

        /**
         * 停止字幕
         */
        stop: function() {
            _active = false;

            // 通知 Worker 停止推理
            if (_worker) {
                _worker.postMessage({ type: 'stop' });
            }

            // 断开 AudioWorkletNode
            _destroyAudioWorkletNode();

            _clearUI();
        },

        /**
         * 清除缓存的模型（重新下载时用）
         */
        clearModel: function() {
            _ready = false;
            _workerReady = false;
            try { localStorage.removeItem(STORAGE_KEYS.ready); } catch(e) {}
            try { localStorage.removeItem(STORAGE_KEYS.downloaded); } catch(e) {}

            // 终止 Worker
            if (_worker) {
                _worker.terminate();
                _worker = null;
            }
            _initPromise = null;
            _downloadPromise = null;
            _downloading = false;

            // 清除 IndexedDB 缓存
            try {
                // 同时清理新旧缓存
                var req = indexedDB.deleteDatabase('radio-captions-v2');
                indexedDB.deleteDatabase('radio-captions');
                req.onsuccess = function() { console.log('[captions] 模型缓存已清除'); };
                req.onerror = function() { console.warn('[captions] 缓存清除失败'); };
            } catch(e) { /* ignore */ }
        },

        /**
         * PWA 端后台自动下载模型
         * Android 端不自动下载，保持按需确认
         */
        autoDownload: function() {
            if (_ready || _downloading) return;
            if (_isAndroid()) {
                console.log('[captions] Android 端跳过自动下载');
                return;
            }
            console.log('[captions] PWA 端开始后台自动下载模型...');
            var t = window.t || function(k) { return k; };
            this.download().then(function() {
                console.log('[captions] PWA 端模型自动下载完成');
                if (window.showToast) {
                    window.showToast(t('captionsAutoDownloaded'), 'success', 5000);
                }
            }).catch(function(err) {
                console.warn('[captions] PWA 端模型自动下载失败:', err.message);
                if (window.showToast) {
                    window.showToast(t('captionsAutoFailed'), 'error', 5000);
                }
            });
        },
    };

    // ============ 初始化 ============
    try {
        _enabled = localStorage.getItem(STORAGE_KEYS.enabled) === 'true';
        _ready = localStorage.getItem(STORAGE_KEYS.ready) === 'true';
        // ready 标记仅表示模型文件已缓存，实际就绪需等 Worker 内 pipeline 创建完成
        _workerReady = _ready;
    } catch(e) {}

    window.captions = captions;

    // PWA 端：页面加载后启动后台自动下载
    if (!_ready && !_isAndroid()) {
        setTimeout(function() {
            captions.autoDownload();
        }, 500);
    }

    console.log('[captions.js] 已加载（AudioWorklet+Worker 架构）, enabled:', _enabled, 'ready:', _ready, 'android:', _isAndroid(), 'pwa:', _isPWA());
})();
