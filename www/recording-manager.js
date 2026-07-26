/**
 * recording-manager.js — 下载管理页
 * 职责：展示 BR_Cache 中的已缓存条目，支持播放、删除、导出MP3、停止下载
 * 依赖：cache-system.js（playCacheStation, deleteCache, deleteCacheById, stopCaching, _brCachingStations, showToast）
 */

let _dlBlob = null;
let _dlActive = null; // 当前播放的 cacheId
let _dlAnimating = false;
let _dlAnimId = 0;
let _refreshTimer = null;
let _batchMode = false;
let _selectedIds = new Set();
let _batchFilter = 'date'; // 'date' | 'station'

// ============ 页面入口（带防抖）============
function refreshRecordings() {
    if (_refreshTimer) clearTimeout(_refreshTimer);
    _refreshTimer = setTimeout(_doRefreshRecordings, 300);
}

async function _doRefreshRecordings() {
    var _t = window.t || function(k) { return k; };
    const list = document.getElementById('recordingList');
    const empty = document.getElementById('recordingEmpty');
    const title = document.getElementById('recordingTitle');
    if (!list) return;

    // 读取缓存条目（从 IndexedDB 获取所有条目，支持多次下载）
    let entries = [];
    try {
        entries = await _readCacheEntries();
    } catch (e) {
        console.warn('[download-mgr] 读取缓存失败:', e);
    }

    // 正在下载中的项（从 _brCachingStations 获取，它是普通对象不是Map）
    const downloading = [];
    if (window._brCachingStations) {
        for (const [id, info] of Object.entries(window._brCachingStations)) {
            downloading.push({ id, ...info });
        }
    }

    // 已完成 = 缓存中存在且没有在下载中（用 cacheId 匹配，支持多段下载独立显示）
    // 兼容 legacy 无 cacheId 的 entry，回退到 stationId
    const downloadingIds = new Set(downloading.map(d => d.id));
    const completed = entries.filter(function(e) {
        if (!e.cachedAt) return false;
        var matchId = e.cacheId || e.stationId;
        return !downloadingIds.has(matchId);
    });

    // 更新标题计数
    const total = downloading.length + completed.length;
    if (title) title.textContent = `下载管理 · ${total}`;
    const cntEl = document.getElementById('recordingCount');
    if (cntEl) {
        const batchLabel = _batchMode ? (typeof _t === 'function' ? _t('exitBatch') : '退出批量') : (typeof _t === 'function' ? _t('batchManage') : '批量管理');
        cntEl.innerHTML = `${total} 个文件 <button class="recording-batch-toggle${_batchMode ? ' recording-batch-toggle--active' : ''}" onclick="_toggleBatchMode()">${batchLabel}</button>`;
    }

    // 空态
    if (total === 0) {
        list.innerHTML = '';
        if (empty) empty.style.display = 'block';
        _updateNavDownloadCount();
        return;
    }
    if (empty) empty.style.display = 'none';

    // 计算总大小
    let totalSize = 0;
    for (const e of completed) totalSize += (e.size || 0);

    // 检查当前播放状态
    const currentAudio = document.getElementById('cachePlayer');
    const currentPlayingCacheId = currentAudio ? currentAudio.dataset.cacheId : null;
    const isCurrentPlaying = currentAudio && !currentAudio.paused;

    let html = '';

    // --- 下载中 ---
    if (downloading.length > 0) {
        html += `<div class="recording-section-header">⚡ 下载中 (${downloading.length})</div>`;
        for (const dl of downloading) {
            const p = window._brCacheProgress && window._brCacheProgress.get(dl.id);
            const pctNum = p && p.total ? (p.downloaded / p.total * 100) : 0;
            const pct = pctNum.toFixed(1);
            const eta = p && p.remaining ? _formatEta(p.remaining) : '--:--';
            const dlName = dl.name || dl.stationName || '未知电台';
            // 片段进度信息
            const segInfo = p && p.segmentInfo;
            const segText = (segInfo && segInfo.total > 1) ? ` · 片段 ${segInfo.current}/${segInfo.total}` : '';
            html += `
            <div class="recording-item" data-station-id="${dl.id}">
                <div class="recording-item-content" title="${dlName}">
                    <div class="recording-item-info">
                        <div class="recording-item-title">⚡ ${dlName}</div>
                        <div class="recording-item-meta">
                            ${dl.durationMs ? Math.round(dl.durationMs / 60000) : ''}分钟${segText} · 剩余 ${eta}
                        </div>
                        <div class="dl-progress-wrapper">
                            <div class="dl-progress-bar"><div class="dl-progress-fill" style="width:${pct}%"></div></div>
                            <span class="dl-progress-pct">${Math.round(pctNum)}%</span>
                        </div>
                    </div>
                </div>
                <div class="recording-item-actions">
                    <button class="recording-action-btn" onclick="event.stopPropagation(); _confirmStopDownload('${dl.id}', '${dlName.replace(/'/g, "\\'")}')" title="停止下载">⏹</button>
                </div>
            </div>`;
        }
    }

    // --- 批量模式筛选栏 ---
    if (_batchMode && completed.length > 0) {
        const dates = new Map();
        const stations = new Map();
        for (const entry of completed) {
            const d = entry.cachedAt ? new Date(entry.cachedAt).toLocaleDateString() : '';
            if (d) dates.set(d, (dates.get(d) || 0) + 1);
            const n = entry.name || entry.stationName || entry.stationId;
            stations.set(n, (stations.get(n) || 0) + 1);
        }
        html += `<div class="recording-batch-filter">`;
        html += `<div class="recording-batch-filter-row">`;
        html += `<span class="recording-batch-filter-label">${typeof _t === 'function' ? _t('filterByDate') : '按日期'}</span>`;
        for (const [date, cnt] of dates) {
            const sel = _batchFilter === 'date' ? '' : '';
            html += `<button class="recording-batch-chip" onclick="_selectByDate('${date}')">${date} (${cnt})</button>`;
        }
        html += `</div>`;
        html += `<div class="recording-batch-filter-row">`;
        html += `<span class="recording-batch-filter-label">${typeof _t === 'function' ? _t('filterByStation') : '按电台'}</span>`;
        for (const [name, cnt] of stations) {
            const safeN = name.replace(/'/g, "\\'");
            html += `<button class="recording-batch-chip" onclick="_selectByStation('${safeN}')">${name} (${cnt})</button>`;
        }
        html += `</div>`;
        html += `</div>`;
    }

    // --- 已完成 ---
    const selLabel = _batchMode ? ` · ${(_selectedIds.size)} 已选` : '';
    html += `<div class="recording-section-header">📦 已完成 (${completed.length})${totalSize > 0 ? ' · ' + _formatSize(totalSize) : ''}${selLabel}</div>`;

    for (const entry of completed) {
        const cacheId = entry.cacheId || entry.stationId;
        const rId = entry.stationId;
        const sName = entry.name || entry.stationName || rId;
        const mins = entry.durationMs ? Math.round(entry.durationMs / 60000) : '?';
        const sizeStr = _formatSize(entry.size || 0);
        const dateStr = entry.cachedAt ? _formatDate(new Date(entry.cachedAt).toISOString()) : '';
        const isActive = currentPlayingCacheId === cacheId && isCurrentPlaying;
        const isSelected = _selectedIds.has(cacheId);

        const checkbox = _batchMode ? `<div class="recording-batch-check${isSelected ? ' recording-batch-check--on' : ''}" onclick="event.stopPropagation(); _toggleBatchSelect('${cacheId}')">${isSelected ? '✓' : ''}</div>` : '';

        html += `
        <div class="recording-item${isActive ? ' recording-item--active' : ''}${isSelected ? ' recording-item--selected' : ''}" data-cache-id="${cacheId}" data-station-id="${rId}" ${_batchMode ? `onclick="_toggleBatchSelect('${cacheId}')"` : ''}>
            ${checkbox}
            <div class="recording-item-content" title="${sName}">
                <div class="recording-item-info">
                    <div class="recording-item-title">📦 ${sName}</div>
                    <div class="recording-item-meta">${dateStr}${dateStr ? ' · ' : ''}${mins}分钟 · ${sizeStr}</div>
                </div>
            </div>
            ${_batchMode ? '' : `<div class="recording-item-actions">
                <button class="recording-action-btn" onclick="event.stopPropagation(); _playDownload('${cacheId}', '${rId}')" title="${isActive ? '暂停' : '播放'}">${isActive ? '⏸' : '▶️'}</button>
                <button class="recording-action-btn" onclick="event.stopPropagation(); _exportDownload('${cacheId}', '${rId}')" title="导出MP3">💾</button>
                <button class="recording-action-btn recording-action-btn--danger" onclick="event.stopPropagation(); _confirmDeleteDownload('${cacheId}', '${rId}', '${sName.replace(/'/g, "\\'")}')" title="删除">🗑️</button>
            </div>`}
        </div>`;
    }

    // --- 批量操作底栏 ---
    if (_batchMode && completed.length > 0) {
        const allSelected = _selectedIds.size === completed.length;
        const delLabel = _t('deleteSelected');
        const expLabel = _t('exportSelected');
        const selAllLabel = allSelected ? _t('deselectAll') : _t('selectAll');
        const hasSel = _selectedIds.size > 0;
        const disCls = hasSel ? '' : ' recording-batch-bar-btn--disabled';
        html += `<div class="recording-batch-bar">
            <button class="recording-batch-bar-btn" onclick="_toggleSelectAll()">${selAllLabel}</button>
            <button class="recording-batch-bar-btn${disCls}" onclick="_clearBatchSelection()">清除选择</button>
            <button class="recording-batch-bar-btn${disCls}" onclick="_batchPlaySelected()">▶ 批量播放</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--exp${disCls}" onclick="_batchExportSelected()">💾 ${expLabel}${hasSel ? ' (' + _selectedIds.size + ')' : ''}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--del${disCls}" onclick="_confirmBatchDelete()">🗑️ ${delLabel}${hasSel ? ' (' + _selectedIds.size + ')' : ''}</button>
        </div>`;
    }

    list.innerHTML = html;
    _updateNavDownloadCount();
}

// ============ 操作函数 ============

function _stopDownloadById(stationId) {
    if (!stationId) return;
    const cs = window._brCachingStations;
    if (!cs || !cs[stationId]) return;
    const entry = cs[stationId];
    if (entry.controller) {
        entry.controller._stoppedByUser = true;
        entry.controller.abort();
    }
    if (entry.chunks) entry.chunks.length = 0;
    delete cs[stationId];
    if (window._brCacheProgress) window._brCacheProgress.delete(stationId);
    if (typeof showToast === 'function') showToast('下载已停止');
    setTimeout(refreshRecordings, 300);
}

// 停止下载确认对话框
function _confirmStopDownload(stationId, stationName) {
    if (!stationId) return;
    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    const safeName = (stationName || '未知电台').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    overlay.innerHTML = `
        <div class="br-confirm">
            确定要停止下载 <strong>${safeName}</strong> 吗？<br>已下载的部分将被清除。
            <div class="confirm-btns">
                <button class="confirm-no">取消</button>
                <button class="confirm-yes">停止</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('.confirm-no').onclick = () => overlay.remove();
    overlay.querySelector('.confirm-yes').onclick = () => {
        overlay.remove();
        _stopDownloadById(stationId);
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

// 播放/暂停已下载的电台（乒乓切换）
async function _playDownload(cacheId, stationId) {
    if (!cacheId) return;
    
    // 检查是否正在播放该缓存（乒乓切换）
    var currentAudio = document.getElementById('cachePlayer');
    if (currentAudio && !currentAudio.paused) {
        var currentPlayingCacheId = currentAudio.dataset.cacheId;
        if (currentPlayingCacheId === cacheId) {
            currentAudio.pause();
            _dlActive = null;
            showToast('已暂停');
            refreshRecordings();
            return;
        }
    }
    
    // 从 IndexedDB 获取指定 cacheId 的条目
    var entry = await _getCacheEntryByCacheId(cacheId);
    if (!entry) { showToast('缓存数据未找到'); return; }
    
    // 暂停电台播放
    var _mainAudio = document.getElementById('audioPlayer');
    if (_mainAudio && !_mainAudio.paused) { _mainAudio.pause(); }
    
    var player = document.getElementById('cachePlayer');
    if (!player) return;
    
    // 停止 cachePlayer 上旧的 HLS 实例
    if (player._hls) {
        player._hls.destroy();
        player._hls = null;
    }
    
    _dlActive = cacheId;
    player._currentCacheId = cacheId;
    
    // 初始化 WebAudio gain（在 play 之前确保准确）
    if (_ensureCacheGain()) _applyCacheGain(entry);
    _applyPlayerSpeed(_playerSpeedVal);

    // 获取 segments（兼容 segmentData ArrayBuffer[] 和旧 segments Blob[]）
    var _hlsSegments = null;
    if (entry.type === 'hls') {
        if (entry.segmentData && entry.segmentData.length > 0) {
            _hlsSegments = entry.segmentData.map(function(buf) {
                return new Blob([buf], { type: 'video/MP2T' });
            });
        } else if (entry.segments && entry.segments.length > 0) {
            _hlsSegments = entry.segments;
        }
    }
    if (entry.type === 'hls' && _hlsSegments && _hlsSegments.length > 0) {
        // HLS 缓存：生成 blob URL 播放
        try {
            const segUrls = _hlsSegments.map(function(seg) {
                return URL.createObjectURL(seg);
            });
            const m3u8Lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:5', '#EXT-X-MEDIA-SEQUENCE:0'];
            _hlsSegments.forEach(function(_, i) {
                m3u8Lines.push('#EXTINF:5.0,');
                m3u8Lines.push(segUrls[i]);
            });
            m3u8Lines.push('#EXT-X-ENDLIST');
            const m3u8Blob = new Blob([m3u8Lines.join('\n')], { type: 'application/vnd.apple.mpegurl' });
            const m3u8Url = URL.createObjectURL(m3u8Blob);
            
            if (window.Hls && window.Hls.isSupported()) {
                const hls = new window.Hls({ enableWorker: false, lowLatencyMode: false });
                hls.loadSource(m3u8Url);
                hls.attachMedia(player);
                hls.on(window.Hls.Events.MANIFEST_PARSED, function() {
                    player.play().catch(function(e) {
                        console.error('HLS 播放失败:', e);
                        showToast('播放失败');
                    });
                });
                player._hls = hls;
            } else {
                player.src = m3u8Url;
                player.play().catch(function(e) {
                    console.error('播放失败:', e);
                    showToast('播放失败');
                });
            }
            // 存储清理引用
            player._currentBlobUrl = m3u8Url;
            player._currentSegUrls = segUrls;
        } catch (e) {
            console.error('HLS 缓存播放失败:', e);
            showToast('播放失败');
        }
    } else if (entry.blob || entry.audioData) {
        // direct: 直接用 blob（兼容 audioData ArrayBuffer 和旧 blob）
        var _playBlob = entry.audioData instanceof ArrayBuffer ? new Blob([entry.audioData], { type: 'audio/mpeg' }) : entry.blob;
        if (!_playBlob) {
            showToast('缓存数据为空');
            return;
        }
        if (player._currentBlobUrl) {
            URL.revokeObjectURL(player._currentBlobUrl);
        }
        const blobUrl = URL.createObjectURL(_playBlob);
        player._currentBlobUrl = blobUrl;
        player.src = blobUrl;
        player.play().catch(function(e) {
            console.error('播放失败:', e);
            showToast('播放失败');
        });
    } else {
        showToast('缓存数据为空');
        return;
    }
    
    // 设置迷你播放栏（存储完整 entry 以保留 gain_db 等信息）
    if (entry) {
        _playerQueue = [entry];
        _playerCurrentIndex = 0;
        _renderPlayerBar(entry);
    }

    // 暂停/结束事件（仅播放栏未启用时触发）
    player.dataset.cacheId = cacheId;
    player.addEventListener('pause', function onPause() {
        if (player.dataset.cacheId === cacheId && !_playerBarVisible) {
            _dlActive = null;
            refreshRecordings();
        }
        player.removeEventListener('pause', onPause);
    });
    player.addEventListener('ended', function onEnd() {
        if (player.dataset.cacheId === cacheId && !_playerBarVisible) {
            _dlActive = null;
            refreshRecordings();
        }
        player.removeEventListener('ended', onEnd);
    });
    
    showToast('▶ ' + (entry.name || '播放中'));
    setTimeout(refreshRecordings, 100);
}

function _confirmDeleteDownload(cacheId, stationId, name) {
    if (!cacheId) return;
    var _t = window.t || function(k) { return k; };
    const safeName = (name || stationId || '未知').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            ${_t('confirmDeletePrefix') || '确定要删除 '}<strong>${safeName}</strong>${_t('confirmDeleteSuffix') || ' 的缓存片段吗？'}<br>${_t('deleteWarning') || '此操作不可恢复。'}
            <div class="confirm-btns">
                <button class="confirm-no">${_t('cancel') || '取消'}</button>
                <button class="confirm-yes">${_t('deleteBtn') || '删除'}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('.confirm-no').onclick = () => overlay.remove();
    overlay.querySelector('.confirm-yes').onclick = () => {
        overlay.remove();
        _doDeleteDownload(cacheId, stationId, name);
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

async function _doDeleteDownload(cacheId, stationId, name) {
    if (!cacheId) return;
    
    // 优先使用 deleteCacheById 删除单个片段
    if (typeof window.deleteCacheById === 'function') {
        await window.deleteCacheById(cacheId);
    } else if (typeof window.deleteCache === 'function') {
        // 降级：删除整个 stationId 的所有缓存
        await window.deleteCache({ id: stationId, name: name || stationId });
    }
    
    // 如果删除的是当前播放的，停止播放
    if (_dlActive === cacheId) {
        _dlActive = null;
        const audio = document.getElementById('cachePlayer');
        if (audio && !audio.paused) {
            audio.pause();
        }
    }
    
    setTimeout(refreshRecordings, 300);
}

async function _exportDownload(cacheId, stationId) {
    const entry = await _getCacheEntryByCacheId(cacheId);
    if (!entry) { showToast('缓存数据未找到'); return; }

    const sName = entry.name || entry.stationName || stationId;
    // 文件名：电台名(10字截断)_开始时间_时长.mp3
    const truncatedName = sName.length > 10 ? sName.substring(0, 10) : sName;
    const startTime = entry.cachedAt ? new Date(entry.cachedAt) : new Date();
    const timeStr = _formatTimeForFilename(startTime);
    const durationMin = entry.durationMs ? Math.round(entry.durationMs / 60000) : 0;
    const durationStr = durationMin > 0 ? `_${durationMin}min` : '';
    const fileName = `${truncatedName}_${timeStr}${durationStr}.mp3`;
    
    showToast('正在准备导出...');

    try {
        let blob = _blobFromCacheEntry(entry);

        // 兜底：如果 _getCacheEntryByCacheId 返回的条目不完整，从 IndexedDB 重读
        if (!blob) {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('BreezeRadioCache', window.CACHE_DB_VERSION || 2);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const tx = db.transaction(['audioCache'], 'readonly');
            const store = tx.objectStore('audioCache');
            const fullEntry = await new Promise((resolve, reject) => {
                const req = store.get(cacheId);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            blob = _blobFromCacheEntry(fullEntry);
            if (!blob) { showToast('缓存数据为空'); return; }
        }

        await _downloadBlob(blob, fileName);
        showToast('已开始下载: ' + fileName);
    } catch (e) {
        showToast('导出失败: ' + e.message);
    }
}

// ============ IndexedDB 读取 ============

function _idbGet(store, key) {
    return new Promise((resolve, reject) => {
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function _readCacheEntries() {
    const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('BreezeRadioCache', window.CACHE_DB_VERSION || 2); // 与 cache-system.js 保持一致
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

    const tx = db.transaction(['audioCache'], 'readonly');
    const store = tx.objectStore('audioCache');

    const all = await new Promise((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });

    db.close();
    return all;
}

// 通过 cacheId 获取缓存完整条目（含二进制数据）
// _brCacheMap 现在只存元数据，播放/导出需要从 IndexedDB 加载完整条目
async function _getCacheEntryByCacheId(cacheId) {
    try {
        const db = await new Promise((res, rej) => {
            const req = indexedDB.open('BreezeRadioCache', window.CACHE_DB_VERSION || 2); // 与 cache-system.js 保持一致
            req.onsuccess = () => res(req.result);
            req.onerror = () => rej(req.error);
        });
        const tx = db.transaction(['audioCache'], 'readonly');
        const store = tx.objectStore('audioCache');
        const result = await new Promise((res, rej) => {
            const req = store.get(cacheId);
            req.onsuccess = () => res(req.result);
            req.onerror = () => rej(req.error);
        });
        db.close();
        return result || null;
    } catch (e) {
        console.warn('[download-mgr] 读取缓存条目失败:', e);
        return null;
    }
}

// 工具：从缓存条目提取 Blob（兼容 audioData/segmentData 和旧 blob/segments 格式）
function _blobFromCacheEntry(entry) {
    if (!entry) return null;
    if (entry.type === 'hls') {
        const segs = entry.segmentData || entry.segments;
        if (segs && segs.length > 0) {
            if (segs[0] instanceof ArrayBuffer) {
                return new Blob(segs.map(function(buf) { return new Blob([buf], { type: 'video/MP2T' }); }), { type: 'video/mp2t' });
            }
            return new Blob(segs, { type: 'video/mp2t' });
        }
        return null;
    }
    // direct
    if (entry.audioData instanceof ArrayBuffer) {
        return new Blob([entry.audioData], { type: 'audio/mpeg' });
    }
    return entry.blob || null;
}

// ============ 下载工具 ============

async function _downloadBlob(blob, filename) {
    const safeName = filename.replace(/[/\\?%*:|"<>]/g, '_');
    const isAndroid = !!(window.RadioPlayer && typeof window.RadioPlayer.downloadBase64 === 'function');
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isMobile = isAndroid || isIOS || /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

    if (isAndroid) {
        try {
            const b64 = await new Promise((resolve, reject) => {
                const r = new FileReader();
                r.onload = () => resolve(r.result.split(',')[1] || '');
                r.onerror = () => reject(r.error);
                r.readAsDataURL(blob);
            });
            window.RadioPlayer.downloadBase64(b64, safeName);
            return;
        } catch (e) {
            console.warn('[download-mgr] Android downloadBase64 失败, 降级:', e.message);
        }
    }

    if (isMobile) {
        try {
            const file = new File([blob], safeName, { type: 'audio/mpeg' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({ files: [file], title: safeName });
                return;
            }
        } catch (e) {
            if (e.name === 'AbortError') return;
            console.warn('[download-mgr] Web Share API 失败, 降级:', e.message);
        }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ============ 工具函数 ============

function _formatSize(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let s = bytes;
    while (s >= 1024 && i < units.length - 1) { s /= 1024; i++; }
    return s.toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

function _formatDate(isoStr) {
    try {
        const d = new Date(isoStr);
        const M = d.getMonth() + 1;
        const D = d.getDate();
        const h = String(d.getHours()).padStart(2, '0');
        const m = String(d.getMinutes()).padStart(2, '0');
        return `${M}/${D} ${h}:${m}`;
    } catch { return ''; }
}

// 格式化时间为文件名安全格式：20260726_1430
function _formatTimeForFilename(date) {
    const Y = date.getFullYear();
    const M = String(date.getMonth() + 1).padStart(2, '0');
    const D = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    return `${Y}${M}${D}_${h}${m}`;
}

function _formatEta(seconds) {
    if (!seconds || seconds <= 0) return '--:--';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

function _updateNavDownloadCount() {
    const badge = document.getElementById('downloadBadge');
    if (!badge) return;
    // 计算缓存中的条目数
    if (window._brCacheMap) {
        const n = Object.keys(window._brCacheMap).length;
        if (n > 0) {
            badge.textContent = n > 99 ? '99+' : n;
            badge.style.display = 'flex';
            return;
        }
    }
    badge.style.display = 'none';
}

// ============ 停止当前播放 ============
function stopDownloadPlayback() {
    _dlActive = null;
    const list = document.getElementById('recordingList');
    if (list) list.querySelectorAll('.recording-item--active').forEach(el => el.classList.remove('recording-item--active'));
}

// ============ 批量管理 ============

function _toggleBatchMode() {
    _batchMode = !_batchMode;
    if (!_batchMode) _selectedIds.clear();
    refreshRecordings();
}

function _toggleBatchSelect(cacheId) {
    if (!cacheId) return;
    if (_selectedIds.has(cacheId)) {
        _selectedIds.delete(cacheId);
    } else {
        _selectedIds.add(cacheId);
    }
    refreshRecordings();
}

function _toggleSelectAll() {
    _doToggleSelectAll();
}

async function _doToggleSelectAll() {
    const entries = await _readCacheEntries();
    const completed = entries.filter(function(e) { return e.cachedAt != null; });
    if (_selectedIds.size === completed.length) {
        _selectedIds.clear();
    } else {
        for (const e of completed) {
            _selectedIds.add(e.cacheId || e.stationId);
        }
    }
    refreshRecordings();
}

function _selectByDate(dateStr) {
    _doSelectByFilter('date', dateStr);
}

function _selectByStation(stationName) {
    _doSelectByFilter('station', stationName);
}

async function _doSelectByFilter(type, value) {
    const entries = await _readCacheEntries();
    const completed = entries.filter(function(e) { return e.cachedAt != null; });
    for (const entry of completed) {
        const cid = entry.cacheId || entry.stationId;
        let match = false;
        if (type === 'date') {
            const d = entry.cachedAt ? new Date(entry.cachedAt).toLocaleDateString() : '';
            match = (d === value);
        } else {
            const n = entry.name || entry.stationName || entry.stationId;
            match = (n === value);
        }
        if (match) {
            if (!_selectedIds.has(cid)) _selectedIds.add(cid);
        }
    }
    refreshRecordings();
}

async function _batchExportSelected() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;
    const ids = Array.from(_selectedIds);
    showToast('正在打包选中文件...');

    try {
        const zipFiles = [];
        for (const cacheId of ids) {
            const entry = await _getCacheEntryByCacheId(cacheId);
            if (!entry) continue;
            const sName = entry.name || entry.stationName || cacheId;
            const truncatedName = sName.length > 10 ? sName.substring(0, 10) : sName;
            const startTime = entry.cachedAt ? new Date(entry.cachedAt) : new Date();
            const timeStr = _formatTimeForFilename(startTime);
            const durationMin = entry.durationMs ? Math.round(entry.durationMs / 60000) : 0;
            const durationStr = durationMin > 0 ? `_${durationMin}min` : '';
            const fileName = `${truncatedName}_${timeStr}${durationStr}.mp3`;

            let blob = _blobFromCacheEntry(entry);
            // 兜底：从 IndexedDB 直接重新读取
            if (!blob) {
                try {
                    const db = await new Promise(function(resolve, reject) {
                        var req = indexedDB.open('BreezeRadioCache', window.CACHE_DB_VERSION || 2);
                        req.onsuccess = function() { resolve(req.result); };
                        req.onerror = function() { reject(req.error); };
                    });
                    var tx = db.transaction(['audioCache'], 'readonly');
                    var store = tx.objectStore('audioCache');
                    var fullEntry = await new Promise(function(resolve, reject) {
                        var req = store.get(cacheId);
                        req.onsuccess = function() { resolve(req.result); };
                        req.onerror = function() { reject(req.error); };
                    });
                    db.close();
                    blob = _blobFromCacheEntry(fullEntry);
                    if (!blob) continue;
                } catch (e) {
                    console.warn('[batch-export] fallback read failed:', cacheId, e);
                    continue;
                }
            }
            const buf = await blob.arrayBuffer();
            zipFiles.push({ name: fileName, data: buf });
        }

        if (zipFiles.length === 0) {
            showToast('没有可导出的文件');
            return;
        }

        const zipBuf = _createZipBlob(zipFiles);
        const zipBlob = new Blob([zipBuf], { type: 'application/zip' });
        const zipName = `radio_downloads_${new Date().toISOString().slice(0, 10)}.zip`;
        await _downloadBlob(zipBlob, zipName);
        showToast(`✅ 已导出 ${zipFiles.length} 个文件为 ZIP`);
    } catch (e) {
        console.error('[recording-manager] batch export failed:', e);
        showToast('导出失败: ' + e.message);
    }
}

function _confirmBatchDelete() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;
    const count = _selectedIds.size;
    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            ${_t('confirmBatchDeletePrefix') || '确定要删除全部 '}<strong>${count}</strong>${_t('confirmBatchDeleteSuffix') || ' 个缓存片段吗？'}<br>${_t('batchDeleteWarning') || '此操作不可恢复。'}
            <div class="confirm-btns">
                <button class="confirm-no">${_t('cancel') || '取消'}</button>
                <button class="confirm-yes">${_t('deleteBtn') || '删除'}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('.confirm-no').onclick = () => overlay.remove();
    overlay.querySelector('.confirm-yes').onclick = () => {
        overlay.remove();
        _doBatchDelete();
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

async function _doBatchDelete() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;

    const ids = Array.from(_selectedIds);
    _selectedIds.clear();

    for (const cacheId of ids) {
        try {
            if (typeof window.deleteCacheById === 'function') {
                await window.deleteCacheById(cacheId);
            }
        } catch (e) {
            console.warn('[recording-manager] batch delete failed:', cacheId, e);
        }
    }

    // 如果删除的包含当前播放的，停止播放
    if (ids.includes(_dlActive)) {
        _dlActive = null;
        const audio = document.getElementById('cachePlayer');
        if (audio && !audio.paused) audio.pause();
        _renderPlayerBar(null);
    }

    _batchMode = false;
    refreshRecordings();
}

// ============ 批量操作辅助函数 ============

function _clearBatchSelection() {
    _selectedIds.clear();
    refreshRecordings();
}

// ============ 迷你播放控制栏 ============

let _playerBarVisible = false;
let _playerLoopMode = 0; // 0=不循环, 1=单曲循环, 2=全部循环
let _playerQueue = [];    // [{name, cacheId, blob, type?, segments?, gain_db?}]
let _playerCurrentIndex = -1;
let _playerBarTimeHandler = null;
let _playerBarEndedHandler = null;
let _playerSpeedVal = 1.0;  // 缓存播放速度值，避免切换曲目时丢失

// === WebAudio 音量稳定（mini player bar）===
let _cacheGainNode = null;
let _cacheGainReady = false;

function _ensureCacheGain() {
    if (_cacheGainReady) return true;
    if (!window.audioContext || !window.isStabilized) return false;
    var audio = document.getElementById('cachePlayer');
    if (!audio) return false;
    try {
        var ac = window.audioContext;
        var src = ac.createMediaElementSource(audio);
        _cacheGainNode = ac.createGain();
        src.connect(_cacheGainNode);
        _cacheGainNode.connect(ac.destination);
        _cacheGainReady = true;
        console.log('[player-bar] WebAudio gain connected');
        return true;
    } catch (e) {
        console.warn('[player-bar] WebAudio gain init failed:', e);
        return false;
    }
}

function _applyCacheGain(entry) {
    if (!_cacheGainReady || !_cacheGainNode || !window.audioContext) return;

    var userVol = window.savedVolume != null ? window.savedVolume : 1.0;
    var gainDb = (entry && entry.gain_db) || null;

    if (gainDb != null) {
        var linearGain = Math.pow(10, gainDb / 20);
        linearGain = Math.max(0.1, Math.min(4.0, linearGain));
        _cacheGainNode.gain.setValueAtTime(linearGain * userVol, window.audioContext.currentTime);
        console.log('[player-bar] gain_db=' + gainDb + ' linear=' + linearGain.toFixed(2) + ' → vol=' + (linearGain * userVol).toFixed(2));
    } else {
        _cacheGainNode.gain.setValueAtTime(userVol, window.audioContext.currentTime);
    }
}

function _muteCacheGain() {
    if (_cacheGainReady && _cacheGainNode && window.audioContext) {
        _cacheGainNode.gain.setValueAtTime(0, window.audioContext.currentTime);
    }
}

// 注册窗口事件监听
function _initPlayerBarEvents() {
    window.addEventListener('player-prev', _playerPrev);
    window.addEventListener('player-toggle', _playerTogglePlay);
    window.addEventListener('player-next', _playerNext);
    window.addEventListener('player-toggle-mode', _playerToggleMode);
    window.addEventListener('player-speed-change', _playerSpeedChange);
}

// 播放速度变化
function _playerSpeedChange(e) {
    var speed = e && e.detail && e.detail.value;
    if (speed == null) return;
    speed = Math.max(0.7, Math.min(1.3, speed));
    speed = Math.round(speed * 20) / 20; // 四舍五入到 0.05
    _applyPlayerSpeed(speed);
    try { localStorage.setItem('br_player_speed', String(speed)); } catch(e) {}
}

// 恢复播放速度
function _loadPlayerSpeed() {
    try {
        var saved = localStorage.getItem('br_player_speed');
        if (saved != null) {
            var speed = parseFloat(saved);
            if (speed >= 0.7 && speed <= 1.3) {
                _applyPlayerSpeed(speed);
            }
        }
    } catch(e) {}
}

// 将指定速度应用到界面和 audio 元素
function _applyPlayerSpeed(speed) {
    _playerSpeedVal = speed;
    var slider = document.getElementById('recordingPlayerSpeedSlider');
    var label = document.getElementById('recordingPlayerSpeedLabel');
    if (slider) {
        slider.value = String(speed);
        // 更新渐变轨道百分比 (0.7→0%, 1.0→50%, 1.3→100%)
        var pct = ((speed - 0.7) / (1.3 - 0.7)) * 100;
        slider.style.setProperty('--pct', pct + '%');
    }
    if (label) label.textContent = speed.toFixed(2).replace(/0?$/, '').replace(/\.$/, '') + 'x';
    var audio = document.getElementById('cachePlayer');
    if (audio) audio.playbackRate = speed;
}

// 切换循环模式
function _playerToggleMode() {
    _playerLoopMode = (_playerLoopMode + 1) % 3;
    const btn = document.getElementById('recordingPlayerModeBtn');
    if (btn) {
        var labels = ['➡', '🔂', '🔁'];
        var titles = ['循环模式：不循环', '循环模式：单曲循环', '循环模式：全部循环'];
        btn.textContent = labels[_playerLoopMode];
        btn.title = titles[_playerLoopMode];
        btn.dataset.mode = String(_playerLoopMode);
    }
    if (typeof showToast === 'function') {
        var names = ['不循环', '单曲循环', '全部循环'];
        showToast('循环: ' + names[_playerLoopMode]);
    }
}

// 播放/暂停
function _playerTogglePlay() {
    var audio = document.getElementById('cachePlayer');
    if (!audio || !_playerBarVisible) return;
    if (audio.paused) {
        audio.play().then(function() {
            _updatePlayerBarPlayBtn();
        }).catch(function(e) {
            console.warn('[player-bar] play failed:', e);
            _updatePlayerBarPlayBtn();
        });
    } else {
        audio.pause();
        _updatePlayerBarPlayBtn();
    }
}

// 更新播放按钮状态
function _updatePlayerBarPlayBtn() {
    var btn = document.getElementById('recordingPlayerPlayBtn');
    if (!btn) return;
    var audio = document.getElementById('cachePlayer');
    if (audio && !audio.paused && _playerBarVisible) {
        btn.textContent = '⏸';
        btn.title = '暂停';
    } else {
        btn.textContent = '▶';
        btn.title = '播放';
    }
}

// 上一首
function _playerPrev() {
    if (_playerQueue.length <= 1) {
        var audio = document.getElementById('cachePlayer');
        if (audio) { audio.currentTime = 0; audio.play().catch(function(){}); }
        return;
    }
    _playerCurrentIndex--;
    if (_playerCurrentIndex < 0) {
        _playerCurrentIndex = _playerLoopMode === 2 ? (_playerQueue.length - 1) : 0;
    }
    _playerPlayIndex();
}

// 下一首
function _playerNext() {
    if (_playerQueue.length <= 1) {
        var audio = document.getElementById('cachePlayer');
        if (audio && _playerLoopMode === 1) { audio.currentTime = 0; audio.play().catch(function(){}); }
        return;
    }
    _playerCurrentIndex++;
    if (_playerCurrentIndex >= _playerQueue.length) {
        if (_playerLoopMode === 2) {
            _playerCurrentIndex = 0;
        } else {
            _playerCurrentIndex = _playerQueue.length - 1;
            return;
        }
    }
    _playerPlayIndex();
}

// 播放当前索引
function _playerPlayIndex() {
    if (_playerCurrentIndex < 0 || _playerCurrentIndex >= _playerQueue.length) return;
    var entry = _playerQueue[_playerCurrentIndex];
    var audio = document.getElementById('cachePlayer');
    if (!audio || !entry) return;

    // 停止 HLS
    if (audio._hls) { audio._hls.destroy(); audio._hls = null; }

    // 清理旧的 blob URL / m3u8 URL / segment URLs
    if (audio._playerBarBlobUrl) { URL.revokeObjectURL(audio._playerBarBlobUrl); audio._playerBarBlobUrl = null; }
    if (audio._playerBarM3u8Url) { URL.revokeObjectURL(audio._playerBarM3u8Url); audio._playerBarM3u8Url = null; }
    if (audio._playerBarSegmentUrls) {
        audio._playerBarSegmentUrls.forEach(function(u) { URL.revokeObjectURL(u); });
        audio._playerBarSegmentUrls = null;
    }

    audio.dataset.cacheId = entry.cacheId || '';
    _dlActive = entry.cacheId || null;
    
    // 初始化 WebAudio gain 并应用音量稳定
    if (_ensureCacheGain()) _applyCacheGain(entry);
    _applyPlayerSpeed(_playerSpeedVal);

    // HLS 条目：构建 m3u8 + Hls.js 播放（兼容 segmentData ArrayBuffer[] 和旧 segments Blob[]）
    var _playSegments = null;
    if (entry.type === 'hls') {
        if (entry.segmentData && entry.segmentData.length > 0) {
            _playSegments = entry.segmentData.map(function(buf) {
                return new Blob([buf], { type: 'video/MP2T' });
            });
        } else if (entry.segments && entry.segments.length > 0) {
            _playSegments = entry.segments;
        }
    }
    if (_playSegments && _playSegments.length > 0) {
        var segUrls = [];
        var m3u8Content = '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:10\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:0\n';
        for (var si = 0; si < _playSegments.length; si++) {
            var segUrl = URL.createObjectURL(_playSegments[si]);
            segUrls.push(segUrl);
            m3u8Content += '#EXTINF:10.0,\n' + segUrl + '\n';
        }
        m3u8Content += '#EXT-X-ENDLIST\n';

        var m3u8Blob = new Blob([m3u8Content], { type: 'application/vnd.apple.mpegurl' });
        var m3u8Url = URL.createObjectURL(m3u8Blob);
        audio._playerBarM3u8Url = m3u8Url;
        audio._playerBarSegmentUrls = segUrls;
        audio._currentBlobUrl = m3u8Url;

        if (typeof Hls !== 'undefined' && Hls.isSupported()) {
            var hls = new Hls();
            audio._hls = hls;
            hls.attachMedia(audio);
            hls.on(Hls.Events.MANIFEST_PARSED, function() {
                audio.play().then(function() {
                    _updatePlayerBarPlayBtn();
                }).catch(function(e) {
                    console.warn('[player-bar] HLS play failed:', e);
                });
            });
            hls.loadSource(m3u8Url);
        } else if (audio.canPlayType('application/vnd.apple.mpegurl')) {
            audio.src = m3u8Url;
            audio.play().then(function() {
                _updatePlayerBarPlayBtn();
            }).catch(function(e) {
                console.warn('[player-bar] HLS direct play failed:', e);
            });
        }

        _updatePlayerBarInfo();
        _updatePlayerBarPlayBtn();
        refreshRecordings();
        return;
    }

    // Direct：blob URL 播放（兼容 audioData ArrayBuffer 和旧 blob）
    var _directBlob = entry.audioData instanceof ArrayBuffer ? new Blob([entry.audioData], { type: 'audio/mpeg' }) : entry.blob;
    if (!_directBlob) return;
    var url = URL.createObjectURL(_directBlob);
    audio._playerBarBlobUrl = url;
    audio._currentBlobUrl = url;
    audio.src = url;

    audio.play().then(function() {
        _updatePlayerBarPlayBtn();
    }).catch(function(e) {
        console.warn('[player-bar] play failed:', e);
        showToast('播放失败: ' + entry.name);
    });

    _updatePlayerBarInfo();
    _updatePlayerBarPlayBtn();
    refreshRecordings();
}

// 更新播放栏曲目信息
function _updatePlayerBarInfo() {
    var titleEl = document.getElementById('recordingPlayerTitle');
    if (!titleEl) return;
    if (_playerQueue.length > 0 && _playerCurrentIndex >= 0 && _playerCurrentIndex < _playerQueue.length) {
        var entry = _playerQueue[_playerCurrentIndex];
        var total = _playerQueue.length;
        titleEl.textContent = total > 1 ? '(' + (_playerCurrentIndex + 1) + '/' + total + ') ' + entry.name : entry.name;
    } else {
        titleEl.textContent = '未知曲目';
    }
    var timeEl = document.getElementById('recordingPlayerTime');
    if (timeEl) timeEl.textContent = '0:00 / 0:00';
}

// 更新进度和时间显示
function _updatePlayerBarDisplay() {
    var audio = document.getElementById('cachePlayer');
    var timeEl = document.getElementById('recordingPlayerTime');
    var fillEl = document.getElementById('recordingPlayerProgressFill');
    if (!audio || !timeEl || !fillEl) return;
    if (audio.duration && audio.duration > 0) {
        fillEl.style.width = (audio.currentTime / audio.duration * 100) + '%';
        timeEl.textContent = _fmtTime(audio.currentTime) + ' / ' + _fmtTime(audio.duration);
    }
    _updatePlayerBarPlayBtn();
}

function _fmtTime(s) {
    if (!s || isNaN(s)) return '0:00';
    var m = Math.floor(s / 60);
    var sec = Math.floor(s % 60);
    return m + ':' + String(sec).padStart(2, '0');
}

// 播放结束处理
function _onPlayerBarEnded() {
    if (!_playerBarVisible) return;
    if (_playerLoopMode === 1) {
        var audio = document.getElementById('cachePlayer');
        if (audio) { audio.currentTime = 0; audio.play().catch(function(){}); }
    } else if (_playerLoopMode === 2) {
        if (_playerQueue.length <= 1) {
            var audio = document.getElementById('cachePlayer');
            if (audio) { audio.currentTime = 0; audio.play().catch(function(){}); }
        } else {
            _playerCurrentIndex = (_playerCurrentIndex + 1) % _playerQueue.length;
            _playerPlayIndex();
        }
    } else {
        _updatePlayerBarPlayBtn();
        _dlActive = null;
        refreshRecordings();
    }
}

// 显示/隐藏迷你播放栏
function _renderPlayerBar(queueEntry) {
    var bar = document.getElementById('recordingPlayerBar');
    if (!bar) return;

    var pageContent = document.querySelector('.recording-page-content');

    if (queueEntry === null || queueEntry === undefined) {
        bar.style.display = 'none';
        _playerBarVisible = false;
        _playerQueue = [];
        _playerCurrentIndex = -1;
        var audio = document.getElementById('cachePlayer');
        if (audio) {
            if (_playerBarTimeHandler) audio.removeEventListener('timeupdate', _playerBarTimeHandler);
            if (_playerBarEndedHandler) audio.removeEventListener('ended', _playerBarEndedHandler);
        }
        _playerBarTimeHandler = null;
        _playerBarEndedHandler = null;
        _muteCacheGain();
        if (pageContent) pageContent.classList.remove('with-player-bar');
        return;
    }

    bar.style.display = 'block';
    _playerBarVisible = true;
    if (pageContent) pageContent.classList.add('with-player-bar');

    // 绑定事件
    var audio = document.getElementById('cachePlayer');
    if (audio) {
        if (_playerBarTimeHandler) audio.removeEventListener('timeupdate', _playerBarTimeHandler);
        if (_playerBarEndedHandler) audio.removeEventListener('ended', _playerBarEndedHandler);
        _playerBarTimeHandler = _updatePlayerBarDisplay;
        _playerBarEndedHandler = _onPlayerBarEnded;
        audio.addEventListener('timeupdate', _playerBarTimeHandler);
        audio.addEventListener('ended', _playerBarEndedHandler);
        audio.dataset._playerBarActive = '1';
    }

    _updatePlayerBarInfo();
    _updatePlayerBarPlayBtn();
}

// 进度条点击跳转
function _initPlayerBarSeek() {
    var progressBar = document.getElementById('recordingPlayerProgress');
    if (!progressBar || progressBar._seekInited) return;
    progressBar._seekInited = true;
    progressBar.addEventListener('click', function(e) {
        var audio = document.getElementById('cachePlayer');
        if (!audio || !audio.duration || audio.duration <= 0) return;
        var rect = progressBar.getBoundingClientRect();
        var pct = (e.clientX - rect.left) / rect.width;
        audio.currentTime = pct * audio.duration;
    });
}

// ============ 批量播放（集成迷你播放栏）============

async function _batchPlaySelected() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;
    var ids = Array.from(_selectedIds);

    var entries = [];
    for (var ci = 0; ci < ids.length; ci++) {
        var cacheId = ids[ci];
        var entry = await _getCacheEntryByCacheId(cacheId);
        if (!entry) continue;
        entries.push(entry);
    }

    if (entries.length === 0) {
        showToast('没有可播放的文件');
        return;
    }

    _playerQueue = entries;
    _playerCurrentIndex = 0;

    // 停止当前播放（含 HLS 清理）
    var audio = document.getElementById('cachePlayer');
    if (audio) {
        if (audio._hls) {
            audio._hls.destroy();
            audio._hls = null;
        }
        if (audio._playerBarBlobUrl) {
            URL.revokeObjectURL(audio._playerBarBlobUrl);
            audio._playerBarBlobUrl = null;
        }
        if (audio._playerBarM3u8Url) {
            URL.revokeObjectURL(audio._playerBarM3u8Url);
            audio._playerBarM3u8Url = null;
        }
        if (audio._playerBarSegmentUrls) {
            audio._playerBarSegmentUrls.forEach(function(u) { URL.revokeObjectURL(u); });
            audio._playerBarSegmentUrls = null;
        }
        if (!audio.paused) audio.pause();
        audio.src = '';
    }

    _renderPlayerBar(_playerQueue[0]);
    _playerPlayIndex();
    showToast('▶ 批量播放: 1/' + entries.length);
}

function _createZipBlob(files) {
    // 构建 CRC32 表
    var crcTable = [];
    for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        crcTable[n] = c;
    }

    function _crc32(data) {
        var crc = 0xFFFFFFFF;
        var u8 = new Uint8Array(data);
        for (var i = 0; i < u8.length; i++) {
            crc = crcTable[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function _putU16(view, off, val) {
        view[off] = val & 0xFF;
        view[off + 1] = (val >>> 8) & 0xFF;
    }

    function _putU32(view, off, val) {
        view[off] = val & 0xFF;
        view[off + 1] = (val >>> 8) & 0xFF;
        view[off + 2] = (val >>> 16) & 0xFF;
        view[off + 3] = (val >>> 24) & 0xFF;
    }

    // 计算总大小
    var entries = [];
    var totalSize = 0;
    for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var encoder = new TextEncoder();
        var nameBytes = encoder.encode(f.name);
        var size = f.data.byteLength;
        var crc = _crc32(f.data);
        var headerLen = 30 + nameBytes.length;
        entries.push({ nameBytes: nameBytes, size: size, crc: crc, headerLen: headerLen });
        totalSize += headerLen + size;
    }

    // 计算中央目录大小
    var cdSize = 0;
    var cdOffsets = [];
    for (var i = 0; i < entries.length; i++) {
        cdSize += 46 + entries[i].nameBytes.length;
        cdOffsets.push(0);
    }

    var buf = new ArrayBuffer(totalSize + cdSize + 22);
    var view = new Uint8Array(buf);
    var off = 0;

    // 写入本地文件头 + 数据
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        cdOffsets[i] = off;
        _putU32(view, off, 0x04034b50); off += 4;
        _putU16(view, off, 20); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU32(view, off, e.crc); off += 4;
        _putU32(view, off, e.size); off += 4;
        _putU32(view, off, e.size); off += 4;
        _putU16(view, off, e.nameBytes.length); off += 2;
        _putU16(view, off, 0); off += 2;
        view.set(e.nameBytes, off); off += e.nameBytes.length;
        view.set(new Uint8Array(files[i].data), off);
        off += e.size;
    }

    // 中央目录
    var cdStart = off;
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        _putU32(view, off, 0x02014b50); off += 4;
        _putU16(view, off, 20); off += 2;
        _putU16(view, off, 20); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU32(view, off, e.crc); off += 4;
        _putU32(view, off, e.size); off += 4;
        _putU32(view, off, e.size); off += 4;
        _putU16(view, off, e.nameBytes.length); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU16(view, off, 0); off += 2;
        _putU32(view, off, 0); off += 4;
        _putU32(view, off, cdOffsets[i]); off += 4;
        view.set(e.nameBytes, off); off += e.nameBytes.length;
    }

    // EOCD
    _putU32(view, off, 0x06054b50); off += 4;
    _putU16(view, off, 0); off += 2;
    _putU16(view, off, 0); off += 2;
    _putU16(view, off, entries.length); off += 2;
    _putU16(view, off, entries.length); off += 2;
    _putU32(view, off, cdSize); off += 4;
    _putU32(view, off, cdStart); off += 4;
    _putU16(view, off, 0); off += 2;

    return buf;
}

// ============ 全局导出 ============
window.refreshRecordings = refreshRecordings;
window.stopDownloadPlayback = stopDownloadPlayback;
window._updateNavDownloadCount = _updateNavDownloadCount;
window._stopDownloadById = _stopDownloadById;
window._toggleBatchMode = _toggleBatchMode;
window._toggleBatchSelect = _toggleBatchSelect;
window._toggleSelectAll = _toggleSelectAll;
window._selectByDate = _selectByDate;
window._selectByStation = _selectByStation;
window._batchDeleteSelected = _confirmBatchDelete;
window._confirmBatchDelete = _confirmBatchDelete;
window._batchExportSelected = _batchExportSelected;
window._clearBatchSelection = _clearBatchSelection;
window._batchPlaySelected = _batchPlaySelected;
window._playerPrev = _playerPrev;
window._playerNext = _playerNext;
window._playerTogglePlay = _playerTogglePlay;
window._playerToggleMode = _playerToggleMode;
window._renderPlayerBar = _renderPlayerBar;

// 初始化事件监听
_initPlayerBarEvents();
_initPlayerBarSeek();
_loadPlayerSpeed();

console.log('[recording-manager.js] 下载管理页已加载 v2.1');
