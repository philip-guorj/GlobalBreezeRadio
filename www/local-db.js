/**
 * local-db.js — IndexedDB 本地电台库
 *
 * 定位：「本地数据库为主」的落地底座。把从 BR 数据库/静态全量 JSON 下载来的
 * 大量电台落到本地 IndexedDB，供读路径（station-data.js）优先取用，离线也能听。
 *
 * 设计要点：
 *   - 纯存储层，不碰现有读/写路径。读路径经 window.LocalDB.getAll() 拿到全量后
 *     喂给 BRState.setStations，复用应用既有内存过滤（语言/国家/搜索）。
 *   - store「stations」keyPath=station_uuid；加 country/language/name 三个索引便于本地筛选。
 *   - store「meta」key-value，记下载状态/条数/时间/来源，供 UI 展示与版本判断。
 *   - bulkImport 分批 commit（2000 条/批），避免单事务过长被浏览器掐断。
 *   - IndexedDB 不可用（老 WebView / 隐私模式）时 isAvailable()=false，所有接口
 *     安全降级：读返回空/失败 reject，不抛未捕获异常。
 *
 * 暴露：window.LocalDB
 */
(function () {
    'use strict';

    var DB_NAME = 'br_local_db';
    var DB_VERSION = 1;
    var STATIONS = 'stations';
    var META = 'meta';
    var BATCH_SIZE = 2000;

    var _db = null;
    var _opening = null;
    var _allCache = null;   // 会话内 getAll 缓存（bulkImport/clear 后失效）

    function isAvailable() {
        return typeof indexedDB !== 'undefined' && indexedDB !== null;
    }

    function openDB() {
        if (_db) return Promise.resolve(_db);
        if (_opening) return _opening;
        _opening = new Promise(function (resolve, reject) {
            if (!isAvailable()) {
                reject(new Error('IndexedDB 不可用（老 WebView / 隐私模式）'));
                return;
            }
            var req;
            try {
                req = indexedDB.open(DB_NAME, DB_VERSION);
            } catch (e) {
                _opening = null;
                reject(new Error('IndexedDB open 异常: ' + e.message));
                return;
            }
            req.onupgradeneeded = function (e) {
                var db = e.target.result;
                if (!db.objectStoreNames.contains(STATIONS)) {
                    var os = db.createObjectStore(STATIONS, { keyPath: 'station_uuid' });
                    try {
                        os.createIndex('country', 'countrycode', { unique: false });
                        os.createIndex('language', 'language', { unique: false });
                        os.createIndex('name', 'name', { unique: false });
                    } catch (idxErr) { /* 索引创建失败不影响主库 */ }
                }
                if (!db.objectStoreNames.contains(META)) {
                    db.createObjectStore(META);
                }
            };
            req.onsuccess = function (e) {
                _db = e.target.result;
                _db.onversionchange = function () {
                    try { _db.close(); } catch (_) {}
                    _db = null;
                };
                resolve(_db);
            };
            req.onerror = function (e) {
                var err = (e.target && e.target.error) || 'unknown';
                _opening = null;
                reject(new Error('IndexedDB open 失败: ' + err));
            };
        });
        // 失败后允许重试（清掉 _opening 缓存的 reject 态）
        _opening.catch(function () { _opening = null; });
        return _opening;
    }

    /**
     * 批量写入。rows：完整电台对象数组，每条须含 station_uuid（keyPath）。
     * 缺 station_uuid 的条目按 id/url 兜底合成，否则跳过并计数。
     * @returns {Promise<{imported:number, skipped:number}>}
     */
    function bulkImport(rows) {
        return openDB().then(function (db) {
            if (!Array.isArray(rows) || rows.length === 0) return { imported: 0, skipped: 0 };

            var imported = 0, skipped = 0;

            function synthUuid(r) {
                if (r && r.station_uuid && String(r.station_uuid).trim()) return r.station_uuid;
                if (r && r.id != null) return 'id_' + r.id;
                if (r && r.url) {
                    // 极简稳定 hash（djb2）兜底，保证同 url 同 key
                    var h = 5381, s = String(r.url);
                    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
                    return 'url_' + h.toString(36);
                }
                return null;
            }

            function nextBatch() {
                var start = imported + skipped;
                var slice = rows.slice(start, start + BATCH_SIZE);
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction(STATIONS, 'readwrite');
                    var store = tx.objectStore(STATIONS);
                    var putCount = 0;
                    for (var i = 0; i < slice.length; i++) {
                        var row = slice[i];
                        var uuid = synthUuid(row);
                        if (!uuid) { skipped++; continue; }
                        row.station_uuid = uuid;
                        store.put(row);
                        putCount++;
                    }
                    tx.oncomplete = function () { resolve(putCount); };
                    tx.onerror = function () {
                        reject(new Error('bulkImport 批次失败 @' + start + ': ' + ((tx.error && tx.error.message) || 'unknown')));
                    };
                    tx.onabort = function () {
                        reject(new Error('bulkImport 事务中止 @' + start));
                    };
                }).then(function (putsInBatch) {
                    imported += putsInBatch;
                    if (imported + skipped < rows.length) return nextBatch();
                });
            }

            return nextBatch().then(function () {
                _allCache = null; // 失效会话缓存
                return { imported: imported, skipped: skipped };
            });
        });
    }

    /** 取全量（会话内缓存）。@returns {Promise<array>} */
    function getAll() {
        if (_allCache) return Promise.resolve(_allCache);
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STATIONS, 'readonly');
                var store = tx.objectStore(STATIONS);
                var req = store.getAll();
                req.onsuccess = function () {
                    _allCache = req.result || [];
                    resolve(_allCache);
                };
                req.onerror = function () { reject(new Error('getAll 失败: ' + ((req.error && req.error.message) || 'unknown'))); };
            });
        });
    }

    /** 取单个（按 station_uuid）。@returns {Promise<object|null>} */
    function getByUuid(uuid) {
        if (!uuid) return Promise.resolve(null);
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STATIONS, 'readonly');
                var req = tx.objectStore(STATIONS).get(uuid);
                req.onsuccess = function () { resolve(req.result || null); };
                req.onerror = function () { reject(new Error('getByUuid 失败')); };
            });
        });
    }

    /**
     * 本地筛选（内存过滤，基于 getAll）。
     * opts: { keyword?, country?, language?, limit? }
     * @returns {Promise<array>}
     */
    function search(opts) {
        opts = opts || {};
        return getAll().then(function (rows) {
            var out = rows.filter(function (r) {
                if (opts.country && String(r.countrycode || '').toUpperCase() !== String(opts.country).toUpperCase()) return false;
                if (opts.language && String(r.language || '').toLowerCase().indexOf(String(opts.language).toLowerCase()) === -1) return false;
                if (opts.keyword) {
                    var kw = String(opts.keyword).toLowerCase();
                    var hay = ((r.name || '') + ' ' + (r.country || '') + ' ' + (r.language || '') + ' ' + (r.tags || '') + ' ' + (r.codec || '')).toLowerCase();
                    if (hay.indexOf(kw) === -1) return false;
                }
                return true;
            });
            if (typeof opts.limit === 'number' && opts.limit > 0) out = out.slice(0, opts.limit);
            return out;
        });
    }

    /** 条数。@returns {Promise<number>} */
    function count() {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STATIONS, 'readonly');
                var req = tx.objectStore(STATIONS).count();
                req.onsuccess = function () { resolve(req.result || 0); };
                req.onerror = function () { reject(new Error('count 失败')); };
            });
        });
    }

    /** 清空电台库（保留 meta 供记录「已清」）。@returns {Promise<void>} */
    function clear() {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STATIONS, 'readwrite');
                tx.objectStore(STATIONS).clear();
                tx.oncomplete = function () { _allCache = null; resolve(); };
                tx.onerror = function () { reject(new Error('clear 失败')); };
            });
        });
    }

    // ---- meta（下载状态）----
    function getMeta() {
        return openDB().then(function (db) {
            return new Promise(function (resolve) {
                var tx = db.transaction(META, 'readonly');
                var req = tx.objectStore(META).get('state');
                req.onsuccess = function () { resolve(req.result || null); };
                req.onerror = function () { resolve(null); };
            });
        });
    }

    function setMeta(meta) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(META, 'readwrite');
                tx.objectStore(META).put(meta, 'state');
                tx.oncomplete = function () { resolve(meta); };
                tx.onerror = function () { reject(new Error('setMeta 失败')); };
            });
        });
    }

    /**
     * 从静态全量 JSON 下载到本地库。
     * @param {string} url 静态 JSON（{data:[...]} 或裸数组）
     * @param {object} [opts] { onProgress, signal }
     * @returns {Promise<{imported:number, skipped:number}>}
     * 成功后写 meta（count/updated_at/source）。
     */
    function downloadFromUrl(url, opts) {
        opts = opts || {};
        if (!isAvailable()) return Promise.reject(new Error('IndexedDB 不可用，无法落地本地库'));
        if (!url) return Promise.reject(new Error('downloadFromUrl: 缺 url'));

        var fetchOpts = {};
        if (opts.signal) fetchOpts.signal = opts.signal;

        return fetch(url, fetchOpts).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status + ' 下载失败');
            if (opts.onProgress) {
                var total = res.headers.get('Content-Length');
                opts.onProgress({ stage: 'download', total: total ? parseInt(total, 10) : null, loaded: null });
            }
            return res.json();
        }).then(function (payload) {
            var rows = Array.isArray(payload) ? payload : (payload && payload.data) || [];
            if (!Array.isArray(rows)) throw new Error('静态 JSON 格式不符（需数组或 {data:[]}）');
            if (opts.onProgress) opts.onProgress({ stage: 'import', total: rows.length, loaded: 0 });

            // 分批进度反馈
            var origImport = bulkImport(rows);
            return origImport.then(function (r) {
                if (opts.onProgress) opts.onProgress({ stage: 'import', total: r.imported, loaded: r.imported, done: true });
                var meta = {
                    state: 'ready',
                    count: r.imported,
                    source: url,
                    updated_at: new Date().toISOString()
                };
                return setMeta(meta).then(function () {
                    return { imported: r.imported, skipped: r.skipped, meta: meta };
                });
            });
        });
    }

    window.LocalDB = {
        isAvailable: isAvailable,
        open: openDB,
        bulkImport: bulkImport,
        getAll: getAll,
        getByUuid: getByUuid,
        search: search,
        count: count,
        clear: clear,
        getMeta: getMeta,
        setMeta: setMeta,
        downloadFromUrl: downloadFromUrl
    };
})();
