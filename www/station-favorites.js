/**
 * station-favorites.js - 收藏功能模块
 * 从 station-manager.js 拆分，使用全局作用域访问共享状态
 * 必须在 station-manager.js 之后加载
 */
// 注意：不使用 'use strict' —— 全局作用域下存在隐式变量赋值
//（如 favorites、currentLanguage、_currentDisplayList、longPressIndex 等），
// 这些变量由 station-manager.js 创建并跨脚本共享，严格模式会抛 ReferenceError。

/**
 * 注意：此文件中的函数依赖 station-manager.js 定义的全局变量：
 *   stations, favorites, currentStationIndex, currentLanguage 等
 * 以及 station-manager.js 中的函数：displayStations, playStation 等
 */

    // AI 大白话搜索的推荐理由字段只属于搜索结果卡片展示：
    // 若随对象入库，收藏页卡片渲染会把该块排到图标前渲染成竖排小字（2026-10 生产反馈），
    // 故收藏入库时统一剥掉这类临时展示字段。
    var _FAV_DROP_KEYS = ['ai_reason'];

    /** 收藏入库副本：浅拷贝并剥离 _FAV_DROP_KEYS 临时展示字段 */
    function _cleanFavClone(station) {
        var clone = Object.assign({}, station);
        if (clone) for (var i = 0; i < _FAV_DROP_KEYS.length; i++) delete clone[_FAV_DROP_KEYS[i]];
        return clone;
    }

    // 通用收藏切换：适用于任何数据源（主列表、推荐、排行榜）
    function _toggleStationFavorite(station, elementId) {
        const existingIndex = favorites.findIndex(f =>
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        const isAdding = existingIndex === -1;

        // 即时反馈：立即切换按钮视觉状态（不等全量重绘）
        if (elementId) {
            var itemEl = document.getElementById(elementId);
            var favBtn = itemEl ? itemEl.querySelector('.favorite-btn') : null;
            if (favBtn) {
                favBtn.textContent = isAdding ? '★' : '☆';
                favBtn.classList.toggle('is-favorite', isAdding);
                favBtn.classList.remove('fav-pop', 'fav-unpop');
                void favBtn.offsetWidth; // force reflow
                favBtn.classList.add(isAdding ? 'fav-pop' : 'fav-unpop');
            }
        }

        if (existingIndex !== -1) {
            favorites.splice(existingIndex, 1);
        } else {
            // 保存完整 station 对象，确保 displayFavoritesList 能渲染所有字段
            // （临时展示字段如 ai_reason 由 _cleanFavClone 剥离，不随收藏入库）
            const stationClone = _cleanFavClone(station);
            favorites.unshift(stationClone);
        }

        saveFavorites();
        // 立即同步到服务器（如果已登录）
        var stationId = station.station_id || station.id;
        if (window.isLoggedIn && window.isLoggedIn() && station && stationId) {
            const action = isAdding ? 'add' : 'remove';
            try {
                authPostV2('/me/favorites', {
                    station_id: String(stationId),
                    action: action
                }).catch(e => console.warn('[toggleFavorite] 服务器同步失败:', e));
            } catch(e) {
                console.warn('[toggleFavorite] authPostV2 不可用:', e);
            }
        }
        if (_currentPage === 'favorites') {
                // 不触屏全量重绘，只移除当前卡片 DOM（避免 innerHTML 在触摸中破坏 WebView）
                var _url = station.url || station.url_resolved || '';
                if (_url) {
                    var _card = document.querySelector('.station-card[data-url="' + _url.replace(/'/g, "\\'") + '"]');
                    if (_card) { _card.style.transition = 'transform 0.2s,opacity 0.2s'; _card.style.transform = 'scale(0.8)'; _card.style.opacity = '0'; setTimeout(function(){if(_card.parentNode)_card.remove();},200); }
                }
            } else {
                // 非收藏页：只翻转 favorited class，不重新渲染整个列表
                if (elementId) {
                    var itemEl = document.getElementById(elementId);
                    if (itemEl) itemEl.classList.toggle('favorited', isAdding);
                }
            }
        // 2026-11-08 用户插入：推荐页首栏目「我的收藏」随收藏变动就地刷新
        if (typeof window._refreshRecommendFavSection === "function") window._refreshRecommendFavSection();
    }

    function toggleFavorite(index) {
        const station = stations[index];
        if (!station) return;
        _toggleStationFavorite(station, 'station-item-' + index);
        try { window.trackBehavior && window.trackBehavior.event('favorite_toggle', station.id || station.uuid, { action: 'toggle', index: index }); } catch(e) {}
    }

    function toggleRecommendFavorite(idx) {
        var list = window._recommendData;
        if (!list || !list[idx]) return;
        _toggleStationFavorite(list[idx], 'station-item-rec-' + idx);
    }

    function toggleRankingFavorite(idx) {
        var list = window._rankingData;
        if (!list || !list[idx]) return;
        _toggleStationFavorite(list[idx], 'station-item-rank-' + idx);
    }
    function toggleCurrentFavorite() {
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return;
        
        const station = stations[currentStationIndex];
        const existingIndex = favorites.findIndex(f => 
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        const isAdding = existingIndex === -1;
        
        // 即时反馈：播放器收藏按钮
        var playerBtn = document.getElementById('favStarBtn');
        if (playerBtn) {
            playerBtn.textContent = isAdding ? '★' : '☆';
            playerBtn.classList.toggle('is-favorite', isAdding);
            playerBtn.classList.remove('fav-pop', 'fav-unpop');
            void playerBtn.offsetWidth;
            playerBtn.classList.add(isAdding ? 'fav-pop' : 'fav-unpop');
        }
        
        if (existingIndex !== -1) {
            favorites.splice(existingIndex, 1);
        } else {
            // 保存完整 station 对象，确保 displayFavoritesList 能渲染所有字段
            // （临时展示字段如 ai_reason 由 _cleanFavClone 剥离，不随收藏入库）
            const stationClone = _cleanFavClone(station);
            favorites.unshift(stationClone);
        }

        saveFavorites();
        // 立即同步到服务器（如果已登录）
        if (window.isLoggedIn && window.isLoggedIn() && station && station.id) {
            const action = isAdding ? 'add' : 'remove';
            authPostV2('/me/favorites', {
                station_id: String(station.id),
                action: action
            }).catch(e => console.warn('[toggleCurrentFavorite] 服务器同步失败:', e));
        }
        // 收藏页面必须渲染 favorites 完整列表，不能用 stations（可能不完整）
        if (_currentPage === 'favorites') {
                // 只移除当前卡片 DOM，不触屏全量重绘
                var _url2 = station.url || station.url_resolved || '';
                if (_url2) {
                    var _card2 = document.querySelector('.station-card[data-url="' + _url2.replace(/'/g, "\\'") + '"]');
                    if (_card2) { _card2.style.transition = 'transform 0.2s,opacity 0.2s'; _card2.style.transform = 'scale(0.8)'; _card2.style.opacity = '0'; setTimeout(function(){if(_card2.parentNode)_card2.remove();},200); }
                }
            } else {
            displayStations(stations);
        }
        updatePlayerFavoriteBtn();
        // 2026-11-08 用户插入：推荐页首栏目「我的收藏」随收藏变动就地刷新
        if (typeof window._refreshRecommendFavSection === "function") window._refreshRecommendFavSection();
    }
    function updatePlayerFavoriteBtn() {
        // 委托给 station-manager 的统一同步函数
        if (typeof window._syncAllFavButtons === 'function') {
            window._syncAllFavButtons();
        }
    }
    // 合并到活跃实现：收藏页是主页下的「favorites」分类，走标准分类切换入口 switchCategory。
    // 旧实现直接往隐藏的 #stationList 渲染且未切到可见视图；这里委托 switchCategory('favorites')，
    // 它会正确设置 _currentPage/_currentCategory、激活标签并渲染 _renderFavoritesPage(pageHome)。
    function showFavorites(btn) {
        if (typeof window.switchCategory === 'function') {
            window.switchCategory('favorites', btn || null);
        }
        // 进入收藏页即把播放列表设为整份收藏——无条件执行，保证耳机换台也在收藏范围内
        // （切栏目时播放列表跟随更新，不卡在旧栏目）。用户主动进入收藏页 = 明确选择该栏目。
        if (typeof window.buildFavoritesDisplayList === 'function') {
            var _fav = window.buildFavoritesDisplayList();
            if (_fav && _fav.length && window.FavGroups && window.FavGroups.reorderByAllOrder) {
                _fav = window.FavGroups.reorderByAllOrder(_fav);
            }
            if (_fav && _fav.length) {
                BRState.setDisplayList(_fav);
            }
        }
    }
    window.showFavorites = showFavorites;
    window.buildFavoritesDisplayList = buildFavoritesDisplayList;
    function buildFavoritesDisplayList() {
        if (!Array.isArray(favorites) || favorites.length === 0) return [];
        // 返回「全部可播放的收藏」，不再要求收藏台必须存在于内置 stations(240) 中——
        // 从分类/API/外语栏目收藏的电台本就不在 stations 里，原过滤会把它们整个丢弃，
        // 导致「收藏页电台没有全部进入播放列表 / 耳机换台不全」。
        // pushPlaylistToNative 对非内置台会改用列表对象自身(含 url/name/favicon)推送，无需 stations 成员资格。
        // 云同步收藏常以 station_uuid/id 形态存储、没有 url：这类收藏若能在 window.stations
        // 反查到对应台，则补全播放地址后再纳入列表，使「收藏页所有可播放电台」都能进列表、可耳机换台。
        var stationsRef = (typeof window.stations !== 'undefined') ? window.stations : null;
        var result = [];
        for (var i = 0; i < favorites.length; i++) {
            var fav = favorites[i];
            if (!fav) continue;
            var url = resolveStreamUrl(fav) || '';
            if (!url && stationsRef && stationsRef.length) {
                var st = null;
                for (var j = 0; j < stationsRef.length; j++) {
                    var s = stationsRef[j];
                    if (!s) continue;
                    if (_uuidMatch(fav, s)) { st = s; break; }
                }
                if (st) {
                    var resolved = resolveStreamUrl(st) || '';
                    if (resolved) {
                        // 不污染 favorites 原对象：返回一份带补全 url 的副本
                        fav = Object.assign({}, fav);
                        fav.url = st.url || st.url_resolved;
                        fav.url_resolved = st.url_resolved || st.url;
                        url = fav.url_resolved;
                    }
                }
            }
            // 方向 B：url-less 收藏以「空壳」纳入播放列表（保留名称/图标，url 留空），
            // 由 pushPlaylistToNative 在推送给原生前异步补解析，补完再 setPlaylist，
            // 使未播放过的收藏也能出现在耳机/蓝牙换台列表里（先显示名称，解析后即刻可播）。
            result.push(fav);
        }
        if (window.__BR_DEBUG_PLAYLIST !== false) {
            var _less = 0;
            for (var _k = 0; _k < result.length; _k++) {
                var _f = result[_k];
                if (!(resolveStreamUrl(_f))) _less++;
            }
            console.log('[pl-debug] buildFavoritesDisplayList: total=' + favorites.length
                + ' includedAsShells=' + result.length + ' url-lessInList=' + _less);
        }
        // 分版本源开关：iOS 包里被隐藏的商业源收藏不再进列表（否则点了必然播不出）
        if (window.SafeSources && window.SafeSources.isSafeMode()) {
            var _hiddenBlocked = 0;
            result = result.filter(function (f) {
                if (window.SafeSources.isBlockedUrl(window.SafeSources.urlOf(f))) { _hiddenBlocked++; return false; }
                return true;
            });
            if (_hiddenBlocked > 0) {
                window.__BR_SAFE_HIDDEN_FAVS = _hiddenBlocked;
                console.log('[SafeSources] 收藏里 ' + _hiddenBlocked + ' 台是商业聚合源，App 版已隐藏');
            }
        }
        return result;
    }
    // 合并到活跃实现 _renderFavoritesPage（收藏是主页下的「favorites」分类，渲染进 pageHome）。
    // 仅当当前确实在收藏分类时才重绘可见视图，避免在其它页面因 favorites-synced / 登出等事件覆盖可见视图
    // （旧实现渲染进隐藏的 #stationList，天然无副作用；这里用 _currentCategory 守卫等价替代）。
    function displayFavoritesList() {
        // 保持与旧实现一致：每次调用先用 stations 数据补全收藏字段
        if (typeof enrichFavorites === 'function') {
            try { enrichFavorites(); } catch(e) { console.warn('[displayFavoritesList] enrichFavorites 失败:', e); }
        }
        if (typeof window.getCurrentCategory === 'function' && window.getCurrentCategory() !== 'favorites') return;
        var pageHome = document.getElementById('pageHome');
        if (!pageHome) return;
        if (typeof window._renderFavoritesPage === 'function') {
            window._renderFavoritesPage(pageHome);
        }
    }
    window.displayFavoritesList = displayFavoritesList;

    function startLongPress(index, e) {
        // 正在播放的收藏不能删除
        var el = e.currentTarget;
        if (el && el.classList.contains('playing')) {
            // 拒绝反馈：短促轻震（iOS 不支持 navigator.vibrate，统一走 brHaptic）
            if (window.brHaptic) window.brHaptic('light');
            return;
        }
        longPressIndex = index;
        if (el) el.classList.add('long-pressing');
        longPressTimer = setTimeout(function() {
            if (longPressIndex >= 0) {
                if (window.brHaptic) window.brHaptic('medium');
                removeFavorite(longPressIndex);
            }
            if (el) el.classList.remove('long-pressing');
            longPressTimer = null;
            longPressIndex = -1;
        }, 600);
    }
    function cancelLongPress() {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
        var el = document.querySelector('.favorite-item.long-pressing');
        if (el) el.classList.remove('long-pressing');
        longPressIndex = -1;
    }
    function removeFavorite(index) {
        if (index >= 0 && index < favorites.length) {
            // 正在播放的收藏不能删除
            const station = favorites[index];
            const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;
            const playIconEl = document.getElementById('playIcon');
            const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
            if (isReallyPlaying && currentStation && station &&
                ((station.url && currentStation.url && station.url === currentStation.url) ||
                 (station.url_resolved && currentStation.url_resolved && station.url_resolved === currentStation.url_resolved))) {
                return;
            }
            favorites.splice(index, 1);
            saveFavorites();
            // 如果当前在收藏页面，刷新收藏列表；否则刷新主列表
            if (_currentPage === 'favorites') {
                    // 只移除当前卡片 DOM，不触屏全量重绘
                    var _url3 = station.url || station.url_resolved || '';
                    if (_url3) {
                        var _card3 = document.querySelector('.station-card[data-url="' + _url3.replace(/'/g, "\\'") + '"]');
                        if (_card3) { _card3.style.transition = 'transform 0.2s,opacity 0.2s'; _card3.style.transform = 'scale(0.8)'; _card3.style.opacity = '0'; setTimeout(function(){if(_card3.parentNode)_card3.remove();},200); }
                    }
                } else {
                displayStations(stations);
            }
        }
    }
    function saveFavorites() {
        localStorage.setItem('radioFavorites', JSON.stringify(favorites));
    }
    function loadFavorites() {
        try {
            const saved = localStorage.getItem('radioFavorites');
            if (saved) {
                // 不再丢弃无 url 的收藏：云同步收藏常以 id 形态存储、无 url，
                // 由 resolveCloudFavoriteUrls 按 uuid 向 radio-browser 解析播放地址后补全。
                const parsed = JSON.parse(saved);
                // 一次性清洗历史脏数据：剥离 ai_reason（AI 搜索临时推荐理由，
                // 曾经随对象入库 → 收藏页卡片左端渲染出竖排小字，2026-10 修复）
                let _dirty = false;
                (Array.isArray(parsed) ? parsed : []).forEach(function (f) {
                    if (f && f.ai_reason !== undefined) { delete f.ai_reason; _dirty = true; }
                });
                BRState.setFavorites(parsed);
                if (_dirty) saveFavorites();
                // 旧收藏缺少字段时，从 stations 数组查找补全
                enrichFavorites();
                // 云同步收藏缺 url 时，异步按 uuid 解析播放地址（补齐后才能进队列/可播放）
                resolveCloudFavoriteUrls();
                // 已登录：优先用 App 自有后端 /me/favorites 回填 url-less 收藏的播放地址
                // （大陆可达、返回完整 s.* 行含 url），让未播放的云收藏也能进播放列表、可耳机换台。
                backfillFavUrlsFromCloud();
            }
        } catch (e) {
            console.error('加载收藏数据失败:', e);
            try { localStorage.removeItem('radioFavorites'); } catch(ex) {}
        }
    }
    /**
     * 内置电台索引（懒加载）：stations 数组会被"当前语言"数据整体替换，
     * 收藏里的外语台（BBC/FOX 等）可能不在其中，导致 audio_speech_rate 等
     * 字段无法补全 → 收藏页语速徽标消失。此处回退到内置数据（含语速）补全。
     */
    // stations_data.js 的压缩字段（n/u/c/l…）会保留在对象上，只挑标准字段，
    // 避免把压缩键写进收藏对象污染 localStorage / data-station
    const _FAV_FILL_KEYS = ['name', 'url', 'url_resolved', 'homepage', 'favicon', 'country',
        'countrycode', 'state', 'language', 'languagecodes', 'tags', 'codec', 'bitrate', 'hls',
        'votes', 'delay_ms', 'clickcount', 'stream_type', 'id', 'lastcheckok', 'station_uuid',
        'lastchecktime', 'audio_type', 'audio_speech_rate'];
    let _builtinFavIndex = null;
    function _getBuiltinFavIndex() {
        if (_builtinFavIndex) return _builtinFavIndex;
        let list = null;
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && Array.isArray(BUILTIN_STATIONS)) list = BUILTIN_STATIONS;
        } catch (e) { list = null; }
        if (!list || list.length === 0) return null;
        const idx = { url: Object.create(null), uuid: Object.create(null), id: Object.create(null) };
        list.forEach(function(s) {
            if (!s) return;
            const clean = {};
            for (let i = 0; i < _FAV_FILL_KEYS.length; i++) {
                const k = _FAV_FILL_KEYS[i];
                if (s[k] !== undefined) clean[k] = s[k];
            }
            if (clean.url) idx.url[clean.url] = clean;
            if (clean.url_resolved) idx.url[clean.url_resolved] = clean;
            // 双向索引：把电台的所有 UUID 候选值都登记进 uuid/id 两张表，
            // 使「云端收藏 id=X」与「内置台 station_uuid=X」也能互相命中。
            const uuids = [];
            if (clean.station_uuid) uuids.push(clean.station_uuid);
            if (clean.stationuuid) uuids.push(clean.stationuuid);
            if (clean.id != null) uuids.push(String(clean.id));
            if (clean.station_id != null) uuids.push(String(clean.station_id));
            uuids.forEach(function(u) { idx.uuid[u] = clean; idx.id[u] = clean; });
        });
        _builtinFavIndex = idx;
        return idx;
    }
    // 收藏与电台的 UUID 候选字段命名不一：radio-browser 用 stationuuid/station_uuid，
    // 云端收藏常只存 id，内置台可能只存 station_uuid 而无 id。把 id/station_uuid/
    // stationuuid/station_id 全部视为可互换的同一电台标识做双向匹配，避免「字段名不匹配」
    // 导致收藏永远反查不到 url、进而被排除在播放列表之外（表现为耳机换台只有少量台）。
    function _uuidMatch(fav, s) {
        if (!fav || !s) return false;
        var fv = [fav.station_uuid, fav.stationuuid];
        if (fav.id != null) fv.push(String(fav.id));
        if (fav.station_id != null) fv.push(String(fav.station_id));
        var sv = [s.station_uuid, s.stationuuid];
        if (s.id != null) sv.push(String(s.id));
        if (s.station_id != null) sv.push(String(s.station_id));
        for (var a = 0; a < fv.length; a++) {
            if (!fv[a]) continue;
            for (var b = 0; b < sv.length; b++) {
                if (fv[a] === sv[b]) return true;
            }
        }
        return false;
    }

    function _findBuiltinFavMatch(fav) {
        const idx = _getBuiltinFavIndex();
        if (!idx) return null;
        return (fav.url && idx.url[fav.url]) ||
               (fav.url_resolved && idx.url[fav.url_resolved]) ||
               (fav.station_uuid && (idx.uuid[fav.station_uuid] || idx.id[fav.station_uuid])) ||
               (fav.stationuuid && (idx.uuid[fav.stationuuid] || idx.id[fav.stationuuid])) ||
               (fav.station_id != null && (idx.id[String(fav.station_id)] || idx.uuid[String(fav.station_id)])) ||
               (fav.id != null && (idx.id[String(fav.id)] || idx.uuid[String(fav.id)])) || null;
    }
    function enrichFavorites() {
        if (!Array.isArray(favorites) || favorites.length === 0 || !Array.isArray(stations)) return;
        let changed = false;
        favorites.forEach(function(fav) {
            if (!fav) return;
            // 不再跳过无 URL 的收藏：云同步收藏常只带 station_uuid/id 而无 url，
            // 需按 uuid 反查 window.stations 补全 url 等字段，否则既无法点击播放、也不会进入播放列表。
            // URL 精确匹配优先；再按 station_uuid/id 配对（URL 因解析差异变化时仍可补全）
            const full = stations.find(function(s) {
                if (!s) return false;
                if ((s.url && s.url === fav.url) || (s.url_resolved && s.url_resolved === fav.url_resolved)) return true;
                return _uuidMatch(fav, s);
            }) || _findBuiltinFavMatch(fav);
            if (!full) return;
            const isValidFav = (typeof window.isValidFavicon === 'function') ? window.isValidFavicon : null;
            Object.keys(full).forEach(function(k) {
                const nv = full[k];
                if (nv === undefined || nv === null || nv === '') return; // 数据源无有效值，不写入
                const cur = fav[k];
                // 只补空、不覆盖（与 _mergeStationFields 语义统一）：cur 已有有效值则原样保留，
                // 防止 stations 里的残缺/旧值污染收藏中的完整字段。
                // favicon 特例：已存但无效（如 'null'/失效链接）视为空，允许被 stations 的有效值修复。
                const curEmpty = cur === undefined || cur === null || cur === '' || cur === 0 ||
                    (k === 'favicon' && isValidFav && !isValidFav(cur));
                if (!curEmpty) return;
                fav[k] = nv;
                changed = true;
            });
        });
        if (changed) {
            saveFavorites();
            console.log('[enrichFavorites] 收藏数据已补全并保存');
        }
        // 云同步收藏可能只有 id、无 url：异步向 radio-browser 解析播放地址，补全后纳入播放列表
        resolveCloudFavoriteUrls();
    }
    window.enrichFavorites = enrichFavorites;

    // 旧版收藏自愈：老版本客户端（data-* 瘦对象兜底时代）写入的收藏可能缺
    // countrycode/country/url 等字段，而本地 stations/built-in 里又没有这些台
    //（新增台、跨端同步来的台），enrichFavorites 无从补全 → 收藏卡缺国家图标/不可播。
    // 这里按 station_uuid 向 App 自有后端取整行，只补空不覆盖（与 enrichFavorites 同语义）；
    // 补全并保存后不会再触发请求。404 的台按会话记忆，避免每次进收藏页重复请求。
    var _favBackfillInFlight = false;
    var _favBackfillGone = {};  // uuid → 1：本会话内确认库里已无此台
    function backfillFavoritesFromApi() {
        if (_favBackfillInFlight || !Array.isArray(favorites)) return;
        var apiBase = '';
        try { apiBase = (typeof window.getApiUrl === 'function') ? String(window.getApiUrl('')).replace(/\/+$/, '') : ''; } catch (e) {}
        if (!apiBase) return;
        var todo = [];
        favorites.forEach(function(fav) {
            if (!fav) return;
            var uuid = String(fav.station_uuid || fav.stationuuid || (typeof fav.id === 'string' ? fav.id : '') || '');
            if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-/.test(uuid)) return;
            if (_favBackfillGone[uuid]) return;
            var hasUrl = !!(fav.url || fav.url_resolved);
            if (!hasUrl && typeof resolveStreamUrl === 'function') hasUrl = !!resolveStreamUrl(fav);
            if (fav.countrycode && fav.country && hasUrl) return;
            todo.push({ fav: fav, uuid: uuid });
        });
        if (!todo.length) return;
        _favBackfillInFlight = true;
        var batch = todo.slice(0, 8);
        var settled = 0;
        var isValidFavicon = (typeof window.isValidFavicon === 'function') ? window.isValidFavicon : null;
        batch.forEach(function(item) {
            fetch(apiBase + '/stations/' + item.uuid, { signal: AbortSignal.timeout(15000) })
                .then(function(r) {
                    if (!r.ok) { var e2 = new Error('HTTP ' + r.status); e2.status = r.status; throw e2; }
                    return r.json();
                })
                .then(function(row) {
                    if (!row || typeof row !== 'object') return;
                    var changed = false;
                    Object.keys(row).forEach(function(k) {
                        var nv = row[k];
                        if (nv === undefined || nv === null || nv === '') return;
                        var cur = item.fav[k];
                        var curEmpty = cur === undefined || cur === null || cur === '';
                        if (k === 'favicon' && isValidFavicon && !isValidFavicon(cur)) curEmpty = true;
                        if (!curEmpty) return;
                        item.fav[k] = nv;
                        changed = true;
                    });
                    if (changed) {
                        saveFavorites();
                        console.log('[backfillFavoritesFromApi] 收藏字段已补全: ' + item.uuid);
                        // 正在看收藏页则立即重绘，让国家图标/可播态当次可见
                        if (_currentPage === 'favorites' && typeof window._renderFavoritesPage === 'function') {
                            var ph = document.getElementById('pageHome');
                            if (ph) window._renderFavoritesPage(ph);
                        }
                    }
                })
                .catch(function(e) {
                    if (e && e.status === 404) _favBackfillGone[item.uuid] = 1;
                })
                .then(function() {
                    if (++settled === batch.length) _favBackfillInFlight = false;
                });
        });
    }
    window.backfillFavoritesFromApi = backfillFavoritesFromApi;

    /**
     * 云同步收藏（/me/favorites 常只返回 {id,name}）往往没有 url，无法直接播放、
     * 也不会进入播放列表。本函数按 radio-browser UUID(byuuid) 拉取完整电台信息，
     * 把 url/url_resolved/favicon/name/station_uuid 等补回收藏对象并持久化，
     * 使其与本地收藏一样可播放、可进队列、可耳机换台。
     * 仅补全空字段，不覆盖已有值；已带 url 的收藏直接跳过。
     */
    var _resolvingFavUrls = false;
    function resolveCloudFavoriteUrls() {
        if (_resolvingFavUrls) return;
        if (!Array.isArray(favorites) || favorites.length === 0) return;
        var pending = [];
        favorites.forEach(function(fav) {
            if (!fav) return;
            if (resolveStreamUrl(fav)) return; // 已有 url 直接跳过
            // 优先用 station_uuid/stationuuid（radio-browser UUID）；fav.id 可能是本地整数主键，
            // 不能拿它去 byuuid 查（必然失败）。仅当看起来像 UUID 才入队。
            var uuid = fav.station_uuid || fav.stationuuid || fav.id || '';
            if (uuid && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-/.test(String(uuid))) pending.push({ fav: fav, uuid: String(uuid) });
        });
        if (pending.length === 0) return;
        if (window.eventBus) window.eventBus.emit('favorites-resolving', { count: pending.length });
        _resolvingFavUrls = true;
        var CONCUR = 4, idx = 0, anyChanged = false;
        function finish() {
            _resolvingFavUrls = false;
            if (anyChanged) {
                saveFavorites();
                if (typeof window.displayFavoritesList === 'function') {
                    try { window.displayFavoritesList(); } catch (e) {}
                }
                if (window.eventBus) window.eventBus.emit('favorites-resolved', {});
            }
        }
        function step() {
            if (idx >= pending.length) { finish(); return; }
            var batch = [];
            for (var b = 0; b < CONCUR && idx < pending.length; b++, idx++) batch.push(pending[idx]);
            Promise.all(batch.map(function(p) {
                return _resolveOneFav(p.fav, p.uuid);
            })).then(function(results) {
                results.forEach(function(ok) { if (ok) anyChanged = true; });
                step();
            }).catch(function() { step(); });
        }
        step();
    }
    window.resolveCloudFavoriteUrls = resolveCloudFavoriteUrls;

    /**
     * 用 App 自有后端（/me/favorites，大陆可达）回填 url-less 收藏的播放地址。
     * 仅对已登录、且本地确有缺 url 收藏的情况触发：拉取云端完整 s.* 行（含 url），
     * 经 mergeFavoritesFromCloud 按 id/name/station_uuid 回填到本地收藏并持久化，
     * 使其进入播放列表、可被耳机/蓝牙换台切到。
     * 这是 v5.41.14 之后仍未完全覆盖的残留空档的修复：此前依赖 radio-browser 直连
     * （大陆常不可达 / 整数 station_id 收藏根本不会被尝试解析）或仅在同步分支里回填，
     * 导致「未播放的云收藏」持续 url-less → 被 buildFavoritesDisplayList 排除。
     * 不依赖登录同步分支：App 启动 / 进入收藏页即主动回填。
     * @returns {Promise<boolean>} 是否实际补全了 url
     */
    function backfillFavUrlsFromCloud() {
        if (!Array.isArray(favorites) || favorites.length === 0) return Promise.resolve(false);
        var hasUrlLess = favorites.some(function(f) { return !(f.url || f.url_resolved); });
        if (!hasUrlLess) return Promise.resolve(false);
        if (!(window.isLoggedIn && window.isLoggedIn())) return Promise.resolve(false);
        if (typeof window.downloadFavoritesFromCloud !== 'function'
            || typeof window.mergeFavoritesFromCloud !== 'function') return Promise.resolve(false);
        return window.downloadFavoritesFromCloud().then(function(serverFavs) {
            var merged = window.mergeFavoritesFromCloud(serverFavs) || 0;
            if (merged > 0) {
                saveFavorites();
                // 重新生成收藏页与播放列表：让完整（含 url）的收藏进入 _currentDisplayList，
                // 并立即重推原生，使耳机/蓝牙 next/prev 覆盖全部已补全 url 的收藏。
                if (typeof window.displayFavoritesList === 'function') {
                    try { window.displayFavoritesList(); } catch (e) {}
                }
                if (typeof window.buildFavoritesDisplayList === 'function') {
                    var _dl = window.buildFavoritesDisplayList();
                    if (_dl && _dl.length) {
                        BRState.setDisplayList(_dl);
                    }
                }
                if (window.PlayerCore && window.PlayerCore.syncPlaylistToNative) {
                    window.PlayerCore.syncPlaylistToNative();
                }
                console.log('[backfillFavUrlsFromCloud] 已从云端补全 ' + merged + ' 条收藏的播放地址');
            }
            return merged > 0;
        }).catch(function(e) {
            console.warn('[backfillFavUrlsFromCloud] 后端回填失败（可降级 radio-browser）:', e);
            return false;
        });
    }
    window.backfillFavUrlsFromCloud = backfillFavUrlsFromCloud;

    // 单条收藏按 station_uuid 向服务器数据库解析播放地址（公开端点 /api/v1/stations/{uuid}；
    // 8s 超时），成功补全返回 true。不依赖 radio-browser，大陆可达。
    function _resolveOneFav(fav, uuid) {
        uuid = uuid || fav.station_uuid || fav.stationuuid || fav.id || '';
        if (!uuid) return Promise.resolve(false);
        var _srv = (typeof window._resolveStationFromServer === 'function')
            ? window._resolveStationFromServer(uuid)
            : Promise.resolve(null);
        return _srv.then(function(data) {
            if (data && (resolveStreamUrl(data))) {
                if (!fav.url_resolved && !fav.url) {
                    fav.url = data.url || data.url_resolved;
                    fav.url_resolved = data.url_resolved || data.url;
                    if (!fav.name && data.name) fav.name = data.name;
                    if (!fav.favicon && data.favicon) fav.favicon = data.favicon;
                    if (!fav.station_uuid && data.station_uuid) fav.station_uuid = data.station_uuid;
                }
                return true;
            }
            return false;
        }).catch(function() { return false; });
    }

    // 写入换台队列（耳机/通知栏的「播放列表」）：
    // 有 el（被点击的卡片）时按该卡片所在分组（station-manager 的 _applyFavoritesPlaylist），
    // 无 el 时回退「整份收藏」，保证任何调用路径都不会让队列留空。
    function _applyQueueFromEl(el) {
        if (el && typeof window._applyFavoritesPlaylist === 'function') {
            return window._applyFavoritesPlaylist(el);
        }
        if (typeof window.buildFavoritesDisplayList === 'function') {
            var dl = window.buildFavoritesDisplayList();
            if (dl && dl.length) {
                BRState.setDisplayList(dl);
            }
            return dl;
        }
        return null;
    }

    // 收藏点击时若本地无 url（云同步收藏常见），按 uuid 解析后播放，避免“点不动/不进队列”
    // el（可选）= 被点击的卡片：换台范围取该卡片所在的分组；不传则整份收藏。
    function _playFavoriteById(fav, el) {
        var uuid = fav.station_uuid || fav.stationuuid || fav.id || '';
        if (!uuid) {
            if (window.showStatusMsg) window.showStatusMsg('该收藏缺少播放地址，无法播放');
            return;
        }
        // 先把换台队列按「卡片所在分组」设好（解析后该台也会进入），确保耳机/蓝牙换台覆盖该分组
        _applyQueueFromEl(el);
        _resolveOneFav(fav, uuid).then(function(ok) {
            if (ok && (resolveStreamUrl(fav))) {
                var u = resolveStreamUrl(fav);
                // 解析成功后重新生成队列（此时该条已带上播放地址）
                _applyQueueFromEl(el);
                if (typeof window.playStationByUrl === 'function') {
                    window.playStationByUrl(u, fav.name || '', fav.favicon || '', uuid, fav);
                }
                if (typeof window._renderFavoritesPage === 'function') {
                    var ph = document.getElementById('pageHome');
                    if (ph) window._renderFavoritesPage(ph);
                }
            } else if (window.showStatusMsg) {
                window.showStatusMsg('该收藏缺少播放地址，无法播放');
            }
        });
    }
    window._playFavoriteById = _playFavoriteById;
    window._resolveOneFav = _resolveOneFav;

    // 云端收藏合并/同步完成后，立即补全缺失的播放地址
    if (window.eventBus && window.eventBus.on) {
        window.eventBus.on('favorites-synced', function() {
            resolveCloudFavoriteUrls();
            // 同步/合并完成后，立即用云端完整 s.* 行回填 url-less 收藏（覆盖「未播放云收藏切不到」的残留空档）
            backfillFavUrlsFromCloud();
            // 收藏变更（含服务端回填 url）后，若正在看收藏页，立即把完整列表重推原生，
            // 让耳机/蓝牙 next/prev 覆盖全部收藏。原生 attemptNativeSkip 会跳过 url 为空的台，
            // 所以必须把带 url 的完整列表尽快同步给原生，否则「未播放的收藏」切不到。
            setTimeout(function() {
                try {
                    if (typeof window.getCurrentCategory === 'function' && window.getCurrentCategory() !== 'favorites') return;
                    // 先按最新的 favorites[] 重建显示列表再推送：mergeFavoritesFromCloud 是
                    // favorites.length=0 + push(新对象)，会把 _currentDisplayList 早先持有的对象
                    // 变成孤儿（url 永远为空，且引用比对恒 false → 补解析不触发）。重建后
                    // _currentDisplayList 指回当前 favorites 的真实对象，孤儿问题被彻底清掉。
                    if (typeof window.buildFavoritesDisplayList === 'function') {
                        var _dl = window.buildFavoritesDisplayList();
                        if (_dl && _dl.length) {
                            BRState.setDisplayList(_dl); // 访问器 setter 会自动推送到原生
                            return;
                        }
                    }
                    if (window.PlayerCore && window.PlayerCore.syncPlaylistToNative) {
                        window.PlayerCore.syncPlaylistToNative();
                    }
                } catch (e) {}
            }, 400);
        });
    }
    window._toggleStationFavorite = _toggleStationFavorite;
    window.toggleFavorite = toggleFavorite;
    window.toggleRecommendFavorite = toggleRecommendFavorite;
    window.toggleRankingFavorite = toggleRankingFavorite;
    window.toggleCurrentFavorite = toggleCurrentFavorite;
    window.updatePlayerFavoriteBtn = updatePlayerFavoriteBtn;
    window.startLongPress = startLongPress;
    window.cancelLongPress = cancelLongPress;
    window.removeFavorite = removeFavorite;
    window.saveFavorites = saveFavorites;
    window.loadFavorites = loadFavorites;
