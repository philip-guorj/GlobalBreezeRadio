/**
 * recording-manager.js - 录音&下载文件管理器
 * 合并显示 BRRecordings（录音）和 BreezeRadioCache（下载缓存）
 * v3.4.1 - 音量稳定(RMS)、循环播放、导出文件（移除速度调整功能）
 */
(function() {
    'use strict';

    var DB_NAME = 'BRRecordings';
    var DB_VERSION = 1;
    var STORE_NAME = 'recordings';
    var MAX_AGE_DAYS = 7;

    var CACHE_DB_NAME = 'BreezeRadioCache';
    var CACHE_STORE_NAME = 'audioCache';

    var _db = null;

    // ============ 播放状态 ============
    var _currentRecId = null;   // 当前播放的录音ID
    var _currentAudio = null;   // 专用 Audio 对象
    var _currentRecUrl = null;  // Blob URL
    var _recAudioCtx = null;    // Web Audio API context for volume stabilization
    var _recGainNode = null;    // Gain node for volume control
    var _recSourceNode = null;  // MediaElementSourceNode
    var _recAnalyserNode = null; // AnalyserNode for RMS measurement
    var _recVolumeStabilizeInterval = null; // Interval ID for RMS-based gain adjustment

    var _playbackQueue = [];    // 当前播放队列（录音条目）
    var _queueIndex = -1;       // 当前在队列中的位置

    // ============ 录音音量稳定（RMS 动态增益） ============
    var REC_TARGET_RMS = 0.25;
    var REC_SMOOTH_FACTOR = 0.3;
    var REC_GAIN_MIN = 0.1;
    var REC_GAIN_MAX = 4.0;
    var REC_SILENCE_THRESHOLD = 0.001;
    var _recSmoothedGain = 1.0;
    var _recTimeDataArray = null;

    function _recCalcRMS() {
        if (!_recAnalyserNode || !_recTimeDataArray) return -1;
        _recAnalyserNode.getFloatTimeDomainData(_recTimeDataArray);
        var sum = 0, valid = 0;
        for (var i = 0; i < _recTimeDataArray.length; i++) {
            var sample = _recTimeDataArray[i];
            if (isNaN(sample)) continue;
            sum += sample * sample;
            valid++;
        }
        if (valid === 0) return -1;
        return Math.sqrt(sum / valid);
    }

    function _recVolumeUpdate() {
        if (!_recAudioCtx || !_recGainNode || !_recAnalyserNode) return;
        var rms = _recCalcRMS();
        if (rms < 0 || rms < REC_SILENCE_THRESHOLD) return;

        var adjustedTarget = REC_TARGET_RMS;
        if (rms < 0.12) {
            adjustedTarget = 0.5;
        } else if (rms < 0.2) {
            adjustedTarget = 0.4;
        }
        var targetGain = adjustedTarget / (rms + 1e-10);
        targetGain = Math.max(REC_GAIN_MIN, Math.min(REC_GAIN_MAX, targetGain));
        _recSmoothedGain += REC_SMOOTH_FACTOR * (targetGain - _recSmoothedGain);

        var savedVol = window.savedVolume != null ? window.savedVolume : 1.0;
        var finalGain = _recSmoothedGain * savedVol;
        _recGainNode.gain.setTargetAtTime(finalGain, _recAudioCtx.currentTime, 0.1);
    }

    function _startRecVolumeStabilization() {
        _stopRecVolumeStabilization();
        _recSmoothedGain = 1.0;
        _recVolumeStabilizeInterval = setInterval(_recVolumeUpdate, 100);
    }

    function _stopRecVolumeStabilization() {
        if (_recVolumeStabilizeInterval) {
            clearInterval(_recVolumeStabilizeInterval);
            _recVolumeStabilizeInterval = null;
        }
    }

    /**
     * 初始化 Web Audio API 用于录音音量稳定（含 AnalyserNode 做 RMS 测量）
     */
    function _initRecAudioContext(blobURL) {
        _stopRecAudioContext();

        try {
            _recAudioCtx = new (window.AudioContext || window.webkitAudioContext)();

            var audioEl = document.getElementById('_recTempAudio');
            if (!audioEl) {
                audioEl = document.createElement('audio');
                audioEl.id = '_recTempAudio';
                audioEl.style.display = 'none';
                document.body.appendChild(audioEl);
            }
            audioEl.src = blobURL;

            _recSourceNode = _recAudioCtx.createMediaElementSource(audioEl);

            // Audio 链: source → AnalyserNode → GainNode → destination
            _recAnalyserNode = _recAudioCtx.createAnalyser();
            _recAnalyserNode.fftSize = 512;
            _recTimeDataArray = new Float32Array(_recAnalyserNode.fftSize);

            _recGainNode = _recAudioCtx.createGain();

            _recSourceNode.connect(_recAnalyserNode);
            _recAnalyserNode.connect(_recGainNode);
            _recGainNode.connect(_recAudioCtx.destination);

            // 初始增益（用户音量）
            var savedVol = window.savedVolume != null ? window.savedVolume : 1.0;
            _recGainNode.gain.setValueAtTime(savedVol, _recAudioCtx.currentTime);

            // 启动 RMS 稳定
            _startRecVolumeStabilization();

            console.log('[recording-manager] 音量稳定(RMS)初始化成功');
            return true;
        } catch(e) {
            console.warn('[recording-manager] 音量稳定初始化失败，回退到普通播放:', e);
            _cleanupRecAudioContext();
            return false;
        }
    }

    function _cleanupRecAudioContext() {
        _stopRecVolumeStabilization();
        if (_recSourceNode) {
            try { _recSourceNode.disconnect(); } catch(e) {}
            _recSourceNode = null;
        }
        if (_recAnalyserNode) {
            try { _recAnalyserNode.disconnect(); } catch(e) {}
            _recAnalyserNode = null;
        }
        if (_recGainNode) {
            try { _recGainNode.disconnect(); } catch(e) {}
            _recGainNode = null;
        }
        if (_recAudioCtx) {
            _recAudioCtx.close().catch(function(){});
            _recAudioCtx = null;
        }
        _recTimeDataArray = null;
    }

    function _stopRecAudioContext() {
        _cleanupRecAudioContext();
    }

    // ============ 数据库 ============

    function openDB() {
        return new Promise(function(resolve, reject) {
            if (_db) { resolve(_db); return; }
            var request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = function(e) {
                var db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    var store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                    store.createIndex('stationId', 'stationId', { unique: false });
                    store.createIndex('createdAt', 'createdAt', { unique: false });
                }
            };

            request.onsuccess = function(e) { _db = e.target.result; resolve(_db); };
            request.onerror = function(e) { console.error('[recording-manager] DB open fail:', e); reject(e); };
        });
    }

    window.saveRecording = function(recording) {
        return openDB().then(function(db) {
            return new Promise(function(resolve, reject) {
                var tx = db.transaction(STORE_NAME, 'readwrite');
                var store = tx.objectStore(STORE_NAME);
                var data = {
                    id: recording.id || ('rec_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9)),
                    stationId: recording.stationId,
                    stationName: recording.stationName,
                    audioBlob: recording.audioBlob,
                    duration: recording.duration || 0,
                    createdAt: Date.now()
                };
                var request = store.put(data);
                request.onsuccess = function() { resolve(data.id); };
                request.onerror = function(e) { console.error('[recording-manager] save fail:', e); reject(e); };
            });
        });
    };

    window.getRecordings = function() {
        var allEntries = [];

        return openDB().then(function(db) {
            return new Promise(function(resolve, reject) {
                var tx = db.transaction(STORE_NAME, 'readonly');
                var store = tx.objectStore(STORE_NAME);
                var request = store.getAll();
                request.onsuccess = function(e) {
                    var recs = e.target.result || [];
                    recs.forEach(function(r) { allEntries.push(r); });
                    resolve();
                };
                request.onerror = function(e) { reject(e); };
            });
        }).then(function() {
            return new Promise(function(resolve, reject) {
                var req = indexedDB.open(CACHE_DB_NAME, 1);
                req.onupgradeneeded = function() {};
                req.onsuccess = function(e) {
                    var cacheDb = e.target.result;
                    try {
                        var tx = cacheDb.transaction(CACHE_STORE_NAME, 'readonly');
                        var store = tx.objectStore(CACHE_STORE_NAME);
                        var req2 = store.getAll();
                        req2.onsuccess = function(e2) {
                            var cached = e2.target.result || [];
                            cached.forEach(function(entry) {
                                allEntries.push({
                                    id: entry.stationId,
                                    stationId: entry.stationId,
                                    stationName: entry.name,
                                    favicon: entry.favicon || '',
                                    duration: entry.durationMs ? Math.round(entry.durationMs / 1000) : 0,
                                    createdAt: entry.cachedAt || 0,
                                    _fromCache: true,
                                    _cacheEntry: entry
                                });
                            });
                            resolve();
                        };
                        req2.onerror = function() { resolve(); };
                    } catch (e) {
                        resolve();
                    }
                };
                req.onerror = function() { resolve(); };
            });
        }).then(function() {
            allEntries.sort(function(a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
            return allEntries;
        });
    };

    window.deleteRecording = function(id, isCache) {
        if (isCache) {
            if (window.deleteCache) {
                var station = { id: id, url: '' };
                return Promise.resolve().then(function() {
                    return window.deleteCache(station);
                });
            }
            return Promise.resolve();
        }
        if (String(id) === String(_currentRecId)) _stopCurrentRec();
        return openDB().then(function(db) {
            return new Promise(function(resolve, reject) {
                var tx = db.transaction(STORE_NAME, 'readwrite');
                var store = tx.objectStore(STORE_NAME);
                var request = store.delete(id);
                request.onsuccess = function() { resolve(); };
                request.onerror = function(e) { console.error('[recording-manager] delete fail:', e); reject(e); };
            });
        });
    };

    window.cleanupOldRecordings = function() {
        return openDB().then(function(db) {
            return new Promise(function(resolve, reject) {
                var cutoff = Date.now() - (MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
                var tx = db.transaction(STORE_NAME, 'readwrite');
                var store = tx.objectStore(STORE_NAME);
                var index = store.index('createdAt');
                var range = IDBKeyRange.upperBound(cutoff);
                var request = index.openCursor(range);
                var count = 0;
                request.onsuccess = function(e) {
                    var cursor = e.target.result;
                    if (cursor) {
                        if (String(cursor.value.id) === String(_currentRecId)) _stopCurrentRec();
                        cursor.delete();
                        count++;
                        cursor.continue();
                    } else {
                        resolve(count);
                    }
                };
                request.onerror = function(e) { console.error('[recording-manager] cleanup fail:', e); reject(e); };
            });
        });
    };

    // ============ 播放控制 ============

    function _stopCurrentRec() {
        _stopRecVolumeStabilization();
        if (_currentAudio) {
            _currentAudio.pause();
            _currentAudio.src = '';
            _currentAudio.load();
            _currentAudio = null;
        }
        if (_currentRecUrl) {
            URL.revokeObjectURL(_currentRecUrl);
            _currentRecUrl = null;
        }
        _stopRecAudioContext();
        if (window.stopCachePlayer) window.stopCachePlayer();
        if (_currentRecId) {
            _updateRecUI(_currentRecId, '');
            _currentRecId = null;
        }
        _queueIndex = -1;
    }

    function _updateRecUI(id, state) {
        document.querySelectorAll('.recording-item').forEach(function(el) {
            el.classList.remove('playing', 'paused');
        });
        if (id && state) {
            var item = document.querySelector('.recording-item[data-id="' + id + '"]');
            if (item) {
                item.classList.add(state);
                var btn = item.querySelector('.rec-play-btn');
                if (btn) btn.textContent = (state === 'playing') ? '⏸' : '▶';
            }
        }
    }

    function _playNextRecording() {
        if (_playbackQueue.length === 0) return;
        _queueIndex++;
        if (_queueIndex >= _playbackQueue.length) {
            _stopCurrentRec();
            return;
        }
        var nextRec = _playbackQueue[_queueIndex];
        if (nextRec) {
            window.playRecording(nextRec.id);
        }
    }

    window.playRecording = function(id) {
        if (_currentAudio) _stopCurrentRec();

        var cachePlayer = document.getElementById('cachePlayer');
        if (String(_currentRecId) === String(id) && cachePlayer && !cachePlayer.paused) {
            cachePlayer.pause();
            _updateRecUI(id, 'paused');
            return;
        }
        if (String(_currentRecId) === String(id) && cachePlayer && cachePlayer.paused && cachePlayer.src) {
            cachePlayer.play().catch(function(err) {
                console.error('[recording-manager] resume cache fail:', err);
            });
            _updateRecUI(id, 'playing');
            return;
        }

        if (String(_currentRecId) === String(id) && _currentAudio) {
            if (_currentAudio.paused) {
                _currentAudio.play().catch(function(err) {
                    console.error('[recording-manager] resume fail:', err);
                });
                _updateRecUI(id, 'playing');
            } else {
                _currentAudio.pause();
                _updateRecUI(id, 'paused');
            }
            return;
        }

        _stopCurrentRec();
        if (window.stopCachePlayer) window.stopCachePlayer();

        window.getRecordings().then(function(recordings) {
            var rec = recordings.find(function(r) { return String(r.id) === String(id); });
            if (!rec) {
                console.warn('[recording-manager] recording not found:', id);
                return;
            }

            if (rec._fromCache) {
                _currentRecId = id;
                var station = {
                    id: rec.stationId,
                    name: rec.stationName,
                    url: (rec._cacheEntry && rec._cacheEntry.url) || '',
                    url_resolved: (rec._cacheEntry && rec._cacheEntry.url_resolved) || ''
                };
                window.playCacheStation(station, true).then(function() {
                    _updateRecUI(id, 'playing');
                }).catch(function(err) {
                    console.error('[recording-manager] playCacheStation fail:', err);
                    _stopCurrentRec();
                    if (window.showToast) {
                        window.showToast('播放失败', 'error', 3000);
                    }
                });
                return;
            }

            if (!rec.audioBlob) {
                console.warn('[recording-manager] recording has no blob:', id);
                return;
            }

            _buildPlaybackQueue(recordings);

            try {
                _currentRecId = id;
                _currentRecUrl = URL.createObjectURL(rec.audioBlob);

                // 尝试用 Web Audio API 播放（带音量稳定和RMS）
                var useStabilized = _initRecAudioContext(_currentRecUrl);

                if (useStabilized) {
                    var tempAudio = document.getElementById('_recTempAudio');
                    if (tempAudio) {
                        tempAudio.play().then(function() {
                            _currentAudio = tempAudio;
                            _updateRecUI(id, 'playing');
                        }).catch(function(err) {
                            console.error('[recording-manager] web audio play fail:', err);
                            _cleanupRecAudioContext();
                            _fallbackPlayRecording(rec, id);
                        });
                        tempAudio.onended = function() {
                            _playNextRecording();
                        };
                        tempAudio.onerror = function() {
                            _stopCurrentRec();
                            if (window.showToast) {
                                window.showToast('音频播放出错', 'error', 3000);
                            }
                        };
                    } else {
                        _fallbackPlayRecording(rec, id);
                    }
                } else {
                    _fallbackPlayRecording(rec, id);
                }
            } catch (e) {
                console.error('[recording-manager] play error:', e);
                _stopCurrentRec();
            }
        }).catch(function(err) {
            console.error('[recording-manager] fetch recordings for play fail:', err);
        });
    };

    function _fallbackPlayRecording(rec, id) {
        _currentRecUrl = URL.createObjectURL(rec.audioBlob);
        _currentAudio = new Audio(_currentRecUrl);
        _currentAudio.play().then(function() {
            _updateRecUI(id, 'playing');
        }).catch(function(err) {
            console.error('[recording-manager] play fail:', err);
            _stopCurrentRec();
            if (window.showToast) {
                window.showToast('播放失败，音频可能已损坏', 'error', 3000);
            }
        });
        _currentAudio.onended = function() {
            _playNextRecording();
        };
        _currentAudio.onerror = function() {
            _stopCurrentRec();
            if (window.showToast) {
                window.showToast('音频播放出错', 'error', 3000);
            }
        };
    }

    function _buildPlaybackQueue(recordings) {
        _playbackQueue = [];
        recordings.forEach(function(r) {
            if (!r._fromCache && r.audioBlob) {
                _playbackQueue.push(r);
            }
        });
        if (_currentRecId) {
            for (var i = 0; i < _playbackQueue.length; i++) {
                if (String(_playbackQueue[i].id) === String(_currentRecId)) {
                    _queueIndex = i;
                    break;
                }
            }
            if (_queueIndex < 0) _queueIndex = 0;
        } else {
            _queueIndex = 0;
        }
    }

    // ============ 导出 ============

    window.exportRecording = function(id, isCache) {
        if (isCache) {
            var req = indexedDB.open(CACHE_DB_NAME, 1);
            req.onsuccess = function(e) {
                var cacheDb = e.target.result;
                try {
                    var tx = cacheDb.transaction(CACHE_STORE_NAME, 'readonly');
                    var store = tx.objectStore(CACHE_STORE_NAME);
                    var getReq = store.get(id);
                    getReq.onsuccess = function() {
                        var entry = getReq.result;
                        if (!entry) {
                            if (window.showToast) window.showToast(_t('recCacheDataUnavailable') || '缓存数据不可用', 'error', 3000);
                            return;
                        }
                        if (entry.blob) {
                            _downloadBlob(entry.blob, (entry.name || 'audio') + '.webm');
                        } else if (entry.segments && entry.segments.length > 0) {
                            var totalLen = entry.segments.reduce(function(s, b) { return s + b.byteLength; }, 0);
                            var merged = new Uint8Array(totalLen);
                            var offset = 0;
                            entry.segments.forEach(function(seg) {
                                merged.set(new Uint8Array(seg), offset);
                                offset += seg.byteLength || seg.length;
                            });
                            _downloadBlob(new Blob([merged], { type: 'audio/webm' }), (entry.name || 'audio') + '.webm');
                        } else {
                            if (window.showToast) window.showToast(_t('recExportNotSupported') || '该缓存暂不支持导出', 'warning', 3000);
                        }
                    };
                    getReq.onerror = function() {
                        if (window.showToast) window.showToast(_t('recReadCacheFailed') || '读取缓存失败', 'error', 3000);
                    };
                } catch(e) {
                    if (window.showToast) window.showToast(_t('recReadCacheError') || '无法读取缓存', 'error', 3000);
                }
            };
            req.onerror = function() {
                if (window.showToast) window.showToast(_t('recDbOpenFailed') || '打开数据库失败', 'error', 3000);
            };
            return;
        }

        openDB().then(function(db) {
            return new Promise(function(resolve, reject) {
                var tx = db.transaction(STORE_NAME, 'readonly');
                var store = tx.objectStore(STORE_NAME);
                var getReq = store.get(id);
                getReq.onsuccess = function() {
                    var rec = getReq.result;
                    if (!rec || !rec.audioBlob) {
                        if (window.showToast) window.showToast('录音数据不可用', 'error', 3000);
                        resolve();
                        return;
                    }
                    var dateStr = new Date(rec.createdAt).toISOString().slice(0,10);
                    var filename = (rec.stationName || 'recording') + '_' + dateStr + '.webm';
                    _downloadBlob(rec.audioBlob, filename);
                    resolve();
                };
                getReq.onerror = function() {
                    if (window.showToast) window.showToast('读取录音失败', 'error', 3000);
                    resolve();
                };
            });
        });
    };

    function _downloadBlob(blob, filename) {
        // Android 原生下载：blob → base64 → Java → Downloads/RadioPWA/
        if (window.RadioPlayer && window.RadioPlayer.downloadBase64) {
            var reader = new FileReader();
            reader.onload = function(e) {
                var base64 = e.target.result;
                window.RadioPlayer.downloadBase64(base64, filename);
            };
            reader.readAsDataURL(blob);
            if (window.showToast) {
                window.showToast('开始导出: ' + filename, 'info', 2000);
            }
            return;
        }
        // fallback: Blob URL 下载
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        if (window.showToast) {
            window.showToast('开始导出: ' + filename, 'info', 2000);
        }
    }

    // ============ 删除确认 ============

    window.deleteRecordingConfirm = function(id, isCache) {
        var msg = isCache ? (_t('recConfirmDeleteCache') || '确定删除此下载缓存？') : (_t('recConfirmDelete') || '确定删除此录音？');
        if (confirm(msg)) {
            if (String(id) === String(_currentRecId)) _stopCurrentRec();
            window.deleteRecording(id, isCache).then(function() {
                window.refreshRecordings();
                if (window.loadCacheMap) window.loadCacheMap();
                if (window.showToast) {
                    window.showToast(isCache ? (_t('recCacheDeleted') || '缓存已删除') : (_t('recDeleted') || '录音已删除'), 'info', 2000);
                }
            }).catch(function(err) {
                console.error('[recording-manager] delete confirm fail:', err);
                if (window.showToast) window.showToast(_t('recDeleteFailed') || '删除失败', 'error', 3000);
            });
        }
    };

    // ============ 刷新列表 ============

    window.refreshRecordings = function() {
        var _t = window.t || function(k) { return k; };
        window.getRecordings().then(function(recordings) {
            var listEl = document.getElementById('recordingList');
            var emptyEl = document.getElementById('recordingEmpty');
            var countEl = document.getElementById('recordingCount');

            if (!listEl) return;

            window.cleanupOldRecordings().then(function(cleaned) {
                if (cleaned > 0) return window.getRecordings();
                return recordings;
            }).then(function(finalRecordings) {
                if (countEl) countEl.textContent = (_t('recCount') || '{0} 个文件').replace('{0}', finalRecordings.length);

                if (finalRecordings.length === 0) {
                    listEl.style.display = 'none';
                    if (emptyEl) emptyEl.style.display = 'block';
                    return;
                }

                listEl.style.display = '';
                if (emptyEl) emptyEl.style.display = 'none';

                var html = '';
                finalRecordings.forEach(function(rec) {
                    var isCache = !!rec._fromCache;
                    var date = new Date(rec.createdAt);
                    var dateStr = date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
                    var timeStr = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
                    var durationStr = rec.duration > 0 ? _formatDuration(rec.duration) : '';
                    var isPlaying = (String(rec.id) === String(_currentRecId) && _currentAudio && !_currentAudio.paused);
                    var isPaused = (String(rec.id) === String(_currentRecId) && _currentAudio && _currentAudio.paused);
                    var itemClass = 'recording-item' + (isCache ? ' cache-item' : '');
                    if (isPlaying) itemClass += ' playing';
                    if (isPaused) itemClass += ' paused';
                    var playIcon = isPlaying ? '⏸' : '▶';
                    var iconText = isCache ? '📥' : '🎵';
                    var deleteFn = isCache
                        ? "deleteRecordingConfirm('" + rec.id + "',true)"
                        : "deleteRecordingConfirm('" + rec.id + "')";
                    var exportFn = isCache
                        ? "exportRecording('" + rec.id + "',true)"
                        : "exportRecording('" + rec.id + "')";
                    var label = isCache ? (_escapeHtml(rec.stationName || _t('recUnknownStation') || '未知电台') + ' <span class="rec-badge">' + (_t('recBadgeCache') || '缓存') + '</span>') : _escapeHtml(rec.stationName || _t('recUnknownStation') || '未知电台');

                    // Build onclick attributes cleanly
                    var playOnclick = "playRecording('" + rec.id + "')";
                    var exportTitle = isCache ? (_t('recSaveToFile') || '保存到文件') : (_t('recExportFile') || '导出文件');
                    var delTitle = _t('recDeleteBtn') || '删除';
                    var playBtnTitle = _t('recPlayPauseBtn') || '播放/暂停';

                    html += '<div class="' + itemClass + '" data-id="' + rec.id + '">'
                        + '<div class="recording-icon">' + iconText + '</div>'
                        + '<div class="recording-info">'
                        + '<div class="recording-name">' + label + '</div>'
                        + '<div class="recording-duration">' + dateStr + ' ' + timeStr + (durationStr ? ' · ' + durationStr : '') + '</div>'
                        + '</div>'
                        + '<div class="recording-actions">'
                        + '<button class="recording-action-btn rec-play-btn" onclick="' + playOnclick + '" title="' + playBtnTitle + '">' + playIcon + '</button>'
                        + '<button class="recording-action-btn rec-export-btn" onclick="' + exportFn + '" title="' + exportTitle + '">💾</button>'
                        + '<button class="recording-action-btn rec-del-btn" onclick="' + deleteFn + '" title="' + delTitle + '">🗑</button>'
                        + '</div>'
                        + '</div>';
                });

                listEl.innerHTML = html;
            });
        }).catch(function(err) {
            console.error('[recording-manager] refresh fail:', err);
        });
    };

    // ============ 工具函数 ============

    function _formatDuration(seconds) {
        var min = Math.floor(seconds / 60);
        var sec = Math.floor(seconds % 60);
        return min + ':' + (sec < 10 ? '0' : '') + sec;
    }

    function _escapeHtml(str) {
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // 初始化：清理过期录音
    window.cleanupOldRecordings().catch(function(err) {
        console.warn('[recording-manager] init cleanup fail:', err);
    });

    console.log('[recording-manager] 模块加载完成 v3.4.1');
})();
