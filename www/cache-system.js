/**
 * BR Cache System — 电台离线下载模块
 * 
 * 基于 IndexedDB 存储音频流，支持 30min/1h/2h 下载
 * 提供下载管理面板、进度显示、HLS 分段下载
 * 
 * 依赖全局：getAudioUrl, stations, playStation, displayStations, showStatusMsg
 */

// ============ 常量 ============
const CACHE_DB_NAME = 'BreezeRadioCache';
const CACHE_DB_VERSION = 1;
const CACHE_STORE_NAME = 'audioCache';
let cacheDb = null;

// 当前正在下载的电台跟踪 { stationId: { controller, index, chunks } }
let cachingStations = {};
window._brCachingStations = cachingStations;  // 暴露供外部检查

// ============ 辅助函数 ============

// 获取云端代理基础 URL
function _getProxyBase() {
    return (window.RadioConfig && window.RadioConfig.cloudProxyUrl) || 'https://breezeradio.com.cn/proxy/audio?url=';
}

// fetch 网络超时包装：防止页面卡死（兼容无 AbortController 的旧 WebView）
async function fetchWithNetworkTimeout(url, options = {}, timeoutMs = 10000) {
    const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('NetworkTimeout')), timeoutMs);
    });
    try {
        const resp = await Promise.race([fetch(url, options), timeoutPromise]);
        return resp;
    } catch (e) {
        if (e.message === 'NetworkTimeout') {
            console.warn('[cache-system] 网络超时:', url.substring(0, 80));
        }
        throw e;
    }
}


// 从 StreamRouter 解析结果中剥离 exoplayer:// 路由前缀，提取真实 HTTP URL
function getRealAudioUrl(station) {
    const router = window.StreamRouter.createRouter();
    const { url } = router.resolve(station);
    if (!url) return '';
    // APK 中格式：exoplayer://[direct://|tencent://|render://]http://...
    // Web 中格式：http://... 或 https://...
    return url.replace(/^exoplayer:\/\/(?:direct:\/\/|tencent:\/\/|render:\/\/)?/, '');
}

// ============ IndexedDB 操作 ============

function openCacheDb() {
    return new Promise((resolve, reject) => {
        if (cacheDb) { resolve(cacheDb); return; }
        const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
                const store = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'stationId' });
                store.createIndex('expiresAt', 'expiresAt', { unique: false });
            }
        };
        req.onsuccess = (e) => {
            cacheDb = e.target.result;
            resolve(cacheDb);
        };
        req.onerror = (e) => {
            console.error('IndexedDB 打开失败:', e);
            reject(e);
        };
    });
}

function stationId(station) {
    return station.stationuuid || station.id || station.url_resolved || station.url || station.name;
}

// ============ 缓存信息 ============

function getCacheInfo(station) {
    const id = stationId(station);
    const cacheData = window._brCacheMap;
    if (!cacheData) return null;
    return cacheData[id] || null;
}

function formatCacheRange(entry) {
    if (!entry || !entry.cachedAt) return '';
    var start = new Date(entry.cachedAt);
    var end = new Date(entry.cachedAt + (entry.durationMs || 0));
    var fmt = function(d) {
        return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
    };
    return fmt(start) + '~' + fmt(end);
}

// ============ 缓存映射表 ============

async function loadCacheMap() {
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(CACHE_STORE_NAME);
        const allEntries = await new Promise((resolve, reject) => {
            const req = store.getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const map = {};
        for (const entry of allEntries) {
            if (entry.stationId) {
                map[entry.stationId] = entry;
            }
        }
        window._brCacheMap = map;
        updateCacheBtnIndicator();
        return map;
    } catch (e) {
        console.error('加载缓存映射表失败:', e);
        window._brCacheMap = {};
        return {};
    }
}

function updateCacheBtnIndicator() {
    const btn = document.getElementById('manageCacheBtn');
    if (btn) {
        const map = window._brCacheMap || {};
        const count = Object.keys(map).length;
        btn.classList.toggle('has-cache', count > 0);
    }
    // 同时更新底部语言栏的下载管理按钮
    const bottomBtn = document.getElementById('bottomCacheManagerBtn');
    if (bottomBtn) {
        const map = window._brCacheMap || {};
        const count = Object.keys(map).length;
        bottomBtn.classList.toggle('has-cache', count > 0);
    }
}

// ============ 保存/删除 ============

async function saveAudioToCache(station, audioBlob, durationMs) {
    const id = stationId(station);
    const entry = {
        stationId: id,
        name: station.name,
        url: station.url,
        url_resolved: station.url_resolved,
        favicon: station.favicon || '',
        country: station.country || '',
        language: station.language || '',
        tags: station.tags || '',
        codec: station.codec || '',
        bitrate: station.bitrate || 0,
        blob: audioBlob,
        cachedAt: Date.now(),
        durationMs: durationMs,
        size: audioBlob.size,
        type: 'direct'
    };
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        await new Promise((resolve, reject) => {
            const req = store.put(entry);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
        if (!window._brCacheMap) window._brCacheMap = {};
        window._brCacheMap[id] = entry;
        updateCacheBtnIndicator();
        // 自动转录（APK 通过 SubtitleBridge，PWA 通过服务端 API）
        if (audioBlob && audioBlob.size > 0) {
            var shouldTranscribe = typeof window.SubtitleBridge !== 'undefined';
            if (!shouldTranscribe && typeof window.isSubtitleEnabled === 'function' && window.isSubtitleEnabled()) {
                shouldTranscribe = true;
            }
            if (shouldTranscribe) {
                triggerTranscription(id, audioBlob);
            }
        }
        return true;
    } catch (e) {
        console.error('保存下载失败:', e);
        return false;
    }
}

// HLS 专用保存：存分段数组（而非拼接 blob），播放时生成 m3u8
async function saveAudioToCacheHLS(station, segments, durationMs, playlistUrl) {
    const id = stationId(station);
    const totalSize = segments.reduce(function(s, b) { return s + b.size; }, 0);
    const entry = {
        stationId: id,
        name: station.name,
        url: station.url,
        url_resolved: station.url_resolved,
        favicon: station.favicon || '',
        country: station.country || '',
        language: station.language || '',
        tags: station.tags || '',
        codec: station.codec || '',
        bitrate: station.bitrate || 0,
        segments: segments,           // .ts 分段数组
        playlistUrl: playlistUrl,     // 原始 m3u8 URL
        cachedAt: Date.now(),
        durationMs: durationMs,
        size: totalSize,
        type: 'hls'
    };
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        await new Promise((resolve, reject) => {
            const req = store.put(entry);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
        if (!window._brCacheMap) window._brCacheMap = {};
        window._brCacheMap[id] = entry;
        updateCacheBtnIndicator();
        return true;
    } catch (e) {
        console.error('保存 HLS 下载失败:', e);
        return false;
    }
}

async function deleteCache(station) {
    const id = stationId(station);
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        await new Promise((resolve, reject) => {
            const req = store.delete(id);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
        if (window._brCacheMap) {
            delete window._brCacheMap[id];
        }
        const urlKey = '_br_blob_' + id;
        if (window[urlKey]) {
            URL.revokeObjectURL(window[urlKey]);
            delete window[urlKey];
        }
        updateCacheBtnIndicator();
        displayStations(stations, false);
        return true;
    } catch (e) {
        console.error('删除下载失败:', e);
        return false;
    }
}

function confirmDeleteCache(station, callback) {
    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            <div>${window.t('confirmDeletePrefix')}${sName}${window.t('confirmDeleteSuffix')}</div>
            <div style="color:#999;font-size:12px;margin-top:6px;">${window.t('deleteWarning')}</div>
            <div class="confirm-btns">
                <button class="confirm-no">${window.t('cancel')}</button>
                <button class="confirm-yes">${window.t('deleteBtn')}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('.confirm-yes').onclick = async () => {
        overlay.remove();
        if (callback) await callback();
    };
    overlay.querySelector('.confirm-no').onclick = () => overlay.remove();
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

// ============ 下载选择弹窗 ============
// 参数：
//   event  - 点击事件
//   index  - 电台在列表数组中的索引
//   fromFavorites - 可选，true 表示从收藏列表调用，index 对应 window.favorites[]

function showCachePicker(event, index, fromFavorites) {
    event.stopPropagation();
    // 根据调用来源取正确的数组
    const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
    const station = list[index];
    if (!station) return;

    const audioUrl = getRealAudioUrl(station);
    if (!audioUrl) {
        showStatusMsg(window.t('cannotDownload'));
        return;
    }

    const existing = getCacheInfo(station);
    if (existing) {
        showCachedStationMenu(event, station, index, fromFavorites);
        return;
    }

    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const oldOverlay = document.querySelector('.cache-picker-overlay');
    if (oldOverlay) oldOverlay.remove();

    const overlay = document.createElement('div');
    overlay.className = 'cache-picker-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.innerHTML = `
        <div class="cache-picker">
            <h3>${window.t('downloadingPrefix')}${sName}${window.t('downloadingSuffix')}</h3>
            <div style="color:#999;font-size:12px;margin-bottom:8px;">${window.t('selectDuration')}</div>
            <div class="cache-options">
                <div class="cache-option" data-duration="60000">
                    ${window.t('dur1')}
                    <div class="desc">${window.t('dur1Desc')}</div>
                </div>
                <div class="cache-option" data-duration="900000">
                    ${window.t('dur15')}
                    <div class="desc">${window.t('dur15Desc')}</div>
                </div>
                <div class="cache-option" data-duration="1800000">
                    ${window.t('dur30')}
                    <div class="desc">${window.t('dur30Desc')}</div>
                </div>
                <div class="cache-option" data-duration="3600000">
                    ${window.t('dur1h')}
                    <div class="desc">${window.t('dur1hDesc')}</div>
                </div>
            </div>
            <button class="cache-confirm-btn">${window.t('startDownload')}</button>
            <button class="cache-cancel-btn">${window.t('cancel')}</button>
        </div>
    `;
    document.body.appendChild(overlay);

    var selectedDuration = 900000;  // 默认 15 分钟

    overlay.querySelectorAll('.cache-option').forEach(function(el) {
        el.onclick = function() {
            overlay.querySelectorAll('.cache-option').forEach(function(o) { o.classList.remove('selected'); });
            el.classList.add('selected');
            selectedDuration = parseInt(el.dataset.duration);
        };
    });
    // 默认选中第一个时长
    overlay.querySelector('.cache-option').classList.add('selected');

    overlay.querySelector('.cache-confirm-btn').onclick = function() {
        // 立即显示下载标识，不等 startCaching 初始化
        var cacheElId = fromFavorites ? 'station-item-fav-' + index : 'station-item-' + index;
        var cardEl = document.getElementById(cacheElId);
        if (cardEl) {
            var cacheBtn = cardEl.querySelector('.cache-btn');
            if (cacheBtn) {
                cacheBtn.textContent = '0%';
                cacheBtn.classList.add('is-caching');
                cacheBtn.title = window.t('clickToStop');
                cacheBtn.onclick = function(e) {
                    e.stopPropagation();
                    confirmStopCache(index, fromFavorites);
                };
            }
        }
        overlay.remove();
        startCaching(station, index, selectedDuration, fromFavorites);
    };
    overlay.querySelector('.cache-cancel-btn').onclick = () => overlay.remove();
}

// fromFavorites: 可选，true 表示从收藏列表调用，删除/刷新后需刷新收藏列表而非主列表
function showCachedStationMenu(event, station, index, fromFavorites) {
    const existing = getCacheInfo(station);
    if (!existing) return;

    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const cacheRange = formatCacheRange(existing);
    const sizeMb = (existing.size / 1024 / 1024).toFixed(1);

    // 根据 cachePlayer 状态决定播放按钮文字和行为
    const player = getCachePlayer();
    const id = stationId(station);
    let playText = '▶ ' + window.t('playCached');

    const overlay = document.createElement('div');
    overlay.className = 'cache-picker-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.innerHTML = `
        <div class="cache-picker">
                <h3>${window.t('downloadedPrefix')}${sName}${window.t('downloadedSuffix')}</h3>
                <div style="text-align:center;color:#999;font-size:12px;margin-bottom:12px;">${cacheRange} · ${sizeMb} MB</div>
                <div class="cache-options">
                    <div class="cache-option" data-action="play" style="border-color:#22c55e;color:#22c55e;">
                        ${playText}
                    </div>
                    <div class="cache-option" data-action="refresh">
                        ${window.t('reDownload')}
                        <div class="desc">${window.t('reDownloadDesc')}</div>
                    </div>
                    <div class="cache-option" data-action="delete" style="border-color:rgba(239,68,68,0.5);color:#ef4444;">
                        ${window.t('deleteDownload')}
                </div>
            </div>
            <button class="cache-cancel-btn">${window.t('close')}</button>
        </div>
    `;
    document.body.appendChild(overlay);

    // 根据播放状态动态绑定播放按钮行为
    const playBtn = overlay.querySelector('[data-action="play"]');
    if (player && player._currentCacheId === id) {
        if (player.paused) {
            playBtn.textContent = '▶ ' + window.t('resumePlay');
            playBtn.onclick = () => {
                overlay.remove();
                player.play();
                showStatusMsg('▶ ' + window.t('resumeMsg') + (station.name || window.t('unknownStation')));
            };
        } else {
            playBtn.textContent = '⏸ ' + window.t('pause');
            playBtn.onclick = () => {
                overlay.remove();
                player.pause();
                showStatusMsg('⏸ ' + window.t('pausedMsg') + (station.name || window.t('unknownStation')));
            };
        }
    } else {
        playBtn.onclick = () => {
            overlay.remove();
            playCacheStation(station, true);
        };
    }

    overlay.querySelector('[data-action="refresh"]').onclick = () => {
        overlay.remove();
        startCaching(station, index, existing.durationMs || 1800000, fromFavorites);
    };
    overlay.querySelector('[data-action="delete"]').onclick = () => {
        confirmDeleteCache(station, async () => {
            overlay.remove();
            await deleteCache(station);
            // 根据来源刷新正确的列表
            if (fromFavorites && window.displayFavorites) {
                window.displayFavorites();
            } else {
                displayStations(stations, false);
            }
        });
    };
    overlay.querySelector('.cache-cancel-btn').onclick = () => overlay.remove();
}

// ============ 缓存管理面板 ============

function showCacheManager() {
    const map = window._brCacheMap || {};
    const entries = Object.values(map).sort(function(a, b) { return (b.cachedAt || 0) - (a.cachedAt || 0); });
    window._brCacheManagerEntries = entries;

    const activeDownloads = Object.values(cachingStations || {});

    const overlay = document.createElement('div');
    overlay.className = 'cache-manager-overlay';
    overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

    var refreshId;
    function buildHTML() {
        var totalSize = entries.reduce(function(s, e) { return s + (e.size || 0); }, 0);

        // --- 下载中 ---
        var activeHtml = '';
        if (activeDownloads.length > 0) {
            activeDownloads.forEach(function(dl) {
                var name = (dl.name || '?').replace(/"/g, '&quot;');
                var elapsed = ((Date.now() - dl.startTime) / 1000).toFixed(0);
                var pct = Math.min(99, Math.round((Date.now() - dl.startTime) / dl.durationMs * 100));
                var durMin = Math.round(dl.durationMs / 60000);
                activeHtml += '<div class="cm-active-item">'
                    + '<div class="cm-active-name">' + name + '</div>'
                    + '<div class="cm-progress"><div class="cm-progress-bar" style="width:' + pct + '%"></div></div>'
                    + '<div class="cm-active-meta">' + pct + '% · ' + durMin + '分钟 · 已用' + elapsed + '秒</div>'
                    + '<div class="cm-active-actions">'
                    + '<button class="cm-active-stop" onclick="event.stopPropagation(); confirmStopDownload(\'' + name + '\')">⏹ 停止</button>'
                    + '</div>'
                    + '</div>';
            });
        }

        // --- 已完成 ---
        var completedHtml = '';
        if (entries.length === 0) {
            completedHtml = '<div class="cache-manager-empty">' + (window.t('noCacheShort') || '暂无下载') + '</div>';
        } else {
            entries.forEach(function(entry, idx) {
                var name = (entry.name || (window.t('unknownStation') || '未知电台')).replace(/"/g, '&quot;');
                var sizeMb = ((entry.size || 0) / 1024 / 1024).toFixed(1);
                var cacheDate = new Date(entry.cachedAt || 0);
                var dateStr = cacheDate.getFullYear() + '/' + String(cacheDate.getMonth()+1).padStart(2,'0') + '/' + String(cacheDate.getDate()).padStart(2,'0');
                var range = formatCacheRange(entry);
                var subtitleStatus = '';
                if (entry.transcriptSegments && entry.transcriptSegments.length > 0) {
                    var hasTranslation = entry.transcriptSegments.some(function(s) { return s && s.d; });
                    if (hasTranslation) {
                        subtitleStatus = '<span class="cm-subtitle-status cm-subtitle-ok">✅ ' + (window.t('subtitleReady') || '字幕就绪') + ' + ' + (window.t('translated') || '已翻译') + '</span>';
                    } else {
                        subtitleStatus = '<span class="cm-subtitle-status cm-subtitle-ok">✅ ' + (window.t('subtitleReady') || '字幕就绪') + '</span>';
                    }
                } else if (entry.transcript) {
                    subtitleStatus = '<span class="cm-subtitle-status cm-subtitle-text">📝 ' + (window.t('subtitleReady') || '字幕就绪') + '</span>';
                } else {
                    subtitleStatus = '<span class="cm-subtitle-status cm-subtitle-none">❌ ' + (window.t('noSubtitle') || '无字幕') + '</span>';
                }
                var hasSubtitle = entry.transcriptSegments && entry.transcriptSegments.length > 0;
                completedHtml += '<div class="cache-manager-item">'
                    + '<div class="cm-icon">📦</div>'
                    + '<div class="cm-info">'
                    + '<div class="cm-name">' + name + '</div>'
                    + '<div class="cm-meta">' + dateStr + ' · ' + sizeMb + ' MB' + (range ? ' · ' + range : '') + '</div>'
                    + '<div class="cm-meta">' + subtitleStatus + '</div>'
                    + '</div>'
                    + '<div class="cm-actions">'
                    + '<button class="cm-action-btn" data-action="play" data-idx="' + idx + '">▶</button>'
                    + '<button class="cm-action-btn" data-action="pause" data-idx="' + idx + '">⏸</button>'
                    + '<button class="cm-action-btn subtitle-btn ' + (hasSubtitle ? 'has-subtitle' : 'no-subtitle') + '" data-action="subtitle" data-idx="' + idx + '" title="' + (hasSubtitle ? (window.t('subtitleBtn') || '字幕') : (window.t('noSubtitle') || '无字幕')) + '">' + (window.t('subtitleBtn') || '字幕') + '</button>'
                    + '<button class="cm-action-btn danger" data-action="delete" data-idx="' + idx + '">🗑</button>'
                    + '</div>'
                    + '</div>';
            });
        }

        overlay.innerHTML = '<div class="cache-manager-panel">'
            + '<h3>' + (window.t('cacheManagerTitle') || '下载管理') + '</h3>'
            + (activeDownloads.length > 0 ? '<div class="cm-section-title">⚡ 下载中 (' + activeDownloads.length + ')</div>' + activeHtml : '')
            + '<div class="cm-section-title">📦 已完成 (' + entries.length + ')</div>'
            + '<div class="cm-section-meta">共 ' + (totalSize / 1024 / 1024).toFixed(1) + ' MB</div>'
            + '<div class="cache-manager-list">' + completedHtml + '</div>'
            + '<div class="cache-manager-footer">'
            + '<button class="cache-cancel-btn" onclick="clearInterval(' + refreshId + '); this.closest(\'.cache-manager-overlay\').remove()">' + (window.t('close') || '关闭') + '</button>'
            + '</div>'
            + '</div>';

        // 绑定完成区按钮
        overlay.querySelectorAll('.cm-action-btn').forEach(function(btn) {
            btn.onclick = function(e) {
                e.stopPropagation();
                var action = this.dataset.action;
                var idx = parseInt(this.dataset.idx);
                handleCacheManagerAction(action, idx, overlay);
            };
        });

        // 如果所有下载完成且没有完成项，关闭面板
        if (activeDownloads.length === 0 && entries.length === 0) {
            clearInterval(refreshId);
            overlay.innerHTML = '<div class="cache-manager-panel">'
                + '<h3>' + (window.t('cacheManagerTitle') || '下载管理') + '</h3>'
                + '<div class="cache-manager-empty">' + (window.t('noCacheShort') || '暂无下载') + '</div>'
                + '<div class="cache-manager-footer">'
                + '<button class="cache-cancel-btn" onclick="this.closest(\'.cache-manager-overlay\').remove()">' + (window.t('close') || '关闭') + '</button>'
                + '</div>'
                + '</div>';
        }
    }

    buildHTML();
    document.body.appendChild(overlay);

    // 自动刷新
    refreshId = setInterval(function() {
        if (!document.contains(overlay)) { clearInterval(refreshId); return; }
        // 检查进行中的下载是否已完成
        var newActives = Object.values(cachingStations || {});
        if (newActives.length !== activeDownloads.length) {
            // 有变化，重新渲染
            buildHTML();
        } else if (newActives.length > 0) {
            // 只更新进度条
            var bars = overlay.querySelectorAll('.cm-progress-bar');
            var metas = overlay.querySelectorAll('.cm-active-meta');
            newActives.forEach(function(dl, i) {
                var pct = Math.min(99, Math.round((Date.now() - dl.startTime) / dl.durationMs * 100));
                var elapsed = ((Date.now() - dl.startTime) / 1000).toFixed(0);
                if (bars[i]) bars[i].style.width = pct + '%';
                if (metas[i]) metas[i].textContent = pct + '% · ' + Math.round(dl.durationMs / 60000) + '分钟 · 已用' + elapsed + '秒';
            });
        }
    }, 1000);
}

// 停止下载确认（从管理面板调用）
window.confirmStopDownload = function(name) {
    var id = null;
    for (var k in cachingStations) {
        if (cachingStations[k].name === name) { id = k; break; }
    }
    if (!id) return;
    var dl = cachingStations[id];
    var station = { name: name, url: '', url_resolved: id };
    confirmDeleteCache(station, function() {
        if (dl.controller) {
            dl.controller._stoppedByUser = true;
            dl.controller.abort();
        }
        if (dl.chunks) dl.chunks.length = 0;
        delete cachingStations[id];
        displayStations(stations, false);
    });
};

function handleCacheManagerAction(action, idx, overlay) {
    const entries = window._brCacheManagerEntries || [];
    const entry = entries[idx];
    if (!entry) {
        showStatusMsg(window.t('cacheNotFound'));
        return;
    }
    // 构造 minimal station 对象
    const station = {
        stationuuid: entry.stationId,
        name: entry.name,
        url: entry.url,
        url_resolved: entry.url_resolved,
        favicon: entry.favicon,
        country: entry.country,
        language: entry.language,
        tags: entry.tags,
        codec: entry.codec,
        bitrate: entry.bitrate
    };

    if (action === 'play') {
        overlay.remove();
        playCacheStation(station, true);
    } else if (action === 'pause') {
        var cp = getCachePlayer();
        if (cp && cp._currentCacheId === entry.stationId && !cp.paused) {
            cp.pause();
            showStatusMsg('⏸ ' + window.t('pausedMsg') + (station.name || ''));
        }
    } else if (action === 'subtitle') {
        overlay.remove();
        if (entry.transcriptSegments && entry.transcriptSegments.length > 0) {
            // 有字幕：播放缓存音频（自动显示字幕）
            playCacheStation(station, true);
        } else {
            // 无字幕：尝试转录
            showStatusMsg(window.t('noSubtitle') || '无字幕');
            if (entry.blob) {
                triggerTranscription(entry.stationId, entry.blob, true);
                showStatusMsg('⏳ ' + (window.t('subtitleBtn') || '字幕') + '...');
            } else {
                // 尝试从 IndexedDB 读取 blob
                showStatusMsg('⏳ ' + (window.t('readingCache') || '读取中...'));
                openCacheDb().then(function(db) {
                    var tx = db.transaction(CACHE_STORE_NAME, 'readonly');
                    var store = tx.objectStore(CACHE_STORE_NAME);
                    var req = store.get(entry.stationId);
                    req.onsuccess = function() {
                        var fullEntry = req.result;
                        if (fullEntry && fullEntry.blob) {
                            triggerTranscription(entry.stationId, fullEntry.blob, true);
                            showStatusMsg('⏳ ' + (window.t('subtitleBtn') || '字幕') + '...');
                        }
                    };
                });
            }
        }
    } else if (action === 'delete') {
        confirmDeleteCache(station, async function() {
            await deleteCache(station);
            overlay.remove();
            setTimeout(function() { showCacheManager(); }, 300);
        });
    } else if (action === 'refresh') {
        overlay.remove();
        // 在 stations 数组中查找该电台的真实索引
        let stationIndex = -1;
        if (window.stations) {
            for (let i = 0; i < window.stations.length; i++) {
                if (stationId(window.stations[i]) === entry.stationId) {
                    stationIndex = i;
                    break;
                }
            }
        }
        startCaching(station, stationIndex, entry.durationMs || 1800000);
    }
}

// ============ 下载引擎 ============

// fromFavorites: 可选，true 表示调用来源是收藏列表，刷新 UI 时需调 displayFavorites 而非 displayStations
async function startCaching(station, index, durationMs, fromFavorites) {
    const id = stationId(station);
    if (cachingStations[id]) {
        console.warn('正在下载中...');
        return;
    }

    const audioUrl = getRealAudioUrl(station);
    if (!audioUrl) {
        showStatusMsg(window.t('cannotDownload'));
        return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), durationMs);

    const chunks = [];
    let abortedByTimer = false;
    let stoppedByUser = false;
    const startTime = Date.now();

    cachingStations[id] = { controller, index, chunks, name: station.name, durationMs, startTime, streamType: 'http', fromFavorites };
    // 根据来源刷新正确的列表
    if (fromFavorites && window.displayFavorites) {
        window.displayFavorites();
    } else {
        displayStations(stations, false);
    }

    try {
        // CORS 受限域名（如 playtv-live.ifeng.com）需通过云端代理拉取 m3u8
        const _corsBad = typeof window._isCorsRestricted === 'function' && window._isCorsRestricted(audioUrl);
        const _pb = _getProxyBase();
        let response;
        if (_corsBad) {
            console.log('[cache] CORS 受限，通过代理获取 m3u8:', audioUrl.substring(0, 60));
            response = await fetchWithNetworkTimeout(_pb + encodeURIComponent(audioUrl), { signal: controller.signal }, 10000);
        } else {
            response = await fetchWithNetworkTimeout(audioUrl, { signal: controller.signal }, 10000);
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);

        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        const isHLS = contentType.includes('mpegurl') || contentType.includes('vnd.apple') || /\.m3u8(\?|$)/i.test(audioUrl || '');
        if (isHLS) {
            clearTimeout(timeoutId);
            const playlistText = await response.text();
            return startCachingHLS(station, index, durationMs, playlistText, audioUrl, fromFavorites, _corsBad);
        }

        const reader = response.body.getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);

                const elapsed = Date.now() - startTime;
                const pct = Math.min(99, Math.round((elapsed / durationMs) * 100));
                updateCacheProgress(index, pct, fromFavorites);
            }
        } catch (readErr) {
            if (readErr.name === 'AbortError') {
                if (controller._stoppedByUser) {
                    stoppedByUser = true;
                } else {
                    abortedByTimer = true;
                }
            } else {
                throw readErr;
            }
        }

        if (stoppedByUser) {
            chunks.length = 0;
            clearTimeout(timeoutId);
            delete cachingStations[id];
            // 根据来源刷新正确的列表
            if (fromFavorites && window.displayFavorites) {
                window.displayFavorites();
            } else {
                displayStations(stations, false);
            }
            return;
        }

        if (chunks.length > 0) {
            const mimeType = response.headers.get('content-type') || 'audio/mpeg';
            const blob = new Blob(chunks, { type: mimeType });
            chunks.length = 0;

            const elapsedSec = (Date.now() - startTime) / 1000;
            const sizeMB = blob.size / 1024 / 1024;
            console.log(`✅ 缓存${abortedByTimer ? '完成(到时)' : '完成'}: ${station.name}, ${sizeMB.toFixed(1)}MB, 耗时${elapsedSec.toFixed(1)}s`);

            if (!abortedByTimer && elapsedSec < 3 && sizeMB < 0.1) {
                throw new Error(window.t('downloadTooFast'));
            }

            const saved = await saveAudioToCache(station, blob, durationMs);
            if (!saved) throw new Error(window.t('saveFailed'));
        }

        clearTimeout(timeoutId);
        delete cachingStations[id];
        // 根据来源刷新正确的列表
        if (fromFavorites && window.displayFavorites) {
            window.displayFavorites();
        } else {
            displayStations(stations, false);
        }
        showStatusMsg(window.t('downloadComplete') + station.name);

    } catch (e) {
        clearTimeout(timeoutId);
        deleteCache(station).catch(() => {});
        delete cachingStations[id];
        // 根据来源刷新正确的列表
        if (fromFavorites && window.displayFavorites) {
            window.displayFavorites();
        } else {
            displayStations(stations, false);
        }
        if (e.message === 'NetworkTimeout') {
            showStatusMsg(window.t('networkTimeout'));
            return;
        }

        if (e.name === 'AbortError') {
            console.log(`⏰ 缓存连接中断: ${station.name}`);
        } else if (e.message && e.message.includes('HLS')) {
            showStatusMsg(window.t('hlsCannotDownload'));
        } else if (e.message && (e.message.includes('数据量异常') || e.message.includes('data abnormal'))) {
            showStatusMsg(window.t('downloadDataError'));
        } else {
            console.error('下载失败:', station.name, e);
            showStatusMsg(window.t('downloadFailed') + (e.message || '').substring(0, 50));
        }
    }
}

function stopCaching(index, fromFavorites) {
    const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
    const station = list[index];
    if (!station) return;
    const id = stationId(station);
    const entry = cachingStations[id];
    if (!entry) return;

    entry.controller._stoppedByUser = true;
    entry.controller.abort();
    if (entry.chunks) entry.chunks.length = 0;
    showStatusMsg(window.t('downloadStopped'));
}

// ============ HLS 分段下载 ============

// fromFavorites: 可选，true 表示调用来源是收藏列表
async function startCachingHLS(station, index, durationMs, playlistText, playlistUrl, fromFavorites, corsRestricted) {
    const id = stationId(station);

    const lines = playlistText.split('\n');
    const segments = [];
    let currentDuration = 0;
    let isMasterPlaylist = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('#EXT-X-STREAM-INF')) {
            isMasterPlaylist = true;
        } else if (trimmed.startsWith('#EXTINF:')) {
            currentDuration = parseFloat(trimmed.replace('#EXTINF:', '').split(',')[0]) || 0;
        } else if (trimmed && !trimmed.startsWith('#')) {
            let segUrl = trimmed;
            try { segUrl = new URL(trimmed, playlistUrl).href; } catch(e) {}
            segments.push({ url: segUrl, duration: currentDuration });
            currentDuration = 0;
        }
    }

    if (isMasterPlaylist && segments.length > 0) {
        console.log(`🔄 HLS 主列表，递归解析子列表: ${segments[0].url}`);
        try {
            const subResp = await fetchWithNetworkTimeout(segments[0].url, {}, 10000);
            const subText = await subResp.text();
            return startCachingHLS(station, index, durationMs, subText, segments[0].url, fromFavorites, corsRestricted);
        } catch (e) {
            showStatusMsg(window.t('hlsSublistFailed'));
            delete cachingStations[id];
            // 根据来源刷新正确的列表

            if (fromFavorites && window.displayFavorites) {

                window.displayFavorites();

            } else {

                displayStations(stations, false);

            }
            return;
        }
    }

    const validSegments = segments.filter(s => !/\.m3u8(\?|$)/i.test(s.url));
    if (validSegments.length === 0 && segments.length > 0) {
        console.log(`🔄 HLS 分段均为子列表，递归: ${segments[0].url}`);
        try {
            const subResp = await fetchWithNetworkTimeout(segments[0].url, {}, 10000);
            const subText = await subResp.text();
            return startCachingHLS(station, index, durationMs, subText, segments[0].url, fromFavorites, corsRestricted);
        } catch (e) {
            showStatusMsg(window.t('hlsSublistFailed'));
            delete cachingStations[id];
            // 根据来源刷新正确的列表

            if (fromFavorites && window.displayFavorites) {

                window.displayFavorites();

            } else {

                displayStations(stations, false);

            }
            return;
        }
    }

    if (validSegments.length === 0) {
        showStatusMsg(window.t('hlsPlaylistEmpty'));
        delete cachingStations[id];
        // 根据来源刷新正确的列表

        if (fromFavorites && window.displayFavorites) {

            window.displayFavorites();

        } else {

            displayStations(stations, false);

        }
        return;
    }

    let totalSegmentDuration = 0;
    const targetSegments = [];
    for (const seg of validSegments) {
        targetSegments.push(seg);
        totalSegmentDuration += seg.duration || 10;
        if (totalSegmentDuration * 1000 >= durationMs) break;
    }

    // 安全上限：最多下载目标段数的 3 倍（防止直播流无限下载）
    const maxSegments = Math.max(targetSegments.length * 3, Math.ceil(durationMs / 10000) * 3);
    console.log(`🎬 HLS 下载: ${station.name}, 目标 ${targetSegments.length} 段, 安全上限 ${maxSegments} 段`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), durationMs + 30000);

    const chunks = [];
    const seenUrls = new Set();
    let stoppedByUser = false;
    let accumulatedDuration = 0;
    const startTime = Date.now();

    cachingStations[id] = { controller, index, chunks, name: station.name, durationMs, startTime, streamType: 'hls', fromFavorites };

    // 使用 targetSegments 限制最多下载段数，避免直播流无限下载
    let downloadedCount = 0;
    const maxTargetSegments = Math.max(targetSegments.length, Math.ceil(durationMs / 10000) * 2);

    try {
        while (accumulatedDuration * 1000 < durationMs && downloadedCount < maxTargetSegments) {
            if (controller.signal.aborted) break;

            let currentPlaylist = playlistText;
            let currentUrl = playlistUrl;
            if (accumulatedDuration > 0) {
                try {
                    const resp = corsRestricted
                        ? await fetchWithNetworkTimeout(_getProxyBase() + encodeURIComponent(playlistUrl), { signal: controller.signal }, 10000)
                        : await fetchWithNetworkTimeout(playlistUrl, { signal: controller.signal }, 10000);
                    currentPlaylist = await resp.text();
                } catch (e) {
                    if (e.name === 'AbortError') break;
                    console.warn('获取 HLS 播放列表更新失败:', e.message);
                    break;
                }
            }

            const currSegments = [];
            const currLines = currentPlaylist.split('\n');
            let segDuration = 0;
            for (const line of currLines) {
                const trimmed = line.trim();
                if (trimmed.startsWith('#EXTINF:')) {
                    segDuration = parseFloat(trimmed.replace('#EXTINF:', '').split(',')[0]) || 0;
                } else if (trimmed && !trimmed.startsWith('#')) {
                    let segUrl = trimmed;
                    try { segUrl = new URL(trimmed, currentUrl).href; } catch(e) {}
                    currSegments.push({ url: segUrl, duration: segDuration || 10 });
                    segDuration = 0;
                }
            }

            let newSegments = 0;
            // 安全上限检查
            if (chunks.length >= maxSegments) {
                console.warn(`HLS 下载达到安全上限 ${maxSegments} 段，强制停止`);
                break;
            }
            for (let i = 0; i < currSegments.length; i++) {
                if (controller.signal.aborted) break;
                const seg = currSegments[i];
                if (seenUrls.has(seg.url)) continue;
                seenUrls.add(seg.url);

                try {
                    const segResp = corsRestricted
                        ? await fetchWithNetworkTimeout(_getProxyBase() + encodeURIComponent(seg.url), { signal: controller.signal }, 10000)
                        : await fetchWithNetworkTimeout(seg.url, { signal: controller.signal }, 10000);
                    if (!segResp.ok) continue;
                    const segBlob = await segResp.blob();
                    chunks.push(segBlob);
                    accumulatedDuration += seg.duration;
                    newSegments++;
                    downloadedCount++;
                } catch (e) {
                    if (e.name === 'AbortError') break;
                    console.warn(`分段下载跳过: ${seg.url.substring(0,60)}`);
                }
            }

            const pct = Math.min(99, Math.round((accumulatedDuration * 1000 / durationMs) * 100));
            // 已达目标时长，强制退出
            if (accumulatedDuration * 1000 >= durationMs) {
                console.log(`✅ HLS 下载已达目标时长，停止`);
                break;
            }
            updateCacheProgressHLS(index, pct, chunks.length, Math.ceil(durationMs / 10000), fromFavorites);

            if (newSegments === 0 && accumulatedDuration * 1000 < durationMs) {
                await new Promise(r => setTimeout(r, 5000));
            }
        }
    } catch (e) {
        if (e.name === 'AbortError') {
            if (controller._stoppedByUser) {
                stoppedByUser = true;
            }
        } else {
            console.error('HLS 分段下载失败:', e);
        }
    }

    clearTimeout(timeoutId);

    if (stoppedByUser) {
        chunks.length = 0;
        delete cachingStations[id];
        // 根据来源刷新正确的列表

        if (fromFavorites && window.displayFavorites) {

            window.displayFavorites();

        } else {

            displayStations(stations, false);

        }
        return;
    }

    if (chunks.length > 0) {
        const segmentCount = chunks.length;
        const sizeMB = chunks.reduce(function(s, b) { return s + b.size; }, 0) / 1024 / 1024;
        const elapsedSec = (Date.now() - startTime) / 1000;
        console.log(`✅ HLS下载完成: ${station.name}, ${segmentCount}段/${(accumulatedDuration/60).toFixed(1)}分钟 → ${sizeMB.toFixed(1)}MB, 耗时${elapsedSec.toFixed(1)}s`);

        if (sizeMB < 0.1) {
            showStatusMsg(window.t('downloadDataError'));
            delete cachingStations[id];
            if (fromFavorites && window.displayFavorites) {
                window.displayFavorites();
            } else {
                displayStations(stations, false);
            }
            return;
        }

        // HLS: 保存分段数组 + playlist URL，不拼接（拼接的 TS 无法播放）
        const saved = await saveAudioToCacheHLS(station, chunks.slice(), durationMs, playlistUrl);
        chunks.length = 0;
        if (!saved) {
            showStatusMsg(window.t('saveDownloadFailed'));
            delete cachingStations[id];
            // 根据来源刷新正确的列表

            if (fromFavorites && window.displayFavorites) {

                window.displayFavorites();

            } else {

                displayStations(stations, false);

            }
            return;
        }
    }

    delete cachingStations[id];
    // 根据来源刷新正确的列表

    if (fromFavorites && window.displayFavorites) {

        window.displayFavorites();

    } else {

        displayStations(stations, false);

    }
    showStatusMsg(window.t('downloadComplete') + station.name);
}

// ============ 停止下载确认 ============

function confirmStopCache(index, fromFavorites) {
    const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
    const station = list[index];
    if (!station) return;
    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');

    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            ${window.t('confirmStopPrefix')}${sName}${window.t('confirmStopSuffix')}<br>${window.t('deleteDownloadedData')}
            <div class="confirm-btns">
                <button class="confirm-no">${window.t('cancel')}</button>
                <button class="confirm-yes">${window.t('stopBtn')}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('.confirm-no').onclick = () => overlay.remove();
    overlay.querySelector('.confirm-yes').onclick = () => {
        overlay.remove();
        stopCaching(index, fromFavorites);
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

// ============ 进度显示 ============

function updateCacheProgressHLS(index, pct, current, total, fromFavorites) {
    const elId = fromFavorites ? 'station-item-fav-' + index : 'station-item-' + index;
    const el = document.getElementById(elId);
    if (!el) return;
    const cacheBtn = el.querySelector('.cache-btn');
    if (cacheBtn) {
        const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
        const station = list[index];
        const id = station ? stationId(station) : null;
        const isCaching = id && cachingStations[id];
        if (isCaching) {
            cacheBtn.textContent = window.t('segments') + current + '/' + total;
            cacheBtn.classList.add('is-caching');
            cacheBtn.title = window.t('clickToStop');
            cacheBtn.onclick = function(e) {
                e.stopPropagation();
            confirmStopCache(index, fromFavorites);
            };
        }
    }
}

function updateCacheProgress(index, pct, fromFavorites) {
    const elId = fromFavorites ? 'station-item-fav-' + index : 'station-item-' + index;
    const el = document.getElementById(elId);
    if (!el) return;
    const cacheBtn = el.querySelector('.cache-btn');
    if (cacheBtn) {
        const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
        const station = list[index];
        const id = station ? stationId(station) : null;
        const isCaching = id && cachingStations[id];
        if (isCaching) {
            cacheBtn.textContent = Math.round(pct) + '%';
            cacheBtn.classList.add('is-caching');
            cacheBtn.title = window.t('clickToStop');
            cacheBtn.onclick = function(e) {
                e.stopPropagation();
            confirmStopCache(index, fromFavorites);
            };
        }
    }
}

// ============ 播放集成 ============

async function getCachedAudioUrl(station) {
    const id = stationId(station);
    const urlKey = '_br_blob_' + id;
    if (window[urlKey]) return window[urlKey];

    const info = getCacheInfo(station);
    if (!info) return null;

    // HLS 缓存：用分段生成 m3u8
    if (info.type === 'hls' && info.segments && info.segments.length > 0) {
        // 防御性检查：验证 segments 是真正的 Blob（而非被转录覆盖的文本对象）
        if (typeof info.segments[0].size !== 'number') {
            console.warn('[cache] HLS 缓存已损坏（segments 被转录覆盖），请重新下载');
            return null;
        }
        var lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10'];
        info.segments.forEach(function(seg, i) {
            var segUrl = URL.createObjectURL(seg);
            lines.push('#EXTINF:3.0,');
            lines.push(segUrl);
        });
        lines.push('#EXT-X-ENDLIST');
        var m3u8Blob = new Blob([lines.join('\n')], { type: 'application/vnd.apple.mpegurl' });
        var url = URL.createObjectURL(m3u8Blob);
        window[urlKey] = url;
        window[urlKey + '_hls'] = true;
        return url;
    }

    // 普通缓存：直接 Blob URL
    if (info.blob) {
        const url = URL.createObjectURL(info.blob);
        window[urlKey] = url;
        return url;
    }
    return null;
}

// getPlaybackUrl: 使用 StreamRouter 解析，Web 端返回实时流（缓存由独立播放器管理）
async function getPlaybackUrl(station) {
    const router = window.StreamRouter.createRouter();
    const { url, platform } = router.resolve(station);
    
    if (!url) return '';
    
    // 离线时才使用缓存
    if (platform === 'web' && window.getCachedUrl && !navigator.onLine) {
        const cachedUrl = await window.getCachedUrl(station);
        if (cachedUrl) return cachedUrl;
    }
    
    return url;
}

// ============ 下载管理器面板 ============

function toggleCacheManager() {
    const existing = document.querySelector('.cache-manager');
    if (existing) { existing.remove(); return; }

    const overlay = document.createElement('div');
    overlay.className = 'cache-manager';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

    const map = window._brCacheMap || {};
    const entries = Object.values(map).sort((a, b) => b.cachedAt - a.cachedAt);
    const totalSize = entries.reduce((s, e) => s + (e.size || 0), 0);

    let itemsHtml = '';
    if (entries.length === 0) {
        itemsHtml = '<div class="empty-msg">' + window.t('noCacheShort') + '</div>';
    } else {
        for (const entry of entries) {
            const range = formatCacheRange(entry);
            const sizeMb = (entry.size / 1024 / 1024).toFixed(1);
            itemsHtml += `
                <div class="cached-item">
                    <span class="cached-name">${entry.name}</span>
                    <span class="cached-expiry" title="${window.t('downloadingTimeRange')}">
                        ${range} · ${sizeMb}MB
                    </span>
                    <button class="cached-play-btn" data-sid="${entry.stationId}" title="${window.t('playBtn')}">▶</button>
                    <button class="cached-save-btn" data-sid="${entry.stationId}" title="${window.t('exportFile')}">⬇</button>
                    <button class="cached-delete-btn" data-sid="${entry.stationId}" title="${window.t('deleteBtn')}">✕</button>
                </div>
            `;
        }
    }

    overlay.innerHTML = `
        <div class="cache-manager-panel">
            <div class="panel-header">
                <h3>${window.t('cacheManagerTitle')}</h3>
                <button class="close-btn" onclick="this.closest('.cache-manager').remove()">✕</button>
            </div>
            <div class="cache-info">${window.t('stationCount', entries.length)} · ${window.t('totalSize', (totalSize / 1024 / 1024).toFixed(1))}</div>
            ${itemsHtml}
        </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelectorAll('.cached-play-btn').forEach(btn => {
        btn.onclick = async (e) => {
            e.stopPropagation();
            const sid = btn.dataset.sid;
            const entry = map[sid];
            if (!entry) return;
            const station = {
                stationuuid: sid,
                name: entry.name,
                url: entry.url,
                url_resolved: entry.url_resolved
            };
            playCacheStation(station);
        };
    });
    // 导出文件按钮
    overlay.querySelectorAll('.cached-save-btn').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            const sid = btn.dataset.sid;
            const entry = map[sid];
            if (!entry) return;
            // HLS: 拼接分段为单文件导出（仅用于保存，不保证直接播放）
            var blob = entry.blob;
            if (!blob && entry.segments && entry.segments.length > 0) {
                blob = new Blob(entry.segments, { type: 'audio/mp2t' });
            }
            if (!blob) return;
            var range = formatCacheRange(entry);
            var filename = (entry.name || window.t('stationDefaultName')).replace(/[\/\\:*?"<>|]/g, '') + '_' + range + '.mp3';
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        };
    });
    overlay.querySelectorAll('.cached-delete-btn').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            const sid = btn.dataset.sid;
            const entry = map[sid];
            if (!entry) return;
            const station = {
                id: entry.stationId,
                url: entry.url,
                url_resolved: entry.url_resolved,
                name: entry.name
            };
            confirmDeleteCache(station, async () => {
                await deleteCache(station);
                overlay.remove();
                toggleCacheManager();
                displayStations(stations, false);
            });
        };
    });
}

// ============ 独立缓存播放器（不与主播放器冲突）============

let _cachePlayer = null;
function getCachePlayer() {
    if (!_cachePlayer) {
        _cachePlayer = document.getElementById('cachePlayer');
    }
    return _cachePlayer;
}

// 播放缓存的电台音频（使用独立播放器，不干扰主播放器）
// 始终重新播放（从头开始），暂停/恢复通过菜单按钮控制
async function playCacheStation(station, forceRestart) {
    const player = getCachePlayer();
    if (!player) return;
    const id = stationId(station);
    const entry = getCacheInfo(station);
    if (!entry) {
        showStatusMsg(window.t('cacheNotFound'));
        return;
    }

    // 同一个电台正在播放，且不是强制重启 → 暂停
    if (!forceRestart && player._currentCacheId === id && !player.paused) {
        player.pause();
        showStatusMsg('⏸ ' + window.t('pausedMsg') + (station.name || window.t('unknownStation')));
        return;
    }

    // HLS 缓存：从 segments 数组生成 m3u8 + 用 HLS.js 播放
    if (entry.type === 'hls' && entry.segments && entry.segments.length > 0) {
        // 清理旧的 HLS 实例
        if (player._hls) {
            player._hls.destroy();
            player._hls = null;
        }
        if (player._currentBlobUrl) {
            URL.revokeObjectURL(player._currentBlobUrl);
        }
        player._currentCacheId = id;

        // 用 getCachedAudioUrl 生成 m3u8（内部为每个 segment 创建 blob URL）
        const m3u8Url = await getCachedAudioUrl(station);
        if (!m3u8Url) {
            showStatusMsg(window.t('cacheInvalid'));
            return;
        }
        player._currentBlobUrl = m3u8Url;

        if (window.Hls && window.Hls.isSupported()) {
            var hls = new window.Hls({ enableWorker: false, lowLatencyMode: false });
            hls.loadSource(m3u8Url);
            hls.attachMedia(player);
            hls.on(window.Hls.Events.MANIFEST_PARSED, function() {
                player.play().then(function() {
                    showStatusMsg(window.t('cachePlaying') + (station.name || ''));
                }).catch(function(e) {
                    console.error('HLS 缓存播放失败:', e);
                    showStatusMsg(window.t('playFailed') + e.message);
                });
            });
            hls.on(window.Hls.Events.ERROR, function(event, data) {
                if (data.fatal) {
                    console.error('HLS 缓存播放致命错误:', data);
                    showStatusMsg(window.t('playFailed') + ' HLS error');
                }
            });
            player._hls = hls;
        } else {
            // 降级：尝试原生 HLS 播放（Safari）
            player.src = m3u8Url;
            player.play().then(function() {
                showStatusMsg(window.t('cachePlaying') + (station.name || ''));
            }).catch(function(e) {
                console.error('缓存播放失败:', e);
                showStatusMsg(window.t('playFailed') + e.message);
            });
        }
        return;
    }

    // 普通缓存：直接 Blob URL
    let blob = entry.blob;
    if (!blob) {
        showStatusMsg(window.t('readingCache'));
        try {
            const db = await openCacheDb();
            const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
            const store = tx.objectStore(CACHE_STORE_NAME);
            const req = store.get(id);
            const result = await new Promise((resolve, reject) => {
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            if (result && result.blob) {
                blob = result.blob;
                // 更新内存中的缓存
                if (window._brCacheMap) window._brCacheMap[id].blob = blob;
            }
        } catch (e) {
            console.error('读取缓存 blob 失败:', e);
            showStatusMsg(window.t('readCacheFailed'));
            return;
        }
    }

    if (!blob) {
        showStatusMsg(window.t('cacheInvalid'));
        return;
    }

    const blobUrl = URL.createObjectURL(blob);
    if (player._currentBlobUrl) {
        URL.revokeObjectURL(player._currentBlobUrl);
    }
    player._currentBlobUrl = blobUrl;
    player._currentCacheId = id;
    player.src = blobUrl;
    player.play().then(() => {
        showStatusMsg(window.t('cachePlaying') + (station.name || window.t('unknownStation')));
    }).catch(e => {
        console.error('缓存播放失败:', e);
        showStatusMsg(window.t('playFailed') + e.message);
    });
}

function stopCachePlayer() {
    const player = getCachePlayer();
    if (!player) return;
    player.pause();
    if (player._currentBlobUrl) {
        URL.revokeObjectURL(player._currentBlobUrl);
        player._currentBlobUrl = null;
    }
    player._currentCacheId = null;
    player.src = '';
}

// ============ 离线转录（APK 专用）============

let _pendingTranscriptions = {};

// 触发转录：从 blob 解码 PCM，传给 native ASR
async function triggerTranscription(stationId, blob, force) {
    if (_pendingTranscriptions[stationId]) return;
    _pendingTranscriptions[stationId] = true;
    try {
        const ab = await blob.arrayBuffer();
        const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 16000);
        let audioBuffer;
        try {
            audioBuffer = await ctx.decodeAudioData(ab.slice(0));
        } catch (e) {
            // 可能是已经解码过的 PCM 数据，跳过转录
            console.warn('[cache] 音频解码失败，跳过转录:', e.message);
            return;
        }
        // 取第一个声道，重采样到 16kHz
        const srcData = audioBuffer.getChannelData(0);
        const srcRate = audioBuffer.sampleRate;
        const targetRate = 16000;
        let resampled;
        if (Math.abs(srcRate - targetRate) < 1) {
            resampled = srcData;
        } else {
            const ratio = srcRate / targetRate;
            const outLen = Math.ceil(srcData.length / ratio);
            resampled = new Float32Array(outLen);
            for (let i = 0; i < outLen; i++) {
                resampled[i] = srcData[Math.min(Math.floor(i * ratio), srcData.length - 1)];
            }
        }
        // 截取前 60 秒
        const maxSamples = targetRate * 60;
        const pcm = resampled.length > maxSamples ? resampled.slice(0, maxSamples) : resampled;
        // float32 → base64
        const view = new Uint8Array(pcm.buffer);
        let bin = '';
        for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
        const base64 = btoa(bin);
        console.log('[cache] 转录: ' + stationId + ', PCM=' + (pcm.length / targetRate).toFixed(1) + 's');
        if (window.SubtitleBridge && window.SubtitleBridge.isReady()) {
            window.SubtitleBridge.transcribeAudio(stationId, base64, targetRate);
        } else if (window.SubtitleBridge) {
            window.SubtitleBridge.ensureReady();
            setTimeout(() => {
                if (window.SubtitleBridge && window.SubtitleBridge.isReady()) {
                    window.SubtitleBridge.transcribeAudio(stationId, base64, targetRate);
                }
            }, 3000);
        } else if (force || (typeof window.isSubtitleEnabled === 'function' && window.isSubtitleEnabled())) {
            // PWA 模式：通过服务端 API 转录（force=true 时忽略开关检查）
            transcribeViaServer(stationId, base64, targetRate);
        }
    } catch (e) {
        console.error('[cache] 转录失败:', e);
    } finally {
        delete _pendingTranscriptions[stationId];
    }
}

// PWA 服务端转录：将 base64 PCM 发送到 /api/v1/ai/transcribe
async function transcribeViaServer(stationId, base64, sampleRate) {
    try {
        var url = (window.getApiUrl ? window.getApiUrl() : '') + '/ai/transcribe';
        var resp = await window.apiFetch(url, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                station_id: stationId,
                audio_base64: base64,
                sample_rate: sampleRate
            })
        }, 120000);
        if (!resp.ok) {
            console.warn('[cache] 服务端转录失败: HTTP', resp.status);
            return;
        }
        var data = await resp.json();
        if (data && data.segments && data.segments.length > 0) {
            // 用已有的回调处理结果（格式相同：{s, e, t}）
            window._onTranscriptionResult(stationId, true, data.segments);
            // 扣减字幕使用次数
            if (typeof window.useSubtitle === 'function') window.useSubtitle();
            console.log('[cache] 服务端转录成功: ' + stationId + ', ' + data.segments.length + ' 段, source=' + (data.source || ''));
        } else {
            console.warn('[cache] 服务端转录无结果');
        }
    } catch (e) {
        console.error('[cache] 服务端转录异常:', e.message);
    }
}

// 转录结果回调（由 Java SubtitleBridge 调用）
// 第三参数 result: 成功时为 JS 数组对象（带时间戳的段），失败时为字符串
window._onTranscriptionResult = function(stationId, success, result) {
    console.log('[cache] 转录回调: id=' + stationId + ' ok=' + success);
    if (!success || !result) return;
    if (!window._brCacheMap || !window._brCacheMap[stationId]) return;

    // 解析 segments（可能已是 JS 数组，也可能兼容旧版纯文本）
    var segments;
    if (Array.isArray(result)) {
        segments = result;
    } else if (typeof result === 'string') {
        segments = [{s:0, e:0, t:result}];
        console.log('[cache] 旧版单文本格式');
    } else {
        return;
    }
    if (segments.length === 0) return;

    // 立即写入内存（播放时先显示原文）
    // 注意：用 transcriptSegments 避免覆盖 HLS 缓存的 segments（TS 分段 Blob）
    window._brCacheMap[stationId].transcriptSegments = segments;
    window._brCacheMap[stationId].transcript = segments.map(function(s){return s.t;}).join(' ');

    // 异步翻译 → 保存到 IndexedDB
    (async function() {
        try {
            var texts = segments.map(function(s){return s.t;});
            if (texts.length > 0 && texts.some(function(t){return t.length > 0;})) {
                var url = window.getApiUrl() + '/ai/translate';
                var resp = await window.apiFetch(url, {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({texts: texts, target_lang: window.getLanguage()})
                }, 30000);
                if (resp.ok) {
                    var data = await resp.json();
                    if (data.translations && data.translations.length === texts.length) {
                        for (var i = 0; i < segments.length; i++) {
                            if (data.translations[i] && data.translations[i] !== segments[i].t) {
                                segments[i].d = data.translations[i];
                            }
                        }
                        console.log('[cache] 翻译完成: ' + segments.filter(function(s){return s.d;}).length + '/' + segments.length + ' 段');
                    }
                }
            }
        } catch(e) {
            console.warn('[cache] 翻译失败:', e);
        }

        // 保存（含翻译结果）到 IndexedDB
        try {
            var fullText = segments.map(function(s){return s.t;}).join(' ');
            var translatedCount = segments.filter(function(s){return s.d;}).length;
            if (translatedCount > 0) {
                fullText += ' （' + segments.map(function(s){return s.d || '';}).join(' ') + '）';
            }
            window._brCacheMap[stationId].transcript = fullText;

            const db = await openCacheDb();
            const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
            const store = tx.objectStore(CACHE_STORE_NAME);
            const existing = await new Promise(function(res, rej) {
                var r = store.get(stationId);
                r.onsuccess = function() { res(r.result); };
                r.onerror = function() { rej(r.error); };
            });
            if (existing) {
                existing.transcriptSegments = segments;
                existing.transcript = fullText;
                await new Promise(function(res, rej) {
                    var r = store.put(existing);
                    r.onsuccess = function() { res(); };
                    r.onerror = function() { rej(r.error); };
                });
            }
        } catch(e) { console.warn('[cache] 保存转录到 DB 失败:', e); }
    })();
};

window._onSubtitleReady = function(ready) {
    console.log('[cache] SubtitleBridge 就绪: ' + ready);
};

// ============ 初始化 ============

(function initCacheSystem() {
    window._brCacheMap = {};
    loadCacheMap().catch(e => console.error('下载系统初始化失败:', e));
})();

// ============ 暴露到全局 ============
window.getCacheInfo = getCacheInfo;
window.formatCacheRange = formatCacheRange;
window.loadCacheMap = loadCacheMap;
window.toggleCacheManager = toggleCacheManager;
window.showCachePicker = showCachePicker;
window.getPlaybackUrl = getPlaybackUrl;
window.getCachedAudioUrl = getCachedAudioUrl;
window.deleteCache = deleteCache;
window.saveAudioToCache = saveAudioToCache;
window.playCacheStation = playCacheStation;
window.stopCachePlayer = stopCachePlayer;
window.triggerTranscription = triggerTranscription;

console.log('[cache-system.js] 已加载');
