/**
 * export-data.js — 从 IndexedDB 导出音频数据为 JSON（含 base64 blob）
 *
 * 用法：在 BR 应用的浏览器控制台中执行：
 *   await exportAllAudio()
 *
 * 或通过 URL 参数触发：
 *   https://breezeradio.com.cn/?export=1
 *
 * 导出后会自动下载 JSON 文件，然后用 Python 脚本转码：
 *   python scripts/export_mp3.py --from-json exported_audio.json
 */

(function() {
    'use strict';

    const CACHE_DB_NAME = 'BreezeRadioCache';
    const CACHE_DB_VERSION = 1;
    const CACHE_STORE_NAME = 'audioCache';

    /**
     * 打开 IndexedDB
     */
    function openDB() {
        return new Promise(function(resolve, reject) {
            var req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
            req.onsuccess = function(e) { resolve(e.target.result); };
            req.onerror = function(e) { reject(e.target.error); };
        });
    }

    /**
     * 将 Blob 转为 base64 字符串
     */
    function blobToBase64(blob) {
        return new Promise(function(resolve, reject) {
            var reader = new FileReader();
            reader.onload = function() {
                // 去掉 data:xxx;base64, 前缀
                var base64 = reader.result.split(',')[1];
                resolve(base64);
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    /**
     * 导出所有音频数据
     * @param {Object} options
     * @param {boolean} options.includeBlob - 是否包含 blob 二进制数据（默认 true）
     * @param {number} options.maxSizeMB - 单个条目最大大小（MB），超过则跳过 blob（默认 50）
     */
    window.exportAllAudio = async function(options) {
        options = options || {};
        var includeBlob = options.includeBlob !== false;
        var maxSizeMB = options.maxSizeMB || 50;

        console.log('[export] 开始导出音频数据...');

        try {
            var db = await openDB();
            var tx = db.transaction(CACHE_STORE_NAME, 'readonly');
            var store = tx.objectStore(CACHE_STORE_NAME);
            var allEntries = await new Promise(function(resolve, reject) {
                var req = store.getAll();
                req.onsuccess = function() { resolve(req.result); };
                req.onerror = function() { reject(req.error); };
            });

            console.log('[export] 找到 ' + allEntries.length + ' 个条目');

            var exported = [];
            var totalSize = 0;
            var skippedBlob = 0;

            for (var i = 0; i < allEntries.length; i++) {
                var entry = allEntries[i];
                var exportEntry = {
                    stationId: entry.stationId,
                    name: entry.name,
                    url: entry.url,
                    url_resolved: entry.url_resolved,
                    country: entry.country || '',
                    language: entry.language || '',
                    codec: entry.codec || '',
                    bitrate: entry.bitrate || 0,
                    type: entry.type || 'direct',
                    cachedAt: entry.cachedAt,
                    durationMs: entry.durationMs,
                    size: entry.size || 0,
                };

                // 处理 blob（直连流，兼容 audioData ArrayBuffer 和旧 blob）
                var _exportBlob = null;
                if (entry.audioData instanceof ArrayBuffer) {
                    _exportBlob = new Blob([entry.audioData], { type: 'audio/mpeg' });
                } else if (entry.blob) {
                    _exportBlob = entry.blob;
                }
                if (_exportBlob && includeBlob) {
                    var blobSizeMB = _exportBlob.size / 1024 / 1024;
                    if (blobSizeMB <= maxSizeMB) {
                        console.log('[export] 编码 blob: ' + entry.name + ' (' + blobSizeMB.toFixed(1) + ' MB)');
                        exportEntry._blobBase64 = await blobToBase64(_exportBlob);
                        exportEntry._blobType = _exportBlob.type;
                        totalSize += _exportBlob.size;
                    } else {
                        console.log('[export] 跳过 blob (过大): ' + entry.name + ' (' + blobSizeMB.toFixed(1) + ' MB)');
                        exportEntry._blobSkipped = true;
                        exportEntry._blobSize = _exportBlob.size;
                        exportEntry._blobType = _exportBlob.type;
                        skippedBlob++;
                    }
                }

                // 处理 segments（HLS 流，兼容 segmentData ArrayBuffer[] 和旧 segments Blob[]）
                var _exportSegments = [];
                if (entry.segmentData && entry.segmentData.length > 0) {
                    _exportSegments = entry.segmentData.map(function(buf) {
                        return new Blob([buf], { type: 'video/MP2T' });
                    });
                } else if (entry.segments && entry.segments.length > 0) {
                    _exportSegments = entry.segments;
                }
                if (_exportSegments.length > 0 && includeBlob) {
                    console.log('[export] 编码 ' + _exportSegments.length + ' 个 TS 分段: ' + entry.name);
                    exportEntry._segments = [];
                    for (var j = 0; j < _exportSegments.length; j++) {
                        var seg = _exportSegments[j];
                        var segSizeMB = seg.size / 1024 / 1024;
                        if (segSizeMB <= maxSizeMB) {
                            exportEntry._segments.push({
                                _data: await blobToBase64(seg),
                                size: seg.size,
                                type: seg.type
                            });
                            totalSize += seg.size;
                        } else {
                            exportEntry._segments.push({
                                _skipped: true,
                                size: seg.size,
                                type: seg.type
                            });
                            skippedBlob++;
                        }
                    }
                }

                exported.push(exportEntry);

                // 进度报告
                if ((i + 1) % 5 === 0 || i === allEntries.length - 1) {
                    console.log('[export] 进度: ' + (i + 1) + '/' + allEntries.length);
                }
            }

            // 生成 JSON
            var jsonStr = JSON.stringify({
                exportedAt: Date.now(),
                totalEntries: exported.length,
                totalSize: totalSize,
                skippedBlob: skippedBlob,
                entries: exported
            }, null, 2);

            var totalMB = (jsonStr.length / 1024 / 1024).toFixed(1);
            console.log('[export] JSON 大小: ' + totalMB + ' MB');
            console.log('[export] 跳过的大文件: ' + skippedBlob + ' 个');

            // 下载 JSON 文件
            var blob = new Blob([jsonStr], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'br_exported_audio.json';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function() { URL.revokeObjectURL(url); }, 1000);

            console.log('[export] ✅ 导出完成！文件已下载: br_exported_audio.json');
            console.log('[export] 下一步: python scripts/export_mp3.py --from-json br_exported_audio.json');

            return {
                totalEntries: exported.length,
                totalSize: totalSize,
                skippedBlob: skippedBlob,
                jsonSizeMB: parseFloat(totalMB)
            };

        } catch (e) {
            console.error('[export] 导出失败:', e);
            throw e;
        }
    };

    /**
     * 仅导出元数据（不含 blob，用于预览）
     */
    window.exportAudioMeta = async function() {
        return window.exportAllAudio({ includeBlob: false });
    };

    // 自动触发：URL 参数 ?export=1
    if (window.location.search.includes('export=1')) {
        console.log('[export] URL 参数触发自动导出');
        setTimeout(function() {
            window.exportAllAudio().catch(function(err) {
                alert((window.brT ? window.brT('exportFailed', '导出失败: ') : '导出失败: ') + err.message);
            });
        }, 2000);
    }

    console.log('[export-data.js] 已加载。用法: await exportAllAudio()');
})();