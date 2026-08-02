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
const CACHE_DB_VERSION = 2;
const CACHE_STORE_NAME = 'audioCache';
let cacheDb = null;

// 当前正在下载的电台跟踪 { stationId: { controller, index, chunks } }
let cachingStations = {};
window._brCachingStations = cachingStations;  // 暴露供外部检查
window._brCacheProgress = new Map();           // 下载进度（供下载管理页读取）

// ============ 辅助函数 ============

// 获取云端代理基础 URL
function _getProxyBase() {
    return (window.RadioConfig && window.RadioConfig.cloudProxyUrl) || 'https://breezeradio.com.cn/proxy/audio?url=';
}

// fetch 网络超时包装（薄包装，委托统一的 apiFetch）
// 对外契约保持不变：超时抛 message='NetworkTimeout'；主动中止透传 AbortError
async function fetchWithNetworkTimeout(url, options = {}, timeoutMs = 10000) {
    try {
        return await apiFetch(url, options, timeoutMs);
    } catch (e) {
        if (e && e.name === 'TimeoutError') {
            const err = new Error('NetworkTimeout');
            err.name = 'NetworkTimeout';
            throw err;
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
        const oldVersion = e.oldVersion;
        const tx = e.target.transaction;

        if (oldVersion < 1) {
            // 全新创建
            const store = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'cacheId' });
            store.createIndex('stationId', 'stationId', { unique: false });
            store.createIndex('expiresAt', 'expiresAt', { unique: false });
            return;
        }

        // v1→v2 迁移: keyPath 从 stationId 改为 cacheId
        const oldStore = tx.objectStore(CACHE_STORE_NAME);
        if (oldStore.keyPath === 'stationId') {
            // 读取旧数据
            const readReq = oldStore.getAll();
            readReq.onsuccess = () => {
                const oldData = readReq.result || [];
                // 为每条记录生成 cacheId（原 stationId 保留在字段中）
                const migrated = oldData.map(function (entry) {
                    var newEntry = {};
                    for (var k in entry) {
                        if (entry.hasOwnProperty(k)) {
                            newEntry[k] = entry[k];
                        }
                    }
                    if (!newEntry.cacheId) {
                        newEntry.cacheId = newEntry.stationId || 'legacy_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
                    }
                    return newEntry;
                });
                // 删除旧 store
                db.deleteObjectStore(CACHE_STORE_NAME);
                // 创建新 store（keyPath = cacheId）
                var newStore = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'cacheId' });
                newStore.createIndex('stationId', 'stationId', { unique: false });
                newStore.createIndex('expiresAt', 'expiresAt', { unique: false });
                // 写回迁移后的数据
                for (var i = 0; i < migrated.length; i++) {
                    newStore.add(migrated[i]);
                }
                console.log('[Cache] DB v1→v2 迁移完成: ' + migrated.length + ' 条记录');
            };
        } else {
            // 已是 v2 以上，确保索引存在
            if (!oldStore.indexNames.contains('stationId')) {
                oldStore.createIndex('stationId', 'stationId', { unique: false });
            }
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

// 安全获取字符串，防止 undefined/null 引用错误
function safeGetString(val, fallback = '') {
    return val == null ? String(fallback) : String(val);
}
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
                // 只存元数据，不加载二进制数据（audioData/segments），显著降低内存压力
                // 需要二进制数据时再从 IndexedDB 按需加载
                const meta = { ...entry };
                delete meta.audioData;
                delete meta.blob;
                delete meta.segmentData;
                delete meta.segments;
                map[entry.stationId] = meta;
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
        const hasCache = Object.keys(map).length > 0;
        const hasDownloading = Object.values(cachingStations || {}).length > 0;
        const isEnabled = hasCache || hasDownloading;
        bottomBtn.classList.toggle('has-cache', isEnabled);
        bottomBtn.classList.toggle('disabled', !isEnabled);
        bottomBtn.disabled = !isEnabled;
        // 动态移除/恢复 onclick handler，确保禁用时无法点击
        if (isEnabled) {
            bottomBtn.setAttribute('onclick', "switchPage('recording')");
        } else {
            bottomBtn.removeAttribute('onclick');
        }
    }
}

// ============ 保存/删除 ============

async function saveAudioToCache(station, audioBlob, durationMs) {
    const id = stationId(station);
    // 将 Blob 转为 ArrayBuffer 再存入 IndexedDB，
    // Android WebView 结构化克隆对 ArrayBuffer 的支持比 Blob 更可靠
    let audioData = null;
    try {
        audioData = await audioBlob.arrayBuffer();
    } catch (e) {
        console.error('Blob 转 ArrayBuffer 失败，尝试直接存储 Blob:', e);
    }
    const entry = {
        stationId: id,
        cacheId: (station.id || id) + '_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
        dbId: station.id || 0,
        name: station.name,
        url: station.url,
        url_resolved: station.url_resolved,
        favicon: station.favicon || '',
        country: station.country || '',
        language: station.language || '',
        tags: station.tags || '',
        codec: station.codec || '',
        bitrate: station.bitrate || 0,
        gain_db: station.gain_db || null,
        audioData: audioData,             // ArrayBuffer（主存格式）
        blob: audioData ? null : audioBlob, // 降级：Blob 格式（兼容旧版）
        cachedAt: Date.now(),
        durationMs: durationMs,
        size: audioBlob.size,
        type: 'direct'
    };
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        // 必须在 put 之前设置 tx.oncomplete，避免事务已提交后回调丢失（Android WebView 常见）
        await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = function(ev) { reject(ev.target.error); };
            const req = store.put(entry);
            req.onsuccess = () => {};
            req.onerror = () => reject(req.error);
        });
        // 内存缓存只存元数据，二进制从 IDB 按需加载
        if (!window._brCacheMap) window._brCacheMap = {};
        const meta = { ...entry };
        delete meta.audioData;
        delete meta.blob;
        window._brCacheMap[id] = meta;
        updateCacheBtnIndicator();
        return true;
    } catch (e) {
        console.error('保存下载失败:', e);
        return false;
    }
}

// HLS 专用保存：存分段数组（而非拼接 blob），播放时生成 m3u8
async function saveAudioToCacheHLS(station, segments, durationMs, playlistUrl) {
    const id = stationId(station);
    const cacheId = id + '_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
    const totalSize = segments.reduce(function(s, b) { return s + b.size; }, 0);
    // 将每个 Blob segment 转为 ArrayBuffer，Android WebView 结构化克隆更可靠
    const segmentData = await Promise.all(segments.map(function(seg) {
        return seg.arrayBuffer();
    }));
    const entry = {
        stationId: id,
        cacheId: cacheId,
        dbId: station.id || 0,
        name: station.name,
        url: station.url,
        url_resolved: station.url_resolved,
        favicon: station.favicon || '',
        country: station.country || '',
        language: station.language || '',
        tags: station.tags || '',
        codec: station.codec || '',
        bitrate: station.bitrate || 0,
        gain_db: station.gain_db || null,
        segmentData: segmentData,         // ArrayBuffer[]（主存格式）
        segments: null,                   // 兼容旧版字段
        playlistUrl: playlistUrl,         // 原始 m3u8 URL
        cachedAt: Date.now(),
        durationMs: durationMs,
        size: totalSize,
        type: 'hls'
    };
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        // 必须在 put 之前设置 tx.oncomplete，避免事务已提交后回调丢失
        await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = function(ev) { reject(ev.target.error); };
            const req = store.put(entry);
            req.onsuccess = () => {};
            req.onerror = () => reject(req.error);
        });
        // 内存缓存只存元数据
        if (!window._brCacheMap) window._brCacheMap = {};
        const meta = { ...entry };
        delete meta.segmentData;
        delete meta.segments;
        window._brCacheMap[cacheId] = meta;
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
        // v2: keyPath=cacheId, 通过 stationId 索引查找所有条目逐一删除
        const index = store.index('stationId');
        const keys = await new Promise((resolve, reject) => {
            const req = index.getAllKeys(id);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        for (let i = 0; i < keys.length; i++) {
            store.delete(keys[i]);
        }
        await new Promise((resolve, reject) => {
            tx.oncomplete = () => {
                resolve();
            };
            tx.onerror = (ev) => reject(ev.target.error);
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

// 通过 stationId 字符串直接删除缓存（不依赖 station 对象）
async function deleteCacheById(stationId) {
    if (!stationId) return false;
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        await new Promise((resolve, reject) => {
            const req = store.delete(stationId);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
        if (window._brCacheMap) {
            delete window._brCacheMap[stationId];
        }
        const urlKey = '_br_blob_' + stationId;
        if (window[urlKey]) {
            URL.revokeObjectURL(window[urlKey]);
            delete window[urlKey];
        }
        updateCacheBtnIndicator();
        displayStations(stations, false);
        return true;
    } catch (e) {
        console.error('deleteCacheById 失败:', e);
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

function showCachePicker(event, index, fromFavorites, skipCachedCheck) {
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
    if (!skipCachedCheck && existing) {
        showCachedStationMenu(event, station, index, fromFavorites);
        return;
    }

    const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const oldOverlay = document.querySelector('.cache-picker-overlay');
    if (oldOverlay) oldOverlay.remove();

    // 时长选项数据
    const durOpts = [
        { ms: 60000,  key: 'dur1',  dk: 'dur1Desc' },
        { ms: 300000, key: 'dur5',  dk: 'dur5Desc' },
        { ms: 600000, key: 'dur10', dk: 'dur10Desc' },
        { ms: 1800000,key: 'dur30', dk: 'dur30Desc' },
        { ms: 3600000,key: 'dur60', dk: 'dur60Desc' },
    ];
    var selectedDuration = durOpts[0].ms; // 默认 1 分钟

    const t = window.t || function(k) { return k; };

    const overlay = document.createElement('div');
    overlay.className = 'cache-picker-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

    // 构建轮盘选项 HTML（机械翻转数字风格）
    var itemsHtml = '';
    durOpts.forEach(function(o, i) {
        var label = t(o.key);                      // "1 分钟" / "5 分钟" / "1 小时"
        var num = label.match(/\d+/)[0] || label;  // 提取纯数字
        var unit = label.replace(num, '').trim();   // 剩余单位
        itemsHtml += '<div class="wheel-item" data-duration="' + o.ms + '">'
            + '<span class="wheel-number">' + num + '</span>'
            + '<span class="wheel-unit">' + unit + '</span>'
            + '</div>';
    });

    overlay.innerHTML = '\
        <div class="cache-picker">\
            <h3>' + t('selectDuration') + '</h3>\
            <button class="wheel-arrow wheel-arrow-up">▲</button>\
            <div class="wheel-viewport">\
                <div class="wheel-overlay-top"></div>\
                <div class="wheel-overlay-bottom"></div>\
                <div class="wheel-track">' + itemsHtml + '</div>\
            </div>\
            <button class="wheel-arrow wheel-arrow-down">▼</button>\
            <div class="cache-count-section">\
                <span class="cache-count-label">' + t('segmentCount') + '</span>\
                <div class="cache-count-stepper">\
                    <button class="count-btn count-minus" type="button">−</button>\
                    <span class="count-value">1</span>\
                    <button class="count-btn count-plus" type="button">+</button>\
                </div>\
            </div>\
            <button class="cache-confirm-btn">' + t('startDownload') + '</button>\
            <button class="cache-cancel-btn">' + t('cancel') + '</button>\
        </div>\
    ';
    document.body.appendChild(overlay);

    // === 滚轮选择逻辑 ===
    var viewport = overlay.querySelector('.wheel-viewport');
    var track = overlay.querySelector('.wheel-track');
    var items = overlay.querySelectorAll('.wheel-item');

    function getItemCenter(el) {
        return el.offsetTop + el.offsetHeight / 2;
    }

    function selectFromScroll(forceCenter) {
        var vpCenter = viewport.scrollTop + viewport.clientHeight / 2;
        var best = items[0];
        var bestDist = Infinity;
        items.forEach(function(el) {
            var d = Math.abs(getItemCenter(el) - vpCenter);
            if (d < bestDist) { bestDist = d; best = el; }
        });
        items.forEach(function(el) { el.classList.remove('center'); });
        best.classList.add('center');
        selectedDuration = parseInt(best.dataset.duration);

        // 如果指定 forceCenter，平滑滚动到选中项居中
        if (forceCenter) {
            var targetScroll = best.offsetTop + best.offsetHeight/2 - viewport.clientHeight/2;
            // 限制不超出边界
            targetScroll = Math.max(0, Math.min(targetScroll, viewport.scrollHeight - viewport.clientHeight));
            viewport.scrollTo({ top: targetScroll, behavior: 'smooth' });
        }
    }

    // 点击选项 = 滚动居中并选中
    items.forEach(function(el) {
        el.onclick = function() { selectFromScroll(true); };
    });

    // 滚动时实时更新选中
    var scrollTimer = null;
    viewport.addEventListener('scroll', function() {
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(function() { selectFromScroll(false); }, 30);
    });

    // 初始选中 5 分钟（索引 1）
    setTimeout(function() {
        items.forEach(function(el) { el.classList.remove('center'); });
        items[1].classList.add('center');
        selectedDuration = parseInt(items[1].dataset.duration);
        scrollToIdx(1);
    }, 50);

    // === 上下箭头切换 ===
    function getCurrentIdx() {
        var vpCenter = viewport.scrollTop + viewport.clientHeight / 2;
        var bestIdx = 0, bestDist = Infinity;
        items.forEach(function(el, i) {
            var d = Math.abs((el.offsetTop + el.offsetHeight / 2) - vpCenter);
            if (d < bestDist) { bestDist = d; bestIdx = i; }
        });
        return bestIdx;
    }
    function scrollToIdx(idx) {
        if (idx < 0 || idx >= items.length) return;
        var el = items[idx];
        var target = el.offsetTop + el.offsetHeight / 2 - viewport.clientHeight / 2;
        target = Math.max(0, Math.min(target, viewport.scrollHeight - viewport.clientHeight));
        viewport.scrollTo({ top: target, behavior: 'smooth' });
    }
    overlay.querySelector('.wheel-arrow-up').onclick = function(e) {
        e.stopPropagation();
        var cur = getCurrentIdx();
        if (cur > 0) scrollToIdx(cur - 1);
    };
    overlay.querySelector('.wheel-arrow-down').onclick = function(e) {
        e.stopPropagation();
        var cur = getCurrentIdx();
        if (cur < items.length - 1) scrollToIdx(cur + 1);
    };
    // 键盘方向键支持
    viewport.addEventListener('keydown', function(e) {
        var cur = getCurrentIdx();
        if (e.key === 'ArrowUp' && cur > 0) { e.preventDefault(); scrollToIdx(cur - 1); }
        else if (e.key === 'ArrowDown' && cur < items.length - 1) { e.preventDefault(); scrollToIdx(cur + 1); }
    });
    viewport.setAttribute('tabindex', '0');

    // === 片段数量选择 ===
    var selectedCount = 1;
    overlay.querySelector('.count-minus').onclick = function(e) {
        e.stopPropagation();
        if (selectedCount > 1) {
            selectedCount--;
            overlay.querySelector('.count-value').textContent = selectedCount;
        }
    };
    overlay.querySelector('.count-plus').onclick = function(e) {
        e.stopPropagation();
        if (selectedCount < 10) {
            selectedCount++;
            overlay.querySelector('.count-value').textContent = selectedCount;
        }
    };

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
        startCaching(station, index, selectedDuration, fromFavorites, selectedCount);
    };
    overlay.querySelector('.cache-cancel-btn').onclick = function() { overlay.remove(); };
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
    let playText = window.t('playCached');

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

    overlay.querySelector('[data-action="delete"]').onclick = () => {
        confirmDeleteCache(station, async () => {
            overlay.remove();
            await deleteCache(station);
            displayStations(stations, false);
        });
    };
    overlay.querySelector('.cache-cancel-btn').onclick = () => overlay.remove();
}

// ============ 下载引擎 ============

// fromFavorites: 可选，true 表示调用来源是收藏列表
// count: 下载片段数量，默认 1
async function startCaching(station, index, durationMs, fromFavorites, count) {
    if (count && count > 1) {
        return await _startCachingMulti(station, index, durationMs, fromFavorites, count);
    }
    await _doSingleCache(station, index, durationMs, fromFavorites);
}

// 多段独立下载
async function _startCachingMulti(station, index, durationMs, fromFavorites, count) {
    var _t = window.t || function(k) { return k; };
    var baseId = stationId(station);
    cachingStations[baseId] = { _multi: true, _stopped: false, segCurrent: 1, segTotal: count };

    for (var i = 1; i <= count; i++) {
        if (cachingStations[baseId] && cachingStations[baseId]._stopped) {
            showStatusMsg(_t('downloadStopped'));
            break;
        }
        cachingStations[baseId].segCurrent = i;
        showStatusMsg(_t('segmentDownloading').replace('{n}', String(i)).replace('{total}', String(count)));

        var segStation = Object.assign({}, station);
        segStation.name = station.name + ' #' + i;

        // 清除占位符，避免 _doSingleCache 中 cachingStations[id] 检查提前返回
        delete cachingStations[baseId];
        await _doSingleCache(segStation, index, durationMs, fromFavorites);
        // 重新设置占位符，供下一轮 _stopped 判断和进度显示
        cachingStations[baseId] = { _multi: true, _stopped: false, segCurrent: i, segTotal: count };
        await _sleep(200); // 段间短暂停顿
    }

    var allDone = cachingStations[baseId] && !cachingStations[baseId]._stopped;
    delete cachingStations[baseId];
    if (allDone) {
        displayStations(fromFavorites ? (window.favorites || []) : (window.stations || []), false);
        showStatusMsg(_t('segments') + ' ' + count + ' ' + _t('cached'));
    }
}

// 单段下载
async function _doSingleCache(station, index, durationMs, fromFavorites) {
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
    // 下载开始时初始化进度为 0%，供下载管理页读取
    if (!window._brCacheProgress) window._brCacheProgress = new Map();
    window._brCacheProgress.set(id, {
        downloaded: 0,
        total: 100,
        remaining: Math.round(durationMs / 1000),
        stationName: station.name || id
    });
    displayStations(stations, false);

    try {
        // CORS 受限域名（如 playtv-live.ifeng.com）需通过云端代理拉取 m3u8
        const _corsBad = typeof window._isCorsRestricted === 'function' && window._isCorsRestricted(audioUrl);
        // streamtheworld 等流服务器会检测浏览器 User-Agent 并截断流（~32KB），
        // 必须走 /proxy/audio 代理使用 minimal UA 才能获取完整流
        const _needProxyUA = audioUrl && (audioUrl.toLowerCase().includes('streamtheworld') || audioUrl.toLowerCase().includes('amperwave'));
        const _pb = _getProxyBase();
        let response;
        if (_corsBad || _needProxyUA) {
            console.log('[cache] 通过代理获取:', audioUrl.substring(0, 80));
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
                const pct = Math.round((elapsed / durationMs) * 100);
                updateCacheProgress(index, pct, fromFavorites, id);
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
            window._brCacheProgress.delete(id);
            displayStations(stations, false);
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

        // 下载完成，进度设为 100
        updateCacheProgress(index, 100, fromFavorites, id);

        clearTimeout(timeoutId);
        delete cachingStations[id];
            window._brCacheProgress.delete(id);
        displayStations(stations, false);
        showStatusMsg(window.t('downloadComplete') + station.name);

    } catch (e) {
        clearTimeout(timeoutId);
        deleteCache(station).catch(() => {});
        delete cachingStations[id];
            window._brCacheProgress.delete(id);
        displayStations(stations, false);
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

    // 多段下载：标记停止，并中断当前段的 AbortController
    if (entry._multi) {
        entry._stopped = true;
        // 查找正在下载的段条目并中止
        for (var _sk in cachingStations) {
            if (_sk !== id && cachingStations[_sk] && cachingStations[_sk].controller) {
                cachingStations[_sk].controller._stoppedByUser = true;
                cachingStations[_sk].controller.abort();
            }
        }
        showStatusMsg(window.t('downloadStopped'));
        return;
    }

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
            const subUrl = corsRestricted ? _getProxyBase() + encodeURIComponent(segments[0].url) : segments[0].url;
            const subResp = await fetchWithNetworkTimeout(subUrl, {}, 10000);
            const subText = await subResp.text();
            return startCachingHLS(station, index, durationMs, subText, segments[0].url, fromFavorites, corsRestricted);
        } catch (e) {
            showStatusMsg(window.t('hlsSublistFailed'));
            delete cachingStations[id];
            window._brCacheProgress.delete(id);
            displayStations(stations, false);
            return;
        }
    }

    const validSegments = segments.filter(s => !/\.m3u8(\?|$)/i.test(s.url));
    if (validSegments.length === 0 && segments.length > 0) {
        console.log(`🔄 HLS 分段均为子列表，递归: ${segments[0].url}`);
        try {
            const subUrl = corsRestricted ? _getProxyBase() + encodeURIComponent(segments[0].url) : segments[0].url;
            const subResp = await fetchWithNetworkTimeout(subUrl, {}, 10000);
            const subText = await subResp.text();
            return startCachingHLS(station, index, durationMs, subText, segments[0].url, fromFavorites, corsRestricted);
        } catch (e) {
            showStatusMsg(window.t('hlsSublistFailed'));
            delete cachingStations[id];
            window._brCacheProgress.delete(id);
            displayStations(stations, false);
            return;
        }
    }

    if (validSegments.length === 0) {
        showStatusMsg(window.t('hlsPlaylistEmpty'));
        delete cachingStations[id];
            window._brCacheProgress.delete(id);
        displayStations(stations, false);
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
    // 初始化下载进度（如果 _doSingleCache 未预先设置的话）
    if (!window._brCacheProgress) window._brCacheProgress = new Map();
    if (!window._brCacheProgress.has(id)) {
        window._brCacheProgress.set(id, {
            downloaded: 0,
            total: Math.ceil(durationMs / 10000),
            remaining: Math.round(durationMs / 1000),
            stationName: station.name || id
        });
    }

    // 使用 targetSegments 限制最多下载段数，避免直播流无限下载
    let downloadedCount = 0;
    const maxTargetSegments = Math.max(targetSegments.length, Math.ceil(durationMs / 10000) * 2);

    try {
        while (accumulatedDuration * 1000 < durationMs && downloadedCount < maxTargetSegments) {
            if (controller.signal.aborted) break;

            // 每次循环先更新进度（确保下载管理页能看到进展，即使分段下载失败）
            // 注意：current=0 时不更新，避免覆盖初始 remaining 值
            if (chunks.length > 0 || accumulatedDuration > 0) {
                var _tmpTotal = Math.ceil(durationMs / 10000);
                var _tmpCurrent = chunks.length;
                var _tmpPct = Math.min(99, Math.round((accumulatedDuration * 1000 / durationMs) * 100));
                updateCacheProgressHLS(index, _tmpPct, _tmpCurrent, _tmpTotal, fromFavorites, id);
            }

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
            updateCacheProgressHLS(index, pct, chunks.length, Math.ceil(durationMs / 10000), fromFavorites, id);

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
            window._brCacheProgress.delete(id);
        displayStations(stations, false);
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
            window._brCacheProgress.delete(id);
            displayStations(stations, false);
            return;
        }

        // HLS: 保存分段数组 + playlist URL，不拼接（拼接的 TS 无法播放）
        const saved = await saveAudioToCacheHLS(station, chunks.slice(), durationMs, playlistUrl);
        chunks.length = 0;
        if (!saved) {
            showStatusMsg(window.t('saveDownloadFailed'));
            delete cachingStations[id];
            window._brCacheProgress.delete(id);
            displayStations(stations, false);
            return;
        }
        // HLS 下载完成，进度设为 100（使用保存的 segmentCount，避免 chunks 清空后为 0）
        updateCacheProgressHLS(index, 100, segmentCount, Math.ceil(durationMs / 10000), fromFavorites, id);
    }

    delete cachingStations[id];
            window._brCacheProgress.delete(id);
    displayStations(stations, false);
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

function _getMultiSegPrefix(id) {
    if (id && cachingStations[id] && cachingStations[id]._multi) {
        const seg = cachingStations[id];
        return seg.segCurrent + '/' + seg.segTotal + ' ';
    }
    return '';
}

function updateCacheProgressHLS(index, pct, current, total, fromFavorites, cacheId) {
    // 参数校验
    if (typeof index !== 'number' || typeof pct !== 'number' || typeof current !== 'number' || typeof total !== 'number' || typeof fromFavorites !== 'boolean') {
        console.error('updateCacheProgressHLS: invalid parameter types');
        return;
    }

    var id = cacheId || null;
    var station = null;
    var stationName = id || '';

    // 局部化常考全局对象（P1 性能优化）
    var _cp = window._brCacheProgress;      // Map
    var _cstab = window._brCachingStations; // Object
    var _list = fromFavorites ? (window.favorites || []) : (window.stations || []);

    // 无 cacheId 时通过 index 找电台
    if (!id) {
        if (!Array.isArray(_list)) {
            console.error('updateCacheProgressHLS: no station list available');
            return;
        }
        station = (index >= 0 && index < _list.length) ? _list[index] : null;
        id = station ? stationId(station) : null;
        stationName = station ? safeGetString(station.name) : (index != null ? ('station-' + index) : '');
    } else {
        // 有 cacheId 时从 cachingStations 或已有进度条目取 name
        var _cs = _cstab && _cstab[id];
        if (_cs && _cs.name) {
            station = { name: _cs.name };
            stationName = _cs.name;
        } else {
            var _entry = _cp && _cp.get(id);
            stationName = _entry && _entry.stationName ? _entry.stationName : id;
        }
    }

    // 更新进度（仅当有有效 id）
    if (id && _cp) {
        var _remaining = null;
        if (current >= total) {
            _remaining = 0;
        } else {
            var _startInfo = _cstab && _cstab[id];
            if (_startInfo && _startInfo.startTime && current > 0) {
                var _elapsed = Date.now() - _startInfo.startTime;
                _remaining = Math.round(_elapsed / current * (total - current) / 1000);
                if (_remaining < 0) _remaining = 0;
            }
        }
        // current=0 时保留 existing remaining
        if (_remaining === null && current === 0) {
            var _existing = _cp.get(id);
            if (_existing && _existing.remaining != null) {
                _remaining = _existing.remaining;
            }
        }
        _cp.set(id, {
            downloaded: current,
            total: total,
            remaining: _remaining,
            stationName: stationName
        });
    }

    // 只有 ID 存在且 DOM 元素才更新 UI（避免多次不必要的 DOM 操作）
    if (id) {
        var elId = fromFavorites ? 'station-item-fav-' + index : 'station-item-' + index;
        var el = document.getElementById(elId);
        if (el) {
            var cacheBtn = el.querySelector('.cache-btn');
            if (cacheBtn) {
                var isCaching = id && cachingStations[id];
                if (isCaching) {
                    var _mPrefix = _getMultiSegPrefix(id);
                    if (cachingStations[id] && cachingStations[id]._multi) {
                        cacheBtn.textContent = _mPrefix;
                    } else {
                        cacheBtn.textContent = _mPrefix + window.t('segments') + current + '/' + total;
                    }
                    cacheBtn.classList.add('is-caching');
                    cacheBtn.title = window.t('clickToStop');
                    cacheBtn.onclick = function(e) {
                        e.stopPropagation();
                        confirmStopCache(index, fromFavorites);
                    };
                }
            }
        } else {
            // DOM 不存在时也刷新记录列表（确保后台状态同步）
            if (typeof refreshRecordings === 'function') refreshRecordings();
        }
    } else if (typeof refreshRecordings === 'function') {
        refreshRecordings();
    }
}

function updateCacheProgress(index, pct, fromFavorites, cacheId) {
    // 参数校验
    if (typeof index !== 'number' || typeof pct !== 'number' || typeof fromFavorites !== 'boolean') {
        console.error('updateCacheProgress: invalid parameter types');
        return;
    }

    // 优先使用传入的 cacheId，避免 stations 数组重排后 index 指向错误电台
    var id = cacheId || null;
    var station = null;
    var stationName = id || '';

    if (!id) {
        const list = fromFavorites ? (window.favorites || []) : (window.stations || []);
        if (!Array.isArray(list)) {
            console.error('updateCacheProgress: no station list available');
            return;
        }
        station = (index >= 0 && index < list.length) ? list[index] : null;
        id = station ? stationId(station) : null;
        stationName = station ? safeGetString(station.name) : (index != null ? ('station-' + index) : '');
    } else {
        // 有 cacheId 时从 cachingStations 获取电台名
        var _cs = window._brCachingStations && window._brCachingStations[id];
        if (_cs && _cs.name) {
            station = { name: _cs.name };
            stationName = _cs.name;
        } else {
            var _existing = window._brCacheProgress && window._brCacheProgress.get(id);
            stationName = _existing && _existing.stationName ? _existing.stationName : id;
        }
    }

    // 始终更新全局进度（即使电台不在当前 DOM 中，下载管理页也能读到）
    if (id) {
        var _remaining = null;
        if (pct >= 100) {
            _remaining = 0;
        } else {
            var _startInfo = window._brCachingStations && window._brCachingStations[id];
            if (_startInfo && _startInfo.startTime && pct > 0) {
                var _elapsed = Date.now() - _startInfo.startTime;
                _remaining = Math.round(_elapsed / pct * (100 - pct) / 1000);
                if (_remaining < 0) _remaining = 0;
            }
        }
        // 当 pct=0 时保留现有 remaining（避免覆盖初始值导致 --:--）
        if (_remaining === null && pct === 0) {
            var _existingEntry = window._brCacheProgress && window._brCacheProgress.get(id);
            if (_existingEntry && _existingEntry.remaining != null) {
                _remaining = _existingEntry.remaining;
            }
        }
        window._brCacheProgress && window._brCacheProgress.set(id, {
            downloaded: Math.round(pct),
            total: 100,
            remaining: _remaining,
            stationName: stationName
        });
    }

    // DOM 元素存在时才更新按钮文字
    const elId = fromFavorites ? 'station-item-fav-' + index : 'station-item-' + index;
    const el = document.getElementById(elId);
    if (!el) {
        if (typeof refreshRecordings === 'function') refreshRecordings();
        return;
    }
    const cacheBtn = el.querySelector('.cache-btn');
    if (cacheBtn) {
        const isCaching = id && cachingStations[id];
        if (isCaching) {
            var _mPrefix = _getMultiSegPrefix(id);
            cacheBtn.textContent = _mPrefix + Math.round(pct) + '%';
            cacheBtn.classList.add('is-caching');
            cacheBtn.title = window.t('clickToStop');
            cacheBtn.onclick = function(e) {
                e.stopPropagation();
                confirmStopCache(index, fromFavorites);
            };
        }
    }
    // 同步更新下载管理页
    if (typeof refreshRecordings === 'function') {
        refreshRecordings();
    }
}

// ============ 播放集成 ============

async function _loadFullCacheEntry(stationId) {
    try {
        const db = await openCacheDb();
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(CACHE_STORE_NAME);
        // v2: keyPath=cacheId, 用 stationId 索引查询该电台的所有缓存，返回最新的
        const result = await new Promise((resolve, reject) => {
            const req = store.index('stationId').getAll(stationId);
            req.onsuccess = () => {
                const entries = req.result;
                if (entries && entries.length > 0) {
                    entries.sort(function(a, b) {
                        return (b.cachedAt || 0) - (a.cachedAt || 0);
                    });
                    resolve(entries[0]);
                } else {
                    resolve(null);
                }
            };
            req.onerror = () => reject(req.error);
        });
        return result || null;
    } catch (e) {
        console.error('加载完整缓存条目失败:', e);
        return null;
    }
}

async function getCachedAudioUrl(station) {
    const id = stationId(station);
    const urlKey = '_br_blob_' + id;
    if (window[urlKey]) return window[urlKey];

    // 内存中的 cacheMap 只有元数据，需要从 IndexedDB 加载完整条目（含二进制数据）
    const fullEntry = await _loadFullCacheEntry(id);
    if (!fullEntry) return null;

    // HLS 缓存：用分段生成 m3u8
    const segments = fullEntry.segmentData || fullEntry.segments;
    if (fullEntry.type === 'hls' && segments && segments.length > 0) {
        // 防御性检查
        if (fullEntry.segmentData && fullEntry.segmentData[0] instanceof ArrayBuffer) {
            // segmentData 是 ArrayBuffer[]，需转 Blob[] 用于 createObjectURL
        } else if (fullEntry.segments && typeof fullEntry.segments[0].size !== 'number') {
            console.warn('[cache] HLS 缓存已损坏，请重新下载');
            return null;
        }
        var lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10'];
        var segUrls = [];
        // 统一处理：ArrayBuffer[] 或 Blob[] 都转为 Blob
        segments.forEach(function(seg, i) {
            var blob = (seg instanceof ArrayBuffer) ? new Blob([seg], { type: 'video/MP2T' }) : seg;
            var segUrl = URL.createObjectURL(blob);
            segUrls.push(segUrl);
            lines.push('#EXTINF:3.0,');
            lines.push(segUrl);
        });
        window[urlKey + '_segs'] = segUrls;
        lines.push('#EXT-X-ENDLIST');
        var m3u8Blob = new Blob([lines.join('\n')], { type: 'application/vnd.apple.mpegurl' });
        var url = URL.createObjectURL(m3u8Blob);
        window[urlKey] = url;
        window[urlKey + '_hls'] = true;
        return url;
    }

    // 普通缓存：ArrayBuffer → Blob URL
    var audioBlob = null;
    if (fullEntry.audioData instanceof ArrayBuffer) {
        audioBlob = new Blob([fullEntry.audioData], { type: 'audio/mpeg' });
    } else if (fullEntry.blob) {
        audioBlob = fullEntry.blob;
    }
    if (audioBlob) {
        const url = URL.createObjectURL(audioBlob);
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
    if (platform === 'web' && window.getCachedAudioUrl && !navigator.onLine) {
        const cachedUrl = await window.getCachedAudioUrl(station);
        if (cachedUrl) return cachedUrl;
    }
    
    return url;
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

    // HLS 缓存：从 segments/segmentData 数组生成 m3u8 + 用 HLS.js 播放
    // 优先检查内存缓存的 metadata，若无则从 IDB 加载完整条目
    var hlsSegments = entry.segments || entry.segmentData;
    if (!hlsSegments || hlsSegments.length === 0) {
        // 从 IndexedDB 加载完整条目
        const fullEntry = await _loadFullCacheEntry(id);
        if (fullEntry) {
            hlsSegments = fullEntry.segmentData || fullEntry.segments;
        }
    }
    if (entry.type === 'hls' && hlsSegments && hlsSegments.length > 0) {
        // 清理旧的 HLS 实例
        if (player._hls) {
            player._hls.destroy();
            player._hls = null;
        }
        if (player._currentBlobUrl) {
            URL.revokeObjectURL(player._currentBlobUrl);
        }
        // 清除缓存的 Blob URL key，强制 getCachedAudioUrl 重建全新 URL
        const hlsOldId = player._currentCacheId;
        if (hlsOldId) {
            const hlsOldKey = '_br_blob_' + hlsOldId;
            if (window[hlsOldKey + '_segs']) {
                window[hlsOldKey + '_segs'].forEach(function(u) { URL.revokeObjectURL(u); });
                delete window[hlsOldKey + '_segs'];
            }
            delete window[hlsOldKey];
            delete window[hlsOldKey + '_hls'];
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

    // 普通缓存：直接 Blob URL（优先 audioData，向后兼容 blob）
    var _directBlob = null;
    if (entry.audioData instanceof ArrayBuffer) {
        _directBlob = new Blob([entry.audioData], { type: 'audio/mpeg' });
    } else if (entry.blob) {
        _directBlob = entry.blob;
    }
    if (!_directBlob) {
        showStatusMsg(window.t('readingCache'));
        try {
            const fullEntry = await _loadFullCacheEntry(id);
            if (fullEntry) {
                if (fullEntry.audioData instanceof ArrayBuffer) {
                    _directBlob = new Blob([fullEntry.audioData], { type: 'audio/mpeg' });
                } else if (fullEntry.blob) {
                    _directBlob = fullEntry.blob;
                }
            }
        } catch (e) {
            console.error('读取缓存二进制数据失败:', e);
            showStatusMsg(window.t('readCacheFailed'));
            return;
        }
    }

    if (!_directBlob) {
        showStatusMsg(window.t('cacheInvalid'));
        return;
    }

    const blobUrl = URL.createObjectURL(_directBlob);
    if (player._currentBlobUrl) {
        URL.revokeObjectURL(player._currentBlobUrl);
    }
    player._currentBlobUrl = blobUrl;
    player._currentCacheId = id;
    player.src = blobUrl;

    // 应用响度补偿（gain_db）：把响度拉到 -13 LUFS
    const savedVol = window.savedVolume != null ? window.savedVolume : 1.0;
    if (entry.gain_db != null) {
        const linearGain = Math.pow(10, entry.gain_db / 20);
        player.volume = Math.min(linearGain, 1.0) * savedVol;
    } else {
        player.volume = savedVol;
    }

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
    // 清除 blob URL 缓存，防止下次播放返回已 revoke 的 URL
    if (player._currentCacheId) {
        delete window['_br_blob_' + player._currentCacheId];
        delete window['_br_blob_' + player._currentCacheId + '_hls'];
    }
    player._currentCacheId = null;
    player.src = '';
}

// ============ 初始化 ============

(function initCacheSystem() {
    window._brCacheMap = {};
    updateCacheBtnIndicator();  // 立即初始化按钮状态
    loadCacheMap().catch(e => console.error('下载系统初始化失败:', e));
})();

// ============ 本地 Toast 提示 ============

function showToast(message) {
    // 移除已有的 toast
    const existing = document.querySelector('.br-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'br-toast';
    toast.textContent = message;
    toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.85);color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;z-index:10000;pointer-events:none;animation:toastFadeIn 0.3s ease;max-width:90%;text-align:center;';
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transition = 'opacity 0.3s';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ============ 暴露到全局 ============
window.getCacheInfo = getCacheInfo;
window.formatCacheRange = formatCacheRange;
window.loadCacheMap = loadCacheMap;
window.showCachePicker = showCachePicker;
window.getPlaybackUrl = getPlaybackUrl;
window.getCachedAudioUrl = getCachedAudioUrl;
window.deleteCache = deleteCache;
window.deleteCacheById = deleteCacheById;
window.saveAudioToCache = saveAudioToCache;
window.playCacheStation = playCacheStation;
window.stopCachePlayer = stopCachePlayer;
window.stopCaching = stopCaching;
window.showToast = showToast;

function _sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

window.CACHE_DB_VERSION = CACHE_DB_VERSION;
console.log('[cache-system.js] 已加载');
