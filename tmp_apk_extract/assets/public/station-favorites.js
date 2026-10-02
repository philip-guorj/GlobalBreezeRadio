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
            const stationClone = Object.assign({}, station);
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
            const stationClone = Object.assign({}, station);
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
    }
    function updatePlayerFavoriteBtn() {
        // 委托给 station-manager 的统一同步函数
        if (typeof window._syncAllFavButtons === 'function') {
            window._syncAllFavButtons();
        }
    }
    function showFavorites(btn) {
        console.log('[showFavorites] 被调用, favorites.length=', favorites.length);
        _currentPage = 'favorites';

        // 销毁虚拟滚动，避免覆盖 displayFavoritesList 渲染的内容
        if (typeof window._destroyVirtualScroll === 'function') {
            window._destroyVirtualScroll();
        }

        // 确保 wrapper 被完全移除（防止 _destroyVirtualScroll 遗漏）
        var wrapper = document.getElementById('virtualScrollWrapper');
        var listEl = document.getElementById('stationList');
        if (wrapper && listEl && wrapper.parentNode) {
            wrapper.parentNode.insertBefore(listEl, wrapper);
            wrapper.remove();
        }

        // 更新筛选按钮 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) { b.classList.remove('active'); });
        if (btn) btn.classList.add('active');

        // 在主列表区域渲染收藏列表
        displayFavoritesList();

        // 构建收藏列表的显示列表供上一首/下一首使用（走 window 赋值以触发 setter 同步原生换台列表）
        window._currentDisplayList = buildFavoritesDisplayList();
    }
    window.showFavorites = showFavorites;
    function buildFavoritesDisplayList() {
        if (!Array.isArray(favorites) || favorites.length === 0) return [];
        return favorites.filter(function(fav) {
            return stations.some(function(s) {
                return s && fav && (
                    (s.url && fav.url && s.url === fav.url) ||
                    (s.url_resolved && fav.url_resolved && s.url_resolved === fav.url_resolved)
                );
            });
        });
    }
    function displayFavoritesList() {
        console.log('[displayFavoritesList] favorites.length =', favorites.length, 'favorites =', JSON.stringify(favorites.map(f => ({name: f.name, url: f.url, url_resolved: f.url_resolved}))));
        // 先用 stations 数据补全收藏，防止 stations 加载后未同步
        if (typeof enrichFavorites === 'function') {
            try { enrichFavorites(); } catch(e) { console.warn('[displayFavoritesList] enrichFavorites 失败:', e); }
        }

        const listEl = document.getElementById('stationList');
        if (!listEl) {
            console.warn('[displayFavoritesList] stationList 元素未找到');
            return;
        }

        if (!Array.isArray(favorites) || favorites.length === 0) {
            listEl.innerHTML = '<div class="empty-hint" style="text-align:center;padding:24px;color:#888;">' + window.t('noFavoritesHint') + '</div>';
            return;
        }

        // 使用共享渲染器 renderStationItemHTML（来自 station-renderer.js）
        const html = favorites.map((station, favIndex) => {
            if (!station) return '';
            return window.renderStationItemHTML(station, {
                idPrefix: 'station-item-fav-',
                idSuffix: favIndex,
                onclick: 'playFavorite',
                cacheBtnOnclick: 'showCachePicker(event, ' + favIndex + ', true)',
                homepageArray: 'favorites',
                isFav: true,
                favBtnHandler: 'removeFavorite(' + favIndex + ')',
                isAlreadyFav: true
            });
        }).join('');

        listEl.innerHTML = html;
        // 清除虚拟滚动残留的 padding
        listEl.style.paddingTop = '';
        listEl.style.paddingBottom = '';
        window.updateHeaderPlaceholder();
    }
    window.displayFavoritesList = displayFavoritesList;
    function playFavorite(favIndex) {
        hasShownError = false;
        const station = favorites[favIndex];

        let stationIndex = stations.findIndex(s =>
            (s.url && station.url && s.url === station.url) ||
            (s.url_resolved && station.url_resolved && s.url_resolved === station.url_resolved)
        );

        if (stationIndex === -1) {
            stations.push(station);
            stationIndex = stations.length - 1;
        }

        // 委托给 playStation，它会自动处理播放/暂停切换
        // 同时把收藏移到第一位
        if (favIndex > 0) {
            favorites.splice(favIndex, 1);
            favorites.unshift(station);
            saveFavorites();
            // 收藏排序后，favIndex 变为 0，需要重新获取 station
            favIndex = 0;
        }

        // 注意：不要在此处设置 currentStationIndex！playStation() 内部会设置，
        // 如果提前设置会导致 playStation() 的 isSameStation 判断为 true，
        // 从而进入 toggle（播放/暂停）路径而非切换路径，导致新电台不会开始播放。

        // 先渲染收藏列表（但 playIcon 还未标记 playing，列表不会自动高亮）
        displayFavoritesList();

        // 收藏列表重建后滚动到顶部，因为被播放的电台已移到首位
        window.scrollTo(0, 0);

        // 立即手动高亮收藏列表项，不等 playStation 异步完成
        var favItem = document.getElementById('station-item-fav-0');
        if (favItem) favItem.classList.add('playing');

        // playStation 内部会更新播放状态，后续调用 updateStationHighlight() 同步高亮
        playStation(stationIndex);
    }
    function startLongPress(index, e) {
        // 正在播放的收藏不能删除
        var el = e.currentTarget;
        if (el && el.classList.contains('playing')) {
            if (navigator.vibrate) navigator.vibrate(50);
            return;
        }
        longPressIndex = index;
        if (el) el.classList.add('long-pressing');
        longPressTimer = setTimeout(function() {
            if (longPressIndex >= 0) {
                if (navigator.vibrate) navigator.vibrate(30);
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
                favorites = JSON.parse(saved).filter(f => f && (f.url || f.url_resolved));
                // 旧收藏缺少字段时，从 stations 数组查找补全
                enrichFavorites();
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
            if (clean.station_uuid) idx.uuid[clean.station_uuid] = clean;
            if (clean.id != null) idx.id[String(clean.id)] = clean;
        });
        _builtinFavIndex = idx;
        return idx;
    }
    function _findBuiltinFavMatch(fav) {
        const idx = _getBuiltinFavIndex();
        if (!idx) return null;
        return (fav.url && idx.url[fav.url]) ||
               (fav.url_resolved && idx.url[fav.url_resolved]) ||
               (fav.station_uuid && idx.uuid[fav.station_uuid]) ||
               (fav.station_id != null && idx.id[String(fav.station_id)]) ||
               (fav.id != null && idx.id[String(fav.id)]) || null;
    }
    function enrichFavorites() {
        if (!Array.isArray(favorites) || favorites.length === 0 || !Array.isArray(stations)) return;
        let changed = false;
        favorites.forEach(function(fav) {
            if (!fav || (!fav.url && !fav.url_resolved)) return; // 无 URL，跳过
            // URL 精确匹配优先；再按 station_uuid/id 配对（URL 因解析差异变化时仍可补全）
            const full = stations.find(function(s) {
                if (!s) return false;
                if ((s.url && s.url === fav.url) || (s.url_resolved && s.url_resolved === fav.url_resolved)) return true;
                return (fav.station_uuid && s.station_uuid && s.station_uuid === fav.station_uuid) ||
                       (fav.station_id && s.station_id && s.station_id === fav.station_id) ||
                       (fav.id && s.id && String(s.id) === String(fav.id));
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
    }
    window.enrichFavorites = enrichFavorites;
    window._toggleStationFavorite = _toggleStationFavorite;
    window.toggleFavorite = toggleFavorite;
    window.toggleRecommendFavorite = toggleRecommendFavorite;
    window.toggleRankingFavorite = toggleRankingFavorite;
    window.toggleCurrentFavorite = toggleCurrentFavorite;
    window.updatePlayerFavoriteBtn = updatePlayerFavoriteBtn;
    window.playFavorite = playFavorite;
    window.startLongPress = startLongPress;
    window.cancelLongPress = cancelLongPress;
    window.removeFavorite = removeFavorite;
    window.saveFavorites = saveFavorites;
    window.loadFavorites = loadFavorites;
