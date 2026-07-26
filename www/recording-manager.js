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
    const downloadingIds = new Set(downloading.map(d => d.id));
    const completed = entries.filter(e => e.cachedAt && !downloadingIds.has(e.cacheId));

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
    const currentAudio = document.getElementById('audioPlayer');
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
        const mins = entry.durationSec ? Math.round(entry.durationSec / 60) : '?';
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
                <button class="recording-action-btn" onclick="event.stopPropagation(); _shareDownload('${cacheId}', '${sName.replace(/'/g, "\\'")}')" title="${_t('shareMP3')}">📡</button>
                <button class="recording-action-btn" onclick="event.stopPropagation(); _exportDownload('${cacheId}', '${rId}')" title="导出MP3">💾</button>
                <button class="recording-action-btn recording-action-btn--danger" onclick="event.stopPropagation(); _deleteDownload('${cacheId}', '${rId}', '${sName.replace(/'/g, "\\'")}')" title="删除">🗑️</button>
            </div>`}
        </div>`;
    }

    // --- 批量操作底栏 ---
    if (_batchMode && completed.length > 0) {
        const allSelected = _selectedIds.size === completed.length;
        const delLabel = _t('deleteSelected');
        const expLabel = _t('exportSelected');
        const shareLabel = _t('shareSelected');
        const selAllLabel = allSelected ? _t('deselectAll') : _t('selectAll');
        const hasSel = _selectedIds.size > 0;
        const disCls = hasSel ? '' : ' recording-batch-bar-btn--disabled';
        html += `<div class="recording-batch-bar">
            <button class="recording-batch-bar-btn" onclick="_toggleSelectAll()">${selAllLabel}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--share${disCls}" onclick="_batchShareSelected()">${shareLabel}${hasSel ? ' (' + _selectedIds.size + ')' : ''}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--exp${disCls}" onclick="_batchExportSelected()">${expLabel}${hasSel ? ' (' + _selectedIds.size + ')' : ''}</button>
            <button class="recording-batch-bar-btn recording-batch-bar-btn--del${disCls}" onclick="_batchDeleteSelected()">${delLabel}${hasSel ? ' (' + _selectedIds.size + ')' : ''}</button>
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
    const currentAudio = document.getElementById('audioPlayer');
    if (currentAudio && !currentAudio.paused) {
        const currentPlayingCacheId = currentAudio.dataset.cacheId;
        if (currentPlayingCacheId === cacheId) {
            // 暂停播放
            currentAudio.pause();
            _dlActive = null;
            showToast('已暂停');
            refreshRecordings();
            return;
        }
    }
    
    // 从 IndexedDB 获取指定 cacheId 的条目
    const entry = await _getCacheEntryByCacheId(cacheId);
    if (!entry) { showToast('缓存数据未找到'); return; }
    
    const player = document.getElementById('audioPlayer');
    if (!player) return;
    
    // 停止当前 HLS 实例
    if (player._hls) {
        player._hls.destroy();
        player._hls = null;
    }
    
    _dlActive = cacheId;
    player._currentCacheId = cacheId;
    
    if (entry.type === 'hls' && entry.segments && entry.segments.length > 0) {
        // HLS 缓存：生成 blob URL 播放
        try {
            const segUrls = entry.segments.map(function(seg) {
                return URL.createObjectURL(seg);
            });
            const m3u8Lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:5', '#EXT-X-MEDIA-SEQUENCE:0'];
            entry.segments.forEach(function(_, i) {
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
    } else if (entry.blob) {
        // direct: 直接用 blob
        if (player._currentBlobUrl) {
            URL.revokeObjectURL(player._currentBlobUrl);
        }
        const blobUrl = URL.createObjectURL(entry.blob);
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
    
    // 监听暂停事件更新 UI
    player.dataset.cacheId = cacheId;
    player.addEventListener('pause', function onPause() {
        if (player.dataset.cacheId === cacheId) {
            _dlActive = null;
            refreshRecordings();
        }
        player.removeEventListener('pause', onPause);
    });
    player.addEventListener('ended', function onEnd() {
        if (player.dataset.cacheId === cacheId) {
            _dlActive = null;
            refreshRecordings();
        }
        player.removeEventListener('ended', onEnd);
    });
    
    showToast('▶ ' + (entry.name || '播放中'));
    setTimeout(refreshRecordings, 100);
}

async function _deleteDownload(cacheId, stationId, name) {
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
        const audio = document.getElementById('audioPlayer');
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
        let blob;

        if (entry.type === 'hls' && entry.segments) {
            // HLS: 分段数组直接在 entry.segments 里
            if (entry.segments.length === 0) { showToast('缓存数据为空'); return; }
            blob = new Blob(entry.segments, { type: 'video/mp2t' });
        } else if (entry.blob) {
            // direct: blob 直接在 entry.blob 里
            blob = entry.blob;
        } else {
            // 兜底：从 IndexedDB 读取
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('BreezeRadioCache', 2); // 使用 version 2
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
            if (!fullEntry) { showToast('缓存数据丢失'); return; }
            if (fullEntry.blob) {
                blob = fullEntry.blob;
            } else if (fullEntry.segments) {
                blob = new Blob(fullEntry.segments, { type: 'video/mp2t' });
            } else {
                showToast('缓存数据为空'); return;
            }
        }

        await _downloadBlob(blob, fileName);
        showToast('已开始下载: ' + fileName);
    } catch (e) {
        showToast('导出失败: ' + e.message);
    }
}

async function _shareDownload(cacheId, stationName) {
    var _t = window.t || function(k) { return k; };
    const entry = await _getCacheEntryByCacheId(cacheId);
    if (!entry) { showToast(_t('cacheNotFound')); return; }

    // 检查 Web Share API 支持
    if (!navigator.share) {
        showToast(_t('shareNotSupported'));
        return;
    }

    const sName = entry.name || entry.stationName || stationName || cacheId;
    const fileName = sName + '.mp3';

    showToast(_t('preparingShare'));

    try {
        let blob;

        if (entry.type === 'hls' && entry.segments && entry.segments.length > 0) {
            blob = new Blob(entry.segments, { type: 'video/mp2t' });
        } else if (entry.blob) {
            blob = entry.blob;
        } else {
            showToast(_t('cacheEmpty'));
            return;
        }

        // 转换为 MP3 格式以便分享
        const mp3Blob = new Blob([blob], { type: 'audio/mpeg' });
        const file = new File([mp3Blob], fileName, { type: 'audio/mpeg' });

        await navigator.share({
            files: [file],
            title: sName,
            text: _t('shareText') + sName
        });

        showToast(_t('shareSuccess'));
    } catch (e) {
        if (e.name === 'AbortError') {
            // 用户取消分享，不显示错误
            return;
        }
        console.error('[recording-manager] 分享失败:', e);
        showToast(_t('shareFailed') + ': ' + e.message);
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
        const req = indexedDB.open('BreezeRadioCache', 2); // 使用 version 2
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

// 通过 cacheId 获取缓存条目
async function _getCacheEntryByCacheId(cacheId) {
    try {
        const db = await new Promise((res, rej) => {
            const req = indexedDB.open('BreezeRadioCache', 2); // 使用 version 2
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

// ============ 下载工具 ============

async function _downloadBlob(blob, filename) {
    const safeName = filename.replace(/[/\\?%*:|"<>]/g, '_');
    const isAndroid = !!(window.Android && typeof window.Android.downloadBase64 === 'function');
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
            window.Android.downloadBase64(safeName, 'audio/mpeg', b64);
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
    const completed = entries.filter(function(e) { return e.downloaded === true; });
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
    const completed = entries.filter(function(e) { return e.downloaded === true; });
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

async function _batchShareSelected() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;

    // 检查 Web Share API 支持
    if (!navigator.share) {
        showToast(_t('shareNotSupported'));
        return;
    }

    const ids = Array.from(_selectedIds);
    const total = ids.length;
    const files = [];

    showToast(_t('preparingShare'));

    for (let i = 0; i < ids.length; i++) {
        const cacheId = ids[i];
        try {
            const entry = await _getCacheEntryByCacheId(cacheId);
            if (!entry) continue;

            const sName = entry.name || entry.stationName || cacheId;
            const fileName = sName + '.mp3';

            let blob;
            if (entry.type === 'hls' && entry.segments && entry.segments.length > 0) {
                blob = new Blob(entry.segments, { type: 'video/mp2t' });
            } else if (entry.blob) {
                blob = entry.blob;
            } else {
                continue;
            }

            const mp3Blob = new Blob([blob], { type: 'audio/mpeg' });
            const file = new File([mp3Blob], fileName, { type: 'audio/mpeg' });
            files.push(file);
        } catch (e) {
            console.warn('[recording-manager] batch share prepare failed:', cacheId, e);
        }
    }

    if (files.length === 0) {
        showToast(_t('noShareableFiles'));
        return;
    }

    try {
        await navigator.share({
            files: files,
            title: _t('shareTitle'),
            text: _t('batchShareText', files.length)
        });
        showToast(_t('shareSuccess'));
    } catch (e) {
        if (e.name === 'AbortError') {
            return;
        }
        console.error('[recording-manager] batch share failed:', e);
        showToast(_t('shareFailed') + ': ' + e.message);
    }
}

async function _batchExportSelected() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;
    const ids = Array.from(_selectedIds);
    const total = ids.length;
    showToast(_t('exportingProgress', 0, total));

    let success = 0;
    for (let i = 0; i < ids.length; i++) {
        const cacheId = ids[i];
        try {
            const entry = await _getCacheEntryByCacheId(cacheId);
            if (!entry) continue;
            const sName = entry.name || entry.stationName || cacheId;
            const truncatedName = sName.length > 10 ? sName.substring(0, 10) : sName;
            const startTime = entry.cachedAt ? new Date(entry.cachedAt) : new Date();
            const timeStr = _formatTimeForFilename(startTime);
            const durationMin = entry.durationMs ? Math.round(entry.durationMs / 60000) : 0;
            const durationStr = durationMin > 0 ? `_${durationMin}min` : '';
            const fileName = `${truncatedName}_${timeStr}${durationStr}.mp3`;

            let blob;
            if (entry.type === 'hls' && entry.segments && entry.segments.length > 0) {
                blob = new Blob(entry.segments, { type: 'video/mp2t' });
            } else if (entry.blob) {
                blob = entry.blob;
            } else {
                continue;
            }
            await _downloadBlob(blob, fileName);
            success++;
            showToast(_t('exportingProgress', success, total));
        } catch (e) {
            console.warn('[recording-manager] batch export failed:', cacheId, e);
        }
    }
    showToast(`导出完成: ${success}/${total}`);
}

async function _batchDeleteSelected() {
    var _t = window.t || function(k) { return k; };
    if (_selectedIds.size === 0) return;
    const count = _selectedIds.size;
    const msg = _t('confirmBatchDelete', count) + '\n' + _t('batchDeleteWarning');
    if (!confirm(msg)) return;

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
        const audio = document.getElementById('audioPlayer');
        if (audio && !audio.paused) audio.pause();
        _renderPlayerBar(null);
    }

    _batchMode = false;
    refreshRecordings();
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
window._batchDeleteSelected = _batchDeleteSelected;
window._batchExportSelected = _batchExportSelected;
window._shareDownload = _shareDownload;
window._batchShareSelected = _batchShareSelected;

console.log('[recording-manager.js] 下载管理页已加载 v2.0');
