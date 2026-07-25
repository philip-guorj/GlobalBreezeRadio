/**
 * recording-manager.js — 下载管理页
 * 职责：展示 BR_Cache 中的已缓存条目，支持播放、删除、导出MP3、停止下载
 * 依赖：cache-system.js（playCacheStation, deleteCache, stopCaching, _brCachingStations, showToast）
 */

let _dlBlob = null;
let _dlActive = null;
let _dlAnimating = false;
let _dlAnimId = 0;
let _refreshTimer = null;

// ============ 页面入口（带防抖）============
function refreshRecordings() {
    if (_refreshTimer) clearTimeout(_refreshTimer);
    _refreshTimer = setTimeout(_doRefreshRecordings, 300);
}

async function _doRefreshRecordings() {
    const list = document.getElementById('recordingList');
    const empty = document.getElementById('recordingEmpty');
    const title = document.getElementById('recordingTitle');
    if (!list) return;

    // 读取缓存条目
    let entries = [];
    try {
        entries = await _readCacheEntries();
    } catch (e) {
        console.warn('[download-mgr] 读取缓存失败:', e);
    }

    // 正在下载中的项（从 _brCachingStations 获取）
    const downloading = [];
    if (window._brCachingStations) {
        for (const [id, info] of window._brCachingStations) {
            downloading.push({ id, ...info });
        }
    }

    // 过滤：已完成 = endTime 存在且没有在下载中
    const downloadingIds = new Set(downloading.map(d => d.id));
    const completed = entries.filter(e => e.endTime && !downloadingIds.has(e.stationId));

    // 更新标题计数
    const total = downloading.length + completed.length;
    if (title) title.textContent = `下载管理 · ${total}`;
    const cntEl = document.getElementById('recordingCount');
    if (cntEl) cntEl.textContent = `${total} 个文件`;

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

    let html = '';

    // --- 下载中 ---
    if (downloading.length > 0) {
        html += `<div class="recording-section-header">⚡ 下载中 (${downloading.length})</div>`;
        for (const dl of downloading) {
            const p = window._brCacheProgress && window._brCacheProgress.get(dl.id);
            const pct = p && p.total ? (p.downloaded / p.total * 100).toFixed(1) : '0';
            const eta = p && p.remaining ? _formatEta(p.remaining) : '--:--';
            html += `
            <div class="recording-item" data-station-id="${dl.id}">
                <div class="recording-item-content" title="${dl.stationName || '未知电台'}">
                    <div class="recording-item-info">
                        <div class="recording-item-title">⚡ ${dl.stationName || '未知电台'}</div>
                        <div class="recording-item-meta">
                            ${dl.minutes}分钟 · ${eta}
                        </div>
                        <div class="dl-progress-bar"><div class="dl-progress-fill" style="width:${pct}%"></div></div>
                    </div>
                </div>
                <div class="recording-item-actions">
                    <button class="recording-action-btn" onclick="event.stopPropagation(); window.stopCaching && window.stopCaching('${dl.id}')" title="停止下载">⏹</button>
                </div>
            </div>`;
        }
    }

    // --- 已完成 ---
    html += `<div class="recording-section-header">📦 已完成 (${completed.length})${totalSize > 0 ? ' · ' + _formatSize(totalSize) : ''}</div>`;

    for (const entry of completed) {
        const rId = entry.stationId;
        const sName = entry.stationName || rId;
        const mins = entry.durationSec ? Math.round(entry.durationSec / 60) : '?';
        const sizeStr = _formatSize(entry.size || 0);
        const dateStr = entry.startTime ? _formatDate(entry.startTime) : '';
        const isActive = _dlActive === rId;

        html += `
        <div class="recording-item${isActive ? ' recording-item--active' : ''}" data-station-id="${rId}">
            <div class="recording-item-content" title="${sName}">
                <div class="recording-item-info">
                    <div class="recording-item-title">📦 ${sName}</div>
                    <div class="recording-item-meta">${dateStr}${dateStr ? ' · ' : ''}${mins}分钟 · ${sizeStr}</div>
                </div>
            </div>
            <div class="recording-item-actions">
                <button class="recording-action-btn" onclick="event.stopPropagation(); _playDownload('${rId}')" title="播放">▶️</button>
                <button class="recording-action-btn" onclick="event.stopPropagation(); _exportDownload('${rId}')" title="导出MP3">💾</button>
                <button class="recording-action-btn recording-action-btn--danger" onclick="event.stopPropagation(); _deleteDownload('${rId}', '${sName}')" title="删除">🗑️</button>
            </div>
        </div>`;
    }

    list.innerHTML = html;
    _updateNavDownloadCount();
}

// ============ 操作函数 ============

async function _playDownload(stationId) {
    if (!stationId || typeof window.playCacheStation !== 'function') return;
    // 找到电台信息
    const map = window._brCacheMap || {};
    const entry = map[stationId];
    if (!entry) { showToast('缓存数据未找到'); return; }
    window.playCacheStation({ id: stationId, name: entry.stationName || stationId });
}

async function _deleteDownload(stationId, name) {
    if (!stationId || typeof window.deleteCache !== 'function') return;
    await window.deleteCache(stationId, name || stationId);
    setTimeout(refreshRecordings, 300);
}

async function _exportDownload(stationId) {
    const map = window._brCacheMap || {};
    const entry = map[stationId];
    if (!entry) { showToast('缓存数据未找到'); return; }

    const station = { id: stationId, name: entry.stationName || stationId };
    showToast('正在准备导出...');

    try {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('BreezeRadioCache');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });

        const tx = db.transaction(['audio_segments', 'audio_data'], 'readonly');
        const segStore = tx.objectStore('audio_segments');
        const audioStore = tx.objectStore('audio_data');

        let blob;
        const sName = station.name || 'unknown';

        if (entry.dataType === 'hls') {
            const segBlobs = [];
            for (const item of entry.items) {
                const b = await _idbGet(audioStore, item.k);
                if (b) segBlobs.push(b);
            }
            if (segBlobs.length === 0) { showToast('缓存数据为空'); db.close(); return; }
            blob = new Blob(segBlobs, { type: 'video/mp2t' });
        } else {
            blob = await _idbGet(audioStore, 'audio_' + stationId);
            if (!blob) { showToast('缓存音频数据丢失'); db.close(); return; }
        }

        db.close();
        await _downloadBlob(blob, sName + '_下载.mp3');
        showToast('已开始下载: ' + sName + '_下载.mp3');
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
        const req = indexedDB.open('BreezeRadioCache');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

    const tx = db.transaction(['cache_entries'], 'readonly');
    const store = tx.objectStore('cache_entries');

    const all = await new Promise((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });

    db.close();
    return all;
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

// ============ 全局导出 ============
window.refreshRecordings = refreshRecordings;
window.stopDownloadPlayback = stopDownloadPlayback;
window._updateNavDownloadCount = _updateNavDownloadCount;

console.log('[recording-manager.js] 下载管理页已加载');
