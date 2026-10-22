    window._openStatePicker = function() {
        if (!_exploreState.country) return;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header"><span>' + _escapeHtml(_exploreState.countryName || '') + '</span><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreStateList">' + _t('exploreLoading') + '</div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var stateBtn = document.getElementById('exploreStateBtn');
        var row = stateBtn ? stateBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        fetch(apiBase + '/states?country=' + _exploreState.country)
            .then(function(r) { return r.json(); })
            .then(function(j) {
                var data = j.data || [];
                var list = document.getElementById('exploreStateList');
                if (!list) return;
                var _t = window.t || function(k) { return k; };
                list.innerHTML = '<div class="explore-picker-item" onclick="_selectState(\'\')"><span class="explore-picker-name">' + _t('exploreStateUnlimited') + '</span><span class="explore-picker-count"></span></div>'
                    + data.map(function(s) {
                        var name = _escapeHtml(s.state || '');
                        var total = s.total || 0;
                        var encName = encodeURIComponent(s.state || '').replace(/'/g, '%27');
                        // 翻译省份名称
                        var sNames = _t('stateNames') || {};
                        var _stateKey = s.state || '';
                        var _translated = sNames[_stateKey] || sNames[_stateKey.toLowerCase()] || _stateKey;
                        var displayName = _translated ? _escapeHtml(_translated) : name;
                        return '<div class="explore-picker-item" onclick="_selectState(\'' + encName + '\')">'
                            + '<span class="explore-picker-name">' + displayName + '</span>'
                            + '<span class="explore-picker-count">' + total + '台</span></div>';
                    }).join('');
            })
            .catch(function() {
                var _t = window.t || function(k) { return k; };
                var list = document.getElementById('exploreStateList');
                if (list) list.innerHTML = '<div class="explore-picker-empty">' + _t('exploreFailed') + '</div>';
            });
    };

    window._selectState = function(name) {
        _exploreState.state = name ? decodeURIComponent(name) : null;
        var btn = document.getElementById('exploreStateBtn');
        if (btn) btn.textContent = _exploreState.state || '省/州（不限）';
        var overlay = document.querySelector('.explore-overlay');
        if (overlay) overlay.remove();
    };

    // ============ 探索搜索 ============

    var _exploreResultsData = null;

    function _renderExploreChunk(resultsEl) {
        var data = _exploreResultsData;
        if (!data || !data.stations || data.stations.length === 0) return;

        var start = data.offset;
        var end = Math.min(start + data.pageSize, data.stations.length);
        var chunk = data.stations.slice(start, end);
        if (chunk.length === 0) return;

        var _t = window.t || function(k) { return k; };
        var grid = resultsEl.querySelector('.category-grid');
        if (!grid) return;

        chunk.forEach(function(st) {
            var name = _escapeHtml(st.name || st.station_name || '电台');
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            var delayMs = st.delay_ms || 0;
            var delayCls = delayClass(delayMs);
            var flag = countryToFlag(st.countrycode || '');
            var sid = st.id || st.station_uuid || '';
            var url = resolveStreamUrl(st) || '';
            var isFav = isFavorite({url: st.url, url_resolved: st.url_resolved});
            grid.innerHTML += '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid + '" data-station="' + _stationDataAttr(st) + '" data-favicon="' + (st.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (st.countrycode || '') + '" onclick="window.playStationByEl(this);event.stopPropagation();">'
                + window._faviconImgTag(st.favicon, 'category-card-icon', '')
                + _buildTimeSegmentBar(st)
                + '<div class="category-card-name" title="' + name + '">' + name + '</div>'
                + '<div class="category-card-meta">'
                + (flag ? '<span class="category-card-flag">' + flag + '</span>' : '')
                + _speechRateBadge(st)
                + '<span class="category-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                + '</div>'
                + '</div>';
        });
        if (typeof window._bindCategoryItemEvents === 'function') {
            window._bindCategoryItemEvents(grid);
        }

        data.offset = end;

        // 管理"加载更多"按钮
        var oldBtn = resultsEl.querySelector('.explore-load-more');
        if (end < data.stations.length) {
            var remaining = data.stations.length - end;
            var _canMore = !!(window.Entitlement && window.Entitlement.canLoadMore());
            var _moreLabel = (window.brT
                ? window.brT('catLoadMoreCount', '加载更多 ({0} 台)').replace('{0}', remaining)
                : '加载更多 (' + remaining + ' 台)');
            // 非会员：「加载更多」直接展示 VIP 🔒 锁定标识
            var _moreText = _canMore ? _moreLabel : ('VIP 🔒 ' + _moreLabel);
            var _lockedCls = _canMore ? '' : ' vip-locked';
            if (oldBtn) {
                oldBtn.textContent = _moreText;
                oldBtn.className = 'explore-load-more paged-load-more' + _lockedCls;
            } else {
                var btn = document.createElement('button');
                btn.className = 'explore-load-more paged-load-more' + _lockedCls;
                btn.textContent = _moreText;
                btn.onclick = function() {
                    // VIP 门控（fail-closed）：非会员不触发加载，改为开通引导
                    if (!window.Entitlement || !window.Entitlement.canLoadMore()) {
                        if (window.Entitlement) window.Entitlement.showVipPrompt('查看更多电台');
                        return;
                    }
                    _renderExploreChunk(resultsEl);
                };
                resultsEl.appendChild(btn);
            }
        } else if (oldBtn) {
            oldBtn.remove();
        }
    }

    var _exploreReqSeq = 0;
    window._doExploreSearch = function() {
        var resultsEl = document.getElementById('exploreResults');
        if (!resultsEl) return;

        var keyword = document.getElementById('exploreKeyword');
        var kw = keyword ? keyword.value.trim() : '';
        _exploreState.keyword = kw;

        var _t = window.t || function(k) { return k; };
        // 竞态保护：只有最新一次搜索的响应才渲染
        var seq = ++_exploreReqSeq;
        var el = resultsEl;

        // 大白话搜索（搜索按钮新行为）：有关键词 + AI 开启 → /ai/search 语义优先；
        // AI 关闭/402/失败/空结果 → 降级 /explore（保留语言/地区/分类筛选）。
        // 无关键词的纯筛选浏览保持走 /explore，不经 AI。
        var isAIEnabled = (typeof window.isAISearchEnabled === 'function') ? window.isAISearchEnabled() : true;
        if (kw && isAIEnabled) {
            _exploreAISearch(kw, seq, el);
            return;
        }

        _exploreFetchAPI(kw, seq, el);
    };

    /**
     * 探索页大白话搜索：/ai/search 语义优先（limit=24）。
     * 命中 → 复用 explore 结果容器渲染；402 → 弹会员引导（不降级）；
     * 空结果/失败 → 降级 _exploreFetchAPI（服务器关键词 + 筛选搜索）。
     */
    async function _exploreAISearch(kw, seq, el) {
        var _t = window.t || function(k) { return k; };
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var url = apiBase + '/ai/search?q=' + encodeURIComponent(kw) + '&limit=24';
        if (window.Entitlement) {
            url += '&platform=' + encodeURIComponent(window.Entitlement.platform())
                 + '&device_id=' + encodeURIComponent(window.Entitlement.deviceId());
        }
        // VIP 判定依赖 Authorization 头：走 authApiFetch 带登录 token，避免 VIP 用户被误判匿名 → 402 弹购买引导
        var fetcher = (typeof window.authApiFetch === 'function')
            ? window.authApiFetch
            : function(u) { return fetch(u, { signal: AbortSignal.timeout(30000) }); };
        el.innerHTML = '<div class="explore-loading">' + (_t('aiSearching') || 'AI 智能搜索中...') + '</div>';
        var vipPrompted = false;
        try {
            var r = await fetcher(url);
            if (seq !== _exploreReqSeq) return;
            if (r.status === 402) {
                vipPrompted = true;
                if (window.Entitlement && window.Entitlement.showVipPrompt) window.Entitlement.showVipPrompt('AI 智能搜索');
            } else if (r.ok) {
                var j = await r.json();
                if (seq !== _exploreReqSeq) return;
                var data = (j && j.data) || [];
                if (data.length > 0) {
                    _exploreResultsData = { stations: data, offset: 0, pageSize: 24 };
                    el.innerHTML = '<div class="explore-result-header">' + _t('exploreResultCount').replace('{0}', data.length) + '</div>'
                        + '<div class="category-grid"></div>';
                    _renderExploreChunk(el);
                    return;
                }
            }
            if (vipPrompted) return;
            // AI 空结果 → 降级关键词+筛选搜索
        } catch (e) {
            if (seq !== _exploreReqSeq) return;
        }
        _exploreFetchAPI(kw, seq, el);
    }

    /** 原有 /explore 关键词 + 筛选搜索（AI 关闭/402/失败/空结果时的降级路） */
    function _exploreFetchAPI(kw, seq, el) {
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 构建 URL
        var params = [];
        if (_exploreState.continent) params.push('continent=' + _exploreState.continent);
        if (_exploreState.country) params.push('country=' + _exploreState.country);
        if (_exploreState.state) params.push('state=' + encodeURIComponent(_exploreState.state));
        if (_exploreState.category) params.push('category=' + _exploreState.category);
        if (_exploreState.language) params.push('language=' + _exploreState.language);
        if (kw) params.push('keyword=' + encodeURIComponent(kw));
        params.push('limit=100');

        var url = apiBase + '/explore?' + params.join('&');
        el.innerHTML = '<div class="explore-loading">' + _t('exploreLoading') + '</div>';

        fetch(url)
            .then(function(r) { return r.json(); })
            .then(function(j) {
                if (seq !== _exploreReqSeq) return;
                var data = j.data || [];
                if (!data.length) {
                    el.innerHTML = '<div class="explore-empty">' + _t('exploreNoResults') + '</div>';
                    return;
                }
                // 保存完整数据集，初始化分页状态
                _exploreResultsData = { stations: data, offset: 0, pageSize: 24 };
                el.innerHTML = '<div class="explore-result-header">' + _t('exploreResultCount').replace('{0}', data.length) + '</div>'
                    + '<div class="category-grid"></div>';
                _renderExploreChunk(el);
            })
            .catch(function() {
                if (seq !== _exploreReqSeq) return;
                el.innerHTML = '<div class="explore-empty">' + _t('exploreFailed') + '</div>';
            });
    }

    /**
     * 分类页「查看更多」→ 跳转搜索页并自动带筛选条件搜索
     * @param {string} tileType - 'language' | 'category' | 'continent' | 'region'
     * @param {string|object} tileValue - 磁贴值，如 'chinese' / 'news' / 'asia'；
     *        tileType='region' 时传 { country, countryName, state }
     */
    window.goExploreWithFilter = function(tileType, tileValue) {
        var _t = window.t || function(k) { return k; };

        // 保存筛选参数（_renderExplorePage 会清空 _exploreState，需在 setTimeout 中重新设置）
        var _pendingFilter = { type: tileType, value: tileValue };

        // 切换到搜索（探索）页（会触发 _renderExplorePage 清空 _exploreState）
        if (typeof window.switchPage === 'function') {
            window.switchPage('explore');
        } else if (typeof window.renderExplorePage === 'function') {
            window.renderExplorePage();
        }

        // 渲染完成后重新设置筛选条件、同步按钮文本并自动搜索
        setTimeout(function() {
            // 重置筛选状态
            _exploreState.language = '';
            _exploreState.category = '';
            _exploreState.continent = '';
            _exploreState.country = null;
            _exploreState.countryName = null;
            _exploreState.state = null;
            _exploreState.keyword = '';

            // 根据磁贴类型设置对应筛选
            if (_pendingFilter.type === 'language') {
                _exploreState.language = _pendingFilter.value;
                var langBtn = document.getElementById('exploreLangBtn');
                if (langBtn) {
                    var langItem = _LANG_LIST.filter(function(l) { return l.code === _pendingFilter.value; })[0];
                    langBtn.textContent = langItem ? langItem.name : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'category') {
                _exploreState.category = _pendingFilter.value;
                var catBtn = document.getElementById('exploreCatBtn');
                if (catBtn) {
                    var catItem = _CAT_LIST.filter(function(c) { return c.code === _pendingFilter.value; })[0];
                    catBtn.textContent = catItem ? (catItem.icon ? catItem.icon + ' ' : '') + _t(catItem.label) : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'continent') {
                _exploreState.continent = _pendingFilter.value;
                var contNames = {
                    'asia': _t('contAsia'),
                    'europe': _t('contEurope'),
                    'africa': _t('contAfrica'),
                    'north_america': _t('contNorthAmerica'),
                    'south_america': _t('contSouthAmerica'),
                    'oceania': _t('contOceania')
                };
                _exploreState.countryName = contNames[_pendingFilter.value] || _pendingFilter.value;
                var countryBtn = document.getElementById('exploreCountryBtn');
                if (countryBtn) countryBtn.textContent = _exploreState.countryName || _t('exploreAll');
            } else if (_pendingFilter.type === 'region') {
                var rv = _pendingFilter.value || {};
                _exploreState.country = rv.country || null;
                _exploreState.countryName = rv.countryName || rv.country || null;
                _exploreState.state = rv.state || null;
                var regionBtn = document.getElementById('exploreCountryBtn');
                if (regionBtn) regionBtn.textContent = _exploreState.countryName || _t('exploreAll');
                var regionStateBtn = document.getElementById('exploreStateBtn');
                if (regionStateBtn) {
                    regionStateBtn.textContent = _exploreState.state || _t('exploreStateUnlimited');
                    regionStateBtn.classList.toggle('explore-btn-hidden', !_exploreState.state);
                }
            }
            if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
        }, 60);
    };



    /**
     * 构建电台卡片（网格布局）
     */
    function _buildStationCard(station, idx, prefix) {
        var name = _escapeHtml(station.name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        // 与 renderStationItemHTML 对齐：favicon 需先过 isValidFavicon 校验，无效时直接使用默认图标，
        // 避免收藏缓存中的无效 favicon（如 'null'/失效链接）发起无效请求后才回退
        var faviconOk = station.favicon && (typeof window.isValidFavicon !== 'function' || window.isValidFavicon(station.favicon));
        var fav = faviconOk ? ((typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : station.favicon) : '';
        var url = resolveStreamUrl(station) || '';
        // 收藏页（prefix==='fav'）的卡片本身就来自 favorites 数组，必为已收藏 → 直接显示 ★，
        // 彻底规避任何匹配失败（url/url_resolved 不一致、缺 url/uuid、纯名字脏数据等）导致收藏页反而丢星。
        // 其它栏目（分类/推荐/搜索）才按 url/url_resolved 真实判定收藏态。
        var isFav = (prefix === 'fav') ? true : isFavorite({url: station.url, url_resolved: station.url_resolved});
        // 播放态判定改用权威的 playingStationRef()（与 setCardPlayState / 推荐页同源），
        // 不再只比对 window.stations[currentStationIndex]——否则「从分类/API 收藏、不在 stations(240) 内」
        // 的电台经 playStationByUrl 播放后，收藏页点击触发的整页重绘(_renderFavoritesPage)会把 .playing 擦掉，
        // 导致收藏页正在播放的卡片失去主题色环（其它 .station-card 页面同理）。
        var _brPlaying = (typeof window.playingStationRef === 'function') ? window.playingStationRef() : null;
        var isPlaying = !!(_brPlaying && url && (_brPlaying.url_resolved === url || _brPlaying.url === url));
        var cardCls = 'station-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        // 收藏卡补回 station-item-fav-{idx} id（favorites 数组下标），供 updateStationHighlight / cache-system 定位
        var cardId = (prefix === 'fav') ? ' id="station-item-fav-' + idx + '"' : '';

        return '<button type="button" class="' + cardCls + '"' + cardId + ' data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(faviconOk ? station.favicon : '', 'station-card-icon', '')
            + _buildTimeSegmentBar(station)
            + '<div class="station-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="station-card-meta">'
            + (flag ? '<span class="station-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="station-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                        + '</div>'
                        + '<span class="card-ring" aria-hidden="true"></span>'
                        + '</button>';
    }

    /**
     * 绑定分类项目点击事件
     */
    function _bindCategoryItemEvents(container) {
        function _findStationIndex(url) {
            if (!url) return -1;
            for (var i = 0; i < (window.stations || []).length; i++) {
                var s = window.stations[i];
                if (s && (s.url_resolved === url || s.url === url)) return i;
            }
            return -1;
        }

        container.querySelectorAll('.category-card, .station-card, .recommend-card').forEach(function(btn) {
            // === 单击：播放 ===
            // 统一走 playStationByEl：卡片内嵌 data-station 完整 JSON 时与收藏路径同源还原，
            // 保证不在 stations(240) 内的站播放后仍持有完整字段（图标/语言/延迟等）
            btn.addEventListener('click', function() {
                if (typeof window.playStationByEl === 'function') {
                    window.playStationByEl(btn);
                } else {
                    // 兜底：纯 data-* 属性路径（老版本）
                    var url = btn.getAttribute('data-url');
                    var idx = _findStationIndex(url);
                    if (idx >= 0 && typeof window.playStation === 'function') {
                        window.playStation(idx);
                    } else if (typeof window.playStationByUrl === 'function') {
                        var nameEl = btn.querySelector('.category-card-name, .station-card-name, .recommend-card-name, .search-result-name');
                        var name = nameEl ? nameEl.textContent : '';
                        var favicon = btn.getAttribute('data-favicon') || '';
                        var stationId = btn.getAttribute('data-station-id') || '';
                        var _dms = parseInt(btn.getAttribute('data-delay-ms')) || 0;
                        var _cc = btn.getAttribute('data-countrycode') || '';
                        window.playStationByUrl(url, name, favicon, stationId,
                            (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                    }
                }
                // 播放列表按栏目(板块)替换的逻辑已下沉到 playStationByEl → _applyColumnFromEl（统一覆盖推荐/分类/发现等所有卡片）
            });
        });
    }

