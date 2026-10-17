function _renderRecommendPage(container) {
        var _t = window.t || function(k) { return k; };
        // 重渲染前销毁旧跑马灯实例，避免 resize 监听与组件实例泄漏
        _destroyAllPeeks();
        var html = '<div class="category-content">';

        // 地理位置 / 设备语言环境（本地热播、附近电台筛选共用）
        var _geoCC = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
        var _geoState = (window.USER_LOCATION && window.USER_LOCATION.state) || null;  // 如 'CA', 'GD'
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
        var localLang = langMap[_deviceLang] || 'english';
        // 附近电台：主路径取 _fetchNearbyStations 的异步查询结果；未就绪时用本地已加载电台兜底过滤
        // 列表型栏目：首屏 12 个，「显示更多」每次再放 12 个，加载上限 90 个
        var _nearbyAll = (window.NEARBY_STATIONS || []);
        var _nearbyUsingFallback = false;
        if (!_nearbyAll.length && _geoCC) {
            _nearbyAll = _nearbyLocalFallback(_geoCC, _geoState, localLang);
            _nearbyUsingFallback = true;
        }
        // 附近电台栏目标题（列表型栏目见下方「4. 附近电台」）
        var _stateName = (window.USER_LOCATION && window.USER_LOCATION.state_name) || '';
        var _sNames = _t('stateNames') || {};
        var _translatedState = _sNames[_stateName] || _sNames[_stateName.toLowerCase()] || _stateName;
        var _sectionTitle = _stateName ? _t('catNearbyStation') + ' · ' + _translatedState : _t('catNearbyStation');

        // 0. 猜你喜欢（个性化推荐，需从服务器下载，故先渲染网格骨架 + loading）
        html += '<div class="recommend-section collapsible" data-section-key="recommend-personal">';
        html += '<div class="recommend-header"><span class="recommend-icon">🎯</span><span class="recommend-title">' + _t('recommendPersonal') + '</span></div>';
        html += '<div class="recommend-grid" id="recommendGrid">';
        html += '<div class="recommend-loading">' + _t('loading') + '...</div>';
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
        localHot = localHot.slice(0, RECOMMEND_GRID_MAX);
        if (localHot.length > 0) {
            html += _buildRecommendSection('📍', _t('catLocalHot'), localHot, 'recommend-local-hot', true);
        }

        // 2. 全球热播（网格卡片，最多 RECOMMEND_GRID_MAX 条）
        var globalHot = topDuration.slice(0, RECOMMEND_GRID_MAX);
        if (!globalHot.length) {
            globalHot = (window.stations || [])
                .filter(function(s) { return s && s.clickcount > 0; })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); })
                .slice(0, RECOMMEND_GRID_MAX);
        }
        if (globalHot.length > 0) {
            html += _buildRecommendSection('🔥', _t('catHot'), globalHot, 'recommend-global-hot');
        }

        // 3. 场景歌单（列表型：首屏 12 个 +「显示更多」；按时段展示，每日全天覆盖，凌晨 22:00-5:00 显示“睡前放松”）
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
                icon: activePlaylist ? activePlaylist.label.split(' ')[0] : '🎧',
                title: _plTitle,
                sectionKey: 'recommend-playlist',
                desc: _plDesc,
                sectionClass: 'playlist-hero-section',
                sectionAttr: ' data-slot="' + slotKey + '"'
            });
            if (activePlaylist && activePlaylist.stations && activePlaylist.stations.length) {
                _sortStationsByLang(activePlaylist.stations);
                _playlistStations = activePlaylist.stations;
            }
        }

        // 4. 附近电台（列表型：首屏 12 个，「显示更多」每次再放 12 个，上限 90 个）
        if (_nearbyAll.length > 0) {
            html += _buildListSectionHTML({ icon: '📻', title: _sectionTitle, sectionKey: 'recommend-nearby-station' });
        }

        // 5. 新电台（最近24小时入库，夜间照常显示；无数据时整栏隐藏。首屏 12 个，「显示更多」拉下一页）
        html += _buildListSectionHTML({
            icon: '🆕',
            title: _t('newStations'),
            sectionKey: 'recommend-new',
            sectionId: 'newStationsSection',
            sectionStyle: 'display:none;'
        });

        html += _buildConnectivityHTML();
        html += '</div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);

        // 推荐页手风琴折叠：每次进入按保存状态恢复（初访默认展开「本地热播」，该栏目无数据时自动回退到首个栏目）
        // 存储键带 V3：初访默认展开项由「猜你喜欢」改为「本地热播」，沿用旧键会让已访问过的用户
        // 因保存状态里把本地热播记为「收起」而永远看不到新的默认项
        _enableAccordion(container, 'brRecommendCollapsedV3', true);

        // 本地数据的列表型栏目：登记数据并渲染首屏 12 个
        if (_playlistStations && _playlistStations.length) _setListSection('recommend-playlist', _playlistStations);
        if (_nearbyAll.length > 0) _setListSection('recommend-nearby-station', _nearbyAll, Math.min(_nearbyAll.length, NEARBY_MAX));

        // 加载"猜你喜欢"：常听 Top6 + AI 推荐
        _loadRecommendations(container);

        // 加载"新电台"（最近24小时入库，首屏 12 个）
        // 重渲染不重置已加载列表/分页偏移：有数据直接复用并立即恢复显示。
        // （不要"重渲染即作废在途请求并重发"：实测启动 3s 内有多处重渲染，会放大成请求风暴）
        if (_newStationsList.length) {
            var _nsSec = _newStationsEl();
            if (_nsSec) _nsSec.style.display = '';
            _setListSection('recommend-new', _newStationsList, _newStationsTotal > 0 ? _newStationsTotal : _newStationsList.length, { more: _loadNewStations });
        } else {
            _loadNewStations();
        }
    }

    // ============ 新电台栏目（最近24小时入库）============
    var _newStationsOffset = 0;      // 已加载数量（即下次请求的 offset）
    var _newStationsTotal = 0;       // 接口返回的总数
    var _newStationsPageSize = 12;   // 每页条数（首屏与「显示更多」均为 12）
    var _newStationsLoading = false; // 防重复请求
    var _newStationsList = [];       // 已累积的电台（列表栏目，按页追加）
    var _newStationsRetry = 0;       // 连续失败次数（退避重试用）
    var _newStationsTimeoutMs = 12000; // 单次请求超时（弱网保护）

    function _newStationsEl() { return document.getElementById('newStationsSection'); }

    /**
     * 拉取新电台并累积进列表栏目。第一页为空 → 隐藏整个栏目；每次加载 12 个（首屏与「显示更多」同页大小）
     *
     * 健壮性设计（修复"栏目偶尔整栏看不到"）：
     * 1) fetch 带 AbortController 超时 + 失败退避重试，避免弱网下 Promise 长期挂起把
     *    _newStationsLoading 永久卡在 true（一旦卡住，入口处直接 return，栏目此后永不出现）；
     * 2) 响应回调内重新 getElementById 取当前节点再写 style —— 修复前用的是函数入口处的旧引用，
     *    推荐页重渲染后会把 display 写到已卸载的旧节点，新节点一直 display:none（整栏看不见）；
     * 3) 用 reqOffset 校验并发；首屏响应整体替换列表，重渲染复用列表时不会重复累积。
     * 刻意不做"重渲染即作废在途请求"：慢响应下会被反复作废、重复请求，且可能"作废后无人接手"。
     */
    function _loadNewStations() {
        var section = _newStationsEl();
        if (!section || _newStationsLoading) return;
        _newStationsLoading = true;
        var reqOffset = _newStationsOffset;
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var url = apiBase + '/stations/new?limit=' + _newStationsPageSize + '&offset=' + reqOffset;
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, _newStationsTimeoutMs) : null;
        var _clearTimer = function() { if (timer) { clearTimeout(timer); timer = null; } };

        fetch(url, ctrl ? { mode: 'cors', signal: ctrl.signal } : { mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(d) {
                _clearTimer();
                _newStationsLoading = false;
                _newStationsRetry = 0;
                var sec = _newStationsEl();          // 关键：取当前节点，而非函数入口时的旧引用
                if (!sec) return;
                if (reqOffset !== _newStationsOffset) return;   // 该页已被并发处理过，丢弃
                var list = d.data || d.stations || [];
                if (list.length === 0) {
                    // 没有更多新电台：把上限收到已加载条数，按钮随之隐藏
                    if (_newStationsList.length === 0) {
                        sec.style.display = 'none';
                    } else {
                        _setListSection('recommend-new', _newStationsList, _newStationsList.length, { revealAll: true });
                    }
                    return;
                }
                // 有新电台：显示栏目并把累积结果交给列表栏目（首屏只铺 12 个）
                sec.style.display = '';
                _newStationsTotal = d.total || 0;
                // 首屏整体替换（重渲染复用列表时不会重复累积），翻页追加
                _newStationsList = reqOffset === 0 ? list : _newStationsList.concat(list);
                _newStationsOffset = reqOffset + list.length;
                // 上限取服务端总数；缺失时退回已加载条数（不再提示「显示更多」）
                var _cap = _newStationsTotal > 0 ? _newStationsTotal : _newStationsList.length;
                // 翻页拉回的数据直接铺开（点一次「显示更多」露出这一页），首屏则只铺 12 个
                _setListSection('recommend-new', _newStationsList, _cap, { revealAll: reqOffset !== 0, more: _loadNewStations });
            })
            .catch(function() {
                _clearTimer();
                _newStationsLoading = false;
                var sec = _newStationsEl();
                if (!sec) return;
                if (_newStationsRetry < 2) {
                    // 弱网/偶发失败：1s、2s 退避重试，避免一击不中就永久空白
                    _newStationsRetry++;
                    setTimeout(function() { _loadNewStations(); }, 1000 * _newStationsRetry);
                    return;
                }
                // 重试仍失败：还没有数据则隐藏栏目（避免空占位）；已有数据则保留并给「显示更多」重试入口
                if (_newStationsList.length === 0) {
                    sec.style.display = 'none';
                } else {
                    _setListSection('recommend-new', _newStationsList, _newStationsTotal, { revealAll: true, more: _loadNewStations, forceMore: true });
                }
            });
    }


    /** 重新加载"猜你喜欢"（登录后调用） */
    window._refreshRecommendations = function() {
        var grid = document.getElementById('recommendGrid');
        if (!grid) return;
        // 清除每日缓存，确保刷新时重新获取
        try { localStorage.removeItem('br_recommend_cache'); } catch(e) {}
        grid.innerHTML = '<div class="recommend-loading">' + (window.t ? window.t('loading') : '加载中') + '...</div>';
        _loadRecommendations();
    };

    // ================= 推荐页跑马灯（PeekCarousel）通用管理 =================
    var RECOMMEND_GRID_MAX = 12;  // 推荐页网格栏目（猜你喜欢/本地热播/全球热播）条数上限
    var NEARBY_FIRST = 30;   // 附近电台首屏条数
    var NEARBY_STEP = 30;    // 附近电台每次「更多」追加条数
    var NEARBY_MAX = 90;     // 附近电台加载上限
    var HOT_MAX = 30;        // 热播上限：本地热播/全球热播的栏目与"查看全部"列表均不超过 30 条

    /**
     * 构建推荐区块（网格布局）：推荐页的「本地热播」「全球热播」使用
     * @param {boolean} defaultExpand 初访（无保存的折叠状态）时是否默认展开本栏目；
     *        由 _enableAccordion 识别，本栏目无数据未渲染时自动回退到首个栏目
     */
    function _buildRecommendSection(icon, title, stationsList, secKey, defaultExpand) {
        if (!stationsList || stationsList.length === 0) return '';
        _sectionStationsMap[secKey] = stationsList; // 登记栏目完整数组，供播放时写入队列
        var _t = window.t || function(k) { return k; };
        var html = '<div class="recommend-section collapsible" data-section-key="' + secKey + '"'
            + (defaultExpand ? ' data-default-expand="1"' : '') + '>';
        html += '<div class="recommend-header"><span class="recommend-icon">' + icon + '</span><span class="recommend-title">' + title + '</span></div>';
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
        var name = _escapeHtml(station.name || station.station_name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var url = resolveStreamUrl(station) || '';
        var isFav = isFavorite({url: station.url, url_resolved: station.url_resolved});
        var isPlaying = _peekIsPlaying(station);
        var cls = 'recommend-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        return '<button type="button" class="' + cls + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(station.favicon, 'recommend-card-icon', '')
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="recommend-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + '</div>'
            + '<span class="card-ring" aria-hidden="true"></span>'
            + '</button>';
    }

    // ============ 推荐页「列表型」栏目（场景歌单 / 附近电台 / 新增电台）============
    // 展示口径与「本地热播」一致：同一套卡片网格（.recommend-grid + .recommend-card + 点击播放）。
    // 区别只在条数：首屏只铺 RECOMMEND_LIST_FIRST 条，余量由「显示更多」按钮每次再放
    // RECOMMEND_LIST_STEP 条（此前这 3 栏是跑马灯，横向一次渲染 3N 张卡且没有加载入口）。
    var RECOMMEND_LIST_FIRST = 12;  // 列表型栏目首屏条数
    var RECOMMEND_LIST_STEP = 12;   // 列表型栏目每次「显示更多」追加条数
    var _listSections = {};         // secKey -> { stations, limit, shown, more, forceMore }

    /**
     * 生成「列表型」栏目骨架：header + 空卡片网格 + 隐藏的「显示更多」按钮
     * opts 与 _buildPeekSectionHTML 同形：icon / title / sectionKey / desc / sectionId /
     * sectionStyle / sectionClass / sectionAttr / defaultExpand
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
        if (opts.desc) {
            html += '<div class="recommend-header-text">';
            html += '<div class="recommend-title">' + opts.title + '</div>';
            html += '<div class="playlist-hero-desc">' + opts.desc + '</div>';
            html += '</div>';
        } else {
            html += '<span class="recommend-title">' + opts.title + '</span>';
        }
        html += '</div>';
        html += '<div class="recommend-grid" data-list-grid="' + opts.sectionKey + '"></div>';
        html += '<button type="button" class="paged-load-more" data-list-more="' + opts.sectionKey + '" style="display:none;" onclick="_listSectionMore(this)">'
            + (_t('showMore') || '显示更多') + '</button>';
        html += '</div>';
        return html;
    }

    /**
     * 登记栏目数据并渲染首屏
     * @param {number} [limit] 本栏目最终最多展示的条数（附近电台=min(数据量,90)；新电台=服务端总数；
     *                         省略时=本地数据量）。注意必须由调用方按「数据是否已全部到齐」算好：
     *                         新电台是分批到货的，已到 12 条但服务端有 299 条，上限不能写 12。
     * @param {object} [opts] revealAll: 直接铺满已登记数据（「显示更多」拉回新数据时用）；
     *                        more: 本地数据铺满后继续拉取的回调（新电台=翻下一页）；
     *                        forceMore: 强制显示按钮（拉取失败时留重试入口）
     */
    function _setListSection(key, stations, limit, opts) {
        opts = opts || {};
        var list = (stations || []).slice();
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
        var sec = _peekSectionEl(key);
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

    /** 「显示更多」：先放本地已登记的余量，放完了再交给栏目的 more 回调（新电台=拉下一页） */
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

    var _peekInstances = {};   // sectionKey -> 跑马灯实例
    var _peekIdxMap = {};      // sectionKey -> 上次焦点位（重挂载后据此恢复视图位置）
    var _peekMoreState = {};   // sectionKey -> { action: 「更多」按钮回调 }
    var _peekStations = {};    // sectionKey -> 该跑马灯所属电台数组（peek 播放时写入 _currentDisplayList 供换台循环）

    /** 热度简写：3206 → 3.2k */
    function _peekHeat(v) {
        var n = parseInt(v, 10) || 0;
        if (n <= 0) return '';
        if (n >= 10000) return (n / 10000).toFixed(1) + 'w';
        if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
        return String(n);
    }

    /** 是否正在播放该电台
     *  判定源与 markStationConnected 同源：优先用播放核心记录的当前电台
     *  （推荐页电台多数不在 stations(240) 内，只比对 stations[currentStationIndex] 会永远判 false） */
    function _peekIsPlaying(station) {
        var url = resolveStreamUrl(station) || '';
        if (!url) return false;
        var cur = _currentPlayingStation
            || (window.__BR && window.__BR._currentPlayingStation)
            || (window.currentStationIndex >= 0 && window.stations ? window.stations[window.currentStationIndex] : null);
        if (!cur) return false;
        return cur.url_resolved === url || cur.url === url;
    }

    /** 跑马灯卡片（视觉同 C2 原型；保留 .recommend-card 类以复用点击播放/长按收藏） */
    function _buildRecommendPeekCard(station, idx) {
        var name = _escapeHtml(station.name || station.station_name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        var lang = String(station.languagecodes || '').split(',')[0].trim().slice(0, 2).toUpperCase();
        var url = resolveStreamUrl(station) || '';
        var isFav = isFavorite({url: station.url, url_resolved: station.url_resolved});
        var isPlaying = _peekIsPlaying(station);
        var heat = _peekHeat(station.clickcount);
        var sid = station.id || station.station_uuid || station.station_id || '';
        var cls = 'recommend-card peek-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        return '<div class="' + cls + '" data-peek-idx="' + idx + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + '<div class="peek-icon-wrap">' + window._faviconImgTag(station.favicon, 'recommend-card-icon', '') + '</div>'
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + (lang ? '<span class="peek-lang">' + lang + '</span>' : '')
            + '<span class="recommend-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + (delayMs > 0 ? '<span class="peek-delay">' + delayMs + 'ms</span>' : '')
            + '</div>'
            // 跳动条常驻 DOM，由 CSS 按 .playing 控制显隐（visibility 保留占位，避免起播瞬间卡片高度跳动；
            // 也避免必须整栏重渲染才能出现跳动条）
            + '<div class="play-indicator" aria-hidden="true"><span class="bar"></span><span class="bar"></span><span class="bar"></span></div>'
            + '<div class="peek-bottom">'
            + '<span class="peek-bottom-left">' + (heat ? '<span class="peek-heat">' + heat + '</span>' : '') + '</span>'
            // 右下角：语速徽标（慢/中/快）；未测量语速的电台返回空串，此处留空不留占位
            + _speechRateBadge(station)
            + '</div>'
            + '</div>';
    }

    /** 取栏目容器 */
    function _peekSectionEl(key) {
        return document.querySelector('.recommend-section[data-section-key="' + key + '"]');
    }

    /**
     * 生成栏目跑马灯骨架（header + peek-stage + peek-bar）
     * opts: { icon, title, sectionKey, defaultExpand, desc, sectionId, sectionStyle, sectionClass, sectionAttr }
     */
    function _buildPeekSectionHTML(opts) {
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
        if (opts.desc) {
            html += '<div class="recommend-header-text">';
            html += '<div class="recommend-title">' + opts.title + '</div>';
            html += '<div class="playlist-hero-desc">' + opts.desc + '</div>';
            html += '</div>';
        } else {
            html += '<span class="recommend-title">' + opts.title + '</span>';
        }
        html += '</div>';
        html += '<div class="peek-stage">';
        html += '<div class="peek-container" data-peek-view>';
        html += '<div class="peek-track" data-peek-track>';
        html += '<div class="recommend-loading">' + _t('loading') + '...</div>';
        html += '</div></div>';
        html += '<div class="peek-bar">';
        html += '<div class="peek-nav" data-peek-nav style="display:none;">';
        html += '<button type="button" data-peek-prev aria-label="' + (_t('prev') || '上一张') + '">‹</button>';
        html += '<span class="peek-counter"><b class="peek-cur" data-peek-num>1</b>/<span class="peek-total" data-peek-total>0</span></span>';
        html += '<button type="button" data-peek-next aria-label="' + (_t('next') || '下一张') + '">›</button>';
        html += '</div>';
        html += '<button type="button" class="peek-more" data-peek-more style="display:none;" onclick="_peekMoreClick(this)">' + (_t('peekMore') || '更多') + ' ▸</button>';
        html += '</div>';
        html += '</div>';
        html += '</div>';
        return html;
    }

    /** 「更多」按钮点击入口（全局，供骨架内联 onclick 调用） */
    window._peekMoreClick = function(btn) {
        if (!btn) return;
        var sec = btn.closest ? btn.closest('.recommend-section') : null;
        if (!sec) return;
        var st = _peekMoreState[sec.getAttribute('data-section-key')];
        if (st && typeof st.action === 'function') st.action();
    };

    /** 设置/隐藏栏目的「更多」按钮（走马灯下方最右端） */
    function _setPeekMore(key, hasMore, action) {
        _peekMoreState[key] = { action: action };
        var sec = _peekSectionEl(key);
        if (!sec) return;
        var btn = sec.querySelector('[data-peek-more]');
        if (!btn) return;
        if (hasMore && typeof action === 'function') {
            btn.style.display = '';
            btn.innerHTML = (window.t ? window.t('peekMore') : '更多') + ' ▸';
        } else {
            btn.style.display = 'none';
        }
    }

    /** 销毁指定栏目跑马灯（记录焦点位，供重挂载后保持视图不跳回第一张） */
    function _destroyPeek(key) {
        var inst = _peekInstances[key];
        if (!inst) return;
        try { _peekIdxMap[key] = inst.index(); } catch (e) {}
        try { inst.destroy(); } catch (e) {}
        delete _peekInstances[key];
        delete _peekStations[key];
        delete _sectionStationsMap[key];
    }

    /** 销毁全部跑马灯实例（页面重渲染前调用；保留焦点位以便恢复视图） */
    function _destroyAllPeeks() {
        Object.keys(_peekInstances).forEach(function(k) { _destroyPeek(k); });
        _peekInstances = {};
    }

    /** 栏目 loading / empty 占位（不挂载组件） */
    function _setPeekNotice(key, state) {
        _destroyPeek(key);
        var sec = _peekSectionEl(key);
        if (!sec) return;
        var track = sec.querySelector('[data-peek-track]');
        if (!track) return;
        track.style.transition = 'none';
        track.style.transform = 'none';
        track.removeAttribute('data-v');
        var nav = sec.querySelector('[data-peek-nav]');
        if (nav) nav.style.display = 'none';
        var _t = window.t || function(k) { return k; };
        if (state === 'loading') {
            track.innerHTML = '<div class="recommend-loading">' + _t('loading') + '...</div>';
        } else {
            track.innerHTML = '<div class="recommend-empty">' + (window.t ? window.t('noRecommendData') : '暂无推荐') + '</div>';
        }
    }

    /** 挂载/更新指定栏目的跑马灯：渲染 3N 张卡 + 实例化组件 + 绑定卡片事件 */
    function _mountPeek(key, stations) {
        var sec = _peekSectionEl(key);
        if (!sec || !window.PeekCarousel) return;
        var track = sec.querySelector('[data-peek-track]');
        var view = sec.querySelector('[data-peek-view]');
        if (!track || !view) return;
        if (!stations || !stations.length) { _setPeekNotice(key, 'empty'); return; }
        _destroyPeek(key);
        var totalEl = sec.querySelector('[data-peek-total]');
        if (totalEl) totalEl.textContent = String(stations.length);
        _peekInstances[key] = window.PeekCarousel.create({
            container: view,
            track: track,
            cardWidth: 144,
            gap: 8,
            items: stations,
            renderCard: function (item, idx) { return _buildRecommendPeekCard(item, idx); },
            prevEl: sec.querySelector('[data-peek-prev]'),
            nextEl: sec.querySelector('[data-peek-next]'),
            numEl: sec.querySelector('[data-peek-num]'),
            afterRender: function (el) {
                // 复用点击播放绑定；收藏走全局长按逻辑（按卡片 data-url 命中，不依赖卡片上的星标按钮）
                _bindCategoryItemEvents(el);
            }
        });
        // 记下该跑马灯对应的电台数组，供卡片点击时写入 _currentDisplayList（播放列表）
        _peekStations[key] = stations;
        _sectionStationsMap[key] = stations; // 登记栏目完整数组，供播放时写入队列
        var nav = sec.querySelector('[data-peek-nav]');
        if (nav) nav.style.display = (stations.length > 1 ? 'flex' : 'none');
        // 同一栏目重渲染（数据就绪/位置更新/点「更多」等路径都会重建）时保持焦点卡不跳回第一张
        var keep = _peekIdxMap[key];
        if (keep > 0 && keep < stations.length && _peekInstances[key]) {
            try { _peekInstances[key].goTo(keep); } catch (e) {}
        }
    }

    /** 栏目折叠/展开后重算居中位移（折叠时容器宽度为 0，无法计算位移） */
    function _bindPeekReflow(container) {
        container.querySelectorAll('.recommend-section[data-section-key] .recommend-header').forEach(function(hdr) {
            if (hdr._peekReflowBound) return;
            hdr._peekReflowBound = true;
            hdr.addEventListener('click', function() {
                setTimeout(function() {
                    var sec = hdr.closest ? hdr.closest('.recommend-section') : null;
                    if (!sec) return;
                    var inst = _peekInstances[sec.getAttribute('data-section-key')];
                    if (inst) { try { inst.reflow(); } catch (e) {} }
                }, 30);
            });
        });
    }

    /** 附近电台「更多」：每次再进入 30 个，上限 90 个 */
    function _loadMoreNearby() {
        var list = window.NEARBY_STATIONS || [];
        var cap = Math.min(list.length, NEARBY_MAX);
        var inst = _peekInstances['recommend-nearby-station'];
        var cur = inst ? inst.total() : 0;
        var next = Math.min(cur + NEARBY_STEP, cap);
        if (next <= cur) { _setPeekMore('recommend-nearby-station', false, null); return; }
        _mountPeek('recommend-nearby-station', list.slice(0, next));
        _setPeekMore('recommend-nearby-station', next < cap, _loadMoreNearby);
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
        var CACHE_VER = 5; // 缓存版本，代码逻辑变更时 +1 以废弃旧缓存（5：配比改为常听6+AI6，废弃旧的8+4缓存）
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1').replace('/v1', '/v2');
        var MAX_TOTAL = 12;
        var MAX_HISTORY = 6;   // 常听电台最多 6 个
        var today = new Date().toISOString().slice(0, 10);
        var loadingDone = false;

        // 每日缓存：同一天内且版本匹配则直接展示，不再重新请求
        try {
            var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
            if (cached && cached.date === today && cached.ver === CACHE_VER && Array.isArray(cached.stations) && cached.stations.length > 0) {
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
            var localResults = _localRecommend();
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
                var padded = _padWithLocal(historyStations.slice(0, MAX_TOTAL));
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
                // 不足 MAX_TOTAL 个时用本地推荐补齐
                var padded = _padWithLocal(stations);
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
    function _renderFavoritesPage(container) {
        var _t = window.t || function(k) { return k; };
        // 先用 stations 全量数据补全老收藏/云端同步收藏缺失的 favicon、delay_ms、countrycode 等字段，
        // 否则收藏卡会显示默认图标、延迟未知（灰色星），与 displayFavoritesList 的补全行为保持一致
        if (typeof window.enrichFavorites === 'function') {
            try { window.enrichFavorites(); } catch (e) { console.warn('[renderFavoritesPage] enrichFavorites 失败:', e); }
        }
        if (!Array.isArray(favorites) || favorites.length === 0) {
            container.innerHTML = '<div class="category-content"><div class="category-empty">' + _t('noFavStation') + '</div></div>';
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
        var _cardParts = [];
        favorites.forEach(function(station, idx) {
            if (!station) return;
            _favRendered++;
            // 折叠时不构建卡片 DOM：收藏量大时省掉一次全量渲染
            if (allOpen) _cardParts.push(_buildStationCard(station, idx, 'fav'));
        });
        var gridHtml;
        if (_favRendered === 0) {
            gridHtml = '<div class="category-empty">' + _t('noFavStation') + '</div>';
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
                + '<div class="recommend-header" onclick="_togglePagedGroup(this)">'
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
                + '<div class=\"recommend-header\" onclick=\"_togglePagedGroup(this)\">'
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


