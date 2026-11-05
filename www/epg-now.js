/**
 * epg-now.js — 电台"正在播放"元数据 + EPG 节目表模块
 *
 * 两路独立轮询：
 *   ① ICY 元数据：GET /api/v1/stream-now（15 秒间隔，显示当前歌曲/节目名）
 *   ② EPG 节目表：GET /api/v1/station/{uuid}/epg-now（60 秒间隔，显示当前+未来1小时）
 *
 * 用法：
 *   window.NowPlaying.start(stationUrl, stationName, stationUuid);
 *   window.NowPlaying.stop();
 *   window.NowPlaying.getCurrent();
 */
(function() {
    'use strict';

    var ICY_INTERVAL = 15000;        // 15 秒
    var EPG_INTERVAL = 60000;        // 60 秒
    var API_PATH = '/api/v1/stream-now';

    /* ============ 内部状态 ============ */
    var _icyTimer = null;             // ICY setInterval
    var _epgTimer = null;             // EPG setInterval
    var _currentUrl = null;
    var _currentStation = null;
    var _currentUuid = null;
    var _currentData = null;          // {title, artist?, song?}
    var _currentStationObj = null;    // 完整电台对象（用于规则推断 fallback）
    var _lastUpdate = 0;
    var _retryCount = 0;

    /* ============ 迷你条副标题单一写入入口（P2-③ 收口） ============
     * 治理前：ICY（15s）与 EPG（60s）各直接写 sppMiniSub + _pushNativeSubtitle，
     * 交替覆盖 → 副标题在「歌曲名 ↔ 时段/节目标签」间来回抖动。
     * 治理后：本模块内所有副标题写入（含原生 _pushNativeSubtitle）一律走 _setMiniSub：
     *   - source='icy'  流歌曲名（ICY 轮询 / APK 原生 Java 推送，同一信息类别）
     *   - source='epg' EPG 节目名 / 规则推断时段标签
     *   优先级：ICY 新鲜期（45s 内有新歌曲名）EPG 不覆盖；ICY 停更后 EPG 可接管；
     *   新值才写（同值不重复触发 DOM/原生推送）。切台/停止走 _clearMiniSub 显式复位。
     */
    var ICY_STALE_MS = 45000;   // 3×15s：45s 无新歌曲名 → 视 ICY 元数据停更，EPG 可接管
    var _miniSub = { source: null, text: '', icyTs: 0 };

    function _writeMiniSub(text) {
        var sub = document.getElementById('sppMiniSub');
        if (sub) sub.textContent = text;
        _pushNativeSubtitle(text);
    }

    function _setMiniSub(source, text) {
        text = (text == null) ? '' : String(text);
        if (source === 'icy') {
            // ICY 新值：总是接管副标题槽（歌曲名不变也刷新新鲜标记，防止长曲目被 EPG 抢写）
            _miniSub.source = 'icy';
            _miniSub.icyTs = Date.now();
            if (text && text !== _miniSub.text) {
                _miniSub.text = text;
                _writeMiniSub(text);
            }
            return;
        }
        // EPG / 推断标签：空值不写（不清除 ICY 歌曲名、不做冗余原生推送）
        if (!text) return;
        var icyFresh = (_miniSub.source === 'icy' && (Date.now() - _miniSub.icyTs) < ICY_STALE_MS);
        if (icyFresh) return;                  // ICY 新鲜 → EPG 不覆盖
        if (text === _miniSub.text) return;    // 新值才写
        _miniSub.source = source;
        _miniSub.text = text;
        _writeMiniSub(text);
    }

    function _clearMiniSub() {
        _miniSub = { source: null, text: '', icyTs: 0 };
        _writeMiniSub('');
    }

    /* ============ DOM 引用缓存 ============ */
    var _els = {};

    function _getEls() {
        if (!_els.sppNow) {
            _els.sppNow = document.getElementById('sppNowPlaying');
            _els.sppNowText = document.getElementById('sppNowPlayingText');
            _els.sppNowMeta = document.getElementById('sppNowPlayingMeta');
            _els.sppUpcoming = document.getElementById('sppUpcoming');
            _els.sppUpcomingList = document.getElementById('sppUpcomingList');
        }
        return _els;
    }

    /* ============ API 基础 ============ */
    function _getApiBase() {
        if (typeof window.getApiUrl === 'function') {
            var base = window.getApiUrl('');
            return base.replace(/\/+$/, '');
        }
        return 'https://breezeradio.com.cn/api/v1';
    }

    /* ============ ICY 轮询 ============ */
    function _fetchIcy(url, stationName) {
        var apiBase = _getApiBase();
        var fullUrl = apiBase + '/stream-now?url=' + encodeURIComponent(url);
        if (stationName) {
            fullUrl += '&station=' + encodeURIComponent(stationName);
        }

        return fetch(fullUrl, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(8000)
        })
        .then(function(r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        })
        .then(function(data) {
            _retryCount = 0;
            if (data && data.title) {
                _currentData = data;
                _lastUpdate = Date.now();
                _updateIcyUI(data);
                return data;
            }
            if (_retryCount < 3) _retryCount++;
            return null;
        })
        .catch(function(err) {
            if (_retryCount < 5) _retryCount++;
        });
    }

    /* ============ EPG 轮询 ============ */
    function _fetchEpg(stationUuid) {
        if (!stationUuid) return Promise.resolve(null);

        var apiBase = _getApiBase();
        var fullUrl = apiBase + '/station/' + encodeURIComponent(stationUuid) + '/epg-now';

        return fetch(fullUrl, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(8000)
        })
        .then(function(r) {
            if (!r.ok) return null;
            return r.json();
        })
        .then(function(data) {
            if (data && data.has_epg) {
                _updateEpgUI(data);
                return data;
            }
            // 没有 EPG 数据 → 用规则推断兜底
            var els = _getEls();
            if (els.sppUpcoming) {
                els.sppUpcoming.classList.add('hidden');
            }
            // 显示推断的时段内容标签
            var tag = (typeof window.getContentTag === 'function' && _currentStationObj)
                ? window.getContentTag(_currentStationObj) : '';
            if (tag && els.sppNow) {
                els.sppNow.classList.remove('spp-now-empty');
                if (els.sppNowText) els.sppNowText.textContent = '📋 ' + tag;
                if (els.sppNowMeta) els.sppNowMeta.textContent = '';
            }
            // 也同步到迷你条副标题 + 通知栏（收口：空标签不写、ICY 新鲜期不覆盖）
            _setMiniSub('epg', tag);
            return null;
        })
        .catch(function() {
            // 静默
            return null;
        });
    }

    /* ============ ICY UI 更新 ============ */
    function _updateIcyUI(data) {
        var els = _getEls();
        if (!els.sppNow) return;

        if (data && data.title) {
            els.sppNow.classList.remove('spp-now-empty');
            if (els.sppNowText) {
                els.sppNowText.textContent = data.title;
            }
            if (els.sppNowMeta) {
                els.sppNowMeta.textContent = '';
            }
            // 迷你条副标题 + 通知栏统一走单一写入入口（ICY 歌曲名，最高优先）
            _setMiniSub('icy', data.title);
        } else {
            els.sppNow.classList.add('spp-now-empty');
        }
    }

    /* ============ EPG UI 更新 ============ */
    function _updateEpgUI(data) {
        var els = _getEls();
        if (!els.sppUpcoming) return;

        // 更新"正在播放"标签来源提示
        var nowLabel = document.getElementById('sppNowLabel');
        if (nowLabel && data.current && data.current.title) {
            nowLabel.textContent = '正在播放';
            // 迷你条副标题 + 通知栏统一走单一写入入口（EPG 节目名，ICY 新鲜期不覆盖歌曲名）
            _setMiniSub('epg', data.current.title);
        }

        // 渲染 upcoming 列表
        var upcoming = data.upcoming || [];
        if (upcoming.length === 0) {
            els.sppUpcoming.classList.add('hidden');
            return;
        }

        els.sppUpcoming.classList.remove('hidden');
        var html = '';
        for (var i = 0; i < upcoming.length; i++) {
            var p = upcoming[i];
            var timeStr = _formatTime(p.start);
            var title = p.title || '';
            var desc = p.description || '';
            html += '<div class="spp-upcoming-item">' +
                '<span class="spp-upcoming-time">' + timeStr + '</span>' +
                '<span class="spp-upcoming-title">' + _escapeHtml(title) + '</span>' +
                (desc ? '<span class="spp-upcoming-desc">' + _escapeHtml(desc) + '</span>' : '') +
                '</div>';
        }
        els.sppUpcomingList.innerHTML = html;
    }

    /* ============ 工具函数 ============ */
    function _formatTime(start) {
        if (!start) return '';
        if (typeof start === 'number') {
            var d = new Date(start * 1000);
            return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
        }
        // HH:MM 格式
        if (start.length <= 5 && start.indexOf(':') >= 0) {
            return start;
        }
        // ISO 格式
        try {
            var d = new Date(start);
            if (!isNaN(d.getTime())) {
                return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
            }
        } catch(e) {}
        return start;
    }

    function _escapeHtml(str) {
        if (!str) return '';
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    /* ============ 推送副标题到 Android 通知栏/锁屏 ============ */
    // 将迷你条副标题（EPG 节目/正在播放内容）同步到原生通知栏与锁屏播放器
    function _pushNativeSubtitle(text) {
        // 仅在播放会话进行中推送，避免误启动/误更新后台服务
        if (!_currentUrl) return;
        try {
            if (window.RadioPlayer && typeof window.RadioPlayer.updateNotificationSubtitle === 'function') {
                window.RadioPlayer.updateNotificationSubtitle(text || '');
            }
        } catch (e) {
            // 静默：非原生环境或桥异常
        }
    }

    function _clearUI() {
        var els = _getEls();
        if (els.sppNow) {
            els.sppNow.classList.add('spp-now-empty');
            if (els.sppNowText) els.sppNowText.textContent = '';
        }
        _clearMiniSub();
        // 停止时 _currentUrl 已为空，_writeMiniSub 内的推送会被 _pushNativeSubtitle 跳过，不会误启服务
        if (els.sppUpcoming) {
            els.sppUpcoming.classList.add('hidden');
            if (els.sppUpcomingList) els.sppUpcomingList.innerHTML = '';
        }
    }

    /* ============ 公开 API ============ */
    function start(streamUrl, stationName, stationUuid, stationObj) {
        stop();

        if (!streamUrl) return;

        _currentUrl = streamUrl;
        _currentStation = stationName || null;
        _currentUuid = stationUuid || null;
        _currentStationObj = stationObj || null;
        _currentData = null;
        _retryCount = 0;

        // 立即执行一次
        _fetchIcy(streamUrl, _currentStation);
        if (_currentUuid) {
            _fetchEpg(_currentUuid);
        }

        // ICY 定时轮询
        _icyTimer = setInterval(function() {
            if (_currentUrl) {
                _fetchIcy(_currentUrl, _currentStation);
            }
        }, ICY_INTERVAL);

        // EPG 定时轮询（仅当有 uuid 时）
        if (_currentUuid) {
            _epgTimer = setInterval(function() {
                _fetchEpg(_currentUuid);
            }, EPG_INTERVAL);
        }
    }

    function stop() {
        if (_icyTimer) {
            clearInterval(_icyTimer);
            _icyTimer = null;
        }
        if (_epgTimer) {
            clearInterval(_epgTimer);
            _epgTimer = null;
        }
        _currentUrl = null;
        _currentStation = null;
        _currentUuid = null;
        _currentData = null;
        _retryCount = 0;
        _clearUI();
    }

    function update(streamUrl, stationUuid) {
        if (streamUrl) {
            start(streamUrl, null, stationUuid);
        } else {
            stop();
        }
    }

    function getCurrent() {
        return _currentData;
    }

    function getLastUpdate() {
        return _lastUpdate;
    }

    // ============ 暴露全局 ============
    window.NowPlaying = {
        start: start,
        stop: stop,
        update: update,
        getCurrent: getCurrent,
        getLastUpdate: getLastUpdate,
        // P2-③：外部写入方（player-core 起播初始推断标签、station-player-page 的
        // Java 侧歌曲推送）也走同一收口入口：icy=流歌曲名 / epg=节目或推断标签
        setMiniSub: _setMiniSub,
        clearMiniSub: _clearMiniSub
    };

})();
