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
    if (!btn) return;
    const map = window._brCacheMap || {};
    const count = Object.keys(map).length;
    btn.classList.toggle('has-cache', count > 0);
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
        size: audioBlob.size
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
        console.error('保存下载失败:', e);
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
    const sName = (station.name || '未知电台').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            <div>确定要删除「${sName}」的下载吗？</div>
            <div style="color:#999;font-size:12px;margin-top:6px;">删除后需重新下载，无法恢复。</div>
            <div class="confirm-btns">
                <button class="confirm-no">取消</button>
                <button class="confirm-yes">删除</button>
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

function showCachePicker(event, index) {
    event.stopPropagation();
    const station = stations[index];
    if (!station) return;

    const audioUrl = getRealAudioUrl(station);
    if (!audioUrl) {
        showStatusMsg('此电台无法下载（无可用播放地址）');
        return;
    }

    const existing = getCacheInfo(station);
    if (existing) {
        showCachedStationMenu(event, station, index);
        return;
    }

    const sName = (station.name || '未知电台').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const oldOverlay = document.querySelector('.cache-picker-overlay');
    if (oldOverlay) oldOverlay.remove();

    const overlay = document.createElement('div');
    overlay.className = 'cache-picker-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.innerHTML = `
        <div class="cache-picker">
            <h3>💾 下载「${sName}」</h3>
            <div style="color:#999;font-size:12px;margin-bottom:8px;">选择下载时长</div>
            <div class="cache-options">
                <div class="cache-option" data-duration="900000">
                    15 分钟
                    <div class="desc">约 8-15 MB</div>
                </div>
                <div class="cache-option" data-duration="1800000">
                    30 分钟
                    <div class="desc">约 15-30 MB</div>
                </div>
                <div class="cache-option" data-duration="3600000">
                    1 小时
                    <div class="desc">约 30-60 MB</div>
                </div>
            </div>
            <div style="color:#999;font-size:12px;margin-bottom:8px;margin-top:12px;">开始时间</div>
            <div class="cache-delay-options">
                <div class="cache-delay-option selected" data-delay="0">马上开始</div>
                <div class="cache-delay-option" data-delay="3600000">1 小时后</div>
                <div class="cache-delay-option" data-delay="7200000">2 小时后</div>
                <div class="cache-delay-option" data-delay="10800000">3 小时后</div>
                <div class="cache-delay-option" data-delay="14400000">4 小时后</div>
                <div class="cache-delay-option" data-delay="21600000">6 小时后</div>
                <div class="cache-delay-option" data-delay="43200000">12 小时后</div>
                <div class="cache-delay-option" data-delay="86400000">24 小时后</div>
            </div>
            <button class="cache-confirm-btn">开始下载</button>
            <button class="cache-cancel-btn">取消</button>
        </div>
    `;
    document.body.appendChild(overlay);

    var selectedDuration = 900000;  // 默认 15 分钟
    var selectedDelay = 0;         // 默认马上开始

    overlay.querySelectorAll('.cache-option').forEach(function(el) {
        el.onclick = function() {
            overlay.querySelectorAll('.cache-option').forEach(function(o) { o.classList.remove('selected'); });
            el.classList.add('selected');
            selectedDuration = parseInt(el.dataset.duration);
        };
    });
    // 默认选中第一个时长
    overlay.querySelector('.cache-option').classList.add('selected');

    overlay.querySelectorAll('.cache-delay-option').forEach(function(el) {
        el.onclick = function() {
            overlay.querySelectorAll('.cache-delay-option').forEach(function(o) { o.classList.remove('selected'); });
            el.classList.add('selected');
            selectedDelay = parseInt(el.dataset.delay);
        };
    });

    overlay.querySelector('.cache-confirm-btn').onclick = function() {
        overlay.remove();
        scheduleCaching(station, index, selectedDuration, selectedDelay);
    };
    overlay.querySelector('.cache-cancel-btn').onclick = () => overlay.remove();
}

function showCachedStationMenu(event, station, index) {
    const existing = getCacheInfo(station);
    if (!existing) return;

    const sName = (station.name || '未知电台').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    const cacheRange = formatCacheRange(existing);
    const sizeMb = (existing.size / 1024 / 1024).toFixed(1);

    const overlay = document.createElement('div');
    overlay.className = 'cache-picker-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    overlay.innerHTML = `
        <div class="cache-picker">
                <h3>💾 已下载「${sName}」</h3>
                <div style="text-align:center;color:#999;font-size:12px;margin-bottom:12px;">${cacheRange} · ${sizeMb} MB</div>
                <div class="cache-options">
                    <div class="cache-option" data-action="play" style="border-color:#22c55e;color:#22c55e;">
                        ▶ 播放下载版本
                    </div>
                    <div class="cache-option" data-action="refresh">
                        🔄 重新下载
                        <div class="desc">重新下载此电台</div>
                    </div>
                    <div class="cache-option" data-action="delete" style="border-color:rgba(239,68,68,0.5);color:#ef4444;">
                        🗑 删除下载
                </div>
            </div>
            <button class="cache-cancel-btn">关闭</button>
        </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('[data-action="play"]').onclick = () => {
        overlay.remove();
        playCacheStation(station);
    };
    overlay.querySelector('[data-action="refresh"]').onclick = () => {
        overlay.remove();
        startCaching(station, index, existing.durationMs || 1800000);
    };
    overlay.querySelector('[data-action="delete"]').onclick = () => {
        confirmDeleteCache(station, async () => {
            overlay.remove();
            await deleteCache(station);
            displayStations(stations, false);
        });
    };
    overlay.querySelector('.cache-cancel-btn').onclick = () => overlay.remove();
}

// ============ 下载调度（支持预约） ============

var _scheduledDownloads = {};  // { stationId: timeoutId }

function scheduleCaching(station, index, durationMs, delayMs) {
    var id = stationId(station);
    if (delayMs > 0) {
        // 预约模式
        var delayText = formatDelay(delayMs);
        showStatusMsg('⏰ 已预约「' + (station.name || '未知电台') + '」' + delayText + '后开始下载');
        var tid = setTimeout(function() {
            delete _scheduledDownloads[id];
            startCaching(station, index, durationMs);
        }, delayMs);
        _scheduledDownloads[id] = tid;
    } else {
        startCaching(station, index, durationMs);
    }
}

function formatDelay(ms) {
    var h = Math.round(ms / 3600000);
    if (h < 1) return '';
    return h + ' 小时';
}

// ============ 下载引擎 ============

async function startCaching(station, index, durationMs) {
    const id = stationId(station);
    if (cachingStations[id]) {
        console.warn('正在下载中...');
        return;
    }

    const audioUrl = getRealAudioUrl(station);
    if (!audioUrl) {
        showStatusMsg('此电台无法下载（无可用播放地址）');
        return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), durationMs);

    const chunks = [];
    let abortedByTimer = false;
    let stoppedByUser = false;
    const startTime = Date.now();

    cachingStations[id] = { controller, index, chunks };
    displayStations(stations, false);

    try {
        const response = await fetchWithNetworkTimeout(audioUrl, { signal: controller.signal }, 10000);
        if (!response.ok) throw new Error('HTTP ' + response.status);

        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        const isHLS = contentType.includes('mpegurl') || contentType.includes('vnd.apple') || /\.m3u8(\?|$)/i.test(audioUrl || '');
        if (isHLS) {
            clearTimeout(timeoutId);
            const playlistText = await response.text();
            return startCachingHLS(station, index, durationMs, playlistText, audioUrl);
        }

        const reader = response.body.getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);

                const elapsed = Date.now() - startTime;
                const pct = Math.min(99, Math.round((elapsed / durationMs) * 100));
                updateCacheProgress(index, pct);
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
                throw new Error('下载过快或数据量异常，可能不是音频流');
            }

            const saved = await saveAudioToCache(station, blob, durationMs);
            if (!saved) throw new Error('保存到 IndexedDB 失败');
        }

        clearTimeout(timeoutId);
        delete cachingStations[id];
        displayStations(stations, false);
        showStatusMsg('✅ 已下载: ' + station.name);

    } catch (e) {
        clearTimeout(timeoutId);
        deleteCache(station).catch(() => {});
        delete cachingStations[id];
        displayStations(stations, false);
        if (e.message === 'NetworkTimeout') {
            showStatusMsg('⚠️ 网络超时，请检查连接');
            return;
        }

        if (e.name === 'AbortError') {
            console.log(`⏰ 缓存连接中断: ${station.name}`);
        } else if (e.message && e.message.includes('HLS')) {
            showStatusMsg('此电台为 HLS 流，无法直接下载');
        } else if (e.message && e.message.includes('数据量异常')) {
            showStatusMsg('⚠️ 下载数据异常，可能不是音频流');
        } else {
            console.error('下载失败:', station.name, e);
            showStatusMsg('下载失败: ' + (e.message || '').substring(0, 50));
        }
    }
}

function stopCaching(index) {
    const station = stations[index];
    if (!station) return;
    const id = stationId(station);
    const entry = cachingStations[id];
    if (!entry) return;

    entry.controller._stoppedByUser = true;
    entry.controller.abort();
    if (entry.chunks) entry.chunks.length = 0;
    showStatusMsg('⏹ 已停止下载');
}

// ============ HLS 分段下载 ============

async function startCachingHLS(station, index, durationMs, playlistText, playlistUrl) {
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
            return startCachingHLS(station, index, durationMs, subText, segments[0].url);
        } catch (e) {
            showStatusMsg('⚠️ HLS 子列表获取失败');
            delete cachingStations[id];
            displayStations(stations, false);
            return;
        }
    }

    const validSegments = segments.filter(s => !/\.m3u8(\?|$)/i.test(s.url));
    if (validSegments.length === 0 && segments.length > 0) {
        console.log(`🔄 HLS 分段均为子列表，递归: ${segments[0].url}`);
        try {
            const subResp = await fetchWithNetworkTimeout(segments[0].url, {}, 10000);
            const subText = await subResp.text();
            return startCachingHLS(station, index, durationMs, subText, segments[0].url);
        } catch (e) {
            showStatusMsg('⚠️ HLS 子列表获取失败');
            delete cachingStations[id];
            displayStations(stations, false);
            return;
        }
    }

    if (validSegments.length === 0) {
        showStatusMsg('⚠️ HLS 播放列表为空');
        delete cachingStations[id];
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

    console.log(`🎬 HLS 下载: ${station.name}, 共 ${validSegments.length} 段可用, 已有 ${(totalSegmentDuration/60).toFixed(1)} 分钟, 目标 ${(durationMs/60000).toFixed(0)} 分钟`);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), durationMs + 30000);

    const chunks = [];
    const seenUrls = new Set();
    let stoppedByUser = false;
    let accumulatedDuration = 0;
    const startTime = Date.now();

    cachingStations[id] = { controller, index, chunks };

    try {
        while (accumulatedDuration * 1000 < durationMs) {
            if (controller.signal.aborted) break;

            let currentPlaylist = playlistText;
            let currentUrl = playlistUrl;
            if (accumulatedDuration > 0) {
                try {
                    const resp = await fetchWithNetworkTimeout(playlistUrl, { signal: controller.signal }, 10000);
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
            for (let i = 0; i < currSegments.length; i++) {
                if (controller.signal.aborted) break;
                const seg = currSegments[i];
                if (seenUrls.has(seg.url)) continue;
                seenUrls.add(seg.url);

                try {
                    const segResp = await fetchWithNetworkTimeout(seg.url, { signal: controller.signal }, 10000);
                    if (!segResp.ok) continue;
                    const segBlob = await segResp.blob();
                    chunks.push(segBlob);
                    accumulatedDuration += seg.duration;
                    newSegments++;
                } catch (e) {
                    if (e.name === 'AbortError') break;
                    console.warn(`分段下载跳过: ${seg.url.substring(0,60)}`);
                }
            }

            const pct = Math.min(99, Math.round((accumulatedDuration * 1000 / durationMs) * 100));
            updateCacheProgressHLS(index, pct, chunks.length, Math.ceil(durationMs / 10000));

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
        displayStations(stations, false);
        return;
    }

    if (chunks.length > 0) {
        const segmentCount = chunks.length;
        const mimeType = 'audio/mpeg';
        const blob = new Blob(chunks, { type: mimeType });
        chunks.length = 0;

        const elapsedSec = (Date.now() - startTime) / 1000;
        const sizeMB = blob.size / 1024 / 1024;
        console.log(`✅ HLS下载完成: ${station.name}, ${segmentCount}段/${(accumulatedDuration/60).toFixed(1)}分钟 → ${sizeMB.toFixed(1)}MB, 耗时${elapsedSec.toFixed(1)}s`);

        if (sizeMB < 0.1) {
            showStatusMsg('下载数据量异常，下载失败');
            delete cachingStations[id];
            displayStations(stations, false);
            return;
        }

        const saved = await saveAudioToCache(station, blob, durationMs);
        if (!saved) {
            showStatusMsg('保存下载失败');
            delete cachingStations[id];
            displayStations(stations, false);
            return;
        }
    }

    delete cachingStations[id];
    displayStations(stations, false);
    showStatusMsg('✅ 已下载: ' + station.name);
}

// ============ 停止下载确认 ============

function confirmStopCache(index) {
    const station = stations[index];
    if (!station) return;
    const sName = (station.name || '未知电台').replace(/'/g, '&#39;').replace(/"/g, '&quot;');

    const overlay = document.createElement('div');
    overlay.className = 'br-confirm-overlay';
    overlay.innerHTML = `
        <div class="br-confirm">
            确定要停止下载「${sName}」吗？<br>已下载的数据将被删除。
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
        stopCaching(index);
    };
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
}

// ============ 进度显示 ============

function updateCacheProgressHLS(index, pct, current, total) {
    const el = document.getElementById('station-item-' + index);
    if (!el) return;
    const cacheBtn = el.querySelector('.cache-btn');
    if (cacheBtn) {
        const station = stations[index];
        const id = station ? stationId(station) : null;
        const isCaching = id && cachingStations[id];
        if (isCaching) {
            cacheBtn.textContent = '段' + current + '/' + total;
            cacheBtn.classList.add('is-caching');
            cacheBtn.title = '点击停止下载';
            cacheBtn.onclick = function(e) {
                e.stopPropagation();
                confirmStopCache(index);
            };
        }
    }
}

function updateCacheProgress(index, pct) {
    const el = document.getElementById('station-item-' + index);
    if (!el) return;
    const cacheBtn = el.querySelector('.cache-btn');
    if (cacheBtn) {
        const station = stations[index];
        const id = station ? stationId(station) : null;
        const isCaching = id && cachingStations[id];
        if (isCaching) {
            cacheBtn.textContent = Math.round(pct) + '%';
            cacheBtn.classList.add('is-caching');
            cacheBtn.title = '点击停止下载';
            cacheBtn.onclick = function(e) {
                e.stopPropagation();
                confirmStopCache(index);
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
    if (!info || !info.blob) return null;

    const url = URL.createObjectURL(info.blob);
    window[urlKey] = url;
    return url;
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
        itemsHtml = '<div class="empty-msg">暂无下载</div>';
    } else {
        for (const entry of entries) {
            const range = formatCacheRange(entry);
            const sizeMb = (entry.size / 1024 / 1024).toFixed(1);
            itemsHtml += `
                <div class="cached-item">
                    <span class="cached-name">${entry.name}</span>
                    <span class="cached-expiry" title="下载时间范围">
                        ${range} · ${sizeMb}MB
                    </span>
                    <button class="cached-play-btn" data-sid="${entry.stationId}" title="播放">▶</button>
                    <button class="cached-save-btn" data-sid="${entry.stationId}" title="导出文件">⬇</button>
                    <button class="cached-delete-btn" data-sid="${entry.stationId}" title="删除">✕</button>
                </div>
            `;
        }
    }

    overlay.innerHTML = `
        <div class="cache-manager-panel">
            <div class="panel-header">
                <h3>💾 下载管理</h3>
                <button class="close-btn" onclick="this.closest('.cache-manager').remove()">✕</button>
            </div>
            <div class="cache-info">${entries.length} 个电台 · 共 ${(totalSize / 1024 / 1024).toFixed(1)} MB</div>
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
            if (!entry || !entry.blob) return;
            var range = formatCacheRange(entry);
            var filename = (entry.name || '电台').replace(/[\/\\:*?"<>|]/g, '') + '_' + range + '.mp3';
            var url = URL.createObjectURL(entry.blob);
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
async function playCacheStation(station) {
    const player = getCachePlayer();
    if (!player) return;
    const id = stationId(station);
    const entry = getCacheInfo(station);
    if (!entry) {
        showStatusMsg('⚠️ 未找到缓存数据');
        return;
    }

    // 同一个电台：切换暂停/播放
    if (player._currentCacheId === id && !player.paused) {
        player.pause();
        showStatusMsg('⏸ 已暂停: ' + (station.name || '未知'));
        return;
    }

    // 从 IndexedDB 重新读取（确保 blob 存在）
    let blob = entry.blob;
    if (!blob) {
        showStatusMsg('⏳ 正在读取缓存数据...');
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
            showStatusMsg('⚠️ 读取缓存失败');
            return;
        }
    }

    if (!blob) {
        showStatusMsg('⚠️ 缓存数据无效，请重新下载');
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
        showStatusMsg('▶ 缓存播放: ' + (station.name || '未知'));
    }).catch(e => {
        console.error('缓存播放失败:', e);
        showStatusMsg('⚠️ 播放失败: ' + e.message);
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

console.log('[cache-system.js] 已加载');
