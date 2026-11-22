/* widget-station-sync.js — 1684：widget 切台 → App 内（迷你播放栏/极简页）回填同步。
 *
 * 背景：桌面小组件的「上一台/下一台」走原生 RadioWidgetProvider.skip() → 直接起播，
 *      不经过 WebView 的 JS。因此 App 内 mini 播放栏 / 极简页读到的
 *      window.currentStationIndex / window.stations 仍停在旧台，表现为
 *      「widget 与通知栏换台了，App 里没跟着变」。
 *
 * 机制（不回环、APK 内自包含）：
 *   ① 原生（App 在前台时）：widget 切台 → AudioInterface.notifyWidgetStationChanged()
 *      evaluateJavascript 调 window.onWidgetStationChanged(json)。
 *   ② 原生（App 不在前台/被杀）：widget 切台把 playing 快照写共享 prefs
 *      （KEY_PENDING_STATION）。App 启动/本模块轮询时经 getWidgetStationChanged()
 *      读一次并清除，回正 App 内当前台。
 *   匹配策略：按 url / uuid / id 在 window.stations 里找同台；
 *      - 匹配上 → 同步 currentStationIndex + 高亮 + 迷你栏/极简页 UI（**不** 触发 play()，
 *        因为原生已经在播该台，避免二次重播/跳台）。
 *      - 匹配不上（widget 的台不在 App 主列表，如收藏源）→ 只更新台名/图标显示，
 *        不动 currentStationIndex。
 */
(function () {
    'use strict';
    if (window.__widgetStationSyncLoaded) return;
    window.__widgetStationSyncLoaded = true;

    // 归一化电台 url（剥 exoplayer:// 与重复 direct://|tencent:// 前缀），与 player-core 口径一致
    function normUrl(u) {
        if (!u) return '';
        var s = String(u);
        if (s.indexOf('exoplayer://') === 0) s = s.substring('exoplayer://'.length);
        var m = s.match(/^(?:(?:direct|tencent):\/\/)+/);
        if (m) {
            var first = m[0].match(/(?:direct|tencent):\/\//)[0];
            s = first + s.substring(m[0].length);
        }
        return s;
    }

    // 把 widget 切台的对象（json: {uuid,name,url,icon,id,delay,codec,auth}）回填到 App 内 UI。
    // 绝不触发 play()——原生已在播该台，二次 play 会重播/跳台（回环）。
    function applyWidgetStation(ws) {
        try {
            if (!ws || !ws.url && !ws.uuid && !ws.id) return;
            var stations = window.stations;
            if (!Array.isArray(stations) || !stations.length) return;
            var wUrl = normUrl(ws.url);
            var wId = String(ws.id || ws.uuid || '');
            // 在 App 主列表里找同台（url 优先，其次 uuid/id）
            var hit = -1;
            for (var i = 0; i < stations.length; i++) {
                var st = stations[i];
                if (!st) continue;
                if (wUrl && (normUrl(st.url_resolved) === wUrl || normUrl(st.url) === wUrl)) { hit = i; break; }
                if (wId && (String(st.id || st.station_uuid || '') === wId || String(st.station_uuid || st.id || '') === wId)) { hit = i; break; }
            }
            var curIdx = (typeof window.currentStationIndex === 'number') ? window.currentStationIndex : -1;
            if (hit >= 0) {
                // 匹配上：同步索引/高亮/迷你栏/极简页。仅在索引变化时改，避免无谓重绘。
                if (hit !== curIdx) {
                    window.currentStationIndex = hit;
                    if (window.__BR && window.__BR._currentPlayingStation) window.__BR._currentPlayingStation = stations[hit];
                }
                if (typeof window.updateStationHighlight === 'function') window.updateStationHighlight();
                // 刷新迷你播放栏台名/图标
                if (typeof window.showSppMini === 'function') { try { window.showSppMini(stations[hit]); } catch (e) {} }
                // 刷新极简页（若已开）：轮询已在跟踪换台（stationKey 变化自动 renderStation），
                // 这里只补播放态即时同步（1680），不另造换台入口（避免与轮询双路竞争）。
                try {
                    if (window.PureListen && typeof window.PureListen.isOpen === 'function' && window.PureListen.isOpen()) {
                        var _rp2 = window.RadioPlayer;
                        var _pl = !!( _rp2 && typeof _rp2.isPlaying === 'function' && _rp2.isPlaying());
                        if (typeof window.PureListen.syncPlayState === 'function') window.PureListen.syncPlayState(_pl);
                    }
                } catch (e) {}
            } else {
                // 匹配不上（台不在 App 主列表）：只更新显示台名/图标，不动索引。
                if (window.__BR && window.__BR._currentPlayingStation) {
                    window.__BR._currentPlayingStation = {
                        station_uuid: ws.uuid || ws.id || '', id: ws.id || ws.uuid || '',
                        name: ws.name || '', url: ws.url || '', url_resolved: ws.url || '',
                        favicon: ws.icon || '', icon: ws.icon || ''
                    };
                }
                if (typeof window.showSppMini === 'function') {
                    try {
                        window.showSppMini({
                            station_uuid: ws.uuid || ws.id, id: ws.id || ws.uuid,
                            name: ws.name, url: ws.url, url_resolved: ws.url,
                            favicon: ws.icon, icon: ws.icon
                        });
                    } catch (e) {}
                }
            }
            // 播放态同步（1680 的 syncPlayState）：widget 起播后是 playing
            try {
                var rp = window.RadioPlayer;
                var playing = !!(rp && typeof rp.isPlaying === 'function' && rp.isPlaying());
                if (window.PureListen && typeof window.PureListen.syncPlayState === 'function') {
                    window.PureListen.syncPlayState(playing);
                }
            } catch (e) {}
            if (window.console && console.debug) console.debug('[WidgetStationSync] 回填 widget 切台:', ws.name || ws.url, hit >= 0 ? '(idx=' + hit + ')' : '(主列表外，仅更显示)');
        } catch (e) {
            if (window.console) console.warn('[WidgetStationSync] applyWidgetStation 失败:', e);
        }
    }
    // ① 即时通道：原生 evaluateJavascript 调这里（App 在前台时）
    window.onWidgetStationChanged = function (json) {
        try { applyWidgetStation(JSON.parse(json)); } catch (e) {}
    };

    // ② 回正通道：轮询消费共享 prefs（App 启动/后台冻结恢复时）
    function _pollPending() {
        try {
            var rp = window.RadioPlayer;
            if (!rp || typeof rp.getWidgetStationChanged !== 'function') return;
            var json = rp.getWidgetStationChanged();
            if (json) applyWidgetStation(JSON.parse(json));
        } catch (e) {}
    }
    _pollPending();
    // 启动后 2s 内再补一次（兜住 widget 切台发生在 App 冷启动竞态窗口）
    setTimeout(_pollPending, 2000);
})();
