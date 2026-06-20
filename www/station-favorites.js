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

    function toggleFavorite(index) {
        const station = stations[index];
        const existingIndex = favorites.findIndex(f =>
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        const isAdding = existingIndex === -1;
        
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
            }).catch(e => console.warn('[toggleFavorite] 服务器同步失败:', e));
        }
        // 收藏页面必须渲染 favorites 完整列表，不能用 stations（可能不完整）
        if (currentLanguage === 'favorites') {
            displayFavoritesList();
        } else {
            displayStations(stations);
        }
        displayFavorites();
    }
    function toggleCurrentFavorite() {
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return;
        
        const station = stations[currentStationIndex];
        const existingIndex = favorites.findIndex(f => 
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        const isAdding = existingIndex === -1;
        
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
        displayFavorites();
        // 收藏页面必须渲染 favorites 完整列表，不能用 stations（可能不完整）
        if (currentLanguage === 'favorites') {
            displayFavoritesList();
        } else {
            displayStations(stations);
        }
        updatePlayerFavoriteBtn();
    }
    function updatePlayerFavoriteBtn() {
        const btn = document.getElementById('favStarBtn');
        if (!btn) return;
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return;
        const station = stations[currentStationIndex];
        const isFav = favorites.some(f =>
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        btn.textContent = isFav ? '★' : '☆';
        btn.classList.toggle('is-favorite', isFav);
    }
    function displayFavorites() {
        const section = document.getElementById('favoritesSection');
        const list = document.getElementById('favoritesList');
        if (!section || !list) return;

        // 始终显示顶部收藏横幅，不隐藏；flex 布局让星星固定在左端
        section.style.display = 'flex';

        if (!Array.isArray(favorites)) {
            console.warn('[displayFavorites] favorites 不是数组', favorites);
            list.innerHTML = '';
            updateHeaderPlaceholder();
            return;
        }
        if (favorites.length === 0) {
            list.innerHTML = '<div style="color:rgba(255,255,255,0.6);font-size:12px;padding:4px 0;white-space:nowrap;">' + window.t('noFavorites') + '</div>';
            updateHeaderPlaceholder();
            return;
        }

        const playIconEl = document.getElementById('playIcon');
        const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
        let currentStation = null;
        try {
            if (currentStationIndex >= 0 && Array.isArray(stations) && currentStationIndex < stations.length) {
                currentStation = stations[currentStationIndex];
            }
        } catch(e) {
            console.warn('[displayFavorites] 读取 currentStation 失败', e);
        }

        list.innerHTML = favorites.map((station, i) => {
            if (!station) return '';
            const isPlaying = isReallyPlaying && currentStation && station &&
                ((station.url && currentStation.url && station.url === currentStation.url) ||
                 (station.url_resolved && currentStation.url_resolved && station.url_resolved === currentStation.url_resolved));
            return '<div class="favorite-item' + (isPlaying ? ' playing' : '') + '"' +
                     ' data-fav-index="' + i + '"' +
                     ' onclick="playFavorite(' + i + ')"' +
                     ' oncontextmenu="event.preventDefault(); removeFavorite(' + i + ')"' +
                     ' ontouchstart="startLongPress(' + i + ', event)"' +
                     ' ontouchend="cancelLongPress()"' +
                     ' ontouchmove="cancelLongPress()">' +
                    '<div class="favorite-item-content">' +
                        '<div class="favorite-item-name" id="fav-name-' + i + '"><span>' + (station.name || window.t('unknownStation')) + '</span></div>' +
                    '</div>' +
                '</div>';
        }).join('');
    }
    function showFavorites(btn) {
        console.log('[showFavorites] 被调用, favorites.length=', favorites.length);
        currentLanguage = 'favorites';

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

        // 构建收藏列表的显示列表供上一首/下一首使用
        _currentDisplayList = buildFavoritesDisplayList();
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
        }

        // 不要在这里设置 currentStationIndex，让 playStation() 自己处理
        playStation(stationIndex);
        displayFavorites();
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
            displayFavorites();
            // 如果当前在收藏页面，刷新收藏列表；否则刷新主列表
            if (currentLanguage === 'favorites') {
                displayFavoritesList();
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
                displayFavorites();
            }
        } catch (e) {
            console.error('加载收藏数据失败:', e);
            try { localStorage.removeItem('radioFavorites'); } catch(ex) {}
        }
    }
    function enrichFavorites() {
        if (!Array.isArray(favorites) || favorites.length === 0 || !Array.isArray(stations)) return;
        let changed = false;
        favorites.forEach(function(fav, i) {
            if (!fav || (!fav.url && !fav.url_resolved)) return; // 无 URL，跳过
            const full = stations.find(function(s) {
                return s && ((s.url && s.url === fav.url) || (s.url_resolved && s.url_resolved === fav.url_resolved));
            });
            if (full) {
                const url = fav.url, url_resolved = fav.url_resolved;
                Object.assign(fav, full, { url: url, url_resolved: url_resolved });
                changed = true;
            }
        });
        if (changed) {
            saveFavorites();
            console.log('[enrichFavorites] 收藏数据已补全并保存');
        }
    }
    window.enrichFavorites = enrichFavorites;
    window.toggleFavorite = toggleFavorite;
    window.toggleCurrentFavorite = toggleCurrentFavorite;
    window.updatePlayerFavoriteBtn = updatePlayerFavoriteBtn;
    window.displayFavorites = displayFavorites;
    window.playFavorite = playFavorite;
    window.startLongPress = startLongPress;
    window.cancelLongPress = cancelLongPress;
    window.removeFavorite = removeFavorite;
    window.saveFavorites = saveFavorites;
    window.loadFavorites = loadFavorites;
