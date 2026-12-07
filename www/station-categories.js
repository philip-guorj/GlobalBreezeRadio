/**
 * 推荐页地区白名单：中文电台只保留「大陆 + 香港 + 澳门」。
 * 作用范围 = 推荐页 3 个网格栏目（猜你喜欢 / 本地热播 / 全球热播），展示前统一过闸，
 * 滤掉台湾、东南亚、北美等地的中文台（如中廣系列、警察廣播電臺、美国/加拿大中文台）。
 *
 * 判定规则（宽进严出，避免误伤）：
 *   1) 只对「确认为中文」的电台生效：language 以 Chinese 开头，或 languagecodes 含 zh/zho/chi/cmn/yue。
 *      非中文台、语言字段为空的台一律原样保留。
 *   2) 地区取 countrycode；为空时退回 country 英文名；两者都空 = 无法判定，保留不误伤。
 * 增改地区口径只需动 _ZH_REGION_WHITELIST。
 */
var _ZH_REGION_WHITELIST = { CN: 1, HK: 1, MO: 1 };
var _ZH_COUNTRY_NAMES = { 'china': 1, 'hong kong': 1, 'macao': 1, 'macau': 1 };

function _isChineseStation(s) {
    if (!s) return false;
    var lang = String(s.language || '').toLowerCase();
    if (/(^|[\s,;/|])chinese/.test(lang)) return true;
    var codes = String(s.languagecodes || '').toLowerCase();
    if (/(^|[\s,;/|])(zh|zho|chi|cmn|yue)([\s,;/|]|$)/.test(codes)) return true;
    // 兜底：两个语言字段都空时按台名判断（radiodns 源常缺 language，如「希望之声」）。
    // 要求「含汉字且不含假名/谚文」，避免把日文台（多带假名）、韩文台误判为中文。
    if (!lang.trim() && !codes.trim()) {
        var nm = String(s.name || s.station_name || '');
        if (/[\u4e00-\u9fff]/.test(nm) && !/[\u3040-\u30ff]/.test(nm) && !/[\uac00-\ud7af]/.test(nm)) return true;
    }
    return false;
}

function _filterChineseRegion(list) {
    if (!list || !list.length) return list || [];
    return list.filter(function(s) {
        if (!_isChineseStation(s)) return true;                 // 非中文台：不动
        var cc = String(s.countrycode || '').trim().toUpperCase();
        if (cc) return !!_ZH_REGION_WHITELIST[cc];
        var cn = String(s.country || '').trim().toLowerCase();
        if (cn) return !!_ZH_COUNTRY_NAMES[cn];
        return true;                                            // 地区未知：不误伤
    });
}

    /** 附近电台栏目：主标题只留栏目名；副标题 = 定位到的州省译名（未定位为空）（渲染与「数据到货后就地补齐」共用） */
    function _nearbySectionTitle(_t) {
        return _t('catNearbyStation');
    }
    function _nearbySectionSub(_t) {
        var stateName = (window.USER_LOCATION && window.USER_LOCATION.state_name) || '';
        if (!stateName) return '';
        var sNames = _t('stateNames') || {};
        var translated = sNames[stateName] || sNames[stateName.toLowerCase()] || stateName;
        // 1478：说明本栏只收录可播电台（北京全部 89 个里有 35 个当前离线，不列出来）
        return translated + ' · ' + _t('nearbyPlayableHint', '仅显示可播电台');
    }

function _skeletonGrid(n) {
    var cells = '';
    for (var i = 0; i < n; i++) cells += '<div class="skeleton-grid-cell"></div>';
    return '<div class="skeleton-grid" aria-hidden="true">' + cells + '</div>';
}

function _recIcon(name) {
    var M = {
        sparkles: '<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>',
        pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
        flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
        headphones: '<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M3 14h3v6H5a2 2 0 0 1-2-2v-4zM21 14h-3v6h1a2 2 0 0 0 2-2v-4z"/>',
        radio: '<circle cx="12" cy="12" r="2"/><path d="M4.9 19.1a10 10 0 0 1 0-14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 8.4 0M19.1 4.9a10 10 0 0 1 0 14.2"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        star: '<path d="M12 3.5l2.6 5.2 5.8.9-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.6l5.8-.9z"/>'
    };
    return '<svg class="rec-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (M[name] || M.sparkles) + '</svg>';
}



/**
 * 1399：首页收藏栏目排序与收藏页排序设置保持一致——
 * 收藏页「全部电台」组有手动拖拽序（FavGroups 手动序）时按手动序，否则保持收藏自然序。
 */
function _favOrderedList() {
    var list = (Array.isArray(window.favorites) ? window.favorites : []).slice();
    try {
        if (window.FavGroups && typeof window.FavGroups.reorderByAllOrder === 'function') {
            list = window.FavGroups.reorderByAllOrder(list);
        }
    } catch (e) {}
    return list;
}

/**
 * 推荐页首栏目「我的收藏」就地刷新（2026-11-08 用户插入）：
 * 收藏变动（长按卡片/播放条星标）后只增删这一个栏目，不重绘整页。
 */
window._refreshRecommendFavSection = function() {
    try {
        if ((window._currentCategory || '') !== 'recommend') return;
        var content = document.querySelector('#pageHome .category-content');
        if (!content) return;
        var _t = window.t || function(k) { return k; };
        var favList = _favOrderedList(); // 1399：排序跟随收藏页排序设置
        var old = content.querySelector('.recommend-section[data-section-key="recommend-favorites"]');
        if (favList.length === 0) {
            if (old) old.remove();
            return;
        }
        var html = _buildListSectionHTML({
            icon: _recIcon('star'),
            title: _t('catFavorites'),
            sub: _t('catFavoritesSub'),
            sectionKey: 'recommend-favorites',
            defaultExpand: true,
            headerActionHtml: '<button type="button" class="rec-sec-edit" onclick="switchCategory(\'favorites\')">' + _t('secEdit', '编辑') + '</button>'
        });
        if (old) {
            var w1 = document.createElement('div');
            w1.innerHTML = html;
            old.replaceWith(w1.firstChild);
        } else {
            var w2 = document.createElement('div');
            w2.innerHTML = html;
            content.insertBefore(w2.firstChild, content.firstChild);
        }
        _setListSection('recommend-favorites', favList, favList.length);
    } catch (e) { /* 刷新失败不影响收藏操作本身 */ }
};

function _renderRecommendPage(container) {
        var _t = window.t || function(k) { return k; };
        var html = '<div class="category-content">';

        // 地理位置 / 设备语言环境（本地热播、附近电台筛选共用）
        var _geoCC = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
        var _deviceLang = 'en';
        try { _deviceLang = ((navigator.language || navigator.userLanguage || 'en').split('-')[0] || 'en').toLowerCase(); } catch(e) {}
        var langMap = {
            'zh': 'chinese', 'ja': 'japanese', 'ko': 'korean',
            'fr': 'french', 'de': 'german', 'ru': 'russian',
            'es': 'spanish', 'pt': 'portuguese', 'it': 'italian',
            'nl': 'dutch', 'ar': 'arabic', 'hi': 'hindi',
            'th': 'thai', 'vi': 'vietnamese', 'id': 'indonesian',
            'ms': 'malay', 'tr': 'turkish', 'pl': 'polish',
            'uk': 'ukrainian', 'sv': 'swedish', 'no': 'norwegian',
            'da': 'danish', 'fi': 'finnish', 'el': 'greek',
            'cs': 'czech', 'ro': 'romanian', 'hu': 'hungarian',
            'he': 'hebrew', 'fa': 'persian', 'bn': 'bengali',
            'ta': 'tamil', 'te': 'telugu', 'mr': 'marathi'
        };
        // 附近电台：数据只认 _fetchNearbyStations 的线上查询结果（冷启动由 localStorage 缓存垫底）。
        // 这里曾经用「本地已加载电台」按州省兜底铺首屏，但本地池里同州省的台常常只有两三个
        // （北京只有 2 个），线上结果一到整栏就被换成 12 个 → 用户看到「先 2 个，过一会儿变多」。
        // 现在数据没到就先出「加载中」占位，到货后由 _refreshNearbySection 就地补齐这一栏。
        // 列表型栏目：首屏 12 个，「显示更多」每次再放 24 个，加载上限 90 个
        var _nearbyAll = (window.NEARBY_STATIONS || []);
        var _nearbyPending = (!_nearbyAll.length && !!_geoCC);
        // 附近电台栏目（列表型栏目见下方「4. 附近电台」）：主标题 + 地名副标题
        var _sectionTitle = _nearbySectionTitle(_t);
        var _sectionSub = _nearbySectionSub(_t);

        // -1. 我的收藏（2026-11-08：列表型逐步展开，含全部收藏；首屏 12 + 显示更多每次 24，与场景歌单/附近同口径）
        var _favList = _favOrderedList(); // 1399：排序跟随收藏页排序设置
        if (_favList.length > 0) {
            html += _buildListSectionHTML({
                icon: _recIcon('star'),
                title: _t('catFavorites'),
                sub: _t('catFavoritesSub'),
                sectionKey: 'recommend-favorites',
                defaultExpand: true,
                headerActionHtml: '<button type="button" class="rec-sec-edit" onclick="switchCategory(\'favorites\')">' + _t('secEdit', '编辑') + '</button>'
            });
        }

        // 0. 猜你喜欢（个性化推荐，需从服务器下载，故先渲染网格骨架 + loading）
        html += '<div class="recommend-section collapsible" data-section-key="recommend-personal" data-default-expand="1">';
        html += '<div class="recommend-header"><span class="recommend-icon">' + _recIcon('sparkles') + '</span><span class="serif-group-title">' + _t('recommendPersonal')
            + '<span class="serif-group-title-sub">' + _t('recommendPersonalSub') + '</span></span></div>';
        html += '<div class="recommend-grid" id="recommendGrid">';
        html += '<div class="recommend-loading">' + _skeletonGrid(8) + '</div>';
        html += '</div></div>';

        // 1. 本地热播（按国家筛选，优先 IP 位置；网格卡片，最多 RECOMMEND_GRID_MAX 条）
        // 排序口径统一为「本地」：优先取全球热度榜里本国台（沿用服务端 total_duration 排序），
        // 本国未进入全球前 50 时回退到全量电台按本国筛选并按点击量降序（仍是本国口径），
        // 极端情况连本国台都没有才退化为设备语言筛选，避免“本地热播”混进他国语言台。
        var stationLang = langMap[_deviceLang] || 'english';
        var topDuration = window.TOP_DURATION_STATIONS || [];
        var localHot = [];
        if (_geoCC) {
            var _geoUp = _geoCC.toUpperCase();
            localHot = topDuration.filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoUp; });
            if (!localHot.length) {
                localHot = (window.stations || [])
                    .filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoUp; })
                    .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
            }
        }
        if (!localHot.length) {
            localHot = (window.stations || [])
                .filter(function(s) { return s && (s.language || '').toLowerCase() === stationLang; })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
        }
        // 中文台地区闸门：台湾/海外中文台不上榜（放在 slice 之前，被滤掉的名额由后续台补上）
        localHot = _filterChineseRegion(localHot).slice(0, RECOMMEND_GRID_MAX);
        if (localHot.length > 0) {
            html += _buildRecommendSection(_recIcon('pin'), _t('catLocalHot'), localHot, 'recommend-local-hot', false, _t('catLocalHotSub'));
        }

        // 2. 全球热播（网格卡片，最多 RECOMMEND_GRID_MAX 条）
        var globalHot = _filterChineseRegion(topDuration).slice(0, RECOMMEND_GRID_MAX);
        if (!globalHot.length) {
            globalHot = _filterChineseRegion((window.stations || [])
                .filter(function(s) { return s && s.clickcount > 0; })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); }))
                .slice(0, RECOMMEND_GRID_MAX);
        }
        if (globalHot.length > 0) {
            html += _buildRecommendSection(_recIcon('flame'), _t('catHot'), globalHot, 'recommend-global-hot', false, _t('catHotSub'));
        }

        // 3. 场景歌单（列表型：整栏最多 12 个，不出「显示更多」；中文台地区闸门同样适用；按时段展示，每日全天覆盖，凌晨 22:00-5:00 显示“睡前放松”）
        var _playlistStations = null;
        var playlistsData = window.PLAYLISTS_DATA;
        if (playlistsData && playlistsData.playlists && playlistsData.playlists.length) {
            var slotKey = _getCurrentSceneSlotKey();
            var activePlaylist = null;
            for (var i = 0; i < playlistsData.playlists.length; i++) {
                if (playlistsData.playlists[i].key === slotKey) {
                    activePlaylist = playlistsData.playlists[i];
                    break;
                }
            }
            if (!activePlaylist && playlistsData.playlists.length > 0) activePlaylist = playlistsData.playlists[0];

            var _plTitle = activePlaylist ? _getSceneTitle(activePlaylist) : '';
            var _plDesc = (typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey + 'Desc') : (activePlaylist ? activePlaylist.description : ''));
            html += _buildListSectionHTML({
                icon: _recIcon('headphones'),
                title: _plTitle,
                sectionKey: 'recommend-playlist',
                desc: _plDesc,
                sectionClass: 'playlist-hero-section',
                sectionAttr: ' data-slot="' + slotKey + '"'
            });
            if (activePlaylist && activePlaylist.stations && activePlaylist.stations.length) {
                // 中文台地区闸门：海外中文台（北美/东南亚等）不上榜，被滤掉的名额由后面的台补上
                //（先复制再排序，不污染 PLAYLISTS_DATA 原始数据；过闸放在切片之前，12 个名额全部干净）
                var _plList = _filterChineseRegion(activePlaylist.stations.slice());
                _sortStationsByLang(_plList);
                _playlistStations = _plList;
            }
        }

        // 4. 附近电台（列表型：首屏 12 个，「显示更多」每次再放 24 个，上限 90 个）
        // 数据未到货时先出「加载中」占位（占位不是栏目数据，因此不登记进 _listSections）
        if (_nearbyAll.length > 0 || _nearbyPending) {
            html += _buildListSectionHTML({
                icon: _recIcon('radio'),
                title: _sectionTitle,
                sub: _sectionSub,
                sectionKey: 'recommend-nearby-station',
                placeholder: _nearbyPending ? _t('loadingFilter') : ''
            });
        }

        html += _buildConnectivityHTML();
        html += '</div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);

        // 推荐页手风琴折叠：初访优先展示「猜你喜欢」；V4 键让旧的「本地热播优先」状态自然失效
        _enableAccordion(container, 'brRecommendCollapsedV4', true);

        // 本地数据的列表型栏目：登记数据并渲染首屏 12 个
        // 收藏栏目：列表型，登记全量收藏（limit = 全部，可「显示更多」逐步展开）
        if (_favList.length > 0) {
            _setListSection('recommend-favorites', _favList, _favList.length);
        }
        // 场景歌单：整栏最多 RECOMMEND_PLAYLIST_MAX(12) 个电台，且不出现「显示更多」
        //（limit 取 min(数据量, 12)，否则数据不足 12 条时会露出一个点了没反应的按钮）
        if (_playlistStations && _playlistStations.length) {
            _setListSection('recommend-playlist', _playlistStations,
                Math.min(_playlistStations.length, RECOMMEND_PLAYLIST_MAX));
        }
        if (_nearbyAll.length > 0) {
            _setListSection('recommend-nearby-station', _nearbyAll, Math.min(_nearbyAll.length, NEARBY_MAX));
        } else if (_nearbyPending) {
            // 占位期间该栏不进播放队列：否则耳机/蓝牙换台会拿到一份空列表
            _sectionStationsMap['recommend-nearby-station'] = [];
        }

        // 加载"猜你喜欢"：常听 Top6 + AI 推荐
        _loadRecommendations(container);

    }



    /** 重新加载"猜你喜欢"（登录后调用） */
    window._refreshRecommendations = function() {
        var grid = document.getElementById('recommendGrid');
        if (!grid) return;
        // 清除每日缓存，确保刷新时重新获取
        try { localStorage.removeItem('br_recommend_cache'); } catch(e) {}
        grid.innerHTML = '<div class="recommend-loading">' + _skeletonGrid(8) + '</div>';
        _loadRecommendations();
    };

    // ================= 推荐页通用常量 =================
    var RECOMMEND_GRID_MAX = 12;  // 推荐页网格栏目（猜你喜欢/本地热播/全球热播）条数上限
    var RECOMMEND_PLAYLIST_MAX = 12;  // 推荐页「场景歌单」一栏的电台总数上限（不提供「显示更多」）
    var NEARBY_MAX = 200;    // 附近电台加载上限（1477：由 90 提到 200，配合 /stations/nearby 全量）
    var HOT_MAX = 30;        // 热播上限：本地热播/全球热播的栏目与"查看全部"列表均不超过 30 条

    /**
     * 构建推荐区块（网格布局）：推荐页的「本地热播」「全球热播」使用
     * @param {boolean} defaultExpand 初访（无保存的折叠状态）时是否默认展开本栏目；
     *        由 _enableAccordion 识别，本栏目无数据未渲染时自动回退到首个栏目
     */
    /** 新闻类语言过滤（渲染层）：只过滤「新闻/语言类」电台，音乐台保留 */
    function _lpFilterStations(arr) {
        try {
            if (window.LanguagePrefs && typeof window.LanguagePrefs.filterListStrict === 'function') {
                return window.LanguagePrefs.filterListStrict(arr || []);
            }
        } catch (e) {}
        return arr || [];
    }

    function _buildRecommendSection(icon, title, stationsList, secKey, defaultExpand, sub) {
        stationsList = _lpFilterStations(stationsList);
        if (!stationsList || stationsList.length === 0) return '';
        _sectionStationsMap[secKey] = stationsList; // 登记栏目完整数组，供播放时写入队列
        var _t = window.t || function(k) { return k; };
        var html = '<div class="recommend-section collapsible" data-section-key="' + secKey + '"'
            + (defaultExpand ? ' data-default-expand="1"' : '') + '>';
        html += '<div class="recommend-header"><span class="recommend-icon">' + icon + '</span><span class="serif-group-title">' + title
            + (sub ? '<span class="serif-group-title-sub">' + sub + '</span>' : '') + '</span></div>';
        html += '<div class="recommend-grid">';
        stationsList.forEach(function(station) {
            html += _buildRecommendCard(station);
        });
        html += '</div></div>';
        return html;
    }

    /**
     * 构建推荐卡片（网格形式）：推荐页的猜你喜欢/本地热播/全球热播使用
     */
    function _buildRecommendCard(station) {
        // 硬闸门：无 URL（播放不了）或无名（只能显示占位「电台」）的条目一律不生成卡片，
        // 避免匿名场景历史反查残留被渲染成幽灵卡片
        if (!station || !(resolveStreamUrl(station))) return '';
        if (!(station.name || station.station_name)) return '';
        var name = _escapeHtml(station.display_name || station.name || station.station_name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var url = resolveStreamUrl(station) || '';
        var isFav = isFavorite({url: station.url, url_resolved: station.url_resolved});
        var isPlaying = _isStationPlaying(station);
        var cls = 'recommend-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        var qtag = (window.qualityTagHtml ? window.qualityTagHtml(station) : '');
        var _delayTitle = (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--');
        // 【热度】与列表页（.station-heat）同口径的数字格式化（formatClicks：675 / 1.8k / 3.4万）。
        // 2026-12-05 修复：首页推荐网格此前完全不渲染 clickcount（数据只存在 data-station 里），
        // 用户「看不到热度」。此处补齐。
        // 网格卡实测仅 74~90px 宽、内容区约 69px，而「🔥🔥2.8k」宽达 61px，
        // 与已有的延迟圆点(8px)+音质签(约20px) 无法共存——实测会把圆点和 HQ 挤出可视区。
        // 故网格卡只出红色数字（信息本体），火焰档位保留在列表页 .station-heat。
        var _heatHtml = '';
        // 2026-12-07：统一热度口径，避免同台在不同栏目显示不同数字
        var _cc = (typeof window.brHeat === 'function' ? window.brHeat(station) : (parseInt(station.clickcount, 10) || 0));
        if (_cc > 0) {
            var _num = (typeof formatClicks === 'function') ? formatClicks(_cc) : String(_cc);
            if (_num) {
                var _heatTitle = (window.t ? window.t('clicks') : '累计收听') + ': ' + _cc;
                _heatHtml = '<span class="recommend-card-heat" title="' + _escapeHtml(_heatTitle) + '">'
                    + _escapeHtml(_num) + '</span>';
            }
        }
        return '<button type="button" class="' + cls + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(station.favicon, 'recommend-card-icon', '', '', station)
            + '<span class="recommend-card-label">'
            + '<span class="recommend-card-name" title="' + name + '">' + name + '</span>'
            + '<span class="recommend-card-meta">'
            + _heatHtml
            + '<span class="recommend-card-dot ' + delayCls + '" title="' + _delayTitle + '">' + (isFav ? '★' : '●') + '</span>'
            + (qtag || '')
            + '</span>'
            + '</span>'
            + '<span class="card-ring" aria-hidden="true"></span>'
            + '</button>';
    }

    // ============ 推荐页「列表型」栏目（场景歌单 / 附近电台）============
    // 展示口径与「本地热播」一致：同一套卡片网格（.recommend-grid + .recommend-card + 点击播放）。
    // 区别只在条数：首屏只铺 RECOMMEND_LIST_FIRST 条，余量由「显示更多」按钮每次再放
    // RECOMMEND_LIST_STEP 条（此前这 3 栏是跑马灯，横向一次渲染 3N 张卡且没有加载入口）。
    var RECOMMEND_LIST_FIRST = 12;  // 列表型栏目首屏条数
    var RECOMMEND_LIST_STEP = 12;   // 列表型栏目每次「显示更多」追加条数
    var _listSections = {};         // secKey -> { stations, limit, shown, more, forceMore }

    /**
     * 生成「列表型」栏目骨架：header + 空卡片网格 + 隐藏的「显示更多」按钮
     * opts: icon / title / sectionKey / desc / sectionId /
     * sectionStyle / sectionClass / sectionAttr / defaultExpand /
     * placeholder（网格内先放的占位文案，如「加载中」，数据到货后被 _setListSection 覆盖）
     */
    function _buildListSectionHTML(opts) {
        var _t = window.t || function(k) { return k; };
        var cls = 'recommend-section collapsible' + (opts.sectionClass ? ' ' + opts.sectionClass : '');
        var html = '<div class="' + cls + '"'
            + (opts.sectionId ? ' id="' + opts.sectionId + '"' : '')
            + ' data-section-key="' + opts.sectionKey + '"'
            + (opts.defaultExpand ? ' data-default-expand="1"' : '')
            + (opts.sectionAttr || '')
            + (opts.sectionStyle ? ' style="' + opts.sectionStyle + '"' : '')
            + '>';
        html += '<div class="recommend-header">';
        html += '<span class="recommend-icon">' + opts.icon + '</span>';
        html += '<div class="recommend-header-content">';
        html += '<span class="serif-group-title">' + opts.title;
        if (opts.sub) {
            html += '<span class="serif-group-title-sub">' + opts.sub + '</span>';
        }
        html += '</span>';
        if (opts.desc) {
            html += '<div class="recommend-header-text">';
            html += '<div class="playlist-hero-desc">' + opts.desc + '</div>';
            html += '</div>';
        }
        html += '</div>';
        if (opts.headerActionHtml) html += opts.headerActionHtml;
        html += '</div>';
        html += '<div class="recommend-grid" data-list-grid="' + opts.sectionKey + '">'
            + (opts.placeholder ? '<div class="recommend-loading">' + _skeletonGrid(8) + '</div>' : '')
            + '</div>';
        html += '<button type="button" class="paged-load-more" data-list-more="' + opts.sectionKey + '" style="display:none;" onclick="_listSectionMore(this)">'
            + (_t('showMore') || '显示更多') + '</button>';
        html += '</div>';
        return html;
    }

    /**
     * 登记栏目数据并渲染首屏
     * @param {number} [limit] 本栏目最终最多展示的条数（附近电台=min(数据量,90)；省略时=本地数据量）。注意必须由调用方按「数据是否已全部到齐」算好上限。
     * @param {object} [opts] revealAll: 直接铺满已登记数据（「显示更多」拉回新数据时用）；
     *                        more: 本地数据铺满后继续拉取的回调；
     *                        forceMore: 强制显示按钮（拉取失败时留重试入口）
     */
    function _setListSection(key, stations, limit, opts) {
        opts = opts || {};
        var list = _lpFilterStations((stations || []).slice());
        var max = (typeof limit === 'number' && limit > 0) ? limit : list.length;
        // 推荐页会因切栏目/异步数据到达反复重渲染：重渲染时保留用户已展开的条数，
        // 否则「显示更多」点出来的内容会自己缩回 12 个（首次进入无历史状态，仍是 12 个）
        var prev = _listSections[key];
        var shown = opts.revealAll
            ? Math.min(max, list.length)
            : Math.min(max, list.length, Math.max(RECOMMEND_LIST_FIRST, prev ? prev.shown : 0));
        _listSections[key] = {
            stations: list,
            limit: max,
            shown: shown,
            more: opts.more || null,
            forceMore: !!opts.forceMore
        };
        _paintListSection(key);
    }

    /** 按当前 shown 重绘栏目网格，并同步「显示更多」按钮与播放队列 */
    function _paintListSection(key) {
        var d = _listSections[key];
        var sec = _recommendSectionEl(key);
        if (!d || !sec) return;
        var grid = sec.querySelector('[data-list-grid]');
        if (!grid) return;
        var shown = d.stations.slice(0, d.shown);
        grid.innerHTML = shown.map(function(st) { return _buildRecommendCard(st); }).join('');
        _bindCategoryItemEvents(grid);
        // 播放队列 = 当前已展示的电台（与跑马灯时期口径一致：耳机/蓝牙 next/prev 只在本栏露出的台内环绕）
        _sectionStationsMap[key] = shown;
        var btn = sec.querySelector('[data-list-more]');
        if (!btn) return;
        btn.style.display = (d.forceMore || d.shown < d.limit) ? '' : 'none';
    }

    /**
     * 附近电台数据到货后**就地补齐这一栏**（只重绘本栏网格）。
     * 相比整页 _renderRecommendPage：不会重置用户已展开的条数、滚动位置，也不闪其它栏目。
     * 栏目不在 DOM 里（首次渲染时还没定位 / 用户不在推荐页）时退回整页重渲染。
     * @param {Array} stations 线上查询结果（window.NEARBY_STATIONS）
     * @returns {boolean} 是否已消费这份数据（false = 栏目不在页面上，等下次渲染时自然带上）
     */
    window._refreshNearbySection = function(stations) {
        var list = (stations || []).slice();
        var sec = _recommendSectionEl('recommend-nearby-station');
        if (list.length && sec && sec.querySelector('[data-list-grid]')) {
            var _t = window.t || function(k) { return k; };
            // 州省名可能刚到：主标题保持「附近电台」，地名更新到副标题（副标题不存在则建、为空则移除）
            var gTitle = sec.querySelector('.recommend-header .serif-group-title');
            if (gTitle) {
                var subEl = gTitle.querySelector('.serif-group-title-sub');
                var newSub = _nearbySectionSub(_t);
                if (gTitle.firstChild && gTitle.firstChild.nodeType === 3) {
                    gTitle.firstChild.nodeValue = _nearbySectionTitle(_t);
                }
                if (newSub) {
                    if (!subEl) {
                        subEl = document.createElement('span');
                        subEl.className = 'serif-group-title-sub';
                        gTitle.appendChild(subEl);
                    }
                    subEl.textContent = newSub;
                } else if (subEl) {
                    subEl.parentNode.removeChild(subEl);
                }
            }
            _setListSection('recommend-nearby-station', list, Math.min(list.length, NEARBY_MAX));
            return true;
        }
        if (window._currentCategory === 'recommend') {
            var c = document.getElementById('pageHome');
            if (c) { _renderRecommendPage(c); return true; }
        }
        return false;
    };

    /** 「显示更多」：先放本地已登记的余量，放完了再交给栏目的 more 回调 */
    function _showMoreListSection(key) {
        var d = _listSections[key];
        if (!d) return;
        if (d.shown < Math.min(d.stations.length, d.limit)) {
            d.shown = Math.min(d.shown + RECOMMEND_LIST_STEP, d.stations.length, d.limit);
            _paintListSection(key);
            return;
        }
        if (typeof d.more === 'function') d.more();
    }

    /** 「显示更多」按钮入口（全局，供骨架内联 onclick 调用） */
    window._listSectionMore = function(btn) {
        if (!btn) return;
        var sec = btn.closest ? btn.closest('.recommend-section[data-section-key]') : null;
        if (!sec) return;
        _showMoreListSection(sec.getAttribute('data-section-key'));
    };

    /**
     * 统一取数（2026-11-08，供纯收听切台序列等外部消费）：给定推荐栏目 key 返回该栏目电台数组。
     * 优先级：列表型栏目全量(_listSections) → 播放队列登记(_sectionStationsMap，网格栏目存全量)
     * → 已渲染卡片 data-station 解析（与推荐页所见一致）→ 特定栏目已知数据源兜底。
     */
    window._recommendSectionList = function(secKey) {
        if (!secKey) return [];
        try {
            var ls = _listSections[secKey];
            if (ls && Array.isArray(ls.stations) && ls.stations.length) return ls.stations.slice();
            var sm = _sectionStationsMap[secKey];
            if (Array.isArray(sm) && sm.length) return sm.slice();
            var sec = document.querySelector('.recommend-section[data-section-key="' + secKey + '"]');
            if (sec) {
                var out = [];
                var cards = sec.querySelectorAll('.recommend-card[data-station]');
                for (var i = 0; i < cards.length; i++) {
                    var raw = cards[i].getAttribute('data-station');
                    if (!raw) continue;
                    try {
                        var st = JSON.parse(raw);
                        if (st && (st.url || st.url_resolved)) out.push(st);
                    } catch (ee) {}
                }
                if (out.length) return out;
            }
            if (secKey === 'recommend-favorites') return _favOrderedList();
            if (secKey === 'recommend-nearby-station') return (Array.isArray(window.NEARBY_STATIONS) ? window.NEARBY_STATIONS : []).slice();
        } catch (e) {}
        return [];
    };

    /**
     * 1422：极简页栏目全量读取入口——保证「主页该栏目展示的全套电台」可用于切台序列。
     * 口径（用户插入 2026-11-09）：全量 = 主页显示出来的电台数量（热播=前 12 等），不是后台全量榜。
     * 已登记的栏目 _recommendSectionList 直接返回全量，此处只处理未登记/未到货：
     * 收藏/歌单同步补登记；热播/猜你喜欢/附近按 10s 节流触发加载（极简页 2s 滴答会持续调用）。
     */
    var _ensureSecThrottle = {};
    window._ensureRecommendSectionList = function(secKey) {
        if (!secKey) return;
        try {
            if (_recommendSectionList(secKey).length) return; // 全量已齐，无动作
            if (secKey === 'recommend-favorites') {
                var fl = _favOrderedList();
                if (fl.length) _setListSection('recommend-favorites', fl, fl.length);
                return;
            }
            if (secKey === 'recommend-playlist') {
                var pd = window.PLAYLISTS_DATA;
                if (pd && pd.playlists && pd.playlists.length) {
                    var slot = _getCurrentSceneSlotKey();
                    var pl = null;
                    for (var i = 0; i < pd.playlists.length; i++) if (pd.playlists[i].key === slot) { pl = pd.playlists[i]; break; }
                    if (!pl) pl = pd.playlists[0];
                    var plList = _filterChineseRegion(pl.stations.slice());
                    if (plList.length) _setListSection('recommend-playlist', plList, plList.length);
                }
                return;
            }
            var now = Date.now();
            if (now - (_ensureSecThrottle[secKey] || 0) < 10000) return; // 节流：2s 滴答不重复触发重渲染
            _ensureSecThrottle[secKey] = now;
            if (secKey === 'recommend-personal') {
                _loadRecommendations(); // 每日缓存，已加载则秒回
                return;
            }
            if (secKey === 'recommend-local-hot' || secKey === 'recommend-global-hot' || secKey === 'recommend-nearby-station') {
                // 热播=重算榜单并登记（含未渲染时）；附近=渲染占位，线上数据由 geo 流程到货后自动就地补齐
                var c = document.getElementById('pageHome');
                if (c && _renderRecommendPage) _renderRecommendPage(c);
            }
        } catch (e) {}
    };


    /** 是否正在播放该电台
     *  判定源与 markStationConnected 同源：优先用播放核心记录的当前电台
     *  （推荐页电台多数不在 stations(240) 内，只比对 stations[currentStationIndex] 会永远判 false） */
    function _isStationPlaying(station) {
        var url = resolveStreamUrl(station) || '';
        if (!url) return false;
        var cur = _currentPlayingStation
            || (window.__BR && window.__BR._currentPlayingStation)
            || (window.currentStationIndex >= 0 && window.stations ? window.stations[window.currentStationIndex] : null);
        if (!cur) return false;
        return cur.url_resolved === url || cur.url === url;
    }

    /** 取栏目容器 */
    function _recommendSectionEl(key) {
        return document.querySelector('.recommend-section[data-section-key="' + key + '"]');
    }

    /**
     * 加载"猜你喜欢"：常听 Top6 + AI 推荐 6 个
     * 每日缓存：同一天内不再重新加载
     * 历史优先：有收听记录始终展示在前
     */
    function _loadRecommendations(container) {
        var grid = document.getElementById('recommendGrid');
        if (!grid) return;
        var CACHE_KEY = 'br_recommend_cache';
        var CACHE_VER = 7; // 缓存版本，代码逻辑变更时 +1 以废弃旧缓存
        // 7：2026-12-06 服务端常听查询补上 heat（此前只生产 7.20.0 部署，缺 clickcount），
        //    当天旧缓存里的常听 6 条没有热度且会固定一整天，必须废弃。
        // 6：中文台地区闸门；5：配比改为常听6+AI6（废弃旧的8+4缓存）。
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1').replace('/v1', '/v2');
        var MAX_TOTAL = 12;
        var MAX_HISTORY = 6;   // 常听电台最多 6 个
        var today = new Date().toISOString().slice(0, 10);
        var loadingDone = false;

        // 每日缓存：同一天内且版本匹配则直接展示，不再重新请求
        try {
            var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
            var _usable = cached && cached.date === today && cached.ver === CACHE_VER
                && Array.isArray(cached.stations) && cached.stations.length > 0;
            // 防御：服务端补齐字段后，当天旧缓存仍缺该字段，会把「无热度」固定一整天
            // （2026-12-06 实例：常听 6 条缺 clickcount，用户看到半栏无热度）。
            // 任一条缺 clickcount 数值即视为陈旧缓存，宁可重拉一次。
            if (_usable) {
                for (var _ci = 0; _ci < cached.stations.length; _ci++) {
                    if (typeof cached.stations[_ci].clickcount !== 'number') { _usable = false; break; }
                }
            }
            if (_usable) {
                _renderStations(cached.stations);
                loadingDone = true;
                return;
            }
        } catch(e) {}

        function _saveCache(stations) {
            // 只有完整结果（≥MAX_TOTAL 个）才缓存，避免不完整结果被反复使用
            if (!stations || stations.length < MAX_TOTAL) return;
            try {
                localStorage.setItem(CACHE_KEY, JSON.stringify({ ver: CACHE_VER, date: today, stations: stations }));
                window._brHeatMap = null; // 热度映射失效，下一帧按新缓存取数
            } catch(e) {}
        }

        /** 只保留「可播放 + 有真实名称」的条目（与 _buildRecommendCard 硬闸门一致），
         *  使渲染条目数与实际卡片数一致，不残留空卡片位 */
        function _usableStations(stations) {
            return (stations || []).filter(function(s) {
                if (!s) return false;
                if (!(resolveStreamUrl(s))) return false;
                if (!(s.name || s.station_name)) return false;
                return true;
            });
        }

        function _renderStations(stations) {
            if (!grid.isConnected) return;
            stations = _usableStations(stations);
            stations = _filterChineseRegion(stations);   // 地区闸门（缓存路径也走这里）
            stations = _lpFilterStations(stations);      // 新闻类语言过滤（只滤新闻/语言类）
            if (stations.length === 0) {
                grid.innerHTML = '<div class="recommend-empty">' + (window.t ? window.t('noRecommendData') : '暂无推荐') + '</div>';
                return;
            }
            var gridHtml = '';
            stations.forEach(function(station) { gridHtml += _buildRecommendCard(station); });
            grid.innerHTML = gridHtml;
            _bindCategoryItemEvents(grid);
        }

        // 用本地推荐补齐到 MAX_TOTAL 个
        function _padWithLocal(stations) {
            if (!stations) stations = [];
            if (stations.length >= MAX_TOTAL) return stations;
            var seen = {};
            stations.forEach(function(s) {
                var key = s.url || s.url_resolved || s.id || s.station_id || s.name || '';
                if (key) seen[key] = true;
            });
            var localResults = _filterChineseRegion(_localRecommend());   // 补齐来源同样过闸
            (localResults || []).forEach(function(s) {
                if (stations.length >= MAX_TOTAL) return;
                var key = s.url || s.url_resolved || s.id || s.station_id || s.name || '';
                if (key && !seen[key]) {
                    seen[key] = true;
                    stations.push(s);
                }
            });
            return stations;
        }

        function _fallbackToLocal(historyStations) {
            if (loadingDone) return;
            loadingDone = true;
            // 不写缓存：fallback 结果可能不完整（缺 AI 推荐）
            if (historyStations && historyStations.length > 0) {
                var padded = _padWithLocal(_filterChineseRegion(historyStations).slice(0, MAX_TOTAL));
                _renderStations(padded);
                return;
            }
            var localResults = _localRecommend();
            if (localResults && localResults.length > 0) {
                _renderStations(localResults.slice(0, MAX_TOTAL));
            } else {
                _renderStations([]);
            }
        }

        function _safeRender(stations) {
            if (loadingDone) return;
            loadingDone = true;
            if (stations && stations.length > 0) {
                // 不足 MAX_TOTAL 个时用本地推荐补齐（先过地区闸门，被滤掉的名额才能补回来）
                var padded = _padWithLocal(_filterChineseRegion(stations));
                _saveCache(padded);
                _renderStations(padded);
            } else {
                _fallbackToLocal();
            }
        }

        // 1. 获取收听历史 Top8
        var historyPromise = _getHistoryTopStations(MAX_HISTORY);

        // 历史超时兜底（仅保护历史获取，不涉及 AI）
        var historyTimeoutId = setTimeout(function() {
            if (loadingDone) return;
            historyPromise.then(function(history) {
                if (!loadingDone) _fallbackToLocal(history || []);
            }).catch(function() {
                if (!loadingDone) _fallbackToLocal();
            });
        }, 10000);

        historyPromise.then(function(historyStations) {
            if (loadingDone) return;
            clearTimeout(historyTimeoutId); // 历史已回来，取消历史超时
            // 猜你喜欢 = 常听最多 MAX_HISTORY(6) 个 + AI 推荐 6 个（合计 MAX_TOTAL 12 个）；
            // AI 侧多取候选（12 个），与常听去重后仍能补足 6 个 AI 卡片
            var aiLimit = MAX_TOTAL;
            // 2. 获取 AI 推荐补齐剩余（最多 MAX_TOTAL 个）
            // AI 请求较慢（调外部 LLM），单独设 30 秒超时
            var aiTimeoutId = setTimeout(function() {
                if (loadingDone) return;
                // AI 超时，仅展示历史
                _safeRender(historyStations ? historyStations.slice(0, MAX_TOTAL) : null);
            }, 30000);
            var token = '';
            try { token = localStorage.getItem('brUserToken') || ''; } catch(e) {}
            var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
            // 匿名个性化：附带设备 UUID（登录用户服务端以 user_id 优先，忽略 device_id）
            var recQuery = 'limit=' + aiLimit;
            try {
                var recDev = (typeof window.getDeviceId === 'function') ? window.getDeviceId() : '';
                if (recDev) recQuery += '&device_id=' + encodeURIComponent(recDev);
            } catch(e) {}

            fetch(apiBase + '/ai/recommendations?' + recQuery, { headers: headers })
            .then(function(r) {
                if (!r.ok) { throw new Error('HTTP ' + r.status); }
                return r.json();
            })
            .then(function(d) {
                if (loadingDone) return;
                clearTimeout(aiTimeoutId);
                var aiList = d.data || [];
                var seen = {};
                var merged = [];
                // 历史 Top 优先（保留收听顺序）
                (historyStations || []).forEach(function(st) {
                    var key = st.url || st.url_resolved || st.id || st.station_id || st.name || '';
                    if (key && !seen[key]) {
                        seen[key] = true;
                        merged.push(st);
                    }
                });
                // AI 推荐去重补位（最多补 aiLimit 个）
                aiList.forEach(function(st) {
                    var key = st.url || st.url_resolved || st.id || st.station_id || st.name || '';
                    if (key && !seen[key] && merged.length < MAX_TOTAL) {
                        seen[key] = true;
                        merged.push(st);
                    }
                });
                _safeRender(merged.length > 0 ? merged : null);
            })
            .catch(function() {
                if (loadingDone) return;
                clearTimeout(aiTimeoutId);
                // AI 请求失败，仅展示历史
                _safeRender(historyStations ? historyStations.slice(0, MAX_TOTAL) : null);
            });
        }).catch(function() {
            if (!loadingDone) _fallbackToLocal();
        });
    }

    /**
     * 渲染收藏页（按新闻/音乐分组）
     */
    function _favEmptyHtml(_t) {
        return '<div class="category-empty category-empty-rich">'
            + '<div class="fav-empty-mark" aria-hidden="true">★</div>'
            + '<div class="fav-empty-title">' + _t('noFavStation', '暂无收藏电台') + '</div>'
            + '<div class="fav-empty-sub">' + _t('favEmptyHint', '长按任意电台卡片即可收藏') + '</div>'
            + '<button type="button" class="fav-empty-cta" onclick="switchPage(\'explore\')">' + _t('goExplore', '去探索') + '</button>'
            + '</div>';
    }
    function _renderFavoritesPage(container) {
        var _t = window.t || function(k) { return k; };
        // 先用 stations 全量数据补全老收藏/云端同步收藏缺失的 favicon、delay_ms、countrycode 等字段，
        // 否则收藏卡会显示默认图标、延迟未知（灰色星），与 displayFavoritesList 的补全行为保持一致
        if (typeof window.enrichFavorites === 'function') {
            try { window.enrichFavorites(); } catch (e) { console.warn('[renderFavoritesPage] enrichFavorites 失败:', e); }
        }
        // 旧版收藏自愈：本地补不上字段的收藏按 uuid 向后端取整行回填（缺国家图标等）
        if (typeof window.backfillFavoritesFromApi === 'function') {
            try { window.backfillFavoritesFromApi(); } catch (e) { console.warn('[renderFavoritesPage] backfillFavoritesFromApi 失败:', e); }
        }
        if (!Array.isArray(favorites) || favorites.length === 0) {
            // 收藏为空但存在分组时仍要渲染分组区：跨设备同步下「新设备刚拉回分组、
            // 收藏还没到位」是正常中间态；把分组藏起来会让用户以为数据丢了。
            var _gs = (window.FavGroups && window.FavGroups.getGroups) ? window.FavGroups.getGroups() : [];
            var _groupsHtml = (_gs.length && window.FavGroups && window.FavGroups.renderSectionHTML)
                ? window.FavGroups.renderSectionHTML() : '';
            container.innerHTML = '<div class="category-content">' + _groupsHtml +
                _favEmptyHtml(_t) + '</div>';
            if (_groupsHtml) {
                _bindFavoritesItemEvents(container);
                if (window.FavGroups && window.FavGroups.bind) window.FavGroups.bind(container);
            }
            return;
        }
        // 「全部电台」本身也是手风琴的一项（与自定义分组共用 .fav-group 结构与 toggle 委托），
        // 展开态由 station-groups.js 的 expandedId 统一管理，默认展开。
        // 必须先于分组区块算出来：展开态由 station-groups.js 的 expandedId 统一管理，默认展开。
        var allId = (window.FavGroups && window.FavGroups.ALL_ID) || '__all__';
        var allOpen = (window.FavGroups && window.FavGroups.isOpen) ? window.FavGroups.isOpen(allId) : true;
        // 直接以 favorites 原数组下标遍历（idx 即为 favorites 数组下标），使卡片 id 与
        // station-renderer 的 updateStationHighlight、cache-system 的 fromFavorites 索引保持一致。
        var _favRendered = 0;
        var _orderList = (window.FavGroups && window.FavGroups.allDisplayStations) ? window.FavGroups.allDisplayStations() : favorites.slice();
        var _inSortMode = window.FavGroups && window.FavGroups.isSortMode && window.FavGroups.isSortMode();
        var _idxByStation = {};
        favorites.forEach(function (st, i) { if (st) _idxByStation[st] = i; });
        var _cardParts = [];
        _orderList.forEach(function (station) {
            if (!station) return;
            if (allOpen) {
                _favRendered++;
                var idx = _idxByStation[station] != null ? _idxByStation[station] : 0;
                var cardHtml = _buildStationCard(station, idx, 'fav');
                if (_inSortMode) {
                    var key = (window.FavGroups && window.FavGroups.canonKey) ? window.FavGroups.canonKey(station) : '';
                    cardHtml = '<div class="fg-sort-cell" data-key="' + key + '"><span class="fg-drag-handle" title="点击并拖动排序「全部电台」">≡</span><div class="fg-sort-cardwrap">' + cardHtml + '</div></div>';
                }
                _cardParts.push(cardHtml);
            }
        });
        var gridHtml;
        if (_favRendered === 0) {
            gridHtml = _favEmptyHtml(_t);
        } else if (allOpen) {
            gridHtml = '<div class="category-grid" id="favGrid">' + _cardParts.join('') + '</div>';
        } else {
            gridHtml = '';
        }
        // 「全部电台」折叠头：data-group-id 只挂在头部、外层不带，这样拖拽悬停到
        // 「全部电台」区域不会被识别为可投放目标（卡片本来就在其中，投进去无意义）
        var allBody = gridHtml;
        var allTitle = '<div class="fav-group fav-group-all' + (allOpen ? ' open' : '') + '" data-group-id="' + allId + '">'
            + '<div class="fav-group-header" data-action="toggle" data-group-id="' + allId + '">'
            + '<span class="fav-group-caret">' + (allOpen ? '▾' : '▸') + '</span>'
            + '<span class="fav-group-name">' + _t('fgAllStations') + '</span>'
            + '<span class="fav-group-actions" style="display:none"></span>'
            + '<span class="fav-group-count">' + _favRendered + '</span>'
            + '</div>'
            + '<div class="fav-group-body"' + (allOpen ? '' : ' style="display:none"') + '>' + allBody + '</div>'
            + '</div>';
        // 「我的分组」手风琴区块（新建/重命名/解散/拖拽入组），见 station-groups.js。
        // 分组在上、「全部电台」在下：拖拽源在下方，目标分组始终在顶部可见，便于入组。
        var groupsHtml = (window.FavGroups && window.FavGroups.renderSectionHTML) ? window.FavGroups.renderSectionHTML() : '';
        container.innerHTML = '<div class="category-content">' + groupsHtml + allTitle + _buildConnectivityHTML() + '</div>';
        _bindFavoritesItemEvents(container);
        if (window.FavGroups && window.FavGroups.bind) window.FavGroups.bind(container);
    }

    /**
     * 构建分组区块（网格布局）
     */
    function _buildGroupSection(title, icon, stationsList, groupKey) {
        if (!stationsList || stationsList.length === 0) return '';
        _sectionStationsMap[groupKey] = stationsList; // 登记栏目完整数组，供播放时写入队列
        var html = '<div class="recommend-section collapsible" data-section-key="' + groupKey + '">';
        html += '<div class="recommend-header"><span class="recommend-icon">' + icon + '</span><span class="recommend-title">' + title + '</span>';
        html += '<span class="category-row-count">' + stationsList.length + ((window.t||function(k){return k;})('stationUnit')||'台') + '</span></div>';
        html += '<div class="category-grid">';
        stationsList.forEach(function(station, idx) {
            html += _buildStationCard(station, idx, groupKey);
        });
        html += '</div></div>';
        return html;
    }


    /**
     * 收藏页点击电台 → 决定耳机/通知栏的换台范围（「播放列表」）。
     *   分组内的卡片 → 该分组的电台；「全部电台」或不在任何分组容器内 → 整份收藏。
     * 复用 _applyColumnFromEl 的收藏分组分支（同一套判定，避免两处逻辑漂移）；
     * 分组判定未命中（DOM 结构变动等）时兜底整份收藏，保证列表一定被设置。
     * @param {Element} el 被点击的卡片
     * @returns {Array|null} 已写入的播放列表
     */
    function _applyFavoritesPlaylist(el) {
        var list = _applyColumnFromEl(el);
        if (!list || !list.length) {
            list = (typeof window.buildFavoritesDisplayList === 'function') ? window.buildFavoritesDisplayList() : null;
            if (list && list.length) {
                BRState.setDisplayList(list);
            }
        }
        return list;
    }
    window._applyFavoritesPlaylist = _applyFavoritesPlaylist;

    /**
     * 绑定收藏页点击事件：播放并移到首位
     */
    function _bindFavoritesItemEvents(container) {
        container.querySelectorAll('.station-card').forEach(function(btn) {
            btn.addEventListener('click', function() {
                // 通过 data-url 在 favorites 中查找
                var url = btn.getAttribute('data-url');
                // 点击收藏页电台 = 明确选择该栏目，换台范围取「卡片所在的分组」（分组内卡片）
                // 或整份收藏（「全部电台」）。见 _applyFavoritesPlaylist。
                // 必须放在早退判断之前：url 缺失或 favIdx 未命中时也要保证列表已设置，
                // 否则耳机/蓝牙换台会停在旧栏目列表。
                _applyFavoritesPlaylist(btn);
                if (!url) {
                    // 云同步收藏可能只有 id 无 url：从卡片内嵌 JSON 还原对象后按 uuid 解析播放地址。
                    // （原实现在此误传尚未赋值的 station 变量 → 该分支恒为 undefined，点了没反应。）
                    var _noUrlFav = null;
                    try {
                        var _rawSt = btn.getAttribute('data-station');
                        if (_rawSt) _noUrlFav = JSON.parse(_rawSt);
                    } catch (e) { _noUrlFav = null; }
                    if (!_noUrlFav || (!_noUrlFav.url && !_noUrlFav.url_resolved)) {
                        if (window.showStatusMsg) window.showStatusMsg('该收藏缺少播放地址，请下拉刷新后重试');
                        return;
                    }
                    // 优先换用 favorites 中的同一对象：解析出的地址才能写回收藏并同步到分组列表
                    var _nu = _noUrlFav.station_uuid || _noUrlFav.stationuuid || _noUrlFav.id || '';
                    if (_nu) {
                        for (var _ni = 0; _ni < favorites.length; _ni++) {
                            var _nf = favorites[_ni];
                            if (_nf && (_nf.station_uuid === _nu || _nf.stationuuid === _nu || _nf.id === _nu)) {
                                _noUrlFav = _nf;
                                break;
                            }
                        }
                    }
                    if (typeof window._playFavoriteById === 'function') window._playFavoriteById(_noUrlFav, btn);
                    return;
                }
                var favIdx = -1;
                for (var i = 0; i < favorites.length; i++) {
                    var s = favorites[i];
                    if (s && (s.url_resolved === url || s.url === url)) { favIdx = i; break; }
                }
                if (favIdx < 0 || favIdx >= favorites.length) return;

                var station = favorites[favIdx];

                // 同时把收藏移到第一位（与旧版 playFavorite 相同逻辑）
                if (favIdx > 0) {
                    favorites.splice(favIdx, 1);
                    favorites.unshift(station);
                    if (typeof window.saveFavorites === 'function') window.saveFavorites();
                }

                // 重排后刷新一次播放列表：让“正在播放的台”排在第 0 位（分组内点击则在该分组内第 0 位），
                // 使播放列表顺序与收藏页视觉顺序一致、cur=0，耳机 next/prev 直观环绕。
                _applyFavoritesPlaylist(btn);

                // 在 stations 中查找索引
                var url = resolveStreamUrl(station) || '';
                var stationIdx = -1;
                for (var i = 0; i < (window.stations || []).length; i++) {
                    var s = window.stations[i];
                    if (s && (s.url_resolved === url || s.url === url)) {
                        stationIdx = i;
                        break;
                    }
                }

                // 播放列表已在点击处理开头按「卡片所在分组」统一设置（见上方 _applyFavoritesPlaylist）

                if (stationIdx >= 0 && typeof window.playStation === 'function') {
                    if (typeof window._mergeStationFields === 'function') {
                        window._mergeStationFields(stations[stationIdx], station);
                    }
                    window.playStation(stationIdx);
                } else if (typeof window.playStationByUrl === 'function') {
                    var sid = station.id || station.station_uuid || station.station_id || '';
                    window.playStationByUrl(url, station.name, station.favicon, sid, station);
                }

                // 重绘收藏页（电台已移到首位）
                if (typeof window._renderFavoritesPage === 'function') {
                    var pageHome = document.getElementById('pageHome');
                    if (pageHome) window._renderFavoritesPage(pageHome);
                }
            });
        });
    }

    /**
     * 渲染新闻页（按国家/地域分组；本地新闻按 state 分组）
     */
    function _renderNewsPage(container) {
        function _score(s) { return (s.clickcount || 0) * 1.0 - (s.delay_ms || 0) * 0.003; }

        var all = (window.stations || [])
            .filter(function(s) {
                var tags = (s.tags || '').toLowerCase();
                var isNews = /news|talk|information|current/i.test(tags) && !/crosstalk|comed(?:y|ian)/i.test(tags);
                if (!isNews) return false;
                // 语言过滤：非"全部"时按当前语言筛选（数据未按语言过滤时才需要）
                if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'recommend' && currentLanguage !== 'favorites' && !window._dataIsLangFiltered) {
                    return (s.language || '').toLowerCase().indexOf(currentLanguage.toLowerCase()) !== -1;
                }
                return true;
            })
            .sort(function(a, b) { return _score(b) - _score(a); });
        all = _lpFilterStations(all);   // 新闻类语言偏好过滤

        if (all.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (window.t('noNewsStation') || '暂无新闻电台') + '</div>' + _buildConnectivityHTML();
            return;
        }

        // 按国家分组
        var grouped = {};
        all.forEach(function(st) {
            var code = st.countrycode || '__unknown';
            if (!grouped[code]) grouped[code] = { key: code, country: st.country || '', stations: [] };
            grouped[code].stations.push(st);
        });

        var html = '<div class="category-content">';
        var groups = Object.values(grouped).sort(function(a, b) { return b.stations.length - a.stations.length; });
        var _t = window.t || function(k) { return k; };

        // 国家代码 → 中文正式名称
        var _countryNames = {
            'CN': '中国', 'US': '美国', 'GB': '英国', 'JP': '日本', 'KR': '韩国',
            'FR': '法国', 'DE': '德国', 'IT': '意大利', 'ES': '西班牙', 'PT': '葡萄牙',
            'RU': '俄罗斯', 'CA': '加拿大', 'AU': '澳大利亚', 'NZ': '新西兰',
            'BR': '巴西', 'AR': '阿根廷', 'MX': '墨西哥', 'IN': '印度',
            'ID': '印度尼西亚', 'MY': '马来西亚', 'SG': '新加坡', 'PH': '菲律宾',
            'TH': '泰国', 'VN': '越南', 'TW': '中国台湾', 'HK': '中国香港', 'MO': '中国澳门',
            'NL': '荷兰', 'BE': '比利时', 'CH': '瑞士', 'AT': '奥地利', 'SE': '瑞典',
            'NO': '挪威', 'DK': '丹麦', 'FI': '芬兰', 'PL': '波兰',
            'TR': '土耳其', 'IL': '以色列', 'SA': '沙特阿拉伯', 'AE': '阿联酋',
            'EG': '埃及', 'ZA': '南非', 'IE': '爱尔兰', 'GR': '希腊',
            'UA': '乌克兰', 'RO': '罗马尼亚', 'CZ': '捷克', 'HU': '匈牙利',
            'CL': '智利', 'CO': '哥伦比亚', 'PE': '秘鲁', 'CU': '古巴',
            'IR': '伊朗', 'IQ': '伊拉克', 'PK': '巴基斯坦', 'BD': '孟加拉国',
            'KE': '肯尼亚', 'NG': '尼日利亚', 'MA': '摩洛哥', 'DZ': '阿尔及利亚',
            '__unknown': '未知地区',
        };
        function _cn(code, fallback) { return _countryNames[code] || fallback || code; }
        var _isZh = currentLanguage === 'chinese' || currentLanguage === 'zh' || (typeof window.getLanguage === 'function' && window.getLanguage() === 'zh');

        groups.forEach(function(g) {
            var title = _isZh ? _cn(g.key, g.country) : (g.country || g.key);
            var secKey = 'news-' + g.key.replace(/\|/g, '-');
            html += '<div class="recommend-section collapsible" data-section-key="' + secKey + '" data-total="' + g.stations.length + '">'
                + '<div class="recommend-header paged-group-header" onclick="_togglePagedGroup(this)">'
                + '<span class="recommend-header-toggle">▸</span>'
                + '<span class="recommend-header-icon">🌍</span>'
                + '<span class="recommend-header-name">' + title + '</span>'
                + '<span class="recommend-header-count">' + g.stations.length + ' ' + _t('stationUnit') + '</span>'
                + '</div>'
                + '<div class="recommend-body" style="display:none">'
                + '<div class="category-grid" data-section="' + secKey + '"></div>'
                + '</div></div>';
        });
        html += _buildConnectivityHTML() + '</div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);

        // 保存分页数据
        _pagedData = {};
        groups.forEach(function(g) {
            var k = 'news-' + g.key.replace(/\|/g, '-');
            _pagedData[k] = { stations: g.stations, offset: 0, pageSize: 24 };
        });
    }

    /**
     * 渲染音乐页（按流派分组，每组24台分页加载）
     */
    function _renderMusicPage(container) {
        function _score(s) { return (s.clickcount || 0) * 1.0 - (s.delay_ms || 0) * 0.003; }

        var _t = window.t || function(k) { return k; };
        var genres = [
            { key: 'pop', name: _t('genrePop'), icon: '🎤', pattern: /pop|top.?40|hit|contemporary/i },
            { key: 'rock', name: _t('genreRock'), icon: '🎸', pattern: /rock|metal|punk|alternative|indie/i },
            { key: 'jazz', name: _t('genreJazz'), icon: '🎷', pattern: /jazz|swing|blues|soul/i },
            { key: 'classical', name: _t('genreClassical'), icon: '🎻', pattern: /classical|classic|symphony|orchestra|opera/i },
            { key: 'electronic', name: _t('genreElectronic'), icon: '🎧', pattern: /electronic|edm|dance|house|techno|trance/i },
            { key: 'ambient', name: _t('genreAmbient'), icon: '🌙', pattern: /ambient|chill|relax|lounge|meditation/i },
            { key: 'country', name: _t('genreCountry'), icon: '🤠', pattern: /country|folk|americana/i },
            { key: 'latin', name: _t('genreLatin'), icon: '💃', pattern: /latin|salsa|bachata|reggaeton|cumbia/i },
            { key: 'hiphop', name: _t('genreHiphop'), icon: '🎤', pattern: /hip.?hop|rap|trap|rnb|r&b/i },
            { key: 'othermusic', name: _t('genreOtherMusic'), icon: '🎶', pattern: /reggae|funk|gospel|disco|world|new.?age|bluegrass|christian|soundtrack|instrumental|music|folk|singer|songwriter|variety/i }
        ];

        var html = '<div class="category-content">';
        _pagedData = {};

        var genreResults = [];
        genres.forEach(function(genre) {
            var stations = (window.stations || [])
                .filter(function(s) {
                    var tags = (s.tags || '').toLowerCase();
                    var matchesGenre = genre.pattern.test(tags);
                    if (!matchesGenre) return false;
                    // 语言过滤：非"全部"时按当前语言筛选（数据未按语言过滤时才需要）
                    if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'recommend' && currentLanguage !== 'favorites' && !window._dataIsLangFiltered) {
                        return (s.language || '').toLowerCase().indexOf(currentLanguage.toLowerCase()) !== -1;
                    }
                    return true;
                })
                .sort(function(a, b) { return _score(b) - _score(a); });
            if (stations.length > 0) {
                genreResults.push({ genre: genre, stations: stations, count: stations.length });
            }
        });
        // 按组内电台数从多到少排序
        genreResults.sort(function(a, b) { return b.count - a.count; });

        genreResults.forEach(function(result) {
            var genre = result.genre;
            var stations = result.stations;
            var secKey = 'music-' + genre.key;
            html += '<div class=\"recommend-section collapsible\" data-section-key=\"' + secKey + '\" data-total=\"' + stations.length + '\">'
                + '<div class=\"recommend-header paged-group-header\" onclick=\"_togglePagedGroup(this)\">'
                + '<span class=\"recommend-header-toggle\">▸</span>'
                + '<span class=\"recommend-header-icon\">' + genre.icon + '</span>'
                + '<span class=\"recommend-header-name\">' + genre.name + '</span>'
                + '<span class=\"recommend-header-count\">' + stations.length + ' ' + _t('stationUnit') + '</span>'
                + '</div>'
                + '<div class=\"recommend-body\" style=\"display:none\">'
                + '<div class=\"category-grid\" data-section=\"' + secKey + '\"></div>'
                + '</div></div>';
            _pagedData[secKey] = { stations: stations, offset: 0, pageSize: 24 };
            _sectionStationsMap[secKey] = stations; // 登记栏目完整数组，供播放时写入队列
        });

        html += _buildConnectivityHTML() + '</div>';
        container.innerHTML = html || '<div class="category-empty">' + (window.t('noMusicStation') || '暂无音乐电台') + '</div>' + _buildConnectivityHTML();
        _bindCategoryItemEvents(container);
    }

    // 分页数据存储（组内 24 台分页）
    var _pagedData = {};

    /**
     * 展开/收起分组，展开时渲染前 24 台
     */
    window._togglePagedGroup = function(header) {
        var section = header.closest('.recommend-section');
        if (!section) return;
        var body = section.querySelector('.recommend-body');
        if (!body) return;
        var isOpen = body.style.display !== 'none';

        if (isOpen) {
            body.style.display = 'none';
            header.querySelector('.recommend-header-toggle').textContent = '▸';
            return;
        }

        // 手风琴：折叠其他所有展开的分组
        var parent = section.closest('.category-content');
        if (parent) {
            parent.querySelectorAll('.recommend-section .recommend-body').forEach(function(otherBody) {
                if (otherBody !== body && otherBody.style.display !== 'none') {
                    otherBody.style.display = 'none';
                    var otherHdr = otherBody.closest('.recommend-section').querySelector('.recommend-header-toggle');
                    if (otherHdr) otherHdr.textContent = '▸';
                }
            });
        }

        body.style.display = 'block';
        header.querySelector('.recommend-header-toggle').textContent = '▾';
        var grid = body.querySelector('.category-grid');
        if (!grid) return;
        var secKey = grid.getAttribute('data-section');
        var data = _pagedData[secKey];
        if (!data || data.offset > 0) return; // 已有内容不重复渲染
        _renderPagedChunk(grid, secKey);
    };


