/**
 * audio-transcriber.js — 下载音频转文字模块
 *
 * 功能：
 *   1. 用户选择本地音频文件（mp3/wav/m4a/ogg 等）
 *   2. 使用 AudioContext 解码并播放
 *   3. 利用 Whisper（captions-worker.js）+ transformers.js 实时转录
 *   4. 在播放过程中实时显示字幕
 *
 * 架构：
 *   Blob Worker: transformers.min.js + captions-worker.js（复用已有架构）
 *   主线程：解码音频 → 播放 → 按播放位置喂 16kHz PCM → 接收转录文本 → 显示
 */
(function() {
    'use strict';

    // ============ 常量 ============
    var TARGET_SAMPLE_RATE = 16000;         // Whisper 期望的采样率
    var REMOTE_HOST = 'https://breezeradio.com.cn/'; // 模型和 WASM 文件托管服务器

    // ============ 持久状态（跨会话） ============
    var _worker = null;          // Blob Worker（复用，无需重复下载模型）
    var _workerReady = false;    // Worker 内 pipeline 是否就绪
    var _workerInitPromise = null;
    var _downloadState = 'idle';       // 'idle' | 'downloading' | 'ready' | 'error'
    var _downloadProgress = 0;         // 0-100
    var _downloadError = '';

    // ============ 会话状态 ============
    var _audioContext = null;    // 用于文件播放的 AudioContext
    var _samples16k = null;      // 完整文件的 16kHz Float32Array
    var _sourceNode = null;      // AudioBufferSourceNode
    var _isPlaying = false;
    var _playbackStartTime = 0;  // audioContext.currentTime 时间
    var _feedPosition = 0;       // 已喂入 Worker 的 16kHz 样本数
    var _feedTimer = null;
    var _currentFile = null;     // { name, size }
    var _originalArrayBuffer = null; // 原始音频数据（用于播放，避免重复读取文件）

    // ============ 缓存播放器捕获模式状态 ============
    var _externalAudioEl = null;     // 外部 Audio 元素（缓存播放器捕获模式）
    var _captureSource = null;       // MediaElementAudioSourceNode
    var _captureScriptNode = null;   // ScriptProcessorNode
    var _accumSamples = [];          // 累积的 16kHz PCM 样本
    var _captureMode = false;        // true=从 Audio 元素捕获, false=解码文件播放
    var _mirrorElement = null;       // createMediaElementSource 失败时创建的镜像元素

    // ============ DOM / UI ============
    var _overlay = null;
    var _fileInfoEl = null;
    var _playBtn = null;
    var _statusEl = null;
    var _captionsEl = null;
    var _fileInput = null;
    var _progressContainer = null;  // 下载进度条容器
    var _progressBarEl = null;     // 进度条填充
    var _progressLabelEl = null;   // 进度文字

    // ============ 获取翻译 ============
    function _t(key) {
        return (window.t && window.t(key)) || key;
    }

    // ============ 公共入口 ============
    window._realOpenAudioTranscriber = function() {
        if (_overlay) return;
        _createUI();
    };

    window.closeAudioTranscriber = function() {
        _stopTranscription();
        _destroyUI();
    };

    /**
     * 直接传入音频数据转文字（跳过文件选择，用于缓存管理面板一键转写）
     * @param {ArrayBuffer} arrayBuffer - 原始音频数据
     * @param {string} name - 显示名称（电台名或文件名）
     */
    window.transcribeAudioData = function(arrayBuffer, name) {
        if (_overlay) return;
        _createUI();

        // 隐藏文件选择区域（音频数据已由程序传入，无需用户选文件）
        var selectArea = _overlay.querySelector('.at-file-select');
        if (selectArea) {
            selectArea.style.display = 'none';
        }

        _captureMode = false;
        _originalArrayBuffer = arrayBuffer.slice(0); // 复制一份供播放用（decodeAudioData 会 detach 原始 buffer）
        _currentFile = { name: name, size: arrayBuffer.byteLength };
        _fileInfoEl.textContent = '⏳ ' + name + ' (' + _formatSize(arrayBuffer.byteLength) + ') — ' + _t('audioTranscriberDecoding');
        _setPlayBtnDisabled(_t('audioTranscriberDecoding'));
        _clearCaptions();
        _updateStatus('');

        _decodeAudio(arrayBuffer).then(function(result) {
            if (!_overlay) return; // 用户可能已关闭面板
            _samples16k = result.samples;
            _currentFile.name = name;
            _fileInfoEl.textContent = name + ' (' + _formatSize(arrayBuffer.byteLength) + ') — ' + _formatDuration(result.durationSec);
            _setPlayBtnStart();
            _updateStatus(_t('audioTranscriberReady'));
            // 自动开始转录
            _startTranscription();
        }).catch(function(err) {
            if (!_overlay) return;
            _fileInfoEl.textContent = _t('audioTranscriberDecodeFailed');
            _setPlayBtnDisabled(_t('audioTranscriberDecodeFailed'));
            console.error('[audio-transcriber] 解码失败:', err);
        });
    };

    // ============ UI 构建 ============

    function _createUI() {
        _overlay = document.createElement('div');
        _overlay.className = 'help-overlay';
        _overlay.onclick = function(e) {
            if (e.target === _overlay) window.closeAudioTranscriber();
        };

        var panel = document.createElement('div');
        panel.className = 'help-panel';
        panel.style.cssText = 'max-width:420px;max-height:80vh;padding:20px 16px;';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = window.closeAudioTranscriber;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _t('audioTranscriberTitle');

        // ====== 文件选择区域 ======
        var selectArea = document.createElement('div');
        selectArea.className = 'at-file-select';
        selectArea.style.cssText = 'border:2px dashed rgba(255,255,255,0.2);border-radius:12px;padding:20px;text-align:center;cursor:pointer;margin-bottom:12px;transition:border-color 0.2s;';
        selectArea.textContent = _t('audioTranscriberSelect');
        selectArea.onclick = function() { _fileInput.click(); };
        selectArea.onmouseenter = function() { selectArea.style.borderColor = 'rgba(96,165,250,0.5)'; };
        selectArea.onmouseleave = function() { selectArea.style.borderColor = 'rgba(255,255,255,0.2)'; };

        // 隐藏的文件输入
        _fileInput = document.createElement('input');
        _fileInput.type = 'file';
        _fileInput.accept = 'audio/*';
        _fileInput.style.display = 'none';
        _fileInput.onchange = function(e) { _handleFile(e.target.files[0]); };
        selectArea.appendChild(_fileInput);

        // 文件信息
        _fileInfoEl = document.createElement('div');
        _fileInfoEl.style.cssText = 'font-size:13px;color:#94a3b8;margin-bottom:8px;min-height:20px;';

        // ====== 字幕显示区域 ======
        _captionsEl = document.createElement('div');
        _captionsEl.style.cssText = 'background:rgba(0,0,0,0.35);border-radius:10px;padding:12px;min-height:100px;max-height:240px;overflow-y:auto;font-size:14px;line-height:1.6;color:#e2e8f0;margin-bottom:10px;white-space:pre-wrap;word-wrap:break-word;';

        // ====== 模型下载进度条 ======
        _progressContainer = document.createElement('div');
        _progressContainer.style.cssText = 'display:none;margin-bottom:10px;background:rgba(255,255,255,0.06);border-radius:10px;padding:10px 12px;';
        _progressContainer.innerHTML = '<div id="atProgressLabel" style="font-size:12px;color:#94a3b8;margin-bottom:6px;"></div>'
            + '<div style="width:100%;height:8px;background:rgba(255,255,255,0.08);border-radius:4px;overflow:hidden;">'
            + '<div id="atProgressBar" style="width:0%;height:100%;background:linear-gradient(90deg,#3b82f6,#a78bfa);border-radius:4px;transition:width 0.3s ease;"></div>'
            + '</div>'
            + '<div id="atProgressDetail" style="font-size:11px;color:#64748b;margin-top:4px;"></div>';
        _progressBarEl = _progressContainer.querySelector('#atProgressBar');
        _progressLabelEl = _progressContainer.querySelector('#atProgressLabel');
        var progressDetail = _progressContainer.querySelector('#atProgressDetail');

        // ====== 播放/停止按钮 ======
        _playBtn = document.createElement('button');
        _playBtn.style.cssText = 'width:100%;padding:12px;font-size:15px;border-radius:10px;border:none;cursor:pointer;font-weight:600;transition:all 0.2s;';
        _playBtn.textContent = _t('audioTranscriberSelectFirst');
        _playBtn.disabled = true;
        _playBtn.style.background = 'rgba(255,255,255,0.08)';
        _playBtn.style.color = '#64748b';
        _playBtn.onclick = function() {
            if (_isPlaying) {
                _stopTranscription();
            } else {
                _startTranscription();
            }
        };

        // ====== 状态文字（用于非进度提示） ======
        _statusEl = document.createElement('div');
        _statusEl.style.cssText = 'font-size:12px;color:#94a3b8;text-align:center;min-height:18px;margin-top:6px;';

        // 组装
        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(selectArea);
        panel.appendChild(_fileInfoEl);
        panel.appendChild(_captionsEl);
        panel.appendChild(_progressContainer);
        panel.appendChild(_playBtn);
        panel.appendChild(_statusEl);
        _overlay.appendChild(panel);
        document.body.appendChild(_overlay);
    }

    function _destroyUI() {
        if (_overlay) {
            _overlay.remove();
            _overlay = null;
        }
        _fileInfoEl = null;
        _playBtn = null;
        _statusEl = null;
        _captionsEl = null;
        _fileInput = null;
        _progressContainer = null;
        _progressBarEl = null;
        _progressLabelEl = null;
    }

    /** 更新底部小字状态 */
    function _updateStatus(text) {
        if (_statusEl) _statusEl.textContent = text || '';
    }

    /** 显示模型下载进度条 */
    function _showProgress(percent, label, detail) {
        if (!_progressContainer) return;
        _progressContainer.style.display = 'block';
        if (_progressBarEl) {
            var clamped = Math.min(Math.max(percent, 0), 100);
            _progressBarEl.style.width = clamped + '%';
        }
        if (_progressLabelEl) _progressLabelEl.textContent = label || '';
        var detailEl = _progressContainer.querySelector('#atProgressDetail');
        if (detailEl) detailEl.textContent = detail || '';
    }

    /** 隐藏模型下载进度条 */
    function _hideProgress() {
        if (_progressContainer) _progressContainer.style.display = 'none';
    }

    function _setPlayBtnTranscribing() {
        if (!_playBtn) return;
        _playBtn.textContent = _t('audioTranscriberStop');
        _playBtn.style.background = 'rgba(239,68,68,0.2)';
        _playBtn.style.color = '#ef4444';
        _playBtn.disabled = false;
    }

    function _setPlayBtnStart() {
        if (!_playBtn) return;
        _playBtn.textContent = _t('audioTranscriberStart');
        _playBtn.style.background = 'linear-gradient(135deg,#3b82f6,#8b5cf6)';
        _playBtn.style.color = '#fff';
        _playBtn.disabled = false;
    }

    function _setPlayBtnDisabled(text) {
        if (!_playBtn) return;
        _playBtn.textContent = text || _t('audioTranscriberSelectFirst');
        _playBtn.style.background = 'rgba(255,255,255,0.08)';
        _playBtn.style.color = '#64748b';
        _playBtn.disabled = true;
    }

    function _addCaption(text) {
        if (!_captionsEl) return;
        var line = document.createElement('div');
        line.style.cssText = 'padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.05);';
        line.textContent = text;
        _captionsEl.appendChild(line);
        _captionsEl.scrollTop = _captionsEl.scrollHeight;
    }

    function _clearCaptions() {
        if (_captionsEl) _captionsEl.innerHTML = '';
    }

    // ============ 文件处理 ============

    function _handleFile(file) {
        if (!file) return;
        _currentFile = { name: file.name, size: file.size };
        _fileInfoEl.textContent = file.name + ' (' + _formatSize(file.size) + ')';
        _setPlayBtnDisabled(_t('audioTranscriberDecoding'));
        _clearCaptions();
        _updateStatus('');

        var reader = new FileReader();
        reader.onload = function(e) {
            var arrayBuffer = e.target.result;
            _originalArrayBuffer = arrayBuffer.slice(0); // 复制供播放用（decodeAudioData 会 detach）
            _decodeAudio(arrayBuffer).then(function(result) {
                _samples16k = result.samples;
                _fileInfoEl.textContent = file.name + ' (' + _formatSize(file.size) + ') — ' + _formatDuration(result.durationSec);
                _setPlayBtnStart();
                _updateStatus(_t('audioTranscriberReady'));
            }).catch(function(err) {
                _fileInfoEl.textContent = _t('audioTranscriberDecodeFailed');
                _setPlayBtnDisabled(_t('audioTranscriberDecodeFailed'));
                console.error('[audio-transcriber] 解码失败:', err);
            });
        };
        reader.onerror = function() {
            _fileInfoEl.textContent = _t('audioTranscriberReadFailed');
            _setPlayBtnDisabled(_t('audioTranscriberReadFailed'));
        };
        reader.readAsArrayBuffer(file);
    }

    /**
     * 解码音频文件为 16kHz mono Float32Array，同时准备播放
     */
    function _decodeAudio(arrayBuffer) {
        // 创建一个离线 AudioContext 用于解码
        var tempCtx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, TARGET_SAMPLE_RATE);

        return tempCtx.decodeAudioData(arrayBuffer).then(function(audioBuffer) {
            var srcRate = audioBuffer.sampleRate;
            var srcLen = audioBuffer.length;

            // 混合为 mono
            var numChannels = audioBuffer.numberOfChannels;
            var mono;
            if (numChannels === 1) {
                mono = audioBuffer.getChannelData(0);
            } else {
                mono = new Float32Array(srcLen);
                for (var ch = 0; ch < numChannels; ch++) {
                    var chData = audioBuffer.getChannelData(ch);
                    for (var i = 0; i < srcLen; i++) {
                        mono[i] += chData[i] / numChannels;
                    }
                }
            }

            // 重采样到 16kHz
            var step = srcRate / TARGET_SAMPLE_RATE;
            var dstLen = Math.floor(srcLen / step);
            var result = new Float32Array(dstLen);
            for (var j = 0; j < dstLen; j++) {
                var srcIdx = Math.floor(j * step);
                if (srcIdx < srcLen) result[j] = mono[srcIdx];
            }

            return {
                samples: result,
                durationSec: audioBuffer.duration,
                originalBuffer: audioBuffer,
            };
        });
    }

    // ============ Worker 管理 ============

    function _ensureWorker() {
        if (_worker) return Promise.resolve();

        // WASM 路径指向 CDN（Worker 内需要绝对 URL 加载 ONNX WASM）
        var wasmBaseUrl = REMOTE_HOST + 'js/vendor/';

        // 报告初始进度
        _onDownloadProgress({ progress: 3, status: 'downloading', file: _t('audioTranscriberDownloading') + ' 转写引擎...' });

        try {
            // 使用常规 Worker（非 Blob Worker），避免 file:// 协议下 Blob Worker 无法跨域 fetch 的问题
            // captions-worker.js 通过 importScripts 加载同域的 transformers.min.js
            _worker = new Worker('captions-worker.js?v=5');
            _worker.onmessage = _onWorkerMessage;
            _worker.onerror = function(e) {
                console.error('[audio-transcriber] Worker 错误:', e.message);
                _updateStatus(_t('audioTranscriberWorkerError'));
            };
            _onDownloadProgress({ progress: 10, status: 'downloading', file: _t('audioTranscriberDownloading') + ' 初始化引擎...' });
            return Promise.resolve(wasmBaseUrl);
        } catch(e) {
            _worker = null;
            return Promise.reject(e);
        }
    }

    function _initWorker() {
        if (_workerReady) return Promise.resolve();
        if (_workerInitPromise) return _workerInitPromise;

        _workerInitPromise = _ensureWorker().then(function(cdnPrefix) {
            return new Promise(function(resolve, reject) {
                // 基础超时 10 分钟（100MB 模型在弱网下可能需要较长时间）
                var TIMEOUT_MS = 600000;
                var timeout = setTimeout(function() {
                    reject(new Error('模型初始化超时'));
                }, TIMEOUT_MS);

                var origOnMessage = _worker.onmessage;
                _worker.onmessage = function(e) {
                    var msg = e.data;
                    if (!msg || !msg.type) return;

                    switch (msg.type) {
                        case 'progress':
                            _onDownloadProgress(msg);
                            // 每次收到进度都重置超时，防止下载大文件时因速度慢而被中断
                            clearTimeout(timeout);
                            timeout = setTimeout(function() {
                                reject(new Error('模型初始化超时'));
                            }, TIMEOUT_MS);
                            break;

                        case 'ready':
                            clearTimeout(timeout);
                            _workerReady = true;
                            _downloadState = 'ready';
                            _downloadProgress = 100;
                            _updateStatus('');
                            _worker.onmessage = origOnMessage; // 恢复原消息路由
                            resolve();
                            break;

                        case 'error':
                            clearTimeout(timeout);
                            _downloadState = 'error';
                            _downloadError = msg.message || '';
                            _worker.onmessage = origOnMessage;
                            reject(new Error(msg.message));
                            break;
                    }
                };

                _worker.postMessage({
                    type: 'init',
                    remoteHost: REMOTE_HOST,
                    cdnPrefix: cdnPrefix,
                });
            });
        }).catch(function(err) {
            _workerInitPromise = null;
            _workerReady = false;
            _downloadState = 'error';
            _downloadError = err.message || '';
            throw err;
        });

        return _workerInitPromise;
    }

    // ============ Worker 消息处理 ============

    function _onWorkerMessage(e) {
        var msg = e.data;
        if (!msg || !msg.type) return;

        switch (msg.type) {
            case 'transcription':
                _addCaption(msg.text);
                break;

            case 'error':
                console.warn('[audio-transcriber] Worker:', msg.message);
                break;

            default:
                // progress / ready 等由 _initWorker 处理
                break;
        }
    }

    function _onDownloadProgress(progress) {
        var pct = (progress.progress != null) ? progress.progress : null;
        var status = progress.status || '';
        var fileStr = progress.file || '';
        if (fileStr) {
            var parts = fileStr.split('/');
            fileStr = parts[parts.length - 1];
        }

        _downloadState = 'downloading';

        // 模型已就绪或完成 → 隐藏进度条
        if (status === 'ready' || status === 'done') {
            _downloadState = 'ready';
            _downloadProgress = 100;
            _hideProgress();
            _updateStatus(_t('audioTranscriberModelReady'));
            return;
        }

        // 只有实际有下载进度时才显示进度条
        if (pct != null) {
            _downloadProgress = Math.min(Math.max(pct, 0), 100);
            var clamped = _downloadProgress;
            var label = _t('audioTranscriberDownloading') + ' ' + clamped.toFixed(0) + '%';
            var detail = fileStr || '';
            _showProgress(clamped, label, detail);
            _updateStatus('');
        } else if (fileStr) {
            // 正在准备/切换文件时显示文字
            _hideProgress();
            _updateStatus(_t('audioTranscriberDownloading') + ' ' + fileStr);
        }
    }

    // ============ 转录流程 ============

    function _startTranscription() {
        if (_captureMode) {
            if (_isPlaying) return;
            // 捕获模式不需要 _samples16k，走元素捕获路径
            _clearCaptions();
            _setPlayBtnTranscribing();
            _updateStatus(_t('audioTranscriberInitWorker'));
            _initWorker().then(function() {
                if (!_isPlaying) {
                    _startElementCapture();
                }
            }).catch(function(err) {
                console.error('[audio-transcriber] 初始化失败:', err);
                _updateStatus(_t('audioTranscriberInitFailed'));
                _setPlayBtnStart();
            });
            return;
        }
        if (!_samples16k) return;
        if (_isPlaying) return;

        _clearCaptions();
        _setPlayBtnTranscribing();
        _updateStatus(_t('audioTranscriberInitWorker'));

        _initWorker().then(function() {
            if (!_isPlaying) {
                // 用户可能在初始化过程中关闭了面板
                _playAudioAndFeed();
            }
        }).catch(function(err) {
            console.error('[audio-transcriber] 初始化失败:', err);
            _updateStatus(_t('audioTranscriberInitFailed'));
            _setPlayBtnStart();
        });
    }

    function _playAudioAndFeed() {
        if (_captureMode) {
            _startElementCapture();
            return;
        }
        if (!_samples16k || !_worker || !_workerReady) return;

        _isPlaying = true;

        // 准备播放 context
        if (_audioContext && _audioContext.state !== 'closed') {
            _audioContext.close().catch(function() {});
        }
        _audioContext = new (window.AudioContext || window.webkitAudioContext)();

        // 从原始文件解码数据用于播放
        _playOriginalFile();
    }

    function _playOriginalFile() {
        // 我们无法直接播放 _samples16k（音质太差）
        // 需要用原始的音频文件来播放
        // 优先使用存储的 _originalArrayBuffer（从 transcribeAudioData 或 FileReader 获得）
        if (_originalArrayBuffer) {
            _updateStatus(_t('audioTranscriberDecoding'));
            _audioContext.decodeAudioData(_originalArrayBuffer.slice(0), function(audioBuffer) {
                if (!_isPlaying) return;
                _doPlay(audioBuffer);
            }, function(err) {
                console.error('[audio-transcriber] 重新解码失败:', err);
                _stopTranscription();
            });
            return;
        }

        // 降级：从文件 input 读取
        if (!_currentFile) {
            _stopPlayback();
            return;
        }

        _updateStatus(_t('audioTranscriberDecoding'));
        var reader = new FileReader();
        reader.onload = function(e) {
            if (!_isPlaying) return;
            _audioContext.decodeAudioData(e.target.result, function(audioBuffer) {
                if (!_isPlaying) return;
                _doPlay(audioBuffer);
            }, function(err) {
                console.error('[audio-transcriber] 重新解码失败:', err);
                _stopTranscription();
            });
        };
        reader.onerror = function() {
            _stopTranscription();
        };

        if (_fileInput && _fileInput.files && _fileInput.files[0]) {
            reader.readAsArrayBuffer(_fileInput.files[0]);
        } else {
            _stopTranscription();
        }
    }

    function _doPlay(audioBuffer) {
        if (!_audioContext || !_isPlaying) return;

        _sourceNode = _audioContext.createBufferSource();
        _sourceNode.buffer = audioBuffer;
        _sourceNode.connect(_audioContext.destination);

        _playbackStartTime = _audioContext.currentTime;
        _feedPosition = 0;

        _sourceNode.onended = function() {
            _stopTranscription();
        };

        _sourceNode.start(0);
        _updateStatus(_t('audioTranscriberPlaying'));

        // 启动 Worker 推理循环（必须发送 start 信号）
        if (_worker && _workerReady) {
            _worker.postMessage({ type: 'start' });
        }

        // 启动音频喂食定时器
        if (_feedTimer) clearInterval(_feedTimer);
        _feedTimer = setInterval(function() {
            _doFeed();
        }, 1000); // 每秒喂一次
    }

    /**
     * 从外部 Audio 元素捕获 PCM（HLS 缓存模式）
     * 通过 createMediaElementSource + ScriptProcessorNode 实时捕获
     */
    /** 创建镜像 audio 元素（当原始元素已被 createMediaElementSource 占用时使用） */
    function _createMirrorElement(original) {
        // 清理之前的镜像
        if (_mirrorElement) {
            _mirrorElement.remove();
            _mirrorElement = null;
        }
        var mirror = document.createElement('audio');
        mirror.crossOrigin = 'anonymous';
        mirror.controls = false;
        mirror.style.display = 'none';
        // 复制 src/currentTime
        if (original.src) {
            mirror.src = original.src;
            mirror.currentTime = original.currentTime || 0;
        } else if (original._currentBlobUrl) {
            mirror.src = original._currentBlobUrl;
            mirror.currentTime = original.currentTime || 0;
        }
        document.body.appendChild(mirror);
        _mirrorElement = mirror;
        return mirror;
    }

    function _startElementCapture() {
        if (!_externalAudioEl || !_worker || !_workerReady) return;

        _isPlaying = true;
        _setPlayBtnTranscribing();
        _updateStatus(_t('audioTranscriberPlaying'));

        // 关闭旧的 AudioContext
        if (_audioContext && _audioContext.state !== 'closed') {
            _audioContext.close().catch(function() {});
        }
        _audioContext = new (window.AudioContext || window.webkitAudioContext)();

        try {
            // 如果元素已被占用（第二次转写时），创建镜像元素
            if (_externalAudioEl._brCaptured) {
                console.warn('[audio-transcriber] 元素已被占用，创建镜像元素');
                var mirror = _createMirrorElement(_externalAudioEl);
                _externalAudioEl = mirror;
            }
            _externalAudioEl._brCaptured = true;

            _captureSource = _audioContext.createMediaElementSource(_externalAudioEl);
            var BUFFER_SIZE = 4096;
            _captureScriptNode = _audioContext.createScriptProcessor(BUFFER_SIZE, 1, 1);
            var step = _audioContext.sampleRate / TARGET_SAMPLE_RATE;

            _captureScriptNode.onaudioprocess = function(e) {
                if (!_isPlaying || !_worker || !_workerReady) return;
                var input = e.inputBuffer.getChannelData(0);
                for (var i = 0; i < input.length; i += step) {
                    var idx = Math.floor(i);
                    if (idx < input.length) {
                        _accumSamples.push(input[idx]);
                    }
                }
            };

            _captureSource.connect(_captureScriptNode);
            _captureScriptNode.connect(_audioContext.destination);

        } catch(e) {
            console.error('[audio-transcriber] 捕获初始化失败:', e);
            _updateStatus(_t('audioTranscriberInitFailed') + ' (' + e.message + ')');
            _stopTranscription();
            return;
        }

        // 启动 Worker 推理循环（必须发送 start 信号）
        _worker.postMessage({ type: 'start' });

        // 定时喂数据给 Worker
        if (_feedTimer) clearInterval(_feedTimer);
        _feedTimer = setInterval(function() {
            _doFeed();
        }, 2000);

        // 监听音频结束
        _externalAudioEl.addEventListener('ended', _onElementEnded);

        // 开始播放（镜像元素不会自动播放）
        if (_externalAudioEl.paused && _externalAudioEl.src && !_externalAudioEl.src.startsWith('blob:')) {
            _externalAudioEl.play().catch(function(err) {
                console.warn('[audio-transcriber] 镜像元素播放失败:', err);
            });
        }
    }

    function _onElementEnded() {
        // 刷剩余样本
        if (_accumSamples.length > 0) {
            var chunk = new Float32Array(_accumSamples);
            _accumSamples = [];
            try {
                _worker.postMessage({ type: 'audio', samples: chunk }, [chunk.buffer]);
            } catch(e) {
                _worker.postMessage({ type: 'audio', samples: chunk });
            }
        }
        _stopTranscription();
    }

    /** 根据当前播放位置，将新的音频数据喂给 Worker */
    function _doFeed() {
        if (_captureMode) {
            _doCaptureFeed();
            return;
        }
        if (!_isPlaying || !_audioContext || !_samples16k || !_worker || !_workerReady) return;

        var elapsed = _audioContext.currentTime - _playbackStartTime;
        if (elapsed <= 0) return;

        // 当前应该已经播放到的 16kHz 样本位置
        var current16kPos = Math.floor(elapsed * TARGET_SAMPLE_RATE);
        if (current16kPos > _samples16k.length) {
            current16kPos = _samples16k.length;
        }

        // 如果有新数据要喂
        if (current16kPos > _feedPosition) {
            var chunk = _samples16k.slice(_feedPosition, current16kPos);
            _feedPosition = current16kPos;

            // 发送给 Worker
            try {
                _worker.postMessage({ type: 'audio', samples: chunk }, [chunk.buffer]);
            } catch(e) {
                // Transferable 可能失败，重新尝试不带 transfer
                _worker.postMessage({ type: 'audio', samples: chunk });
            }
        }

        // 检查是否播放完毕
        if (_feedPosition >= _samples16k.length) {
            _stopPlayback();
        }
    }

    /** 捕获模式下，将累积的 PCM 喂给 Worker */
    function _doCaptureFeed() {
        if (!_isPlaying || !_worker || !_workerReady || _accumSamples.length === 0) return;

        var chunk = new Float32Array(_accumSamples);
        _accumSamples = [];

        try {
            _worker.postMessage({ type: 'audio', samples: chunk }, [chunk.buffer]);
        } catch(e) {
            _worker.postMessage({ type: 'audio', samples: chunk });
        }
    }

    function _stopPlayback() {
        if (_feedTimer) {
            clearInterval(_feedTimer);
            _feedTimer = null;
        }

        // 清理捕获模式资源
        if (_captureScriptNode) {
            _captureScriptNode.disconnect();
            _captureScriptNode = null;
        }
        if (_captureSource) {
            _captureSource.disconnect();
            _captureSource = null;
        }
        if (_externalAudioEl) {
            _externalAudioEl.removeEventListener('ended', _onElementEnded);
            _externalAudioEl._brCaptured = false;
            try { _externalAudioEl.pause(); } catch(e) {}
            _externalAudioEl = null;
        }
        // 清理镜像元素
        if (_mirrorElement) {
            _mirrorElement.remove();
            _mirrorElement = null;
        }
        _accumSamples = [];
        _captureMode = false;

        // 清理文件播放模式资源
        if (_sourceNode) {
            try { _sourceNode.stop(); } catch(e) {}
            _sourceNode = null;
        }

        if (_audioContext && _audioContext.state !== 'closed') {
            _audioContext.close().catch(function() {});
            _audioContext = null;
        }
    }

    function _stopTranscription() {
        _isPlaying = false;
        _stopPlayback();
        _originalArrayBuffer = null;

        // 通知 Worker 停止
        if (_worker) {
            try {
                _worker.postMessage({ type: 'stop' });
            } catch(e) {}
        }

        _feedPosition = 0;
        _playbackStartTime = 0;

        _updateStatus('');
        _setPlayBtnStart();
    }

    // ============ 工具函数 ============

    function _formatSize(bytes) {
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1048576).toFixed(1) + ' MB';
    }

    function _formatDuration(seconds) {
        if (!seconds || isNaN(seconds)) return '0:00';
        var m = Math.floor(seconds / 60);
        var s = Math.floor(seconds % 60);
        return m + ':' + (s < 10 ? '0' : '') + s;
    }

    // ============ 工具包下载状态公共接口 ============

    /**
     * 获取音频转文字工具包的下载+初始化状态
     * @returns {{ready: boolean, state: string, progress: number, error: string}}
     *   state: 'idle' | 'downloading' | 'ready' | 'error'
     *   progress: 0-100
     */
    window.getAudioTranscriberStatus = function() {
        return {
            ready: _workerReady,
            state: _downloadState,
            progress: _downloadProgress,
            error: _downloadError,
        };
    };

    /**
     * 直接初始化模型（下载 transformers.js + ONNX WASM + Whisper 模型）
     * 不打开 UI 面板，供设置面板调用
     * @returns {Promise<void>}
     */
    window.initAudioTranscriberModel = function() {
        _downloadState = 'downloading';
        _downloadProgress = 0;
        _downloadError = '';
        return _initWorker();
    };

    /**
     * 从外部 Audio 元素捕获 PCM 并转文字（用于 HLS 缓存播放，无法直接解码 TS 格式）
     * @param {HTMLAudioElement} audioEl - 正在播放/将要播放的 audio 元素
     * @param {string} name - 电台名
     */
    window.transcribeFromAudioElement = function(audioEl, name) {
        if (_overlay) return;
        _createUI();

        // 隐藏文件选择区域
        var selectArea = _overlay.querySelector('.at-file-select');
        if (selectArea) selectArea.style.display = 'none';

        _captureMode = true;
        _externalAudioEl = audioEl;
        _currentFile = { name: name, size: 0 };
        _fileInfoEl.textContent = '⏳ ' + name + ' — ' + _t('audioTranscriberDecoding');
        _setPlayBtnDisabled(_t('audioTranscriberDecoding'));
        _clearCaptions();
        _updateStatus('');

        // 自动启动转录（_startTranscription 检测 _captureMode 走捕获路径）
        _startTranscription();
    };

    console.log('[audio-transcriber.js] 已加载');
})();
