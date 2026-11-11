/* ============================================================
 * 分类页 (Category Tiles)
 * 顶部 Tab：推荐 / 收藏 / 分类 / 搜索
 * 分类页展示五类磁贴：场景类(此刻想听什么)、语言类、音乐类(细分小类)、内容类、区域类(大洲)
 * 点击磁贴 → 就地展开 12 个高质量电台（点击量高 + 延迟低）
 * 底部「查看更多」→ 跳转搜索页并自动带筛选条件搜索
 * ============================================================ */
(function() {
    'use strict';

    // ============ 磁贴分组定义 ============
    // 细线 chevron（替代原文本 ▼）：stroke-width 2 与全站 SVG 图标一致，
    // 由 .cat-tiles-group.collapsed 的 rotate(-90deg) 承接展开/折叠过渡
    var _CHEVRON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
    // 一级栏目线条图标（SF/feather 风细线，stroke=currentColor 跟随标题色，暗色覆盖自动生效）
    var _GROUP_ICON_SVG = {
        catScene:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5"></polygon></svg>',
        catMusic:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>',
        catContent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>',
        catLanguage:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><line x1="3" y1="12" x2="21" y2="12"></line><path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18"></path></svg>',
        catRegion:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 8 2 16 6 23 2 23 18 16 22 8 18 1 22 1 6"></polygon><line x1="8" y1="2" x2="8" y2="18"></line><line x1="16" y1="6" x2="16" y2="22"></line></svg>'
    };

    var _TILE_GROUPS = [
        {
            // 场景组（置顶）：按"此刻想听什么"分类，点击量第一、延迟低第二
            type: 'category',
            titleKey: 'catScene',
            apiParam: 'category',
            tiles: [
                { value: 'chill',       labelKey: 'sceneChill',       emoji: '🎧', grad: ['#1565c0', '#64b5f6'] },
                { value: 'ambient',     labelKey: 'sceneAmbient',     emoji: '🌙', grad: ['#4527a0', '#9575cd'] },
                { value: 'romantic',    labelKey: 'sceneRomance',     emoji: '💞', grad: ['#ad1457', '#f48fb1'] },
                { value: 'vacation',    labelKey: 'sceneVacation',    emoji: '🏖️', grad: ['#ef6c00', '#ffd54f'] },
                { value: 'party',       labelKey: 'sceneParty',       emoji: '🎉', grad: ['#7b1fa2', '#ffab40'] },
                { value: 'holiday',     labelKey: 'sceneHoliday',     emoji: '🎄', grad: ['#c62828', '#66bb6a'] },
                { value: 'workout',     labelKey: 'sceneWorkout',     emoji: '🏃', grad: ['#e64a19', '#ffcc80'] },
                { value: 'soft',        labelKey: 'sceneSoft',        emoji: '🌸', grad: ['#ec407a', '#f8bbd0'] },
                { value: 'meditation',  labelKey: 'sceneMeditation',  emoji: '🧘', grad: ['#2e7d32', '#a5d6a7'] },
                { value: 'whitenoise',  labelKey: 'sceneWhiteNoise',  emoji: '🌊', grad: ['#01579b', '#80deea'] },
                { value: 'sleep',       labelKey: 'sceneSleep',       emoji: '😴', grad: ['#283593', '#7986cb'] }
            ]
        },
        {
            // 音乐组：独立成组，7 个纯流派小类（点击量第一、延迟低第二；relax/sleep/workout 已于 2026-09-06 移除）
            type: 'category',
            titleKey: 'catMusic',
            apiParam: 'category',
            tiles: [
                // 2026-09-19 新增：高清无损（置顶）。不是标签分类，而是按音质档聚合 ——
                // 后端 /explore 对 category=lossless 走音质条件（口径严格镜像
                // server/station_quality.py 的 lossless 档：非视频流 且 bitrate>=320 或 FLAC/ALAC/WAV）
                { value: 'lossless',     labelKey: 'genreLossless',     emoji: '💎', grad: ['#0d47a1', '#00e5ff'] },
                { value: 'rock',         labelKey: 'genreRock',         emoji: '🎸', grad: ['#d32f2f', '#f06292'] },
                { value: 'classical',    labelKey: 'genreClassical',    emoji: '🎻', grad: ['#4a148c', '#7e57c2'] },
                { value: 'pop',          labelKey: 'genrePop',          emoji: '🎤', grad: ['#e91e63', '#ff80ab'] },
                { value: 'blues',        labelKey: 'genreBlues',        emoji: '🎷', grad: ['#1565c0', '#64b5f6'] },
                { value: 'oldies',       labelKey: 'genreOldies',       emoji: '📻', grad: ['#6d4c41', '#bcaaa4'] },
                { value: 'instrumental', labelKey: 'genreInstrumental', emoji: '🎹', grad: ['#00897b', '#4db6ac'] },
                { value: 'jazz',         labelKey: 'genreJazz',         emoji: '🎺', grad: ['#ef6c00', '#ffb74d'] }
            ]
        },
        {
            type: 'category',
            titleKey: 'catContent',
            apiParam: 'category',
            tiles: [
                { value: 'news',          labelKey: 'exploreNews',          emoji: '📰', grad: ['#c62828', '#ef5350'] },
                { value: 'talk',          labelKey: 'exploreTalk',          emoji: '💬', grad: ['#ef6c00', '#ffb74d'] },
                { value: 'economy',       labelKey: 'exploreEconomy',       emoji: '💰', grad: ['#b8860b', '#ffca28'] },
                { value: 'technology',    labelKey: 'exploreTech',          emoji: '💻', grad: ['#00838f', '#4dd0e1'] },
                { value: 'culture',       labelKey: 'exploreCulture',       emoji: '🎭', grad: ['#ad1457', '#f06292'] },
                { value: 'sports',        labelKey: 'exploreSports',        emoji: '⚽', grad: ['#1b5e20', '#81c784'] },
                { value: 'entertainment', labelKey: 'exploreEntertainment', emoji: '🎬', grad: ['#303f9f', '#7986cb'] },
                { value: 'religious',     labelKey: 'exploreReligious',     emoji: '🙏', grad: ['#4a148c', '#9575cd'] },
                { value: 'kids',          labelKey: 'exploreKids',          emoji: '🧸', grad: ['#e65100', '#ffca28'] },
                { value: 'general',       labelKey: 'exploreGeneral',       emoji: '📡', grad: ['#263238', '#90a4ae'] },
                { value: 'drama',         labelKey: 'genreDrama',           emoji: '戏', grad: ['#6a1b9a', '#ba68c8'] }
            ]
        },
        {
            type: 'language',
            titleKey: 'catLanguage',
            apiParam: 'language',
            tiles: [
                // 语言磁贴：native=本语种文字，labelKey=本地显示文字（不显示国家/国旗标识）
                { value: 'chinese',  native: '中文',     labelKey: 'filterChinese',  emoji: '文', grad: ['#e74c3c', '#f39c12'] },
                { value: 'english',  native: 'English',  labelKey: 'filterEnglish',  emoji: 'A',   grad: ['#2c3e50', '#3498db'] },
                { value: 'japanese', native: '日本語',   labelKey: 'langJapanese',   emoji: 'あ', grad: ['#c2185b', '#f06292'] },
                { value: 'korean',   native: '한국어',   labelKey: 'langKorean',     emoji: '가', grad: ['#1565c0', '#26c6da'] },
                { value: 'french',   native: 'Français', labelKey: 'langFrench',     emoji: 'ç',  grad: ['#283593', '#5c6bc0'] },
                { value: 'german',   native: 'Deutsch',  labelKey: 'langGerman',     emoji: 'ß',  grad: ['#37474f', '#78909c'] },
                { value: 'spanish',  native: 'Español',  labelKey: 'langSpanish',    emoji: 'ñ',  grad: ['#e65100', '#ffb300'] },
                { value: 'portuguese', native: 'Português', labelKey: 'langPortuguese', emoji: 'ã', grad: ['#1b5e20', '#66bb6a'] },
                { value: 'italian',  native: 'Italiano', labelKey: 'langItalian',    emoji: 'è',  grad: ['#b71c1c', '#43a047'] },
                { value: 'russian',  native: 'Русский',  labelKey: 'langRussian',    emoji: 'Я',  grad: ['#880e4f', '#f44336'] },
                { value: 'arabic',   native: 'العربية',  labelKey: 'langArabic',     emoji: 'ع',  grad: ['#004d40', '#009688'] },
                { value: 'persian',  native: 'فارسی',    labelKey: 'langPersian',    emoji: 'پ',  grad: ['#00695c', '#26a69a'] },
                { value: 'vietnamese', native: 'Tiếng Việt', labelKey: 'langVietnamese', emoji: 'ệ', grad: ['#b71c1c', '#ef5350'] },
                { value: 'thai',     native: 'ไทย',      labelKey: 'langThai',        emoji: 'ท',  grad: ['#6a1b9a', '#ba68c8'] },
                // 2026-09-06 扩容：新增电台数 >100 的语种（按库内活跃电台数降序）
                { value: 'greek',       native: 'Ελληνικά',        labelKey: 'langGreek',       emoji: 'Ω', grad: ['#0277bd', '#4fc3f7'] },
                { value: 'dutch',       native: 'Nederlands',       labelKey: 'langDutch',       emoji: 'ĳ', grad: ['#f57c00', '#ffb74d'] },
                { value: 'polish',      native: 'Polski',           labelKey: 'langPolish',      emoji: 'ł', grad: ['#4527a0', '#9fa8da'] },
                { value: 'romanian',    native: 'Română',           labelKey: 'langRomanian',    emoji: 'ă', grad: ['#1a237e', '#7986cb'] },
                { value: 'hindi',       native: 'हिन्दी',             labelKey: 'langHindi',       emoji: 'ह', grad: ['#ef6c00', '#ffca28'] },
                { value: 'serbian',     native: 'Српски',            labelKey: 'langSerbian',     emoji: 'Ћ', grad: ['#b71c1c', '#ef9a9a'] },
                { value: 'tamil',       native: 'தமிழ்',             labelKey: 'langTamil',       emoji: 'த', grad: ['#7b1fa2', '#ce93d8'] },
                { value: 'turkish',     native: 'Türkçe',           labelKey: 'langTurkish',     emoji: 'ğ', grad: ['#c62828', '#ff7043'] },
                { value: 'ukrainian',   native: 'Українська',        labelKey: 'langUkrainian',   emoji: 'ї', grad: ['#0d47a1', '#64b5f6'] },
                { value: 'hungarian',   native: 'Magyar',            labelKey: 'langHungarian',   emoji: 'ő', grad: ['#33691e', '#aed581'] },
                { value: 'indonesian',  native: 'Bahasa Indonesia',  labelKey: 'langIndonesian',  emoji: 'B', grad: ['#d84315', '#ff8a65'] },
                { value: 'czech',       native: 'Čeština',           labelKey: 'langCzech',       emoji: 'ř', grad: ['#455a64', '#90caf9'] },
                { value: 'croatian',    native: 'Hrvatski',          labelKey: 'langCroatian',    emoji: 'ć', grad: ['#880e4f', '#d81b60'] },
                { value: 'bulgarian',   native: 'Български',         labelKey: 'langBulgarian',   emoji: 'ъ', grad: ['#006064', '#4dd0e1'] },
                { value: 'bosnian',     native: 'Bosanski',          labelKey: 'langBosnian',     emoji: 'ž', grad: ['#5d4037', '#a1887f'] },
                // 2026-09-06 追加：Akan（加纳语）、Swahili（东非通用语）
                { value: 'akan',        native: 'Akan',              labelKey: 'langAkan',        emoji: 'ɛ', grad: ['#00695c', '#f57f17'] },
                { value: 'swahili',     native: 'Kiswahili',         labelKey: 'langSwahili',     emoji: 'K', grad: ['#1a237e', '#2e7d32'] }
            ]
        },
        {
            type: 'continent',
            titleKey: 'catRegion',
            apiParam: 'continent',
            tiles: [
                { value: 'asia',           labelKey: 'contAsia',         emoji: '🌏', grad: ['#00695c', '#26a69a'] },
                { value: 'europe',         labelKey: 'contEurope',       emoji: '🏰', grad: ['#283593', '#5c6bc0'] },
                { value: 'africa',         labelKey: 'contAfrica',       emoji: '🦁', grad: ['#bf360c', '#ff8a65'] },
                { value: 'north_america',  labelKey: 'contNorthAmerica', emoji: '🗽', grad: ['#0d47a1', '#42a5f5'] },
                { value: 'south_america',  labelKey: 'contSouthAmerica', emoji: '🦜', grad: ['#2e7d32', '#aed581'] },
                { value: 'oceania',        labelKey: 'contOceania',      emoji: '🏝️', grad: ['#00838f', '#80deea'] }
            ]
        }
    ];

    // 供探索/搜索页语言磁贴复用：语种特色图标（字符+渐变），按服务端语种码（value）索引
    window._CAT_LANG_TILES = _TILE_GROUPS.filter(function(g) { return g.type === 'language'; })[0].tiles;

    // ============ 页面渲染 ============
    function renderCategoryTilePage(container) {
        if (!container) return;
        var _t = window.t || function(k) { return k; };
        var html = '<div class="cat-tiles-page">';

        _TILE_GROUPS.forEach(function(group, gi) {
            // 所有分组默认折叠（含首组场景组）；点击标题按手风琴规则展开，一次只展开一个
            html += '<div class="cat-tiles-group collapsed" data-group="' + gi + '">'
                + '<div class="cat-tiles-group-title" role="button" aria-expanded="false" onclick="window.toggleCatGroup(' + gi + ')">'
                + '<span class="cat-tiles-group-icon">' + (_GROUP_ICON_SVG[group.titleKey] || '') + '</span>'
                + '<span class="cat-tiles-group-label">'
                + '<span class="cat-tiles-group-name">' + _escape(_t(group.titleKey)) + '</span>'
                + '<span class="cat-tiles-group-sub">' + _escape(_t(group.titleKey + 'Sub')) + '</span>'
                + '</span>'
                + '<span class="cat-tiles-group-arrow">' + _CHEVRON_SVG + '</span>'
                + '</div>'
                + '<div class="cat-tiles-grid" data-group="' + gi + '">';
            group.tiles.forEach(function(tile, ti) {
                html += '<button class="cat-tile" data-group="' + gi + '" data-index="' + ti
                    + '" onclick="window.toggleCatTile(this)">'
                    + '<span class="cat-tile-emoji" style="background:linear-gradient(135deg,' + tile.grad[0] + ',' + tile.grad[1] + ');">' + tile.emoji + '</span>'
                    + _tileLabelHtml(tile, _t)
                    + '<span class="cat-tile-count" data-cat-count></span>'
                    + '<span class="cat-tile-arrow">›</span>'
                    + '</button>';
            });
            html += '</div></div>';
        });

        html += '</div>';

        // 底部：服务器连接状态 + 电台统计（与其他页面一致）
        if (typeof window._buildConnectivityHTML === 'function') {
            html += window._buildConnectivityHTML();
        }

        container.innerHTML = html;

        // 全局唯一的展开面板（就地展开用）
        var panel = document.getElementById('catTilePanel');
        if (panel) panel.remove();
    }

    // ============ 大类折叠/展开（手风琴：每次只展开一个分组） ============
    function _expandCatGroup(g) {
        if (!g.classList.contains('collapsed')) return;
        g.classList.remove('collapsed');
        var title = g.querySelector('.cat-tiles-group-title');
        if (title) title.setAttribute('aria-expanded', 'true');
    }

    function _collapseCatGroup(g) {
        g.classList.add('collapsed');
        var title = g.querySelector('.cat-tiles-group-title');
        if (title) title.setAttribute('aria-expanded', 'false');
        // 该组内如有就地展开的磁贴面板，一并收起
        var panel = document.getElementById('catTilePanel');
        if (panel && panel.dataset.group === g.getAttribute('data-group')) {
            var btn = document.querySelector('.cat-tile.cat-tile-active');
            if (btn) btn.classList.remove('cat-tile-active');
            panel.remove();
        }
    }

    function toggleCatGroup(gi) {
        var g = document.querySelector('.cat-tiles-group[data-group="' + gi + '"]');
        if (!g) return;
        if (g.classList.contains('collapsed')) {
            // 手风琴：展开本组前先收起其它已展开的组
            var groups = document.querySelectorAll('.cat-tiles-group');
            for (var i = 0; i < groups.length; i++) {
                var other = groups[i];
                if (other !== g) _collapseCatGroup(other);
            }
            _expandCatGroup(g);
            ensureGroupCounts(gi);
        } else {
            // 已展开 → 点击折叠自身
            _collapseCatGroup(g);
        }
    }

    // ============ 磁贴点击 → 就地展开 12 个高质量电台 ============
    // ============ 磁贴数量标注：各筛选维度真实总数（组首次展开时懒加载，面板标题同口径） ============
    var _tileTotalCache = {};
    function _tileTotalPromise(gi, ti) {
        var key = gi + '-' + ti;
        if (!_tileTotalCache[key]) {
            var g = _TILE_GROUPS[gi], tile = g.tiles[ti];
            var apiBase = (typeof window.getApiUrl === 'function')
                ? window.getApiUrl('').replace(/\/+$/, '')
                : 'https://breezeradio.com.cn/api/v1';
            // limit=1 只取 total 总数（服务端 /explore 有 120s TTL 缓存，同键请求代价极小）
            _tileTotalCache[key] = fetch(apiBase + '/explore?' + g.apiParam + '=' + encodeURIComponent(tile.value) + '&limit=1')
                .then(function (r) { return r.json(); })
                .then(function (j) { return (j && typeof j.total === 'number') ? j.total : 0; })
                .catch(function () { return 0; });
        }
        return _tileTotalCache[key];
    }

    function ensureGroupCounts(gi) {
        var group = _TILE_GROUPS[gi];
        if (!group) return;
        var _t = window.t || function (k) { return k; };
        group.tiles.forEach(function (tile, ti) {
            _tileTotalPromise(gi, ti).then(function (total) {
                if (!total) return; // 请求失败无数据 → 不显示标注，不编数字
                var el = document.querySelector('.cat-tile[data-group="' + gi + '"][data-index="' + ti + '"] [data-cat-count]');
                if (el) el.textContent = total + ' ' + _t('catStations');
            });
        });
    }

    function toggleCatTile(btn) {
        var gi = btn.getAttribute('data-group');
        var ti = btn.getAttribute('data-index');
        var group = _TILE_GROUPS[parseInt(gi, 10)];
        var tile = group.tiles[parseInt(ti, 10)];
        if (!group || !tile) return;

        var panel = document.getElementById('catTilePanel');
        // 面板已存在且是同一个磁贴 → 收起
        if (panel && panel.dataset.group === gi && panel.dataset.index === ti) {
            btn.classList.remove('cat-tile-active');
            panel.remove();
            return;
        }

        // 收起之前的展开
        var prevBtn = document.querySelector('.cat-tile.cat-tile-active');
        if (prevBtn) prevBtn.classList.remove('cat-tile-active');
        if (panel) panel.remove();

        // 标记当前磁贴展开状态
        btn.classList.add('cat-tile-active');

        // 创建展开面板并插入到磁贴之后
        var _t = window.t || function(k) { return k; };
        panel = document.createElement('div');
        panel.id = 'catTilePanel';
        panel.className = 'cat-tile-panel';
        panel.dataset.group = gi;
        panel.dataset.index = ti;
        // 语言磁贴：只展示新闻和谈话节目
        var langNote = (group.type === 'language') ? ' · ' + _t('catNewsTalk') : '';
        panel.innerHTML = '<div class="cat-tile-panel-title">' + tile.emoji + ' ' + _escape(tileDisplayLabel(tile, _t)) + langNote + ' — <span class="cat-tile-count">' + _t('catLoading') + '</span></div>'
            + '<div class="cat-tile-panel-loading">' + _t('catLoading') + '</div>';
        btn.insertAdjacentElement('afterend', panel);

        loadTileStations(group, tile, panel);
    }

    function loadTileStations(group, tile, panel) {
        var apiBase = (typeof window.getApiUrl === 'function')
            ? window.getApiUrl('').replace(/\/+$/, '')
            : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };

    // ============ 电台数量规则 ============
    // 电台按 12 个为一组展示：去重、语言偏好过滤可能导致数量不足或超过 12，
    // 多取一倍做缓冲，最终截齐到 12 个，保证展开面板折叠整齐
    var TILE_PANEL_LIMIT = 12;
    var TILE_PANEL_FETCH = TILE_PANEL_LIMIT * 2;
        // 语言磁贴：只展示新闻和谈话节目（category=news + category=talk 两个请求合并去重）
        // 其他磁贴：保持原有单分类请求
        var cats = (group.type === 'language') ? ['news', 'talk'] : [null];

        var tasks = cats.map(function(cat) {
            // sort=quality：点击量第一，延迟低第二
            // limit 取 12 的两倍作缓冲：抵消合并去重与语言偏好过滤的损失，保证最终凑齐一组
            var url = apiBase + '/explore?' + group.apiParam + '=' + encodeURIComponent(tile.value)
                + (cat ? '&category=' + cat : '')
                + '&sort=quality&limit=24';
            return fetch(url).then(function(r) { return r.json(); });
        });

        Promise.all(tasks)
            .then(function(results) {
                // 合并去重（news/talk 的关键词有重叠，如 talk）
                var stations = [];
                var seen = {};
                results.forEach(function(j) {
                    (j.data || []).forEach(function(st) {
                        var key = st.id || st.station_uuid || st.url || '';
                        if (key && !seen[key]) { seen[key] = 1; stations.push(st); }
                    });
                });

                // 新闻类语言偏好：内容类磁贴（新闻/谈话等播报类）按语言选择过滤；
                // 语言磁贴是用户显式浏览某语言，跳过（音乐类命中 filterList 会原样保留）。
                if (group.type !== 'language' && window.LanguagePrefs
                    && typeof window.LanguagePrefs.filterListStrict === 'function') {
                    try { stations = window.LanguagePrefs.filterListStrict(stations); } catch (e) {}
                }

                // 电台按 12 个为一组截齐：合并去重可能超过 12，语言过滤可能不足 12，
                // 统一截齐到 12 个，保证面板折叠/展开后卡片网格行数完整
                if (stations.length > TILE_PANEL_LIMIT) {
                    stations = stations.slice(0, TILE_PANEL_LIMIT);
                }

                var grid = panel.querySelector('.cat-tile-panel-loading');
                if (!grid) return;

                var countEl = panel.querySelector('.cat-tile-count');
                if (countEl) {
                    // 与磁贴标注统一口径：显示筛选维度真实总数（不再用截齐 12 的展示数）
                    _tileTotalPromise(_TILE_GROUPS.indexOf(group), group.tiles.indexOf(tile)).then(function (total) {
                        countEl.textContent = (total ? total : stations.length) + ' ' + _t('catStations');
                    });
                }

                if (!stations.length) {
                    grid.innerHTML = '<div class="explore-empty">' + _t('catNoStations') + '</div>';
                    return;
                }

                // 复用探索页的 category-card 样式渲染电台卡片
                var cardHtml = '<div class="category-grid">';
                // 把完整电台数据挂到面板容器上，供卡片内联播放取完整对象（补全收藏所需字段）
                if (grid) {
                    grid._tileStations = stations;
                    var _tk = 'tile-' + (panel.dataset ? panel.dataset.group : '') + '-' + (panel.dataset ? panel.dataset.index : '');
                    grid.setAttribute('data-section-key', _tk);
                    window.__tileSectionMap = window.__tileSectionMap || {};
                    window.__tileSectionMap[_tk] = stations;
                }
                stations.forEach(function(st) {
                    cardHtml += buildTileCard(st);
                });
                cardHtml += '</div>';

                // 查看更多 → 跳转搜索页（方案B：非会员显示 🔒，点击弹开通引导）
                var moreLabel = _t('catViewMore');
                var _vipOk = !(window.Entitlement && !window.Entitlement.canLoadMore());
                var moreText = _vipOk ? (moreLabel + ' →') : ('VIP 🔒 ' + moreLabel);
                cardHtml += '<button class="cat-view-more" onclick="window.catGoExplore(\'' + group.type + '\',\'' + (tile.value).replace(/'/g, "\\'") + '\')">' + moreText + '</button>';

                grid.className = 'cat-tile-panel-content';
                grid.innerHTML = cardHtml;
            })
            .catch(function() {
                var grid = panel.querySelector('.cat-tile-panel-loading');
                if (grid) grid.innerHTML = '<div class="explore-empty">' + _t('catLoadFailed') + '</div>';
            });
    }

    // ============ 电台卡片 ============
    function buildTileCard(st) {
        var name = _escape(st.name || st.station_name || '电台');
        var delayMs = st.delay_ms || 0;
        var delayCls = (typeof window.delayClass === 'function') ? window.delayClass(delayMs)
            : (delayMs > 0 ? (delayMs < 300 ? 'delay-good' : delayMs < 800 ? 'delay-warn' : 'delay-bad') : 'delay-unknown');
        var flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(st.countrycode || '') : '';
        var sid = st.id || st.station_uuid || '';
        var url = resolveStreamUrl(st) || '';

        var tzBar = (typeof window._buildTimeSegmentBar === 'function') ? window._buildTimeSegmentBar(st) : '';
        // 已收藏 → 渲染即显示收藏星（替换圆点），与推荐/主列表页行为一致
        var isFav = Array.isArray(window.favorites) && window.favorites.some(function(f) {
            return f.url === url || f.url_resolved === url;
        });
        return '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _escape(JSON.stringify(st)) + '" data-favicon="' + (st.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (st.countrycode || '') + '"'
            + ' onclick="window.playStationByEl(this);event.stopPropagation();">'
            + window._faviconImgTag(st.favicon, 'category-card-icon', '', '', st)
            + tzBar
            + '<div class="category-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="category-card-meta">'
            + (flag ? '<span class="category-card-flag">' + flag + '</span>' : '')
            + '<span class="category-card-dot ' + delayCls + '" title="' + ((window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--')) + '">●</span>'
            + '</div>'
            + '</div>';
    }


    // ============ 查看更多 → 跳转搜索页 ============
    function catGoExplore(tileType, tileValue) {
        // ===== 方案B：iOS/Web 非会员不得深挖分类 =====
        if (window.Entitlement && !window.Entitlement.canLoadMore()) {
            window.Entitlement.showVipPrompt('查看更多电台');
            return;
        }
        if (typeof window.goExploreWithFilter === 'function') {
            window.goExploreWithFilter(tileType, tileValue);
            return;
        }
        // 兜底：直接切到搜索（探索）页
        if (typeof window.switchPage === 'function') {
            window.switchPage('explore');
        }
    }

    // ============ 辅助 ============
    // 磁贴标签 HTML：语言磁贴显示两行（本语种文字 + 本地显示文字），其余磁贴单行
    function _tileLabelHtml(tile, _t) {
        if (tile.native) {
            var local = _t(tile.labelKey);
            if (!local || local === tile.native) {
                return '<span class="cat-tile-text"><span class="cat-tile-label">' + _escape(tile.native) + '</span></span>';
            }
            return '<span class="cat-tile-text"><span class="cat-tile-label">' + _escape(tile.native) + '</span>'
                + '<span class="cat-tile-sub">' + _escape(local) + '</span></span>';
        }
        return '<span class="cat-tile-text"><span class="cat-tile-label">' + _escape(tile.label || _t(tile.labelKey)) + '</span></span>';
    }

    // 磁贴组合显示文字（本语种 + 本地显示），用于面板标题；相同则只显示一次
    function tileDisplayLabel(tile, _t) {
        if (tile.native) {
            var local = _t(tile.labelKey);
            if (!local || local === tile.native) return tile.native;
            return tile.native + ' · ' + local;
        }
        return tile.label || _t(tile.labelKey);
    }

    function _escape(s) {
        if (s === null || s === undefined) return '';
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // ============ 导出全局 ============
    window.renderCategoryTilePage = renderCategoryTilePage;
    window.toggleCatTile = toggleCatTile;
    window.toggleCatGroup = toggleCatGroup;
    window.catGoExplore = catGoExplore;
})();
