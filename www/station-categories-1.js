    function _renderPagedChunk(grid, secKey) {
        var data = _pagedData[secKey];
        if (!data) return;
        var start = data.offset;
        var end = Math.min(start + data.pageSize, data.stations.length);
        var chunk = data.stations.slice(start, end);
        if (chunk.length === 0) return;

        chunk.forEach(function(st) {
            var name = st.display_name || st.name || st.station_name || '电台';
            var escName = _escapeHtml(name);
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            var delayMs = st.delay_ms || 0;
            var delayCls = delayClass(delayMs);
            var flag = countryToFlag(st.countrycode || '');
            var sid = st.id || st.station_uuid || '';
            var url = resolveStreamUrl(st) || '';
            var isFav = isFavorite({url: st.url, url_resolved: st.url_resolved});
            grid.innerHTML += '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid + '" data-station="' + _stationDataAttr(st) + '" data-favicon="' + (st.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (st.countrycode || '') + '" onclick="window.playStationByEl(this);event.stopPropagation();">'
                + window._faviconImgTag(st.favicon, 'category-card-icon', '', '', st)
                + _buildTimeSegmentBar(st)
                + '<div class="category-card-name" title="' + escName + '">' + escName + '</div>'
                + '<div class="category-card-meta">'
                + (flag ? '<span class="category-card-flag">' + flag + '</span>' : '')
                + '<span class="category-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">' + (isFav ? '★' : '●') + '</span>'
                + (window.qualityTagHtml ? window.qualityTagHtml(st) : '')
                + '</div>'
                + '</div>';
        });
        _bindCategoryItemEvents(grid);

        data.offset = end;

        // 移除旧加载更多按钮
        var oldBtn = grid.parentNode.querySelector('.paged-load-more');
        if (oldBtn) oldBtn.remove();

        // 还有更多 → 加按钮
        if (end < data.stations.length) {
            var remaining = data.stations.length - end;
            var btn = document.createElement('button');
            var _canMore = !!(window.Entitlement && window.Entitlement.canLoadMore());
            var _moreBase = (window.brT
                ? window.brT('catLoadMoreCount', '加载更多 ({0} 台)').replace('{0}', remaining)
                : '加载更多 (' + remaining + ' 台)');
            btn.className = _canMore ? 'paged-load-more' : 'paged-load-more vip-locked';
            // 非会员：按钮直接展示 VIP 🔒 锁定标识
            btn.textContent = _canMore ? _moreBase : ('VIP 🔒 ' + _moreBase);
            btn.onclick = function() {
                // VIP 门控（fail-closed）：非会员不触发加载，改为开通引导
                if (!window.Entitlement || !window.Entitlement.canLoadMore()) {
                    if (window.Entitlement) window.Entitlement.showVipPrompt('查看更多电台');
                    return;
                }
                _renderPagedChunk(grid, secKey);
            };
            grid.parentNode.appendChild(btn);
        }
    }

    /**
     * 启用手风琴折叠：所有分组一次只展开一个，状态保存到 localStorage
     * @param {HTMLElement} container - 包含 .recommend-section 的容器
     * @param {string} storageKey - localStorage 键名
     */
    function _enableAccordion(container, storageKey, alwaysFold) {
        var uid = 0;
        function syncHeader(section) {
            var hdr = section.querySelector('.recommend-header');
            if (!hdr) return;
            var open = !section.classList.contains('collapsed');
            if (!hdr.id) hdr.id = 'recHdr' + (++uid);
            hdr.setAttribute('aria-expanded', open ? 'true' : 'false');
            // 标题含独立「编辑」按钮时不再叠 role=button，避免按钮里套按钮；仍保留键盘可达。
            if (!hdr.querySelector('.rec-sec-edit')) hdr.setAttribute('role', 'button');
            hdr.setAttribute('tabindex', '0');
            var bodies = [];
            for (var i = 0; i < section.children.length; i++) {
                if (section.children[i] !== hdr) bodies.push(section.children[i]);
            }
            var ids = [];
            for (var b = 0; b < bodies.length; b++) {
                var body = bodies[b];
                if (!body.id) body.id = 'recBody' + (++uid);
                ids.push(body.id);
                if (open) { body.removeAttribute('inert'); body.setAttribute('aria-hidden', 'false'); }
                else { body.setAttribute('inert', ''); body.setAttribute('aria-hidden', 'true'); }
            }
            if (ids.length) hdr.setAttribute('aria-controls', ids.join(' '));
        }
        function syncAll() {
            container.querySelectorAll('.recommend-section.collapsible').forEach(syncHeader);
        }
        // 统计页面电台总数
        var totalStations = 0;
        container.querySelectorAll('.category-grid').forEach(function(grid) {
            totalStations += grid.children.length;
        });

        // ≤ 40 台 → 全部展开，不启用折叠（推荐页 alwaysFold=true 跳过此判断）
        if (!alwaysFold && totalStations <= 40) {
            container.querySelectorAll('.recommend-section').forEach(function(s) {
                s.classList.remove('collapsed', 'collapsible');
            });
            return;
        }

        // > 40 台 → 手风琴折叠
        // 给所有分组加上 collapsible 类
        container.querySelectorAll('.recommend-section').forEach(function(s) {
            if (!s.classList.contains('collapsible')) {
                s.classList.add('collapsible');
            }
        });
        // 从 localStorage 恢复折叠状态
        var saved = (function() { try { return JSON.parse(localStorage.getItem(storageKey) || '[]'); } catch(e) { return []; } })();
        // 如果 saved 包含了所有分组键，视为首次加载（防止上次全折叠导致全部折叠）
        var allKeys = [];
        container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
            var k = s.getAttribute('data-section-key') || '';
            if (k) allKeys.push(k);
        });
        if (saved.length >= allKeys.length) { saved = []; }

        // 初访默认展开项：优先标记 data-default-expand="1" 的分组，否则 DOM 中第一个可折叠分组
        var defaultExpandSection = container.querySelector('.recommend-section.collapsible[data-default-expand="1"]')
            || container.querySelector('.recommend-section.collapsible');
        container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
            var key = s.getAttribute('data-section-key') || '';
            // 初访时仅默认项展开，有保存状态时按保存的来
            var isCollapsed = saved.indexOf(key) >= 0 || (saved.length === 0 && s !== defaultExpandSection);
            if (isCollapsed) s.classList.add('collapsed');
        });
        syncAll();
        // 点击标题：手风琴切换，并保存状态
        container.querySelectorAll('.recommend-section.collapsible .recommend-header').forEach(function(hdr) {
            hdr.addEventListener('click', function(e) {
                if (e.target && e.target.closest && e.target.closest('.rec-sec-edit')) return;
                var section = hdr.parentNode;
                var willExpand = section.classList.contains('collapsed');
                // 先收拢所有
                container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
                    s.classList.add('collapsed');
                });
                if (willExpand) {
                    section.classList.remove('collapsed');
                    // 展开某栏目(板块)时，把该栏目完整电台列表写入播放列表，供耳机/蓝牙 next/prev 换台遍历
                    var _sk = section.getAttribute('data-section-key') || '';
                    var _sl = (_sectionStationsMap[_sk] || null);
                    if (_sl && _sl.length) {
                        BRState.setDisplayList(_sl);
                    }
                }
                // 保存状态
                var collapsed = [];
                container.querySelectorAll('.recommend-section.collapsible').forEach(function(s) {
                    if (s.classList.contains('collapsed')) {
                        var key = s.getAttribute('data-section-key') || '';
                        if (key) collapsed.push(key);
                    }
                });
                try { localStorage.setItem(storageKey, JSON.stringify(collapsed)); } catch(e) {}
                syncAll();
            });
            hdr.addEventListener('keydown', function(e) {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                if (e.target && e.target.closest && e.target.closest('.rec-sec-edit')) return;
                e.preventDefault();
                hdr.click();
            });
        });
    }

    // ============ 其他（非新闻非音乐） ============

    function _renderOthersPage(container) {
        var _t = window.t || function(k) { return k; };
        var cNames = _t('countryNames') || {};
        var sNames = _t('stateNames') || {};

        // 等待电台数据加载完成
        if (!window.stations || window.stations.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>' + _buildConnectivityHTML();
            if (!container._retryOthers) {
                container._retryOthers = true;
                var self = container;
                setTimeout(function() { _renderOthersPage(self); }, 500);
            }
            return;
        }
        // 检查数据是否完整（内置 200 个备用电台无标签/语种，需等 API 数据）
        var hasUsefulData = window.stations.some(function(s) { return s.tags || s.language; });
        if (!hasUsefulData) {
            container.innerHTML = '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>' + _buildConnectivityHTML();
            if (!container._retryOthersFull) {
                container._retryOthersFull = true;
                var self = container;
                setTimeout(function() { _renderOthersPage(self); }, 2000);
            }
            return;
        }

        // 非新闻、非音乐电台（语言由 window.stations 数据层筛选，不再重复过滤）
        var others = (window.stations || [])
            .filter(function(s) {
                var tags = (s.tags || '').toLowerCase();
                var isNews = /news|talk|information|current/i.test(tags) && !/crosstalk|comed(?:y|ian)/i.test(tags);
                var isMusic = /pop|top.?40|hit|contemporary|rock|metal|punk|alternative|indie|jazz|swing|blues|soul|classical|classic|symphony|orchestra|opera|electronic|edm|dance|house|techno|trance|ambient|chill|relax|lounge|meditation|country|folk|americana|latin|salsa|bachata|reggaeton|cumbia|hip.?hop|rap|trap|rnb|r&b|music/i.test(tags);
                return !isNews && !isMusic;
            });

        if (others.length === 0) {
            container.innerHTML = '<div class="category-empty">' + (_t('noOthersStation') || '暂无其他电台') + '</div>' + _buildConnectivityHTML();
            return;
        }

        // 按国家+州分组（同新闻页）
        var grouped = {};
        others.forEach(function(station) {
            var state = station.state || '';
            var countrycode = station.countrycode || '';
            var country = station.country || '';
            var groupKey = state ? countrycode + '|' + state : countrycode + '|__';
            if (!grouped[groupKey]) {
                grouped[groupKey] = { key: groupKey, countrycode: countrycode, state: state, country: country, stations: [] };
            }
            grouped[groupKey].stations.push(station);
        });

        // 各组内按延迟低优先排序
        Object.keys(grouped).forEach(function(k) {
            grouped[k].stations.sort(function(a, b) {
                var da = (a.delay_ms > 0) ? a.delay_ms : Infinity;
                var db = (b.delay_ms > 0) ? b.delay_ms : Infinity;
                if (da !== db) return da - db;
                return (b.clickcount || 0) - (a.clickcount || 0);
            });
        });

        var html = '<div class="category-content">';
        // 统计各国电台总数
        var countryTotals = {};
        Object.values(grouped).forEach(function(g) {
            countryTotals[g.countrycode] = (countryTotals[g.countrycode] || 0) + g.stations.length;
        });

        var groups = Object.values(grouped).sort(function(a, b) {
            // 第一顺序：国家电台总数（降序）
            var totalA = countryTotals[a.countrycode] || 0;
            var totalB = countryTotals[b.countrycode] || 0;
            if (totalA !== totalB) return totalB - totalA;
            // 第二顺序：组内电台数（降序），国家级优先，其他排最后
            // 判断是否是"国家级"
            var aNational = a.state === 'National' || a.state === '';
            var bNational = b.state === 'National' || b.state === '';
            if (aNational !== bNational) return aNational ? -1 : 1;
            // "其他"排最后
            var aOther = a.state === 'Others' || (a.country || '').indexOf('其他') >= 0;
            var bOther = b.state === 'Others' || (b.country || '').indexOf('其他') >= 0;
            if (aOther !== bOther) return aOther ? 1 : -1;
            return b.stations.length - a.stations.length;
        });

        groups.forEach(function(g, idx) {
            var title = cNames[g.countrycode] || g.countrycode;
            if (g.state) {
                var _stateKey = g.state || '';
                var _stateTranslated = sNames[_stateKey] || sNames[_stateKey.toLowerCase()] || _stateKey;
                title += ' — ' + _stateTranslated;
            } else {
                title += ' — ' + (_t('favOther') || '其他');
            }
            var sectionKey = 'other-' + g.key.replace(/\|/g, '-');
            var s = _buildGroupSection(title, '📡', g.stations, sectionKey);
            html += s;
        });

        html += '</div>';
        container.innerHTML = html;
        _enableAccordion(container, 'brOthersCollapsed');
        _bindCategoryItemEvents(container);
    }

    // ============ 发现频道 ============

    function _renderDiscoveryPage(container) {
        var _t = window.t || function(k) { return k; };
        var html = '<div class="category-content">';

        // ---- 场景歌单（智能推荐） ----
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

            html += '<div class="playlist-hero-section" data-slot="' + slotKey + '">';
            html += '<div class="playlist-hero-header">';
            html += '<span class="playlist-hero-icon">' + (activePlaylist ? activePlaylist.label.split(' ')[0] : '') + '</span>';
            html += '<div class="playlist-hero-info">';
            var _plTitle2 = typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey) : (activePlaylist ? (window.currentLanguage !== 'chinese' && activePlaylist.label_en ? activePlaylist.label_en : activePlaylist.label).replace(/^[^\s]+\s/, '') : '');
            html += '<h3 class="playlist-hero-title">' + _plTitle2 + '</h3>';
            html += '<p class="playlist-hero-desc">' + (typeof window.tPlaylist === 'function' ? window.tPlaylist(slotKey + 'Desc') : (activePlaylist ? activePlaylist.description : '')) + '</p>';
            html += '</div></div>';
            html += '<div class="playlist-hero-grid">';
            if (activePlaylist && activePlaylist.stations) {
                _sortStationsByLang(activePlaylist.stations);
                for (var j = 0; j < Math.min(activePlaylist.stations.length, 12); j++) {
                    var ps = activePlaylist.stations[j];
                    html += _buildPlaylistCard(ps);
                }
            }
            html += '</div>';
            html += '<button type="button" class="playlist-hero-more-btn" onclick="showAllPlaylists()">'
                 + '查看全部' + (_t('showMore') || '更多') + ' ▸</button>';
            html += '</div>';
        }

        // ---- 发现频道话题分类 ----
        var data = window.DISCOVERY_DATA;
        if (!data || typeof data !== 'object') {
            container.innerHTML = html + '<div class="category-empty">' + (_t('loading') || '加载中...') + '</div>';
            var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1');
            (typeof window.apiFetch === 'function' ? window.apiFetch(apiBase + '/discovery', {}, 10000) : fetch(apiBase + '/discovery', typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(10000) } : {}))
                .then(function(r) { return r.json(); })
                .then(function(d) { if (d && !d.error) { window.DISCOVERY_DATA = d; _renderDiscoveryPage(container); } })
                .catch(function() { container.innerHTML = html + '<div class="category-empty">' + (_t('noStations') || '暂无数据') + '</div>'; });
            return;
        }
        var savedGroup = '';
        try { savedGroup = localStorage.getItem('brDiscoveryGroup') || ''; } catch(e) {}
        var groupOrder = ['news', 'talk', 'music_all', 'economy', 'technology', 'culture', 'sports', 'entertainment', 'religious', 'general'];
        html += '<div class="discovery-container">';
        groupOrder.forEach(function(gid, idx) {
            var group = data[gid];
            if (!group || !group.stations || !group.stations.length) return;
            var isFirst = (idx === 0);
            var isExpanded = savedGroup ? (savedGroup === gid) : isFirst;
            var stations = group.stations;
            var total = group.count || stations.length;
            html += '<div class="discovery-group' + (isExpanded ? ' expanded' : '') + '" data-group="' + gid + '">';
            html += '<div class="discovery-group-header" onclick="toggleDiscoveryGroup(\'' + gid + '\', this)">';
            html += '<span class="discovery-group-toggle">' + (isExpanded ? '▾' : '▸') + '</span>';
            var tKey = 'grp' + gid.replace(/_([a-z])/g, function(m, c) { return c.toUpperCase(); }).replace(/^[a-z]/, function(c) { return c.toUpperCase(); });
            html += '<span class="discovery-group-name">' + ((window.t || function(k){return k;})(tKey) || group.name || gid) + '</span>';
            html += '<span class="discovery-group-count">' + total + (_t('stationUnit') || '台') + '</span></div>';
            html += '<div class="discovery-group-body"' + (isExpanded ? '' : ' style="display:none"') + '>';
            html += '<div class="discovery-grid">';
            stations.forEach(function(s) { html += _buildDiscoveryCard(s); });
            html += '</div>';
            html += '<button type="button" class="discovery-more-btn" onclick="goDiscoveryToSearch(\'' + gid + '\')">'
                 + '🔍 搜索发现更多' + (_t('showMore') || '') + '</button>';
            html += '</div></div>';
        });
        html += _buildConnectivityHTML() + '</div></div>';
        container.innerHTML = html;
        _bindCategoryItemEvents(container);
    }

    /**
     * 场景歌单电台排序：当前语言语种优先 → 英文 → 其它，同语言组内随机打乱
     */
    function _sortStationsByLang(stations) {
        if (!stations || stations.length < 2) return stations;
        var currentStationLang = window.currentLanguage || 'english';
        // 先随机打乱（Fisher-Yates）
        for (var i = stations.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var tmp = stations[i]; stations[i] = stations[j]; stations[j] = tmp;
        }
        // 再按语言分组排序（稳定排序，保持组内随机顺序）
        stations.sort(function(a, b) {
            var la = (a.language || '').toLowerCase();
            var lb = (b.language || '').toLowerCase();
            var pa = la === currentStationLang ? 0 : (la === 'english' ? 1 : 2);
            var pb = lb === currentStationLang ? 0 : (lb === 'english' ? 1 : 2);
            return pa - pb;
        });
        return stations;
    }

    /** 场景歌单卡片 */
    function _buildPlaylistCard(station) {
        var name = _escapeHtml(station.display_name || station.name || '电台');
        var flag = typeof countryToFlag === 'function' ? countryToFlag(station.countrycode || '') : '';
        var delayMs = station.delay_ms || 0;
        var delayCls = typeof delayClass === 'function' ? delayClass(delayMs) : '';
        var url = resolveStreamUrl(station) || '';
        var sid = station.id || station.uuid || '';
        var isFav = (typeof isFavorite === 'function') ? isFavorite({url: station.url, url_resolved: station.url_resolved}) : false;
        return '<button type="button" class="recommend-card playlist-card" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(station.favicon, 'recommend-card-icon', '', '', station)
            + _buildTimeSegmentBar(station)
            + '<div class="recommend-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="recommend-card-meta">'
            + (flag ? '<span class="recommend-card-flag">' + flag + '</span>' : '')
            + '<span class="recommend-card-dot ' + delayCls + '" title="延迟: ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">' + (isFav ? '★' : '●') + '</span>'
            + (window.qualityTagHtml ? window.qualityTagHtml(station) : '')
            + '</div>'
            + '</button>';
    }

    /** 显示所有场景歌单 */
    window.showAllPlaylists = function() {
        var playlistsData = window.PLAYLISTS_DATA;
        if (!playlistsData || !playlistsData.playlists) return;
        var existing = document.querySelector('.all-playlists-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'all-playlists-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
        var panel = document.createElement('div');
        panel.style.cssText = 'background:#fff;border-radius:16px;padding:20px;max-width:90vw;max-height:80vh;overflow-y:auto;width:400px;';
        var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">';
        html += '<h3 style="margin:0;font-size:18px;">' + (typeof window.t === 'function' ? window.t('allScenePlaylists') : '🎵 全部场景歌单') + '</h3>';
        html += '<button type="button" onclick="this.closest(\'.all-playlists-overlay\').remove()" style="border:none;background:none;font-size:24px;cursor:pointer;">✕</button>';
        html += '</div>';
        playlistsData.playlists.forEach(function(pl) {
            _sortStationsByLang(pl.stations);
            html += '<div style="margin-bottom:16px;">';
            html += '<h4 style="margin:0 0 8px 0;font-size:16px;">' + pl.label + ' <small style="color:#888;font-weight:normal;">(' + pl.slot + ')</small></h4>';
            html += '<p style="margin:0 0 8px 0;color:#666;font-size:13px;">' + pl.description + '</p>';
            html += '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">';
            pl.stations.forEach(function(st) {
                html += '<button type="button" class="recommend-card playlist-card" data-url="' + (resolveStreamUrl(st)) + '" data-station-id="' + (st.id || st.uuid) + '" data-station="' + _stationDataAttr(st) + '" data-favicon="' + (st.favicon || '') + '" style="padding:8px;font-size:12px;">';
                html += '<div style="font-weight:bold;margin-bottom:4px;" title="' + _escapeHtml(st.display_name || st.name || '') + '">' + _escapeHtml(st.display_name || st.name || '') + '</div>';
                html += '<div style="color:#888;">' + (st.country || '') + '</div>';
                html += '</button>';
            });
            html += '</div></div>';
        });
        panel.innerHTML = html;
        overlay.appendChild(panel);
        overlay.addEventListener('click', function(e) { if (e.target === overlay) overlay.remove(); });
        document.body.appendChild(overlay);
    };



    window.toggleDiscoveryGroup = function(gid, header) {
        var group = header ? header.closest('.discovery-group') : null;
        if (!group) return;
        var exp = group.classList.contains('expanded');
        var body = group.querySelector('.discovery-group-body');
        var tog = group.querySelector('.discovery-group-toggle');
        if (exp) {
            group.classList.remove('expanded');
            if (body) body.style.display = 'none';
            if (tog) tog.textContent = '▸';
            try { localStorage.removeItem('brDiscoveryGroup'); } catch(e) {}
        } else {
            document.querySelectorAll('.discovery-group').forEach(function(g) {
                g.classList.remove('expanded');
                var b = g.querySelector('.discovery-group-body');
                var t = g.querySelector('.discovery-group-toggle');
                if (b) b.style.display = 'none';
                if (t) t.textContent = '▸';
            });
            group.classList.add('expanded');
            if (body) body.style.display = '';
            if (tog) tog.textContent = '▾';
            try { localStorage.setItem('brDiscoveryGroup', gid); } catch(e) {}
        }
    };

    /**
     * 从发现频道跳转到探索页搜索（预填搜索词并自动执行简单搜索）。
     * 老搜索页（pageSearch）已并入探索页。
     * 注意：AI 搜索现在是独立按钮（_doExploreAISearch），这里不再自动触发语义搜索——
     * 发现频道给的是「jazz/新闻」这类标准词，简单搜索就够；想用大白话再点 AI 按钮。
     */
    window.goDiscoveryToSearch = function(gid) {
        var data = window.DISCOVERY_DATA;
        if (!data || !data[gid]) return;
        var kw = data[gid].search || gid;
        if (typeof window.switchPage === 'function') {
            window.switchPage('explore');
        }
        // 探索页渲染完成后预填关键词并自动搜索（switchPage('explore') 会先 renderExplorePage 重建筛选行）
        setTimeout(function() {
            var input = document.getElementById('exploreKeyword');
            if (input) {
                input.value = kw;
                if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
            }
        }, 60);
    };

    /**
     * 显示分类全部电台（弹窗或页面）
     * @param {string} categoryKey - 分类键
     * @param {string} title - 显示标题
     */
    window.showCategoryAll = function(categoryKey) {
        var _t = window.t || function(k) { return k; };
        var titleMap = {
            hot: _t('catHot'), news: _t('catNews'),
            pop: _t('catPop'), classical: _t('catClassical'), jazz: _t('catJazz'),
            rock: _t('catRock'), electronic: _t('catElectronic'), ambient: _t('catAmbient'),
            oldies: _t('catOldies'), country: _t('genreCountry'), latin: _t('genreLatin'),
            hiphop: _t('genreHiphop'), nearby: _t('catNearbyStation')
        };
        var title = titleMap[categoryKey] || categoryKey;

        // 分类匹配规则
        var patterns = {
            'hot': null, // 特殊处理
            'local': null, // 特殊处理
            'news': /news|talk|information|current|headline/i,
            'pop': /pop|top.?40|hit|contemporary/i,
            'classical': /classical|classic|symphony|orchestra|opera|baroque/i,
            'jazz': /jazz|swing|blues|soul|rnb|r&b/i,
            'rock': /rock|metal|punk|alternative|indie|grunge/i,
            'electronic': /electronic|edm|dance|house|techno|trance|dnb|drum.?bass/i,
            'ambient': /ambient|chill|relax|lounge|meditation|sleep|spa|new.?age/i,
            'oldies': /oldies|classic.?hits|retro|60s|70s|80s|90s|vintage/i,
            'country': /country|folk|americana/i,
            'latin': /latin|salsa|bachata|reggaeton|cumbia/i,
            'hiphop': /hip.?hop|rap|trap|rnb|r&b/i
        };

        var filteredStations = [];

        if (categoryKey === 'hot' || categoryKey === 'localHot') {
            // 全球/本地热点：使用 TOP_DURATION_STATIONS
            var topData = window.TOP_DURATION_STATIONS || [];
            if (categoryKey === 'localHot') {
                var _geoCC2 = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
                if (_geoCC2) {
                    var _geoUp2 = _geoCC2.toUpperCase();
                    filteredStations = topData.filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoUp2; });
                    // 本国未进入全球前 50 → 从全量电台按本国筛选并按点击量降序（保持“本地”口径）
                    if (!filteredStations.length) {
                        filteredStations = (window.stations || [])
                            .filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoUp2; })
                            .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
                    }
                } else {
                    filteredStations = topData;  // 无定位：本地热播退化为全球热播
                }
            } else {
                filteredStations = topData;
            }
            // 热播「查看全部」同样收敛到 HOT_MAX，与推荐页栏目数量保持一致
            filteredStations = filteredStations.slice(0, HOT_MAX);
        } else if (categoryKey === 'local') {
            var _geoCC3 = (window.USER_LOCATION && window.USER_LOCATION.country) || null;
            if (_geoCC3) {
                filteredStations = (window.stations || [])
                    .filter(function(s) { return s && (s.countrycode || '').toUpperCase() === _geoCC3.toUpperCase(); })
                    .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
            } else {
                filteredStations = (window.stations || []);
            }
        } else if (categoryKey === 'nearby') {
            // 附近电台：使用 IP 定位查询缓存的全量结果
            filteredStations = (window.NEARBY_STATIONS || []).slice();
        } else if (patterns[categoryKey]) {
            var pattern = patterns[categoryKey];
            filteredStations = (window.stations || [])
                .filter(function(s) {
                    var tags = (s.tags || '').toLowerCase();
                    return pattern.test(tags);
                })
                .sort(function(a, b) { return (b.clickcount || 0) - (a.clickcount || 0); });
        }

        if (filteredStations.length === 0) {
            if (window.showToast) {
                window.showToast('暂无' + title + '电台', 'info', 2000);
            }
            return;
        }

        // 创建全屏弹窗显示
        var overlay = document.createElement('div');
        overlay.className = 'category-all-overlay';
        overlay.setAttribute('data-category-key', categoryKey);
        overlay.innerHTML = '<div class="category-all-panel">'
            + '<div class="category-all-header">'
            + '<button class="category-all-close" onclick="this.closest(\'.category-all-overlay\').remove()">✕</button>'
            + '<h3>' + title + '</h3>'
            + '<span class="category-all-count">' + filteredStations.length + '个电台</span>'
            + '</div>'
            + '<div class="category-all-list">'
            + filteredStations.map(function(station, idx) {
                var name = station.display_name || station.name || '电台';
                var flag = countryToFlag(station.countrycode || '');
                var language = station.language || '';
                var delayMs = station.delay_ms || 0;
                var delayCls = delayClass(delayMs);

                return '<div class="category-all-item" data-url="' + (resolveStreamUrl(station) || '') + '" data-station-id="' + (station.id || station.station_uuid || station.station_id || '') + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
                    + window._faviconImgTag(station.favicon, 'category-all-icon', '', '', station)
                    + '<div class="category-all-info">'
                    + '<div class="category-all-name">' + name + '</div>'
                    + '<div class="category-all-meta">'
                    + (flag ? '<span>' + flag + '</span> ' : '')
                    + (language ? '<span>' + language + '</span> ' : '')
                    + (window.qualityTagHtml ? window.qualityTagHtml(station) + ' ' : '')
                    + '<span class="' + delayCls + '">⏱' + (delayMs > 0 ? delayMs + 'ms' : '--ms') + '</span>'
                    + '</div></div></div>';
            }).join('')
            + '</div></div>';

        var _existingOverlay = document.querySelector('.category-all-overlay');
        if (_existingOverlay) _existingOverlay.remove();
        document.body.appendChild(overlay);

        // 绑定点击事件
        overlay.querySelectorAll('.category-all-item').forEach(function(item) {
            item.addEventListener('click', function() {
                var url = item.getAttribute('data-url');
                if (!url) return;

                var idx = -1;
                for (var i = 0; i < (window.stations || []).length; i++) {
                    var s = window.stations[i];
                    if (s && (s.url_resolved === url || s.url === url)) {
                        idx = i;
                        break;
                    }
                }

                if (idx >= 0 && typeof window.playStation === 'function') {
                    window.playStation(idx);
                    setTimeout(function() {
                        if (window.stations[idx]) window.openStationPlayerPage(window.stations[idx], idx);
                    }, 350);
                } else if (typeof window.playStationByUrl === 'function') {
                    var nameEl = item.querySelector('.category-all-name');
                    var name = nameEl ? nameEl.textContent : '';
                    var favicon = item.getAttribute('data-favicon') || '';
                    var catStationId = item.getAttribute('data-station-id') || '';
                    var _dms = parseInt(item.getAttribute('data-delay-ms')) || 0;
                    var _cc = item.getAttribute('data-countrycode') || '';
                    window.playStationByUrl(url, name, favicon, catStationId,
                        (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                    setTimeout(function() { overlay.remove(); }, 100);
                    return;
                }
                overlay.remove();
            });
        });

        // 点击背景关闭
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) {
                overlay.remove();
            }
        });
    };

    // ============ 探索页（更多） ============

    // 磁贴分组（手风琴）：标题行可点按/键盘 Enter/Space 折叠展开；默认仅展开首组（场景）
    function _exploreGroupHtml(gridId, title, open) {
        return '<div class="explore-tiles-group' + (open ? '' : ' collapsed') + '">'
            + '<div class="explore-tiles-group-title" role="button" tabindex="0" aria-expanded="' + (open ? 'true' : 'false')
            + '" onclick="_exploreToggleGroup(this)" onkeydown="_exploreGroupKey(event,this)">'
            + title + '<span class="explore-group-chevron" aria-hidden="true">▾</span></div>'
            + '<div class="explore-tiles-grid" id="' + gridId + '"></div>'
            + '</div>';
    }
    // 分段控件切换（1478）：类型 / 地区 / 语种 三块磁贴网格互斥显示
    window._exploreSegPick = function (key) {
        var map = { cat: 'exploreTilesCat', cont: 'exploreTilesContinent', lang: 'exploreTilesLang' };
        window.__exploreSegEmpty = window.__exploreSegEmpty || {};
        Object.keys(map).forEach(function (k) {
            var g = document.getElementById(map[k]);
            if (!g) return;
            var empty = !!window.__exploreSegEmpty[k];
            g.style.display = (k === key && !empty) ? '' : 'none';
        });
        var btns = document.querySelectorAll('.explore-seg-btn');
        Array.prototype.forEach.call(btns, function (b) {
            b.classList.toggle('is-on', b.getAttribute('data-seg') === key);
        });
        try { localStorage.setItem('brExploreSeg', key); } catch (e) {}
    };

    // 手风琴切换：展开一组前先收起同墙其它组；点已展开组的标题可收起（允许全部收起）
    window._exploreToggleGroup = function(titleEl) {
        var group = titleEl && titleEl.closest ? titleEl.closest('.explore-tiles-group') : null;
        if (!group) return;
        var willOpen = group.classList.contains('collapsed');
        var wall = group.parentElement;
        if (wall && wall.querySelectorAll) {
            wall.querySelectorAll('.explore-tiles-group').forEach(function(g) {
                g.classList.add('collapsed');
                var t = g.querySelector('.explore-tiles-group-title');
                if (t) t.setAttribute('aria-expanded', 'false');
            });
        }
        if (willOpen) {
            group.classList.remove('collapsed');
            titleEl.setAttribute('aria-expanded', 'true');
        }
    };
    window._exploreGroupKey = function(e, titleEl) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        window._exploreToggleGroup(titleEl);
    };
    window._exploreQuickChip = function(category) {
        if (typeof window.goExploreWithFilter === 'function') {
            window.goExploreWithFilter('category', category);
        }
    };
    window._syncExploreClear = function() {
        var input = document.getElementById('exploreKeyword');
        var clear = document.getElementById('exploreClearBtn');
        if (input && clear) clear.classList.toggle('pl-show', !!input.value.trim());
    };
    window._clearExploreKeyword = function() {
        var input = document.getElementById('exploreKeyword');
        if (input) { input.value = ''; input.focus(); }
        window._syncExploreClear();
        _exploreState.keyword = '';
    };

    function _renderExplorePage(container) {
        if (!container) return;
        var _t = window.t || function(k) { return k; };
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';

        // 进入探索页：默认清空预设筛选（语言/地区/分类/关键词）；
        // 但本容器内有进行中的搜索结果时（用户未点「重置」）→ 保留状态与结果（搜索结果显示后保持，仅重置才清空）
        var prevResults = container.querySelector ? container.querySelector('#exploreResults') : null;
        var keepActive = !!(prevResults && prevResults.querySelector('.category-card, .explore-result-header, .explore-empty'));
        var prevKw = container.querySelector ? container.querySelector('#exploreKeyword') : null;
        var prevKwValue = prevKw ? prevKw.value : '';
        if (!keepActive) {
            _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '', view: 'tiles' };
        }

        // 先搜索、再探索：搜索框是首屏主角；场景 chip 一键出结果；类型/地区磁贴墙在其下。
        // 1475：探索页「快速筛选」行（音乐/新闻/谈话/体育/财经/儿童）已删除——类型磁贴墙已覆盖同一入口
        var html = '<div class="explore-container">'
            + '<div class="serif-group-title serif-accent-bar" style="margin-bottom:16px;">' + _t('exploreTitle', '探索') + '<span class="serif-group-title-sub">' + _t('exploreSub', '按地区、类型、场景筛选') + '</span></div>'
            + '<div class="explore-section explore-search-card">'
            + '  <div class="explore-search-hero">'
            + '    <div class="explore-search-field">'
            + '      <input class="explore-input" id="exploreKeyword" placeholder="' + _t('explorePlaceholder') + '" aria-label="' + _t('exploreKeyword') + '" oninput="_syncExploreClear()" onkeypress="if(event.key===\'Enter\') _doExploreSearchUnified()">'
            + '      <button type="button" class="explore-clear-btn" id="exploreClearBtn" aria-label="' + _t('exploreClear', '清空') + '" onclick="_clearExploreKeyword()">×</button>'
            + '    </div>'
            + '  </div>'
            // 1547：搜索按钮在「AI 接入（大白话）」与「重置」之间的正中间。
            // 该行用三栏 grid（1fr / auto / 1fr），中间列天然居中，不受左右宽度影响。
            + '  <div class="explore-search-meta">'
            + '    <label class="explore-ai-opt" id="exploreAiOpt" hidden><input type="checkbox" id="exploreAiOptChk" onchange="_setExploreAiPref(this.checked)"><span>' + _t('exploreAiPlain', '大白话') + '</span></label>'
            + '    <button class="explore-search-btn" id="exploreSearchBtn" onclick="_doExploreSearchUnified()">' + _t('exploreSearch') + '</button>'
            + '    <button class="explore-reset-link" id="exploreResetBtn" onclick="_resetExploreFilters()">' + _t('exploreReset') + '</button>'
            + '  </div>'
            + '</div>'
            + '<div class="explore-section explore-browse-card">'
            + '  <div class="explore-tiles" id="exploreTiles">'
            // 1478：三段式分段控件替代三个折叠标题（手风琴标题显旧，且同时只开一组本就等价于切换）
            + '    <div class="explore-seg" id="exploreSeg" role="tablist">'
            + '      <button type="button" class="explore-seg-btn is-on" role="tab" data-seg="cat" onclick="_exploreSegPick(\'cat\')">' + _t('exploreTileCategory', '类型') + '</button>'
            + '      <button type="button" class="explore-seg-btn" role="tab" data-seg="cont" onclick="_exploreSegPick(\'cont\')">' + _t('exploreTileContinent', '地区') + '</button>'
            + '      <button type="button" class="explore-seg-btn" role="tab" data-seg="lang" onclick="_exploreSegPick(\'lang\')">' + _t('exploreTileLang', '语种') + '</button>'
            + '    </div>'
            + '    <div class="explore-tiles-grid explore-seg-grid" id="exploreTilesCat"></div>'
            + '    <div class="explore-tiles-grid explore-seg-grid" id="exploreTilesContinent" style="display:none"></div>'
            + '    <div class="explore-tiles-grid explore-seg-grid" id="exploreTilesLang" style="display:none"></div>'
            + '  </div>'
            + '  <div class="explore-drill" id="exploreDrill" hidden></div>'
            + '</div>'
            + '<div class="explore-results" id="exploreResults"></div>';

        container.innerHTML = html + _buildConnectivityHTML();

        // 搜索结果持久：本容器原有进行中搜索结果（未点「重置」）→ 迁回新建容器并恢复筛选视图
        if (keepActive && prevResults) {
            var newRes = container.querySelector('#exploreResults');
            if (newRes) newRes.replaceWith(prevResults);
            var newKw = container.querySelector('#exploreKeyword');
            if (newKw) newKw.value = prevKwValue || (_exploreState.keyword || '');
            var langBtn2 = document.getElementById('exploreLangBtn');
            if (langBtn2 && _exploreState.language && typeof _exploreLangMeta === 'function') {
                var lm = _exploreLangMeta(_exploreState.language);
                langBtn2.textContent = lm.emoji + ' ' + _tileLangDisp(_exploreState.language);
            }
            if (_exploreState.view === 'list') {
                var tiles2 = document.getElementById('exploreTiles');
                if (tiles2) tiles2.style.display = 'none';
                if (typeof _renderExploreFilterBar === 'function') _renderExploreFilterBar();
            } else if (_exploreState.view === 'music_genres' && typeof window._exploreOpenMusicGenres === 'function') {
                window._exploreOpenMusicGenres();
            }
        }

        _loadExploreTiles();
        // 分段控件：恢复上次所在的段（默认「类型」）
        try {
            var _seg = localStorage.getItem('brExploreSeg');
            if (_seg && _seg !== 'cat' && typeof window._exploreSegPick === 'function') window._exploreSegPick(_seg);
        } catch (e) {}
        if (typeof window._syncExploreClear === 'function') window._syncExploreClear();
        // AI 按钮的 VIP 锁：渲染后同步一次；登录态变化时再同步
        if (typeof window._syncExploreAiLock === 'function') window._syncExploreAiLock();
        if (!window._brAiLockHooked) {
            window._brAiLockHooked = true;
            document.addEventListener('br:auth-changed', function() {
                if (typeof window._syncExploreAiLock === 'function') window._syncExploreAiLock();
            });
        }
    }

    // 供底部导航「搜索」页调用：渲染到独立的探索页容器
    window.renderExplorePage = function() {
        var container = document.getElementById('pageExplore');
        if (container) _renderExplorePage(container);
    };

    // P2（2026-11-07 插入修正）：「搜索」统一触发 —— AI 选项开启且为 VIP 时走 AI 语义搜索，否则普通搜索
    window._exploreAiPrefOn = function() {
        try {
            if (localStorage.getItem('brExploreAiOpt') !== '1') return false;
        } catch (e) { return false; }
        if ((typeof window.isAISearchEnabled === 'function') && !window.isAISearchEnabled()) return false;
        return !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
    };
    window._doExploreSearchUnified = function() {
        if (window._exploreAiPrefOn() && typeof window._doExploreAISearch === 'function') {
            window._doExploreAISearch();
            return;
        }
        window._doExploreSearch();
    };
    window._setExploreAiPref = function(on) {
        try { localStorage.setItem('brExploreAiOpt', on ? '1' : '0'); } catch (e) {}
        if (typeof window._syncExploreAiLock === 'function') window._syncExploreAiLock();
    };

    // 重置所有探索筛选条件（语言/地区/分类/关键词），并清空结果
    window._resetExploreFilters = function() {
        _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '', view: 'tiles' };
        var _t = window.t || function(k) { return k; };
        var langBtn = document.getElementById('exploreLangBtn');
        if (langBtn) langBtn.textContent = _t('exploreAll');
        var countryBtn = document.getElementById('exploreCountryBtn');
        if (countryBtn) countryBtn.textContent = _t('exploreAll');
        var stateBtn = document.getElementById('exploreStateBtn');
        if (stateBtn) {
            stateBtn.textContent = _t('exploreSelectState');
            stateBtn.classList.add('explore-btn-hidden');
        }
        var catBtn = document.getElementById('exploreCatBtn');
        if (catBtn) catBtn.textContent = _t('exploreAll');
        var kw = document.getElementById('exploreKeyword');
        if (kw) kw.value = '';
        var results = document.getElementById('exploreResults');
        if (results) results.innerHTML = '';
        var overlay = document.querySelector('.explore-overlay');
        if (overlay) overlay.remove();
        document.removeEventListener('click', _closeExplorePicker);
        // 003：回到磁贴墙视图，收起下钻区，恢复磁贴墙显示
        _exploreState.view = 'tiles';
        var drill = document.getElementById('exploreDrill');
        if (drill) { drill.hidden = true; drill.innerHTML = ''; }
        var expTiles = document.getElementById('exploreTiles');
        if (expTiles) expTiles.style.display = '';
        var langRow = document.querySelector('.explore-lang-row');
        if (langRow) langRow.style.display = '';
        var browseCard = document.querySelector('.explore-browse-card');
        if (browseCard) browseCard.classList.remove('explore-list-mode');
    };

    // ============ 003 探索页磁贴墙（大洲/类型/语言 + 大洲→国家两级下钻）============
    // 大洲/类型磁贴的 emoji+渐变与分类页磁贴同语言（category-tiles.js）；labelKey 复用既有 i18n
    var _TILE_CONT_META = [
        { value: 'asia', labelKey: 'contAsia', fb: 'Asia', emoji: '🌏', grad: ['#1565c0', '#64b5f6'] },
        { value: 'europe', labelKey: 'contEurope', fb: 'Europe', emoji: '🌍', grad: ['#6a1b9a', '#ba68c8'] },
        { value: 'africa', labelKey: 'contAfrica', fb: 'Africa', emoji: '🌍', grad: ['#ef6c00', '#ffb74d'] },
        { value: 'north_america', labelKey: 'contNorthAmerica', fb: 'North America', emoji: '🌎', grad: ['#00838f', '#4dd0e1'] },
        { value: 'south_america', labelKey: 'contSouthAmerica', fb: 'South America', emoji: '🌎', grad: ['#2e7d32', '#a5d6a7'] },
        { value: 'oceania', labelKey: 'contOceania', fb: 'Oceania', emoji: '🌏', grad: ['#c62828', '#ef5350'] }
    ];
    var _TILE_CAT_META = [
        { value: 'music_all', labelKey: 'exploreMusic', fb: 'Music', emoji: '🎵', grad: ['#4527a0', '#b39ddb'] },
        { value: 'news', labelKey: 'exploreNews', fb: 'News', emoji: '📰', grad: ['#c62828', '#ef5350'] },
        { value: 'sports', labelKey: 'exploreSports', fb: 'Sports', emoji: '⚽', grad: ['#1b5e20', '#81c784'] },
        { value: 'talk', labelKey: 'exploreTalk', fb: 'Talk', emoji: '💬', grad: ['#ef6c00', '#ffb74d'] },
        { value: 'religious', labelKey: 'exploreReligious', fb: 'Religious', emoji: '🙏', grad: ['#4a148c', '#9575cd'] },
        { value: 'entertainment', labelKey: 'exploreEntertainment', fb: 'Entertainment', emoji: '🎬', grad: ['#303f9f', '#7986cb'] }
    ];
    // 场景磁贴组（原分类页「此刻想听什么」组并入；口径 /explore?category=，整词边界匹配；
    // 不在 /categories 统计口径内 → 无台数徽标；i18n 复用 scene* 键）
    var _TILE_SCENE_META = [
        { value: 'chill',       labelKey: 'sceneChill',       fb: 'Chill',       emoji: '🎧', grad: ['#1565c0', '#64b5f6'] },
        { value: 'ambient',     labelKey: 'sceneAmbient',     fb: 'Ambient',     emoji: '🌙', grad: ['#4527a0', '#9575cd'] },
        { value: 'romantic',    labelKey: 'sceneRomance',     fb: 'Romantic',    emoji: '💞', grad: ['#ad1457', '#f48fb1'] },
        { value: 'vacation',    labelKey: 'sceneVacation',    fb: 'Vacation',    emoji: '🏖️', grad: ['#ef6c00', '#ffd54f'] },
        { value: 'party',       labelKey: 'sceneParty',       fb: 'Party',       emoji: '🎉', grad: ['#7b1fa2', '#ffab40'] },
        { value: 'holiday',     labelKey: 'sceneHoliday',     fb: 'Holiday',     emoji: '🎄', grad: ['#c62828', '#66bb6a'] },
        { value: 'workout',     labelKey: 'sceneWorkout',     fb: 'Workout',     emoji: '🏃', grad: ['#e64a19', '#ffcc80'] },
        { value: 'soft',        labelKey: 'sceneSoft',        fb: 'Soft',        emoji: '🌸', grad: ['#ec407a', '#f8bbd0'] },
        { value: 'meditation',  labelKey: 'sceneMeditation',  fb: 'Meditation',  emoji: '🧘', grad: ['#2e7d32', '#a5d6a7'] },
        { value: 'whitenoise',  labelKey: 'sceneWhiteNoise',  fb: 'White Noise', emoji: '🌊', grad: ['#01579b', '#80deea'] },
        { value: 'sleep',       labelKey: 'sceneSleep',       fb: 'Sleep',       emoji: '😴', grad: ['#283593', '#7986cb'] }
    ];
    // 内容类磁贴组（原分类页「内容类」组并入，去重：新闻/谈话/体育/娱乐/宗教 与类型组重叠，只留新增 6 个；无徽标）
    var _TILE_CONTENT_META = [
        { value: 'economy',    labelKey: 'exploreEconomy', fb: 'Economy', emoji: '💰', grad: ['#b8860b', '#ffca28'] },
        { value: 'technology', labelKey: 'exploreTech',    fb: 'Tech',    emoji: '💻', grad: ['#00838f', '#4dd0e1'] },
        { value: 'culture',    labelKey: 'exploreCulture', fb: 'Culture', emoji: '🎭', grad: ['#ad1457', '#f06292'] },
        { value: 'kids',       labelKey: 'exploreKids',    fb: 'Kids',    emoji: '🧸', grad: ['#e65100', '#ffca28'] },
        { value: 'drama',      labelKey: 'genreDrama',     fb: 'Drama',   emoji: '戏',  grad: ['#6a1b9a', '#ba68c8'] },
        { value: 'general',    labelKey: 'exploreGeneral', fb: 'General', emoji: '📡', grad: ['#263238', '#90a4ae'] }
    ];
    // 音乐流派细分（探索页音乐磁贴二级下钻）：与分类页音乐组小类同源（category-tiles.js），i18n 复用 genre* 键
    var _TILE_MUSIC_GENRES = [
        { value: 'lossless', labelKey: 'genreLossless', fb: 'Hi-Res', emoji: '💎', grad: ['#0d47a1', '#00e5ff'] },
        { value: 'rock', labelKey: 'genreRock', fb: 'Rock', emoji: '🎸', grad: ['#d32f2f', '#f06292'] },
        { value: 'classical', labelKey: 'genreClassical', fb: 'Classical', emoji: '🎻', grad: ['#4a148c', '#7e57c2'] },
        { value: 'pop', labelKey: 'genrePop', fb: 'Pop', emoji: '🎤', grad: ['#e91e63', '#ff80ab'] },
        { value: 'blues', labelKey: 'genreBlues', fb: 'Blues', emoji: '🎷', grad: ['#1565c0', '#64b5f6'] },
        { value: 'oldies', labelKey: 'genreOldies', fb: 'Oldies', emoji: '📻', grad: ['#6d4c41', '#bcaaa4'] },
        { value: 'instrumental', labelKey: 'genreInstrumental', fb: 'Instrumental', emoji: '🎹', grad: ['#00897b', '#4db6ac'] },
        { value: 'jazz', labelKey: 'genreJazz', fb: 'Jazz', emoji: '🎺', grad: ['#ef6c00', '#ffb74d'] }
    ];
    var _TILE_MUSIC_GENRE_BY_VALUE = {};
    _TILE_MUSIC_GENRES.forEach(function(m) { _TILE_MUSIC_GENRE_BY_VALUE[m.value] = m; });
    // 语言磁贴：ISO 码 ↔ 服务端 /languages 的 name（英文键）↔ 原生名展示
    var _TILE_LANG_PAIRS = [
        { code: 'zh', server: 'chinese', disp: '中文' },
        { code: 'en', server: 'english', disp: 'English' },
        { code: 'ja', server: 'japanese', disp: '日本語' },
        { code: 'ko', server: 'korean', disp: '한국어' },
        { code: 'fr', server: 'french', disp: 'Français' },
        { code: 'de', server: 'german', disp: 'Deutsch' },
        { code: 'es', server: 'spanish', disp: 'Español' },
        { code: 'pt', server: 'portuguese', disp: 'Português' },
        { code: 'it', server: 'italian', disp: 'Italiano' },
        { code: 'ru', server: 'russian', disp: 'Русский' },
        { code: 'ar', server: 'arabic', disp: 'العربية' },
        { code: 'hi', server: 'hindi', disp: 'हिन्दी' },
        { code: 'tr', server: 'turkish', disp: 'Türkçe' },
        { code: 'id', server: 'indonesian', disp: 'Bahasa' },
        { code: 'ms', server: 'malay', disp: 'Melayu' },
        { code: 'th', server: 'thai', disp: 'ไทย' },
        { code: 'vi', server: 'vietnamese', disp: 'Tiếng Việt' },
        { code: 'fa', server: 'persian', disp: 'فارسی' },
        { code: 'el', server: 'greek', disp: 'Ελληνικά' },
        { code: 'nl', server: 'dutch', disp: 'Nederlands' },
        { code: 'pl', server: 'polish', disp: 'Polski' },
        { code: 'ro', server: 'romanian', disp: 'Română' },
        { code: 'sr', server: 'serbian', disp: 'Српски' },
        { code: 'ne', server: 'nepali', disp: 'नेपाली' },
        { code: 'da', server: 'danish', disp: 'Dansk' },
        { code: 'sk', server: 'slovak', disp: 'Slovenčina' },
        { code: 'ak', server: 'akan', disp: 'Akan' },
        { code: 'ny', server: 'chichewa', disp: 'Chichewa' },
        { code: 'sw', server: 'swahili', disp: 'Kiswahili' }
    ];
    var _TILE_LANG_BY_CODE = {};
    var _TILE_LANG_BY_SERVER = {};
    _TILE_LANG_PAIRS.forEach(function(pr) {
        _TILE_LANG_BY_CODE[pr.code] = pr;
        _TILE_LANG_BY_SERVER[pr.server] = pr;
    });
    function _tileLangDisp(codeOrServer) {
        var pr = _TILE_LANG_BY_CODE[codeOrServer] || _TILE_LANG_BY_SERVER[codeOrServer];
        if (!pr) return String(codeOrServer).replace(/^./, function(c) { return c.toUpperCase(); });
        // EN 界面：用 exonym（中文 → Chinese、日本語 → Japanese...）；其它界面原生名
        try {
            if (window.LanguagePrefs && window.LanguagePrefs.uiLang() === 'en') {
                var ex = window.LanguagePrefs.enNameOf(pr.server);
                if (ex) return ex;
            }
        } catch (e) {}
        return pr.disp;
    }

    // 语言磁贴图标：特色字符 + 渐变（自旧分类页表独立保存——category-tiles.js 已于导航重构删除，
    // 原全局语种图标表随之丢失，全部语种曾退回 🗣 灰底）；未收录语种退回名称首字母 + 灰底
    // 服务端 /languages 返回 ISO-2 码（en/es/zh...），磁贴 value 用 radio-browser 英文码（english/spanish...），需归一化
    var _LANG_TILE_META = {
        chinese: { ch: '文', grad: ['#e74c3c', '#f39c12'] },
        english: { ch: 'A', grad: ['#2c3e50', '#3498db'] },
        japanese: { ch: 'あ', grad: ['#c2185b', '#f06292'] },
        korean: { ch: '가', grad: ['#1565c0', '#26c6da'] },
        french: { ch: 'ç', grad: ['#283593', '#5c6bc0'] },
        german: { ch: 'ß', grad: ['#37474f', '#78909f'] },
        spanish: { ch: 'ñ', grad: ['#e65100', '#ffb300'] },
        portuguese: { ch: 'ã', grad: ['#1b5e20', '#66bb6a'] },
        italian: { ch: 'è', grad: ['#b71c1c', '#43a047'] },
        russian: { ch: 'Я', grad: ['#880e4f', '#f44336'] },
        arabic: { ch: 'ع', grad: ['#004d40', '#009688'] },
        persian: { ch: 'پ', grad: ['#00695c', '#26a68a'] },
        vietnamese: { ch: 'ệ', grad: ['#b71c1c', '#ef5350'] },
        thai: { ch: 'ท', grad: ['#6a1b9a', '#ba68c8'] },
        greek: { ch: 'Ω', grad: ['#0277bd', '#4fc3f7'] },
        dutch: { ch: 'e', grad: ['#f57c00', '#ffb74d'] },
        polish: { ch: 'ł', grad: ['#4527a0', '#9fa8da'] },
        romanian: { ch: 'ă', grad: ['#1a237e', '#7986cb'] },
        hindi: { ch: 'ह', grad: ['#ef6c00', '#ffca28'] },
        serbian: { ch: 'Ћ', grad: ['#b71c1c', '#ef9a9a'] },
        tamil: { ch: 'த', grad: ['#7b1fa2', '#ce93d8'] },
        turkish: { ch: 'ğ', grad: ['#c62828', '#ff7043'] },
        ukrainian: { ch: 'ї', grad: ['#0d47a1', '#64b5f6'] },
        hungarian: { ch: 'ő', grad: ['#33691e', '#aed581'] },
        indonesian: { ch: 'B', grad: ['#d84315', '#ff8a65'] },
        czech: { ch: 'ř', grad: ['#455a64', '#90caf9'] },
        croatian: { ch: 'ć', grad: ['#880e4f', '#d81b60'] },
        bulgarian: { ch: 'ъ', grad: ['#006064', '#4dd0e1'] },
        bosnian: { ch: 'ž', grad: ['#5d4037', '#a1887f'] },
        nepali: { ch: 'न', grad: ['#ad1457', '#f48fb1'] },
        danish: { ch: 'ø', grad: ['#5e35b1', '#b39ddb'] },
        slovak: { ch: 'ľ', grad: ['#f9a825', '#ffe082'] },
        akan: { ch: 'ɛ', grad: ['#00695c', '#f57f17'] },
        chichewa: { ch: 'C', grad: ['#1b5e20', '#f9a825'] },
        swahili: { ch: 'K', grad: ['#1a237e', '#2e7d32'] },
        malay: { ch: 'M', grad: ['#00695c', '#c0ca33'] }
    };
    // 本语种书写的「你好」问候语：作语言磁贴副标题（原生文字，非 UI 文案，无需 i18n）
    var _LANG_GREET = {
        chinese: '你好', english: 'Hello', japanese: 'こんにちは', korean: '안녕하세요',
        french: 'Bonjour', german: 'Hallo', spanish: 'Hola', portuguese: 'Olá',
        italian: 'Ciao', russian: 'Привет', arabic: 'مرحبا', persian: 'سلام',
        vietnamese: 'Xin chào', thai: 'สวัสดี', greek: 'Γειά', dutch: 'Hoi',
        polish: 'Cześć', romanian: 'Salut', hindi: 'नमस्ते', serbian: 'Здраво',
        tamil: 'வணக்கம்', turkish: 'Merhaba', ukrainian: 'Привіт', hungarian: 'Szia',
        indonesian: 'Halo', czech: 'Ahoj', croatian: 'Bok', bulgarian: 'Здраво',
        bosnian: 'Zdravo', nepali: 'नमस्ते', danish: 'Hej', slovak: 'Ahoj',
        akan: 'Maakye', chichewa: 'Moni', swahili: 'Habari', malay: 'Hai'
    };
    var _LANG_ISO2_TO_SERVER = {
        zh: 'chinese', en: 'english', ja: 'japanese', ko: 'korean', fr: 'french',
        de: 'german', es: 'spanish', pt: 'portuguese', it: 'italian', ru: 'russian',
        ar: 'arabic', fa: 'persian', vi: 'vietnamese', th: 'thai', el: 'greek',
        nl: 'dutch', pl: 'polish', ro: 'romanian', hi: 'hindi', sr: 'serbian',
        ta: 'tamil', tr: 'turkish', uk: 'ukrainian', hu: 'hungarian', id: 'indonesian',
        cs: 'czech', hr: 'croatian', bg: 'bulgarian', bs: 'bosnian', ak: 'akan', sw: 'swahili',
        ne: 'nepali', da: 'danish', sk: 'slovak', spa: 'spanish', ny: 'chichewa'
    };
    function _langServerName(code) {
        var pr = _TILE_LANG_BY_CODE[code] || _TILE_LANG_BY_SERVER[code];
        if (pr) return pr.server;
        return _LANG_ISO2_TO_SERVER[code] || code;
    }
    function _exploreLangMeta(code) {
        var m = _LANG_TILE_META[_langServerName(code)];
        if (m) return { emoji: m.ch, grad: m.grad, glyph: true };
        var first = String(_tileLangDisp(code)).charAt(0).toUpperCase();
        return { emoji: first || '🗣', grad: ['#37474f', '#90a4ae'], glyph: !!first };
    }
    // 问候语真实像素宽度测量（供 CSS 反算字号）：canvas 在系统字体栈 700 100px 下测宽，与 span 渲染一致。
    // 返回 100px 基准下的宽度数值（无单位），CSS 用 min() 兼顾「短词跟随档位」与「长词缩小不撑大图标」。
    var _greetMeasureCanvas = null;
    function _greetWidth100(g) {
        try {
            if (!_greetMeasureCanvas) {
                _greetMeasureCanvas = document.createElement('canvas');
            }
            var ctx = _greetMeasureCanvas.getContext('2d');
            ctx.font = '700 100px -apple-system, "system-ui", "Segoe UI", "Microsoft YaHei", sans-serif';
            return Math.ceil(ctx.measureText(g).width);
        } catch (e) {
            return 234; // 兜底：按拉丁短词宽度，CSS 会截到 11px 上限
        }
    }
    function _langGreet(code) {
        return _LANG_GREET[_langServerName(code)] || _LANG_GREET[code] || null;
    }

    function _exploreTileBtn(meta, total, onclickAttr, delayMs, rawLabel) {
        var _t = window.t || function(k, fb) { return fb || k; };
        var label = (rawLabel != null && rawLabel !== '') ? rawLabel : _t(meta.labelKey, meta.fb);
        var badge = total ? total.toLocaleString('en-US') + ' ' + _t('stationUnit', '台') : '';
        return '<button class="explore-tile" style="--tile-grad: linear-gradient(135deg, ' + meta.grad[0] + ' 0%, ' + meta.grad[1] + ' 100%); animation-delay:' + delayMs + 'ms" ' + onclickAttr + '>'
            + '<span class="explore-tile-icon">' + meta.emoji + '</span>'
            + '<span class="explore-tile-name">' + _escapeHtml(label) + '</span>'
            + (badge ? '<span class="explore-tile-badge">' + badge + '</span>' : '')
            + '</button>';
    }

    // 磁贴墙 API 缓存（模块级，跨探索页进出存活）：url → {t, data}
    // TTL 30 分钟（台数数据变化慢）；过期先渲染旧数据再后台刷新（stale-while-revalidate）；空结果不缓存
    var _exploreApiCache = {};
    var _EXPLORE_API_TTL = 30 * 60 * 1000;
    function _exploreApiBase() {
        return (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
    }
    function _exploreFetchTtl(url, render) {
        var now = Date.now();
        var hit = _exploreApiCache[url];
        if (hit && now - hit.t < _EXPLORE_API_TTL) { render(hit.data); return; }
        if (hit) render(hit.data);
        fetch(_exploreApiBase() + url)
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(data) {
                if (data && data.data && data.data.length) {
                    _exploreApiCache[url] = { t: Date.now(), data: data };
                    render(data);
                } else if (!hit) {
                    render(null);
                }
            })
            .catch(function() { if (!hit) render(null); });
    }

    function _loadExploreTiles() {
        if (!document.getElementById('exploreTiles')) return;
        function hideGroup(id) {
            var el = document.getElementById(id);
            if (!el) return;
            el.style.display = 'none';
            var key = (id === 'exploreTilesCat') ? 'cat' : (id === 'exploreTilesContinent' ? 'cont' : 'lang');
            window.__exploreSegEmpty = window.__exploreSegEmpty || {};
            window.__exploreSegEmpty[key] = true;
            var b = document.querySelector('.explore-seg-btn[data-seg="' + key + '"]');
            if (b) { b.disabled = true; b.style.opacity = '.35'; }
        }
        // 大洲组
        _exploreFetchTtl('/continents', function(j) {
            var rows = (j && j.data) || [];
            if (!rows.length) { hideGroup('exploreTilesContinent'); return; }
            document.getElementById('exploreTilesContinent').innerHTML = rows.map(function(d, i) {
                var meta = _TILE_CONT_META.filter(function(m) { return m.value === d.continent; })[0];
                if (!meta) return '';
                return _exploreTileBtn(meta, d.total, 'onclick="_exploreTileContinent(\'' + d.continent + '\')"', i * 30);
            }).join('');
        });
        // 类型组
        _exploreFetchTtl('/categories', function(j) {
            var rows = (j && j.data) || [];
            if (!rows.length) { hideGroup('exploreTilesCat'); return; }
            // 类型组：基础 6 类 + 原内容组 6 类（财经/科技/文化/儿童/戏韵/综合）+ 场景 11 枚（2026-11-07 用户指定并入本组）
            var catTiles = _TILE_CAT_META.concat(_TILE_CONTENT_META).map(function(meta, i) {
                var dd = rows.filter(function(r) { return r.category === meta.value; })[0];
                return _exploreTileBtn(meta, dd ? dd.total : 0, 'onclick="_exploreTileCat(\'' + meta.value + '\')"', i * 30);
            });
            _TILE_SCENE_META.forEach(function(meta) {
                catTiles.push(_exploreTileBtn(meta, 0, 'onclick="_exploreTileCat(\'' + meta.value + '\')"', catTiles.length * 30));
            });
            document.getElementById('exploreTilesCat').innerHTML = catTiles.join('');
            // 不在 /categories 统计口径内的磁贴（内容组 6 + 场景组 11）→ 台数走 /explore?category=…&limit=1 后台补齐徽标
            // （与类型/大洲/语种磁贴统一口径；请求失败或 0 台则不显示，不编数字）；点击走 _exploreTileCat 统一筛选
            // 必须在 DOM 就位后启动：_exploreFetchTtl 命中 30min 缓存会同步渲染，
            // 若在 innerHTML 前启动，徽标会贴到旧节点上随即被赋值清掉（表现为再次进探索页徽标消失）
            var _rowCats = {};
            rows.forEach(function(r) { _rowCats[r.category] = true; });
            _TILE_CONTENT_META.concat(_TILE_SCENE_META).forEach(function(meta) {
                if (_rowCats[meta.value]) return;
                _exploreFetchTtl('/explore?category=' + meta.value + '&limit=1', function (j) {
                    var total = (j && typeof j.total === 'number') ? j.total : 0;
                    if (!total) return;
                    var host = document.getElementById('exploreTilesCat');
                    if (!host) return;
                    var _t = window.t || function (k, fb) { return fb || k; };
                    var btns = host.querySelectorAll('.explore-tile');
                    for (var b = 0; b < btns.length; b++) {
                        if ((btns[b].getAttribute('onclick') || '').indexOf("'" + meta.value + "'") === -1) continue;
                        if (btns[b].querySelector('.explore-tile-badge')) break;
                        var bd = document.createElement('span');
                        bd.className = 'explore-tile-badge';
                        bd.textContent = total.toLocaleString('en-US') + ' ' + _t('stationUnit', '台');
                        btns[b].appendChild(bd);
                        break;
                    }
                });
            });
        });
        // 语种组：24 枚（按台数降序），并强制保留日/韩/俄/阿与非洲台数前二（Akan / Chichewa）。
        // /languages 只能按全球台数截断，韩语和两种非洲语常落在 Top 40 之外，故补取缺项后统一选 24 枚。
        _exploreFetchTtl('/languages?limit=40', function(j) {
            var _t = window.t || function(k, fb) { return fb || k; };
            var rows = (j && j.data) || [];
            if (!rows.length) { hideGroup('exploreTilesLang'); return; }
            var LANG_TILE_TOTAL = 24;
            var MUST_INCLUDE = [
                { server: 'japanese', code: 'ja' }, { server: 'korean', code: 'ko' },
                { server: 'russian', code: 'ru' }, { server: 'arabic', code: 'ar' },
                { server: 'akan', code: 'ak' }, { server: 'chichewa', code: 'ny' }
            ];
            function _uniqueLangRows(list) {
                var map = {};
                (list || []).forEach(function(d) {
                    if (!d) return;
                    var key = _langServerName(d.code || d.name || '');
                    var total = Number(d.total) || 0;
                    if (!key || (!total && d.total !== 0)) return;
                    if (!map[key] || total > map[key].total) {
                        var pair = _TILE_LANG_BY_SERVER[key] || _TILE_LANG_BY_CODE[d.code] || {};
                        map[key] = { code: d.code || pair.code || key, name: key, total: total };
                    }
                });
                return Object.keys(map).map(function(k) { return map[k]; });
            }
            function _paintLangTiles(sourceRows) {
                var unique = _uniqueLangRows(sourceRows).sort(function(a, b) { return b.total - a.total; });
                var byName = {};
                unique.forEach(function(d) { byName[d.name] = d; });
                var chosen = unique.slice(0, LANG_TILE_TOTAL);
                // 必含项缺失时替换最低的普通项；即使统计请求失败也保留入口（台数暂记 0）。
                MUST_INCLUDE.forEach(function(req) {
                    var exists = false;
                    chosen.forEach(function(d) { if (d.name === req.server) exists = true; });
                    if (exists) return;
                    var row = byName[req.server] || { code: req.code, name: req.server, total: 0 };
                    if (chosen.length < LANG_TILE_TOTAL) { chosen.push(row); return; }
                    for (var ri = chosen.length - 1; ri >= 0; ri--) {
                        var lowName = _langServerName(chosen[ri].code);
                        var protectedLow = false;
                        MUST_INCLUDE.forEach(function(mi) { if (mi.server === lowName) protectedLow = true; });
                        if (!protectedLow) { chosen[ri] = row; break; }
                    }
                });
                chosen.sort(function(a, b) { return b.total - a.total; });
                var langTiles = chosen.map(function(d, i) {
                    var key = _langServerName(d.code);      // en → english（服务端 /stations 语种筛选用的口径）
                    var meta = _exploreLangMeta(key);
                    var greet = _langGreet(key) || meta.emoji;
                    var badge = d.total ? d.total.toLocaleString('en-US') + ' ' + _t('stationUnit', '台') : '';
                    return '<button class="explore-tile" style="--tile-grad: linear-gradient(135deg, '
                            + meta.grad[0] + ' 0%, ' + meta.grad[1] + ' 100%); animation-delay:' + (i * 30) + 'ms" '
                            + 'onclick="_exploreTileLang(\'' + key + '\')">'
                        + '<span class="explore-tile-icon explore-lang-greet" style="--greet-w100:' + _greetWidth100(greet) + '">'
                            + _escapeHtml(greet) + '</span>'
                        + '<span class="explore-tile-name">' + _escapeHtml(_tileLangDisp(key)) + '</span>'
                        + (badge ? '<span class="explore-tile-badge">' + badge + '</span>' : '')
                        + '</button>';
                });
                document.getElementById('exploreTilesLang').innerHTML = langTiles.join('');
            }

            var missing = MUST_INCLUDE.filter(function(req) {
                return !rows.some(function(d) { return _langServerName(d.code || d.name || '') === req.server; });
            });
            if (!missing.length) { _paintLangTiles(rows); return; }
            var apiBase = _exploreApiBase();
            Promise.all(missing.map(function(req) {
                return fetch(apiBase + '/explore?language=' + encodeURIComponent(req.server) + '&limit=1&offset=0')
                    .then(function(r) { return r.ok ? r.json() : null; })
                    .then(function(d) { return { code: req.code, name: req.server, total: Number(d && d.total) || 0 }; })
                    .catch(function() { return { code: req.code, name: req.server, total: 0 }; });
            })).then(function(extra) { _paintLangTiles(rows.concat(extra)); });
        });
    }

    // 语种磁贴 → 直接按语种筛出电台列表（口径同 _selectLang）
    window._exploreTileLang = function (code) {
        _exploreState.language = code || '';
        _exploreState.category = '';
        _exploreState.continent = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.view = 'list';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        var drill = document.getElementById('exploreDrill');
        if (drill) { drill.hidden = true; drill.innerHTML = ''; }
        if (typeof _renderExploreFilterBar === 'function') _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };

    // 大洲磁贴 → 国家视图（两级下钻第一级）
    var _countryTileRows = [];
    window._exploreTileContinent = function(cont) {
        _exploreState.view = 'countries';
        _exploreState.continent = cont;
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.category = '';
        _exploreState.language = '';
        var m = _TILE_CONT_META.filter(function(x) { return x.value === cont; })[0];
        var _t = window.t || function(k, fb) { return fb || k; };
        var drill = document.getElementById('exploreDrill');
        drill.hidden = false;
        drill.innerHTML = '<div class="explore-drill-view">'
            + '<div class="explore-drill-head">'
            + '  <button class="explore-chip explore-chip-back" onclick="_exploreBackToTiles()">← ' + _t('exploreTileBack', '磁贴') + '</button>'
            + '  <span class="explore-drill-title">' + (m ? m.emoji + ' ' + _t(m.labelKey, m.fb) : cont) + '</span>'
            + '</div>'
            + '<div class="explore-country-search"><input id="exploreCountryTileSearch" placeholder="' + _t('exploreCountrySearchPh', '搜索国家（中/英名）...') + '" oninput="_filterCountryTiles(this.value)"></div>'
            + '<div class="country-tiles" id="countryTiles">' + _t('exploreLoading', '加载中...') + '</div>'
            + '</div>';
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        fetch(apiBase + '/countries?continent=' + encodeURIComponent(cont))
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(j) {
                _countryTileRows = _mergeCountryRows((j && j.data) || []);
                _renderCountryTilesGrid('');
            })
            .catch(function() {
                _countryTileRows = [];
                _renderCountryTilesGrid('');
            });
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
    };

    // 国家行去重合并（同 picker 的口径：码值大写归并、剔除 XX/无名行、台数累加、降序）
    function _mergeCountryRows(rows) {
        var map = {};
        var out = [];
        rows.forEach(function(c) {
            var key = String(c.countrycode || '').toUpperCase();
            if (!key || key === 'XX' || !(c.country || c.countrycode)) return;
            var it = map[key];
            if (!it) { it = { countrycode: key, country: c.country, total: 0 }; map[key] = it; out.push(it); }
            it.total += c.total || 0;
        });
        out.sort(function(a, b) { return b.total - a.total; });
        return out;
    }

    function _renderCountryTilesGrid(filter) {
        var el = document.getElementById('countryTiles');
        if (!el) return;
        var _t = window.t || function(k, fb) { return fb || k; };
        var f = String(filter || '').trim().toLowerCase();
        var cNames = (window.t ? window.t('countryNames') : {}) || {};
        var rows = _countryTileRows.filter(function(c) {
            if (!f) return true;
            var raw = String(c.country || '').toLowerCase();
            var tr = String(cNames[String(c.countrycode).toUpperCase()] || '').toLowerCase();
            return raw.indexOf(f) >= 0 || c.countrycode.toLowerCase().indexOf(f) >= 0 || tr.indexOf(f) >= 0;
        });
        if (!rows.length) {
            el.innerHTML = '<div class="explore-empty">' + _t('exploreNoResults', '没有匹配的国家') + '</div>';
            return;
        }
        el.innerHTML = rows.map(function(c) {
            var name = cNames[String(c.countrycode).toUpperCase()] || c.country;
            var flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(c.countrycode) : '';
            var encName = encodeURIComponent(c.country).replace(/'/g, '%27');
            return '<button class="country-tile" onclick="_exploreCountryPick(\'' + encodeURIComponent(c.countrycode) + '\',\'' + encName + '\')">'
                + '<span class="country-tile-flag">' + flag + '</span>'
                + '<span class="country-tile-name">' + _escapeHtml(name) + '</span>'
                + '<span class="country-tile-count">' + c.total.toLocaleString('en-US') + '</span>'
                + '</button>';
        }).join('');
    }
    window._filterCountryTiles = function(val) { _renderCountryTilesGrid(val); };

    // 点国家磁贴 → 有省州数据（≥3 个有效省/州）先下钻省州层，否则直进该国电台列表
    var _stateDrillRows = [];
    window._exploreCountryPick = function(code, name) {
        var cc = decodeURIComponent(code);
        var cname = name ? decodeURIComponent(name) : null;
        _exploreState.country = cc;
        _exploreState.countryName = cname;
        _exploreState.state = null;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        fetch(apiBase + '/states?country=' + encodeURIComponent(cc))
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(j) {
                // 清洗口径同旧版省州 picker：剔除 other/xx/none/无 等脏值，要求台数 > 0
                var rows = ((j && j.data) || []).filter(function(st) {
                    var n = String(st.state || '').trim().toLowerCase();
                    return n && n !== 'other' && n !== 'others' && n !== 'xx' && n !== '??' && n !== 'none' && n !== '\u65e0' && (st.total || 0) > 0;
                }).sort(function(a, b) { return (b.total || 0) - (a.total || 0); });
                if (rows.length >= 3) _renderStateDrillView(cc, cname, rows);
                else _exploreCountryToList();
            })
            .catch(function() { _exploreCountryToList(); });
    };

    // 省州层：国家 → 省/州磁贴（复用国家磁贴样式；首行「全国」；全部展示，搜索框过滤）
    function _renderStateDrillView(cc, cname, rows) {
        _stateDrillRows = rows;
        _exploreState.view = 'states';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        _renderStateTilesGrid('');
    }

    function _renderStateTilesGrid(filter) {
        var drill = document.getElementById('exploreDrill');
        if (!drill) return;
        var _t = window.t || function(k, fb) { return fb || k; };
        var cc = _exploreState.country, cname = _exploreState.countryName;
        var cTotal = 0;
        _countryTileRows.forEach(function(c) { if (c.countrycode === cc) cTotal = c.total || 0; });
        var sNames = _t('stateNames') || {};
        var stateName = function(st) { return sNames[st] || sNames[String(st).toLowerCase()] || st; };
        var enc = function(v) { return encodeURIComponent(v).replace(/'/g, '%27'); };
        var f = String(filter || '').trim().toLowerCase();
        var rows = _stateDrillRows.filter(function(st) {
            if (!f) return true;
            var raw = String(st.state || '').toLowerCase(), tr = String(stateName(st.state)).toLowerCase();
            return raw.indexOf(f) >= 0 || tr.indexOf(f) >= 0;
        });
        drill.hidden = false;
        var html = '<div class="explore-drill-view">'
            + '<div class="explore-drill-head">'
            + '<button class="explore-chip explore-chip-back" onclick="_exploreBackToCountries()">\u2190 ' + _t('exploreTileCountries', '\u56fd\u5bb6') + '</button>'
            + '<span class="explore-drill-title">\ud83d\udccd ' + _escapeHtml(cname || cc) + '</span>'
            + '</div>'
            + '<div class="explore-country-search"><input id="exploreStateTileSearch" placeholder="' + _t('exploreStateSearchPh', '\u641c\u7d22\u7701 / \u5dde...') + '" oninput="_filterStateTiles(this.value)"></div>'
            + '<div class="country-tiles" id="stateTiles">'
            + '<button class="country-tile" onclick="_exploreStatePick(\'' + enc(cc) + '\',\'\')">'
            + '<span class="country-tile-name">' + _t('exploreStateNation', '\u5168\u56fd') + '</span>'
            + (cTotal ? '<span class="country-tile-count">' + cTotal.toLocaleString('en-US') + '</span>' : '')
            + '</button>';
        if (rows.length) {
            html += rows.map(function(st) {
                return '<button class="country-tile" onclick="_exploreStatePick(\'' + enc(cc) + '\',\'' + enc(st.state) + '\')">'
                    + '<span class="country-tile-name">' + _escapeHtml(stateName(st.state)) + '</span>'
                    + '<span class="country-tile-count">' + (st.total || 0).toLocaleString('en-US') + '</span>'
                    + '</button>';
            }).join('');
        } else {
            html += '<div class="explore-empty">' + _t('exploreNoResults', '\u6ca1\u6709\u5339\u914d\u7684\u7701 / \u5dde') + '</div>';
        }
        html += '</div></div>';
        drill.innerHTML = html;
    }
    window._filterStateTiles = function(val) { _renderStateTilesGrid(val); };

    // 回国家层：按当前大洲重渲国家磁贴
    window._exploreBackToCountries = function() {
        if (typeof window._exploreTileContinent === 'function' && _exploreState.continent) {
            window._exploreTileContinent(_exploreState.continent);
        } else if (typeof window._exploreBackToTiles === 'function') {
            window._exploreBackToTiles();
        }
    };
    // 列表视图逐级回退：省/州已选 → 重入该国省州层（换省/州）；仅国家 → 国家层；否则 → 磁贴墙
    window._exploreBackFromList = function() {
        if (_exploreState.state || _exploreState.country) {
            var cc = _exploreState.country;
            var cn = _exploreState.countryName || cc;
            window._exploreCountryPick(encodeURIComponent(cc), encodeURIComponent(cn));
            return;
        }
        if (typeof window._exploreBackToTiles === 'function') window._exploreBackToTiles();
    };

    // 点省州磁贴（空 = 全国）→ 电台列表 + 组合筛选条
    window._exploreStatePick = function(code, stateName) {
        _exploreState.country = decodeURIComponent(code);
        _exploreState.state = stateName ? decodeURIComponent(stateName) : null;
        _exploreCountryToList();
    };

    // 直进该国电台列表（国家磁贴无省州数据 / 点「全国」共用）
    function _exploreCountryToList() {
        _exploreState.view = 'list';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };

    // 类型/语言磁贴 → 电台列表 + 组合筛选条
    window._exploreTileCat = function(cat) {
        // 音乐磁贴 → 先下钻「音乐流派」层，选具体流派才进列表
        if (cat === 'music_all') {
            window._exploreOpenMusicGenres();
            return;
        }
        _exploreState.category = cat;
        _exploreState.language = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.continent = '';
        _exploreState.view = 'list';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };
    window._exploreTileLang = function(serverName, isoCode) {
        _exploreState.language = serverName;
        _exploreState.category = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.continent = '';
        _exploreState.view = 'list';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };

    // 音乐磁贴 → 音乐流派层（二级下钻：磁贴 → 流派 → 列表）；台数取 /categories（已扩展流派档）
    window._exploreOpenMusicGenres = function() {
        _exploreState.view = 'music_genres';
        _exploreState.category = '';
        _exploreState.language = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.continent = '';
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = 'none';
        var results = document.getElementById('exploreResults');
        if (results) results.innerHTML = '';
        var drill = document.getElementById('exploreDrill');
        if (!drill) return;
        var _t = window.t || function(k, fb) { return fb || k; };
        drill.hidden = false;
        drill.innerHTML = '<div class="explore-drill-view">'
            + '<div class="explore-drill-head">'
            + '  <button class="explore-chip explore-chip-back" onclick="_exploreBackToTiles()">← ' + _t('exploreTileBack', '磁贴') + '</button>'
            + '  <span class="explore-drill-title">🎵 ' + _t('exploreMusicGenres', '音乐类型') + '</span>'
            + '</div>'
            + '<div class="explore-tiles-grid" id="musicGenreTiles">' + _t('exploreLoading', '加载中...') + '</div>'
            + '</div>';
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        fetch(apiBase + '/categories')
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(j) {
                var grid = document.getElementById('musicGenreTiles');
                if (!grid) return;
                var counts = {};
                ((j && j.data) || []).forEach(function(d) { counts[d.category] = d.total || 0; });
                grid.innerHTML = _TILE_MUSIC_GENRES.map(function(meta, i) {
                    return _exploreTileBtn(meta, counts[meta.value] || 0, 'onclick="_exploreGenrePick(\'' + meta.value + '\')"', i * 30);
                }).join('');
            })
            .catch(function() {
                var grid = document.getElementById('musicGenreTiles');
                if (!grid) return;
                grid.innerHTML = _TILE_MUSIC_GENRES.map(function(meta, i) {
                    return _exploreTileBtn(meta, 0, 'onclick="_exploreGenrePick(\'' + meta.value + '\')"', i * 30);
                }).join('');
            });
    };

    // 流派磁贴 → 该流派电台列表（热播前 200，服务端 hot 排序）
    window._exploreGenrePick = function(genre) {
        _exploreState.category = genre;
        _exploreState.language = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        _exploreState.continent = '';
        _exploreState.view = 'list';
        _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };

    // 电台列表视图顶部的组合筛选条（chips 可单独摘除，地区/语言下拉复用既有 picker overlay）
    window._renderExploreFilterBar = function() {
        var drill = document.getElementById('exploreDrill');
        if (!drill || _exploreState.view !== 'list') return;
        var _t = window.t || function(k, fb) { return fb || k; };
        var cNames = (window.t ? window.t('countryNames') : {}) || {};
        var chips = '';
        if (_exploreState.category) {
            var cm = _TILE_CAT_META.filter(function(m) { return m.value === _exploreState.category; })[0] || _TILE_MUSIC_GENRE_BY_VALUE[_exploreState.category] || null;
            var cLabel = cm ? _t(cm.labelKey, cm.fb) : _exploreState.category;
            chips += '<button class="explore-chip explore-chip-active" onclick="_exploreChipClear(\'cat\')">' + (cm ? cm.emoji + ' ' : '') + _escapeHtml(cLabel) + ' ✕</button>';
        }
        if (_exploreState.language) {
            chips += '<button class="explore-chip explore-chip-active" onclick="_exploreChipClear(\'lang\')">' + _exploreLangMeta(_exploreState.language).emoji + ' ' + _escapeHtml(_tileLangDisp(_exploreState.language)) + ' ✕</button>';
        }
        if (_exploreState.country) {
            var disp = cNames[String(_exploreState.country).toUpperCase()] || _exploreState.countryName || _exploreState.country;
            chips += '<button class="explore-chip explore-chip-active" onclick="_exploreChipClear(\'country\')">📍 ' + _escapeHtml(disp) + ' ✕</button>';
        } else if (_exploreState.continent) {
            var ctm = _TILE_CONT_META.filter(function(m) { return m.value === _exploreState.continent; })[0];
            chips += '<button class="explore-chip explore-chip-active" onclick="_exploreChipClear(\'continent\')">' + (ctm ? ctm.emoji + ' ' : '') + _escapeHtml(ctm ? _t(ctm.labelKey, ctm.fb) : _exploreState.continent) + ' ✕</button>';
        }
        if (_exploreState.state) {
            chips += '<button class="explore-chip explore-chip-active" onclick="_exploreChipClear(\'state\')">🏙 ' + _escapeHtml(_exploreState.state) + ' ✕</button>';
        }
        // 逐级回退：省/州已选 → 省州层；仅国家 → 国家层；否则 → 磁贴墙（筛选条不再保留语言/地区下拉，重选走回退路径）
        var backChip;
        if (_exploreState.state) {
            backChip = '<button class="explore-chip explore-chip-back" onclick="_exploreBackFromList()">← ' + _t('exploreStateDrillLabel', '省 / 州') + '</button>';
        } else if (_exploreState.country) {
            backChip = '<button class="explore-chip explore-chip-back" onclick="_exploreBackFromList()">← ' + _t('exploreTileCountries', '国家') + '</button>';
        } else if (_TILE_MUSIC_GENRE_BY_VALUE[_exploreState.category]) {
            backChip = '<button class="explore-chip explore-chip-back" onclick="_exploreOpenMusicGenres()">← ' + _t('exploreMusicGenres', '音乐类型') + '</button>';
        } else {
            backChip = '<button class="explore-chip explore-chip-back" onclick="_exploreBackToTiles()">← ' + _t('exploreTileBack', '磁贴') + '</button>';
        }
        drill.hidden = false;
        drill.innerHTML = '<div class="explore-filterbar">'
            + backChip
            + chips
            + '</div>';
        // 进入结果列表：收起磁贴墙与语种行，筛选条紧贴结果，避免首屏被 20+ 个磁贴占满。
        var tilesEl = document.getElementById('exploreTiles');
        if (tilesEl) tilesEl.style.display = 'none';
        var langRow = document.querySelector('.explore-lang-row');
        if (langRow) langRow.style.display = 'none';
        var browseCard = document.querySelector('.explore-browse-card');
        if (browseCard) browseCard.classList.add('explore-list-mode');
    };

    window._exploreChipClear = function(which) {
        if (which === 'cat') _exploreState.category = '';
        else if (which === 'lang') _exploreState.language = '';
        else if (which === 'country') { _exploreState.country = null; _exploreState.countryName = null; _exploreState.state = null; }
        else if (which === 'continent') _exploreState.continent = '';
        else if (which === 'state') _exploreState.state = null;
        _renderExploreFilterBar();
        if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
    };

    // 回到磁贴墙（清空所有预设筛选）
    window._exploreBackToTiles = function() {
        _exploreState.view = 'tiles';
        _exploreState.category = '';
        _exploreState.language = '';
        _exploreState.continent = '';
        _exploreState.country = null;
        _exploreState.countryName = null;
        _exploreState.state = null;
        var kw = document.getElementById('exploreKeyword');
        if (kw) kw.value = '';
        var langBtn = document.getElementById('exploreLangBtn');
        if (langBtn) langBtn.textContent = (window.t || function(k) { return k; })('exploreAll');
        _exploreState.keyword = '';
        var results = document.getElementById('exploreResults');
        if (results) results.innerHTML = '';
        var drill = document.getElementById('exploreDrill');
        if (drill) { drill.hidden = true; drill.innerHTML = ''; }
        var tiles = document.getElementById('exploreTiles');
        if (tiles) tiles.style.display = '';
        var langRow2 = document.querySelector('.explore-lang-row');
        if (langRow2) langRow2.style.display = '';
        var browseCard2 = document.querySelector('.explore-browse-card');
        if (browseCard2) browseCard2.classList.remove('explore-list-mode');
    };

    // ============ 探索页筛选状态 ============

    var _exploreState = { country: null, countryName: null, state: null, category: '', language: '', continent: '', view: 'tiles' };
    var _countryCache = null; // 国家列表缓存，避免搜索时重复请求

    
    // 语言列表（静态，不需要 API）
    var _LANG_LIST = [
        { code: '', name: 'exploreAll' },
        { code: 'chinese', name: '中文' },
        { code: 'english', name: 'English' },
        { code: 'japanese', name: '日本語' },
        { code: 'korean', name: '한국어' },
        { code: 'french', name: 'Français' },
        { code: 'german', name: 'Deutsch' },
        { code: 'spanish', name: 'Español' },
        { code: 'portuguese', name: 'Português' },
        { code: 'italian', name: 'Italiano' },
        { code: 'russian', name: 'Русский' },
        { code: 'arabic', name: 'العربية' },
        { code: 'persian', name: 'فارسی' },
        { code: 'vietnamese', name: 'Tiếng Việt' },
        { code: 'thai', name: 'ไทย' },
        // 2026-09-06 扩容：电台数 >100 的语种（与分类页语言组磁贴一一对应）
        { code: 'greek', name: 'Ελληνικά' },
        { code: 'dutch', name: 'Nederlands' },
        { code: 'polish', name: 'Polski' },
        { code: 'romanian', name: 'Română' },
        { code: 'hindi', name: 'हिन्दी' },
        { code: 'serbian', name: 'Српски' },
        { code: 'tamil', name: 'தமிழ்' },
        { code: 'turkish', name: 'Türkçe' },
        { code: 'ukrainian', name: 'Українська' },
        { code: 'hungarian', name: 'Magyar' },
        { code: 'indonesian', name: 'Bahasa Indonesia' },
        { code: 'czech', name: 'Čeština' },
        { code: 'croatian', name: 'Hrvatski' },
        { code: 'bulgarian', name: 'Български' },
        { code: 'bosnian', name: 'Bosanski' },
        { code: 'akan', name: 'Akan' },
        { code: 'swahili', name: 'Kiswahili' }
    ];

    // 分类列表（静态，不需要 API）
    var _CAT_LIST = [
        { code: '', icon: '', label: 'exploreAll' },
        { code: 'news', icon: '📰', label: 'exploreNews' },
        { code: 'talk', icon: '💬', label: 'exploreTalk' },
        { code: 'music_all', icon: '🎵', label: 'exploreMusic' },
        // 音乐细分小类（分类页音乐组 / 搜索页下拉共用）
        { code: 'lossless', icon: '💎', label: 'genreLossless' },
        { code: 'rock', icon: '🎸', label: 'genreRock' },
        { code: 'classical', icon: '🎻', label: 'genreClassical' },
        { code: 'pop', icon: '🎤', label: 'genrePop' },
        { code: 'blues', icon: '🎷', label: 'genreBlues' },
        { code: 'oldies', icon: '📻', label: 'genreOldies' },
        { code: 'instrumental', icon: '🎹', label: 'genreInstrumental' },
        { code: 'jazz', icon: '🎺', label: 'genreJazz' },
        // 场景细分（分类页置顶场景组 / 搜索页下拉共用）
        { code: 'chill', icon: '🎧', label: 'sceneChill' },
        { code: 'ambient', icon: '🌙', label: 'sceneAmbient' },
        { code: 'romantic', icon: '💞', label: 'sceneRomance' },
        { code: 'vacation', icon: '🏖️', label: 'sceneVacation' },
        { code: 'party', icon: '🎉', label: 'sceneParty' },
        { code: 'holiday', icon: '🎄', label: 'sceneHoliday' },
        { code: 'workout', icon: '🏃', label: 'sceneWorkout' },
        { code: 'soft', icon: '🌸', label: 'sceneSoft' },
        { code: 'meditation', icon: '🧘', label: 'sceneMeditation' },
        { code: 'whitenoise', icon: '🌊', label: 'sceneWhiteNoise' },
        { code: 'sleep', icon: '😴', label: 'sceneSleep' },
        { code: 'relax', icon: '🌿', label: 'genreRelax' },
        { code: 'economy', icon: '💰', label: 'exploreEconomy' },
        { code: 'technology', icon: '💻', label: 'exploreTech' },
        { code: 'culture', icon: '🎭', label: 'exploreCulture' },
        { code: 'sports', icon: '⚽', label: 'exploreSports' },
        { code: 'entertainment', icon: '🎬', label: 'exploreEntertainment' },
        { code: 'religious', icon: '🙏', label: 'exploreReligious' },
        { code: 'general', icon: '📡', label: 'exploreGeneral' }
    ];

    window._openLangPicker = function() {
        var _t = window.t || function(k) { return k; };
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        // 1382（🔴插入）：语种选择器加搜索框——支持输入英文名（spanish 等）筛选
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreLangRow', '语种') + '<input class="explore-picker-search" id="exploreLangSearch" placeholder="' + _t('exploreLangSearchPh', '输入英文名搜索…') + '" oninput="_filterLangList(this.value)"><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreLangList"></div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var langBtn = document.getElementById('exploreLangBtn');
        var row = langBtn ? langBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        _renderLangList();
    };

    function _renderLangList(query) {
        var list = document.getElementById('exploreLangList');
        if (!list) return;
        var _t = window.t || function(k) { return k; };
        // 1382（🔴插入）：筛选项搜索——按英文名（code，如 spanish）或显示名匹配，大小写不敏感；「全部」仅无关键词时出现
        var q = String(query || '').trim().toLowerCase();
        var items = _LANG_LIST.filter(function(l) {
            if (!q) return true;
            if (l.code === '') return false;
            return l.code.toLowerCase().indexOf(q) >= 0 || String(l.name || '').toLowerCase().indexOf(q) >= 0;
        });
        if (!items.length) {
            list.innerHTML = '<div class="explore-picker-empty">' + _t('exploreLangNoMatch', '无匹配语种') + '</div>';
            return;
        }
        list.innerHTML = items.map(function(l) {
            var lp = (l.code && window.LanguagePrefs && window.LanguagePrefs.uiLang() === 'en' && window.LanguagePrefs.enNameOf(l.code))
                ? window.LanguagePrefs.enNameOf(l.code) : l.name;
            var displayName = l.code === '' ? _t('exploreAll') : lp;
            var activeClass = _exploreState.language === l.code ? ' explore-picker-item-active' : '';
            var glyphHtml = '<span class="explore-picker-glyph"></span>';
            if (l.code) {
                var m = _exploreLangMeta(l.code);
                glyphHtml = '<span class="explore-picker-glyph" style="background:linear-gradient(135deg,' + m.grad[0] + ',' + m.grad[1] + ')">' + m.emoji + '</span>';
            }
            return '<div class="explore-picker-item' + activeClass + '" onclick="_selectLang(\'' + l.code + '\',\'' + lp + '\')">'
                + '<span class="explore-picker-item-left">' + glyphHtml + '<span class="explore-picker-name">' + displayName + '</span></span></div>';
        }).join('');
    }
    window._filterLangList = function(q) { _renderLangList(q); };

    window._selectLang = function(code, name) {
        _exploreState.language = code;
        var btn = document.getElementById('exploreLangBtn');
        var _t = window.t || function(k) { return k; };
        if (btn) btn.textContent = code ? name : _t('exploreAll');
        _closeExplorePicker();
        // 1382（🔴插入）：语种作筛选项——选中具体语种直达电台列表（同旧语言磁贴口径）；选「全部」仅清除筛选
        if (code) {
            _exploreState.view = 'list';
            var tiles = document.getElementById('exploreTiles');
            if (tiles) tiles.style.display = 'none';
            _renderExploreFilterBar();
            if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
        }
    };
    window._openCatPicker = function() {
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreCategory') + '<button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreCatList"></div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方
        var catBtn = document.getElementById('exploreCatBtn');
        var row = catBtn ? catBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        _renderCatList();
    };

    function _renderCatList() {
        var list = document.getElementById('exploreCatList');
        if (!list) return;
        var _t = window.t || function(k) { return k; };
        list.innerHTML = _CAT_LIST.map(function(c) {
            var displayName = _t(c.label);
            var activeClass = _exploreState.category === c.code ? ' explore-picker-item-active' : '';
            var icon = c.icon ? c.icon + ' ' : '';
            return '<div class="explore-picker-item' + activeClass + '" onclick="_selectCat(\'' + c.code + '\')"><span class="explore-picker-name">' + icon + displayName + '</span></div>';
        }).join('');
    }

    window._selectCat = function(cat) {
        _exploreState.category = cat;
        var btn = document.getElementById('exploreCatBtn');
        var _t = window.t || function(k) { return k; };
        if (btn) {
            var item = null;
            for (var i = 0; i < _CAT_LIST.length; i++) { if (_CAT_LIST[i].code === cat) { item = _CAT_LIST[i]; break; } }
            var display = item ? (item.icon ? item.icon + ' ' : '') + _t(item.label) : _t('exploreAll');
            btn.textContent = display;
        }
        _closeExplorePicker();
    };

    window._openCountryPicker = function() {
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header">' + _t('exploreSelectCountry') + '<input class="explore-picker-search" id="exploreCountrySearch" placeholder="' + _t('exploreSelectCountry') + '..." oninput="_filterCountryList(this.value)"><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreCountryList">' + _t('exploreLoading') + '</div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var countryBtn = document.getElementById('exploreCountryBtn');
        var row = countryBtn ? countryBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        // 点击外部关闭
        setTimeout(function() {
            document.addEventListener('click', _closeExplorePicker);
        }, 0);
        // 加载国家列表（有缓存则直接渲染，避免重复请求）
        if (_countryCache) {
            _renderCountryList(_countryCache, '');
        } else {
            fetch(apiBase + '/countries')
                .then(function(r) { return r.json(); })
                .then(function(j) {
                    _countryCache = j.data || [];
                    _renderCountryList(_countryCache, '');
                })
                .catch(function() {
                    var el = document.getElementById('exploreCountryList');
                    if (el) el.innerHTML = '<div class="explore-picker-empty">' + (window.t || function(k){return k;})('exploreFailed') + '</div>';
                });
        }
    };

    function _renderCountryList(data, filter) {
        var list = document.getElementById('exploreCountryList');
        if (!list) return;
        var f = filter.toLowerCase();
        var _t = window.t || function(k) { return k; };
        // 国家名跟随界面语言：countryNames 有译名用译名，查不到回退 API 原名；码值统一大写查表（数据里有小写码）
        var cNames = _t('countryNames') || {};
        function _codeUpper(c) { return String(c.countrycode || '').toUpperCase(); }
        function _dispName(c) {
            var raw = c.country || c.countrycode || '';
            return cNames[_codeUpper(c)] || raw;
        }
        // 剔除「??/其它」兜底行：国家码与国家名都缺失的不展示；XX 是「其他」汇聚桶，也不展示
        var rows = data.filter(function(c) {
            var cu = String(c.countrycode || '').toUpperCase();
            return (c.country || c.countrycode) && cu !== 'XX';
        });
        // 合并历史重复国家码（US/us、Russia/The Russian Federation 等大小写/别名分行）：
        // 台数累加，代码与国家名取台数最多的行为准，避免同一国家出现多行
        var mergedMap = {};
        var mergedRows = [];
        rows.forEach(function(c) {
            var key = String(c.countrycode || '').toUpperCase();
            var t = c.total || 0;
            if (!key) { mergedRows.push({ countrycode: c.countrycode, country: c.country, total: t }); return; }
            var it = mergedMap[key];
            if (!it) {
                it = { countrycode: c.countrycode, country: c.country, total: t, _top: t };
                mergedMap[key] = it;
                mergedRows.push(it);
            } else {
                it.total += t;
                if (t > it._top) { it._top = t; it.countrycode = c.countrycode; it.country = c.country; }
            }
        });
        // 按电台数量降序（用合并后的总台数）
        var sorted = mergedRows.slice().sort(function(a, b) { return (b.total || 0) - (a.total || 0); });
        // 过滤同时匹配原名/国家码/译名（zh 界面输入「美国」也能筛出 United States）
        var filtered = sorted.filter(function(c) {
            var raw = String(c.country || '').toLowerCase();
            var code = String(c.countrycode || '').toLowerCase();
            var tr = String(cNames[_codeUpper(c)] || '').toLowerCase();
            return raw.indexOf(f) >= 0 || code.indexOf(f) >= 0 || tr.indexOf(f) >= 0;
        });
        if (!filtered.length) {
            list.innerHTML = '<div class="explore-picker-empty">' + _t('exploreNoResults') + '</div>';
            return;
        }
        list.innerHTML = '<div class="explore-picker-item" onclick="_selectCountry(\'\',\'\')"><span class="explore-picker-name">' + _t('exploreAll') + '</span><span class="explore-picker-count"></span></div>'
            + filtered.map(function(c) {
            var name = _escapeHtml(_dispName(c));
            var code = c.countrycode || '';
            var total = c.total || 0;
            // 用原始国家名编码（encodeURIComponent 不编码单引号，需强制转 %27，保证 onclick 属性安全且显示无实体污染）
            var encName = encodeURIComponent(c.country || c.countrycode || '').replace(/'/g, '%27');
            return '<div class="explore-picker-item" onclick="_selectCountry(\'' + code + '\',\'' + encName + '\')">'
                + '<span class="explore-picker-name">' + name + '</span>'
                + '<span class="explore-picker-count">' + total + '台</span></div>';
        }).join('');
    }

    window._filterCountryList = function(val) {
        // 优先用缓存本地过滤（同步、零延迟），避免每次按键重新请求造成卡顿
        if (_countryCache && _countryCache.length) {
            _renderCountryList(_countryCache, val);
            return;
        }
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        fetch(apiBase + '/countries')
            .then(function(r) { return r.json(); })
            .then(function(j) {
                _countryCache = j.data || [];
                _renderCountryList(_countryCache, val);
            })
            .catch(function() {});
    };

    window._selectCountry = function(code, name) {
        _exploreState.country = code || null;
        _exploreState.countryName = name ? decodeURIComponent(name) : null;
        _exploreState.state = null;
        var _t = window.t || function(k) { return k; };
        var cNames = _t('countryNames') || {};
        var btn = document.getElementById('exploreCountryBtn');
        // 选中国家按钮跟随界面语言：countryNames 有译名用译名，查不到回退 API 原名
        if (btn) {
            btn.textContent = _exploreState.country
                ? (cNames[String(_exploreState.country).toUpperCase()] || _exploreState.countryName || _t('exploreAll'))
                : _t('exploreAll');
        }
        // 关闭 picker
        _closeExplorePicker();
        // 加载省/州
        var stateBtn = document.getElementById('exploreStateBtn');
        if (stateBtn) {
            stateBtn.textContent = (window.t || function(k){return k;})('exploreStateUnlimited');
            stateBtn.classList.remove('explore-btn-hidden');
            stateBtn.onclick = function() { _openStatePicker(); };
        }
    };

    // 关闭下拉选择器（点击弹层内部如搜索框时不关闭，避免焦点丢失无法输入）
    function _closeExplorePicker(e) {
        var overlay = document.querySelector('.explore-overlay');
        if (e && e.target && overlay && overlay.contains(e.target)) {
            return;
        }
        if (overlay) overlay.remove();
        document.removeEventListener('click', _closeExplorePicker);
    }


    // 预热：启动 3 秒后后台预取磁贴墙三接口（不挤占首屏网络）；用户进探索页时大概率已命中缓存、即时渲染
    (function() {
        function warm() {
            if (document.getElementById('exploreTiles')) return;
            var base = _exploreApiBase();
            ['/continents', '/categories'].forEach(function(u) {
                if (_exploreApiCache[u]) return;
                fetch(base + u)
                    .then(function(r) { return r.ok ? r.json() : null; })
                    .then(function(d) { if (d && d.data && d.data.length) _exploreApiCache[u] = { t: Date.now(), data: d }; })
                    .catch(function() {});
            });
        }
        setTimeout(warm, 3000);
    })();
