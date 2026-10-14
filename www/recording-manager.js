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
let _filterDate = '';
let _filterStation = '';

// i18n 助手：取翻译，缺键时回退中文原文
function _rmT(k, fb) {
    try {
        if (typeof window.t === 'function') { var s = window.t(k); if (s && s !== k) return s; }
    } catch (e) { /* ignore */ }
    return fb;
}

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
    if (title) title.textContent = _rmT('recordingMgrTitle', '下载管理 · {0}').replace('{0}', total);
    const cntEl = document.getElementById('recordingCount');
    if (cntEl) {
        cntEl.innerHTML = _rmT('recordingFileCount', '{0} 个文件').replace('{0}', total);
    }

    // 渲染统一工具栏
    _renderToolbar(completed.length > 0);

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

    // --- 批量模式操作栏 + 筛选栏 ---
    if (_batchMode && completed.length > 0) {
        const dates = new Map();
        const stations = new Map();
        // 计算过滤后的条目
        const _hasActiveFilter = _filterDate || _filterStation;
        const filteredCompleted = completed.filter(function(e) {
            const cacheId = e.cacheId || e.stationId;
            // 如果当前播放的 cacheId 不在过滤结果中，仍然要显示（当前播放不受筛选影响）
            if (cacheId === _dlActive) return true;
            if (_filterDate && e.cachedAt) {
                const d = new Date(e.cachedAt).toLocaleDateString();
                if (d !== _filterDate) return false;
            }
            if (_filterStation) {
                const n = (e.name || e.stationName || e.stationId).split('#')[0].trim();
                if (n !== _filterStation) return false;
            }
            return true;
        });
        // 选中筛选条件下的所有条目
        if (_hasActiveFilter) {
            _selectedIds.clear();
            for (const e of filteredCompleted) {
                _selectedIds.add(e.cacheId || e.stationId);
            }
            // 如果正在播放，确保当前播放项始终在选中集里
            if (_dlActive) _selectedIds.add(_dlActive);
        }
        for (const entry of completed) {
            const d = entry.cachedAt ? new Date(entry.cachedAt).toLocaleDateString() : '';
            if (d) dates.set(d, (dates.get(d) || 0) + 1);
            const n = (entry.name || entry.stationName || entry.stationId).split('#')[0].trim();
            stations.set(n, (stations.get(n) || 0) + 1);
        }

        // 批量操作按钮栏（放在筛选栏之上）
        const allSelected = _selectedIds.size === completed.length;
        const delLabel = _t('deleteSelected');
        const expLabel = _t('exportSelected');
        const selAllLabel = allSelected ? _t('deselectAll') : _t('selectAll');
        const hasSel = _selectedIds.size > 0;
        const disCls = hasSel ? '' : ' recording-batch-bar-btn--disabled';
        function _split2x2(t) { return t.replace(/^(.{2})(.{2})$/, '$1<br>$2'); }
        html += `<div class="recording-batch-bar">
            <button class="recording-batch-bar-btn" onclick="_toggleSelectAll()">${_split2x2(selAllLabel)}</button>
            <button class="recording-batch-bar-btn${disCls}" onclick="_clearBatchSelection()">${_split2x2(typeof _t === 'function' ? _t('clearSelection') : '清除选择')}</button>
            <button class="recording-batch-bar-btn${disCls}" onclick="_batchPlaySelected()">${_split2x2(typeof _t === 'function' ? _t('batchPlay') : '批量播放')}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--exp${disCls}" onclick="_batchExportSelected()">${_split2x2(expLabel)}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--del${disCls}" onclick="_confirmBatchDelete()">${_split2x2(delLabel)}</button>
        </div>`;

        // 筛选栏（下拉框）
        html += `<div class="recording-batch-filter">`;
        html += `<select class="recording-filter-select" id="recordingFilterDate" onchange="_applyBatchFilter()">`;
        html += `<option value="">🗓 ${typeof _t === 'function' ? _t('allDates') : '全部日期'}</option>`;
        for (const [date, cnt] of dates) {
            const sel = date === _filterDate ? ' selected' : '';
            html += `<option value="${date}"${sel}>${date} (${cnt})</option>`;
        }
        html += `</select>`;
        html += `<select class="recording-filter-select" id="recordingFilterStation" onchange="_applyBatchFilter()">`;
        html += `<option value="">📻 ${typeof _t === 'function' ? _t('allStations') : '全部电台'}</option>`;
        for (const [name, cnt] of stations) {
            const safeN = name.replace(/'/g, "&#39;").replace(/"/g, "&quot;");
            const sel = name === _filterStation ? ' selected' : '';
            html += `<option value="${safeN}"${sel}>${name} (${cnt})</option>`;
        }
        html += `</select>`;
        html += `<button class="recording-filter-clear" onclick="_clearBatchFilter()">✕ ${typeof _t === 'function' ? _t('clear') : '清除'}</button>`;
        html += `</div>`;
    }

    // --- 已完成 ---
    // 批量模式使用筛选后的列表
    const itemsToRender = _batchMode ? (typeof filteredCompleted !== 'undefined' ? filteredCompleted : completed) : completed;
    const selLabel = _batchMode ? ` · ${(_selectedIds.size)} 已选` : '';
    html += `<div class="recording-section-header">📦 已完成 (${itemsToRender.length})${totalSize > 0 ? ' · ' + _formatSize(totalSize) : ''}${selLabel}</div>`;

    for (const entry of itemsToRender) {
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
            ${isActive && !_batchMode ? `
            <div class="recording-inline" id="recordingInline">
                <div class="recording-inline-progress" id="recordingInlineProgress" onclick="event.stopPropagation(); _seekInline(event)">
                    <div class="recording-inline-progress-fill" id="recordingInlineProgressFill" style="width:0%"></div>
                </div>
                <div class="recording-inline-info">
                    <span class="recording-inline-time" id="recordingInlineTime">0:00 / 0:00</span>
                </div>
            </div>` : ''}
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
    
    // 设置播放队列
    if (entry) {
        _playerQueue = [entry];
        _playerCurrentIndex = 0;
    }

    // 绑定时间更新和结束事件提供给内联显示
    if (!player._recEventsInited) {
        player._recEventsInited = true;
        player.addEventListener('timeupdate', _updateInlineDisplay);
        player.addEventListener('ended', _onPlayerEnded);
    }
    
    // 暂停事件（当无后续播放时清理状态）
    player.dataset.cacheId = cacheId;
    player.addEventListener('pause', function onPause() {
        if (player.dataset.cacheId === cacheId && !_playerHasNext()) {
            _dlActive = null;
            refreshRecordings();
        }
        player.removeEventListener('pause', onPause);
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

    const sName = entry.name || entry.stationName || entry.stationId || stationId || 'unknown';
    // 文件名：电台名称_开始时间_时长.mp3（电台名称存入 ID3 标签）
    const safeName = _sanitizeFilename(sName, 40);
    const startTime = entry.cachedAt ? new Date(entry.cachedAt) : new Date();
    const timeStr = _formatTimeForFilename(startTime);
    const durationMin = entry.durationMs ? Math.round(entry.durationMs / 60000) : 0;
    const durationStr = durationMin > 0 ? `_${durationMin}min` : '';
    const fileName = `${safeName}_${timeStr}${durationStr}.mp3`;
    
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

        // 注入 ID3 标签（电台名称写入 MP3 元数据）
        try { blob = _injectId3Tags(blob, sName); } catch (e) { /* 标签注入失败不影响下载 */ }
        await _downloadBlob(blob, fileName);
        showToast(_rmT('downloadStarted', '已开始下载: ') + fileName);
    } catch (e) {
        showToast(_rmT('exportFailed', '导出失败: ') + e.message);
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

// ============ ID3 标签注入 ============
// 将电台名称写入 MP3 文件元数据（ID3v2.3），便于在文件管理器中查看
function _injectId3Tags(blob, stationName) {
    var encoder = new TextEncoder();
    var enc = 0x03; // UTF-8

    function _id3Frame(frameId, data) {
        var buf = new Uint8Array(10 + data.length);
        for (var i = 0; i < 4; i++) buf[i] = frameId.charCodeAt(i);
        var sz = data.length;
        buf[4] = (sz >> 24) & 0xFF;
        buf[5] = (sz >> 16) & 0xFF;
        buf[6] = (sz >> 8) & 0xFF;
        buf[7] = sz & 0xFF;
        buf[8] = buf[9] = 0;
        buf.set(data, 10);
        return buf;
    }

    var frames = [];
    // TIT2 = 标题 = 电台名称
    frames.push(_id3Frame('TIT2', new Uint8Array([enc, ...encoder.encode(stationName)])));
    // TPE1 = 艺术家 = 寰宇听风
    frames.push(_id3Frame('TPE1', new Uint8Array([enc, ...encoder.encode('\u73af\u5b87\u542c\u98ce')])));

    var framesSize = frames.reduce(function(s, f) { return s + f.length; }, 0);
    var header = new Uint8Array(10);
    header[0] = 0x49; header[1] = 0x44; header[2] = 0x33; // "ID3"
    header[3] = 0x03; header[4] = 0x00; // v2.3
    header[5] = 0x00; // flags
    // Syncsafe size
    header[6] = (framesSize >> 21) & 0x7F;
    header[7] = (framesSize >> 14) & 0x7F;
    header[8] = (framesSize >> 7) & 0x7F;
    header[9] = framesSize & 0x7F;

    return new Blob([header].concat(frames).concat([blob]), { type: 'audio/mpeg' });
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

// 清理文件名：移除非法字符，截断到 maxLen
function _sanitizeFilename(name, maxLen) {
    if (!name) return 'unknown';
    // 移除文件系统不允许的字符
    var cleaned = String(name).replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
    if (cleaned.length > maxLen) {
        cleaned = cleaned.substring(0, maxLen).replace(/\s+$/, '');
    }
    return cleaned || 'unknown';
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
    if (!_batchMode) {
        _selectedIds.clear();
        _filterDate = '';
        _filterStation = '';
    }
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
    // 如果批量筛选激活，只对筛选后的条目做全选/取消全选
    let targetList = completed;
    if (_filterDate || _filterStation) {
        targetList = completed.filter(function(e) {
            if (_filterDate && e.cachedAt) {
                const d = new Date(e.cachedAt).toLocaleDateString();
                if (d !== _filterDate) return false;
            }
            if (_filterStation) {
                const n = (e.name || e.stationName || e.stationId).split('#')[0].trim();
                if (n !== _filterStation) return false;
            }
            return true;
        });
    }
    if (_selectedIds.size === completed.length) {
        _selectedIds.clear();
    } else {
        for (const e of targetList) {
            _selectedIds.add(e.cacheId || e.stationId);
        }
    }
    refreshRecordings();
}

// 批量筛选：下拉框触发 → 渲染时自动选中符合条件的记录
function _applyBatchFilter() {
    const dateEl = document.getElementById('recordingFilterDate');
    const stationEl = document.getElementById('recordingFilterStation');
    if (dateEl) _filterDate = dateEl.value;
    if (stationEl) _filterStation = stationEl.value;
    refreshRecordings();
}

// 批量筛选：清除
function _clearBatchFilter() {
    _filterDate = '';
    _filterStation = '';
    _selectedIds.clear();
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
            const sName = entry.name || entry.stationName || entry.stationId || cacheId || 'unknown';
            // 文件名：电台名称_开始时间_时长.mp3
            const safeName = _sanitizeFilename(sName, 40);
            const startTime = entry.cachedAt ? new Date(entry.cachedAt) : new Date();
            const timeStr = _formatTimeForFilename(startTime);
            const durationMin = entry.durationMs ? Math.round(entry.durationMs / 60000) : 0;
            const durationStr = durationMin > 0 ? `_${durationMin}min` : '';
            const fileName = `${safeName}_${timeStr}${durationStr}.mp3`;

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
            // 注入 ID3 标签（电台名称写入 MP3 元数据）
            try { blob = _injectId3Tags(blob, sName); } catch (e) { /* 标签注入失败不影响导出 */ }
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
        showToast(_rmT('exportZipDone', '✅ 已导出 {0} 个文件为 ZIP').replace('{0}', zipFiles.length));
    } catch (e) {
        console.error('[recording-manager] batch export failed:', e);
        showToast(_rmT('exportFailed', '导出失败: ') + e.message);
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
    }

    _batchMode = false;
    _filterDate = '';
    _filterStation = '';
    refreshRecordings();
}

// ============ 批量操作辅助函数 ============

function _clearBatchSelection() {
    _selectedIds.clear();
    refreshRecordings();
}

// ============ 播放控制（统一工具栏 + 列表内联） ============

let _playerLoopMode = 0; // 0=不循环, 1=单曲循环, 2=全部循环（仅批量时可用）
let _playerQueue = [];    // [{name, cacheId, blob, type?, segments?, gain_db?}]
let _playerCurrentIndex = -1;
let _playerSpeedVal = 1.0;  // 缓存播放速度值，避免切换曲目时丢失

// === WebAudio 音量稳定 ===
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
        console.log('[rec-mgr] WebAudio gain connected');
        return true;
    } catch (e) {
        console.warn('[rec-mgr] WebAudio gain init failed:', e);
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
        console.log('[rec-mgr] gain_db=' + gainDb + ' linear=' + linearGain.toFixed(2) + ' → vol=' + (linearGain * userVol).toFixed(2));
    } else {
        _cacheGainNode.gain.setValueAtTime(userVol, window.audioContext.currentTime);
    }
}

function _muteCacheGain() {
    if (_cacheGainReady && _cacheGainNode && window.audioContext) {
        _cacheGainNode.gain.setValueAtTime(0, window.audioContext.currentTime);
    }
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
    _updateToolbarSpeedLabel();
    var audio = document.getElementById('cachePlayer');
    if (audio) audio.playbackRate = speed;
}

// 速度减
function _playerSpeedDown() {
    var speed = Math.round((_playerSpeedVal - 0.05) * 20) / 20;
    speed = Math.max(0.7, speed);
    _applyPlayerSpeed(speed);
    try { localStorage.setItem('br_player_speed', String(speed)); } catch(e) {}
}

// 速度加
function _playerSpeedUp() {
    var speed = Math.round((_playerSpeedVal + 0.05) * 20) / 20;
    speed = Math.min(1.3, speed);
    _applyPlayerSpeed(speed);
    try { localStorage.setItem('br_player_speed', String(speed)); } catch(e) {}
}

// 切换循环模式（非批量只切 0↔1，批量可切 0↔1↔2）
function _playerToggleMode() {
    if (_batchMode) {
        _playerLoopMode = (_playerLoopMode + 1) % 3;
    } else {
        _playerLoopMode = _playerLoopMode === 0 ? 1 : 0;
    }
    _updateToolbarLoopBtn();
    if (typeof showToast === 'function') {
        var names = [_rmT('loopOff', '不循环'), _rmT('loopOne', '单曲循环'), _rmT('loopAll', '全部循环')];
        showToast(_rmT('loopMode', '循环: ') + names[_playerLoopMode]);
    }
}

// 是否有下一首（队列中有后续曲目）
function _playerHasNext() {
    return _playerQueue.length > 1 && _playerCurrentIndex < _playerQueue.length - 1;
}

// 播放/暂停
function _playerTogglePlay() {
    var audio = document.getElementById('cachePlayer');
    if (!audio || !_dlActive) return;
    if (audio.paused) {
        audio.play().then(function() {
            _updateInlinePlayBtn();
        }).catch(function(e) {
            console.warn('[rec-mgr] play failed:', e);
            _updateInlinePlayBtn();
        });
    } else {
        audio.pause();
        _updateInlinePlayBtn();
    }
}

// 更新播放按钮状态（内联+工具栏）
function _updateInlinePlayBtn() {
    // 播放按钮已全部移除，保留空函数供外部调用兼容
}

// 更新工具栏循环按钮
function _updateToolbarLoopBtn() {
    const labels = ['➡', '🔂', '🔁'];
    const titles = ['循环模式：不循环', '循环模式：单曲循环', '循环模式：全部循环'];
    const btn = document.getElementById('recordingToolbarLoopBtn');
    if (btn) {
        btn.textContent = labels[_playerLoopMode];
        btn.title = titles[_playerLoopMode];
        btn.dataset.mode = String(_playerLoopMode);
    }
}

// 更新工具栏速度标签
function _updateToolbarSpeedLabel() {
    var label = document.getElementById('recordingToolbarSpeedLabel');
    if (label) {
        label.textContent = _playerSpeedVal.toFixed(2).replace(/0?$/, '').replace(/\.$/, '') + 'x';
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

    // 绑定时间更新和结束事件（统一管理，避免重复绑定）
    if (!audio._recEventsInited) {
        audio._recEventsInited = true;
        audio.addEventListener('timeupdate', _updateInlineDisplay);
        audio.addEventListener('ended', _onPlayerEnded);
    }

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
                    _updateInlinePlayBtn();
                }).catch(function(e) {
                    console.warn('[rec-mgr] HLS play failed:', e);
                });
            });
            hls.loadSource(m3u8Url);
        } else if (audio.canPlayType('application/vnd.apple.mpegurl')) {
            audio.src = m3u8Url;
            audio.play().then(function() {
                _updateInlinePlayBtn();
            }).catch(function(e) {
                console.warn('[rec-mgr] HLS direct play failed:', e);
            });
        }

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
        _updateInlinePlayBtn();
    }).catch(function(e) {
        console.warn('[rec-mgr] play failed:', e);
        showToast(_rmT('playFailed', '播放失败: ') + entry.name);
    });

    refreshRecordings();
}

// 格式时间
function _fmtTime(s) {
    if (!s || isNaN(s)) return '0:00';
    var m = Math.floor(s / 60);
    var sec = Math.floor(s % 60);
    return m + ':' + String(sec).padStart(2, '0');
}

// 更新内联进度和时间
function _updateInlineDisplay() {
    var audio = document.getElementById('cachePlayer');
    var timeEl = document.getElementById('recordingInlineTime');
    var fillEl = document.getElementById('recordingInlineProgressFill');
    if (!audio || !timeEl || !fillEl) return;
    if (audio.duration && audio.duration > 0) {
        fillEl.style.width = (audio.currentTime / audio.duration * 100) + '%';
        timeEl.textContent = _fmtTime(audio.currentTime) + ' / ' + _fmtTime(audio.duration);
    }
    _updateInlinePlayBtn();
}

// 播放结束处理
function _onPlayerEnded() {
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
        _dlActive = null;
        refreshRecordings();
    }
}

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

    _playerPlayIndex();
    refreshRecordings();
    showToast(_rmT('batchPlay', '▶ 批量播放: 1/') + entries.length);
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
window._batchDeleteSelected = _confirmBatchDelete;
window._confirmBatchDelete = _confirmBatchDelete;
window._batchExportSelected = _batchExportSelected;
window._clearBatchSelection = _clearBatchSelection;
window._batchPlaySelected = _batchPlaySelected;
window._playerPrev = _playerPrev;
window._playerNext = _playerNext;
window._playerTogglePlay = _playerTogglePlay;
window._playerToggleMode = _playerToggleMode;
window._playerSpeedDown = _playerSpeedDown;
window._playerSpeedUp = _playerSpeedUp;
window._playDownload = _playDownload;
window._exportDownload = _exportDownload;
window._applyBatchFilter = _applyBatchFilter;
window._clearBatchFilter = _clearBatchFilter;

// ============ 渲染统一工具栏 ============
function _renderToolbar(show) {
    var tb = document.getElementById('recordingToolbar');
    if (!tb) return;
    if (!show) { tb.style.display = 'none'; return; }
    var loopLabel = ['➡', '🔂', '🔁'][_playerLoopMode] || '➡';
    var batchLabel = _batchMode ? '✕ 退出批量' : '☰ 批量管理';
    tb.style.display = '';
    tb.innerHTML = '<div class="recording-toolbar-inner">' +
        // 速度控制
        '<div class="recording-toolbar-group">' +
            '<button class="recording-toolbar-speed-btn" onclick="_playerSpeedDown()" title="减速">−</button>' +
            '<span class="recording-toolbar-speed-label" id="recordingToolbarSpeedLabel">' + _playerSpeedVal.toFixed(2).replace(/0?$/, '').replace(/\.$/, '') + 'x</span>' +
            '<button class="recording-toolbar-speed-btn" onclick="_playerSpeedUp()" title="加速">+</button>' +
        '</div>' +
        '<div class="recording-toolbar-sep"></div>' +
        // 循环模式
        '<button class="recording-toolbar-btn recording-toolbar-loop-btn' + (_playerLoopMode > 0 ? ' recording-toolbar-btn--active' : '') + '" id="recordingToolbarLoopBtn" onclick="_playerToggleMode()" title="循环模式" data-mode="' + _playerLoopMode + '">' + loopLabel + '</button>' +
        '<div class="recording-toolbar-sep"></div>' +
        // 批量管理按钮
        '<button class="recording-toolbar-btn' + (_batchMode ? ' recording-toolbar-btn--active' : '') + '" id="recordingToolbarBatchBtn" onclick="_toggleBatchMode()">' + batchLabel + '</button>' +
    '</div>';
}

// ============ 内联进度条点击跳转 ============
function _seekInline(e) {
    var progressBar = document.getElementById('recordingInlineProgress');
    var audio = document.getElementById('cachePlayer');
    if (!progressBar || !audio || !audio.duration || audio.duration <= 0) return;
    var rect = progressBar.getBoundingClientRect();
    var pct = (e.clientX - rect.left) / rect.width;
    audio.currentTime = pct * audio.duration;
}

// 初始化
_loadPlayerSpeed();

console.log('[recording-manager.js] 下载管理页已加载 v2.1');
