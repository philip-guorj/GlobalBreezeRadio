/**
 * station-groups.js - 收藏页电台分组（本机 localStorage，不云同步）
 *
 * 设计要点：
 *  - 分组数据存 localStorage['radioFavGroups']，与 radioFavorites 解耦（避免被云同步覆盖）。
 *  - 「全部电台」= 所有收藏，始终完整显示；分组只是电台的「标签视图」，
 *    同一个电台可同时在「全部」和多个分组中（需求：进入分组的电台在全部继续显示）。
 *  - 手风琴：同一时刻仅一个分组展开（module 级 expandedId）；「全部电台」也是其中一项
 *    （id = ALL_ID），因此它同样可折叠/展开，且与自定义分组共用同一套 DOM 与事件委托。
 *  - 布局：分组列表在上、「全部电台」在下，拖拽入组时目标分组始终位于可见区域顶部。
 *  - 入组方式：按住「全部电台」卡片左侧的拖动按钮拖到某个分组（移动端触摸拖拽）。
 *  - 解散分组只移除组壳，成员仍在「全部」（绝不删电台）。
 *
 * 依赖（需在 station-favorites.js 之后加载）：
 *  window._buildStationCard / window._renderFavoritesPage（station-manager.js）
 *  window.favorites / window.t（station-favorites.js / i18n-manager.js）
 *  window.showToast / window.getCurrentCategory
 */
(function () {
    var GROUPS_KEY = 'radioFavGroups';
    var groups = [];
    var ALL_ID = '__all__';  // 「全部电台」在同一个手风琴里的 id（非自定义分组，仅占展开态）
    var expandedId = ALL_ID; // 手风琴：当前展开项 id（互斥）；默认展开「全部电台」

    // ============ 「全部电台」全局手动序（用户 2026-11-08 指定） ============
    // 排序只发生在「全部电台」组；其它分组按全部收藏组的顺序自动跟随。
    // __manualAllOrder = 规范化 key 数组（或 null）；null = 自动序生效（播放自动排序保持）。
    // 落 localStorage（本地设置）；跨端同步后续走 fav-groups-sync 的 op 协议。
    var ORDER_KEY = 'radioFavAllOrder';
    var __manualAllOrder = null;
    var __sortMode = false; // 排序模式（拖动手柄 UI 可见）；退出 = 「固定顺序」

    function _favList() {
        var f = (typeof window.favorites !== 'undefined') ? window.favorites
            : (typeof favorites !== 'undefined' ? favorites : null);
        return (f && Array.isArray(f)) ? f : [];
    }
    function _canonKeys(st) { return _stationKeys(st); }
    function _stationByKey(key) {
        var favs = _favList();
        for (var i = 0; i < favs.length; i++) {
            if (!favs[i]) continue;
            var ks = _stationKeys(favs[i]);
            for (var j = 0; j < ks.length; j++) if (ks[j] === key) return favs[i];
        }
        return null;
    }
    function loadManualOrder() {
        __manualAllOrder = null;
                try {
            var raw = localStorage.getItem(ORDER_KEY);
            var arr = raw ? JSON.parse(raw) : null;
            if (Array.isArray(arr)) __manualAllOrder = arr.filter(function (k) { return typeof k === 'string'; });
        } catch (e) {}
        _normalizeManualOrder();
    }
    function saveManualOrder() {
        try {
            if (__manualAllOrder && __manualAllOrder.length) localStorage.setItem(ORDER_KEY, JSON.stringify(__manualAllOrder));
            else localStorage.removeItem(ORDER_KEY);
        } catch (e) {}
    }
    function clearManualOrder() { __manualAllOrder = null; saveManualOrder(); }
    function hasManualAllOrder() { return !!(__manualAllOrder && __manualAllOrder.length); }
    // 归一化：收藏里已不存在的台过滤掉，新增台补到序尾 —— 增删收藏不会让手序变陈旧
    function _normalizeManualOrder() {
        if (!__manualAllOrder || !__manualAllOrder.length) return;
        var have = {};
        _favList().forEach(function (f) { if (f) _stationKeys(f).forEach(function (k) { have[k] = 1; }); });
        var kept = __manualAllOrder.filter(function (k) { return have[k]; });
        var seen = {};
        kept.forEach(function (k) { seen[k] = 1; });
        var missing = [];
        _favList().forEach(function (f) {
            if (!f) return;
            var ck = _canonKey(f);
            if (ck && !seen[ck] && kept.indexOf(ck) === -1) { missing.push(ck); seen[ck] = 1; }
        });
        __manualAllOrder = kept.concat(missing);
        if (!__manualAllOrder.length) __manualAllOrder = null;
    }
    // 展示序（全部电台）：手动 → 手动序；无手动 → 收藏原序（自动序保持）
    function allDisplayStations() {
        if (hasManualAllOrder()) {
            var out = [];
            __manualAllOrder.forEach(function (k) { var s = _stationByKey(k); if (s) out.push(s); });
            return out;
        }
        return _favList().filter(Boolean);
    }
    // 播放序（全部电台）：手动 → 手动序；无手动 → 原 buildFavoritesDisplayList（含安全源过滤）
    function allOrderedStations() {
        if (hasManualAllOrder()) return allDisplayStations();
        return (typeof window.buildFavoritesDisplayList === 'function')
            ? window.buildFavoritesDisplayList() : _favList().filter(Boolean);
    }
    function allOrderIndexMap() {
        var m = {};
        allOrderedStations().forEach(function (s, i) {
            _stationKeys(s).forEach(function (k) { if (m[k] === undefined) m[k] = i; });
        });
        return m;
    }
    // 把任意电台列表按「全部收藏组顺序」稳定排序（手动序缺失的台保持原相对顺序垫后）
    function reorderByAllOrder(list) {
        if (!hasManualAllOrder() || !Array.isArray(list) || list.length < 2) return list;
        var imap = allOrderIndexMap();
        function ix(st) {
            var ks = _stationKeys(st);
            for (var i = 0; i < ks.length; i++) if (imap[ks[i]] !== undefined) return imap[ks[i]];
            return Infinity;
        }
        return list.slice().sort(function (a, b) {
            var ia = ix(a), ib = ix(b);
            return ia === ib ? 0 : (ia < ib ? -1 : 1);
        });
    }

    function load() {
        try {
            var raw = localStorage.getItem(GROUPS_KEY);
            groups = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(groups)) groups = [];
            groups.forEach(function (g, i) {
                if (!g || typeof g !== 'object') return;
                if (typeof g.id !== 'string') g.id = _genId();
                if (typeof g.name !== 'string') g.name = '分组';
                if (!Array.isArray(g.members)) g.members = [];
                // 显示顺序：手动拖拽排序（sortOrder，跨设备同步）；老数据没有该字段 → 按数组顺序补齐
                if (typeof g.sortOrder !== 'number' || isNaN(g.sortOrder)) g.sortOrder = (i + 1) * 10;
            });
            // 云端快照落盘后重载时按 sortOrder 还原顺序（稳定排序，相同值保持插入序）
            groups = groups.filter(function (g) { return g && typeof g === 'object'; });
            groups.sort(function (a, b) { return (a.sortOrder - b.sortOrder); });
        } catch (e) { groups = []; }
    }

    function save() {
        try { localStorage.setItem(GROUPS_KEY, JSON.stringify(groups)); } catch (e) {}
    }

    // 通知同步模块「本地发生了变更」（未加载 favor-groups-sync.js 时静默 no-op）
    function _sync(op) {
        try {
            if (window.FavGroupsSync && window.FavGroupsSync.enqueue) window.FavGroupsSync.enqueue(op);
        } catch (e) {}
    }

    function _genId() {
        return 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    }

    // 电台候选标识（url 优先，回退 uuid/id），与 station-favorites 的 _uuidMatch 思路一致
    function _stationKeys(s) {
        var k = [];
        if (!s) return k;
        if (s.url_resolved) k.push(s.url_resolved);
        if (s.url) k.push(s.url);
        if (s.station_uuid) k.push(s.station_uuid);
        if (s.stationuuid) k.push(s.stationuuid);
        if (s.id != null) k.push(String(s.id));
        if (s.station_id != null) k.push(String(s.station_id));
        return k;
    }

    // 成员规范化 key：一台电台只存一个（url 优先）。
    // 旧数据里同一台会存多个别名 key（url + uuid + id），跨设备根本对不上号；
    // _stationKeys 保留全部别名只为「查找」，新增成员一律只写规范化 key。
    function _canonKey(s) {
        if (!s) return '';
        if (typeof s === 'string') return s;
        var ks = _stationKeys(s);
        return ks.length ? ks[0] : '';
    }

    function _addMember(g, s) {
        var key = _canonKey(s);
        if (!key) return false;
        if (g.members.indexOf(key) !== -1) return false;
        g.members.push(key);
        return true;
    }
    function _removeMember(g, s) {
        var ks = _stationKeys(s), before = g.members.length;
        g.members = g.members.filter(function (m) { return ks.indexOf(m) === -1; });
        return g.members.length !== before;
    }

    // 把分组成员的 key 解析回收藏对象（一个收藏可能匹配多个 key，按 idk 去重）
    function _groupStations(g) {
        var favs = (favorites || []);
        var out = [], seen = {};
        favs.forEach(function (f) {
            if (!f) return;
            var ks = _stationKeys(f), hit = false;
            for (var i = 0; i < ks.length; i++) {
                if (g.members.indexOf(ks[i]) !== -1) { hit = true; break; }
            }
            if (!hit) return;
            var idk = resolveStreamUrl(f) || f.station_uuid || f.stationuuid || String(f.id != null ? f.id : '');
            if (seen[idk]) return;
            seen[idk] = 1;
            out.push(f);
        });
        return out;
    }

    // 供 station-manager 在「点分组内电台」时取出该分组的播放列表（含「全部电台」ALL_ID）
    function getGroupStations(id) {
        if (id === ALL_ID) {
            // 手动序存在 → 按手动序播放（播放自动排序失效）；否则保持原自动序
            return allOrderedStations();
        }
        var g = _getGroup(id);
        if (!g) return [];
        // 其它分组自动跟随「全部电台」顺序（无手动序时 reorderByAllOrder 原样返回）
        return reorderByAllOrder(_groupStations(g));
    }

    // 注意：这里**不再清理 store 里的成员**。
    // 历史实现会在每次渲染时把「当前本地收藏里匹配不上的成员」当场删掉并落库，
    // 在跨设备同步下会变成传染式删除：新设备收藏还没从云端下回来 → 成员被清 →
    // 变更再上传 → 把别的设备上的成员也删掉。
    // 现在的语义：渲染时自然跳过（_groupStations 只返回能解析的收藏），
    // 只有用户显式「拖出分组」才会真正删除成员。
    function _getGroup(id) {
        for (var i = 0; i < groups.length; i++) if (groups[i].id === id) return groups[i];
        return null;
    }

    function _escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    var _t = function (k) { return (window.t || function (x) { return x; })(k); };

    // ============ 渲染「我的分组」区块（手风琴，位于「全部电台」之上） ============
    function renderSectionHTML() {
        var html = '<div class="fav-groups">';
        // 区块头：标题 + 新建分组（置于最上方，新建完立刻成为可拖入的目标）
        html += '<div class="fav-groups-bar">';
        html += '<span class="fav-groups-title">' + _t('fgMyGroups') + '</span>';
        html += '<button type="button" class="fg-sort-btn" id="fgSortBtn">' + (__sortMode ? _t('fgSortFix') : _t('fgSort')) + '</button>';
        html += '<button type="button" class="fg-new-group-btn" id="fgNewGroupBtn">＋ ' + _t('fgNewGroup') + '</button>';
        html += '</div>';
        if (__sortMode) {
            html += '<div class="fg-sort-hint">' + _t('fgSortTip');
            if (hasManualAllOrder()) html += ' · <button type="button" class="fg-sort-reset" id="fgSortResetBtn">' + _t('fgSortReset') + '</button>';
            html += '</div>';
        }
        if (!groups.length) {
            html += '<div class="fg-empty-hint">' + _t('fgNoGroups') + '</div>';
        } else {
            groups.forEach(function (g) {
                var open = (g.id === expandedId);
                var sts = reorderByAllOrder(_groupStations(g)); // 分组展示自动跟随「全部电台」顺序
                html += '<div class="fav-group' + (open ? ' open' : '') + '" data-group-id="' + g.id + '">';
                // 头部自身必须带 data-group-id：点击名称/箭头时由事件委托 closest('[data-group-id]')
                // 取分组 id，此前该属性只在外层 .fav-group 上，取到 null → 点名称无反应
                html += '<div class="fav-group-header" data-action="toggle" data-group-id="' + g.id + '">';
                html += '<span class="fav-group-caret">' + (open ? '▾' : '▸') + '</span>';
                html += '<span class="fav-group-name">' + _escapeHtml(g.name) + '</span>';
                // 头部常驻紧凑操作：＋ 批量添加 / － 批量移出 / ⋯ 更多（重命名、解散）
                // 为什么收进「⋯」：375px 小屏上 4 个按钮会把组名挤到只剩 30px（约两个字），
                // 违反「组名要一眼看清」的原则。低频的改名/解散放菜单，高频的加减常驻。
                html += '<span class="fav-group-actions">';
                html += '<button type="button" class="fav-group-btn" data-action="add" data-group-id="' + g.id + '" title="' + _escapeHtml(_t('fgAddStation')) + '">＋</button>';
                html += '<button type="button" class="fav-group-btn" data-action="remove" data-group-id="' + g.id + '" title="' + _escapeHtml(_t('fgRemoveStation')) + '">－</button>';
                html += '<button type="button" class="fav-group-btn" data-action="more" data-group-id="' + g.id + '" title="' + _escapeHtml(_t('fgMore')) + '">⋯</button>';
                html += '</span>';
                html += '<span class="fav-group-count">' + sts.length + '</span>';
                html += '</div>';
                html += '<div class="fav-group-body"' + (open ? '' : ' style="display:none"') + '>';
                if (open) {
                    if (!sts.length) {
                        html += '<div class="fg-group-empty">' + _t('fgGroupEmpty') + '</div>';
                    } else {
                        html += '<div class="category-grid fav-group-grid">';
                        sts.forEach(function (s, i) {
                            html += window._buildStationCard(s, i, 'fav');
                        });
                        html += '</div>';
                    }
                    html += '<div class="fg-group-hint">' + _t('fgGroupHint') + '</div>';
                }
                html += '</div>';
                html += '</div>';
            });
        }
        html += '</div>';
        return html;
    }

    // 轻量输入弹窗（新建 / 重命名分组）
    function _inputModal(title, defaultVal, onOk) {
        var overlay = document.createElement('div');
        overlay.className = 'fg-modal-overlay';
        overlay.innerHTML =
            '<div class="fg-modal">' +
            '<div class="fg-modal-title">' + _escapeHtml(title) + '</div>' +
            '<input class="fg-modal-input" type="text" value="' + _escapeHtml(defaultVal || '') + '" maxlength="20" />' +
            '<div class="fg-modal-actions">' +
            '<button type="button" class="fg-modal-cancel">' + _t('fgCancel') + '</button>' +
            '<button type="button" class="fg-modal-ok">' + _t('fgOk') + '</button>' +
            '</div></div>';
        document.body.appendChild(overlay);
        var input = overlay.querySelector('.fg-modal-input');
        setTimeout(function () { try { input.focus(); } catch (e) {} }, 50);
        function close() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }
        overlay.querySelector('.fg-modal-cancel').addEventListener('click', close);
        overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
        overlay.querySelector('.fg-modal-ok').addEventListener('click', function () {
            var v = input.value.trim();
            if (!v) { try { input.focus(); } catch (e) {} return; }
            close();
            onOk(v);
        });
    }

    function _rerender() {
        var onFav = (window.getCurrentCategory && window.getCurrentCategory() === 'favorites')
            || (typeof window._currentCategory !== 'undefined' && window._currentCategory === 'favorites')
            || (typeof window._currentPage !== 'undefined' && window._currentPage === 'favorites');
        if (onFav) {
            var ph = document.getElementById('pageHome');
            if (ph && window._renderFavoritesPage) window._renderFavoritesPage(ph);
        }
    }

    function createGroup() {
        _inputModal(_t('fgNewGroup'), '', function (name) {
            var g = { id: _genId(), name: name, members: [] };
            groups.push(g);
            g.sortOrder = groups.length * 10;
            save();
            _sync({ type: 'group', id: g.id, name: g.name, sortOrder: g.sortOrder });
            // 新建后保持「全部电台」展开：新分组就在其上方一行，用户可立刻拖电台进去，
            // 不必再点一次「全部电台」；新分组本身以标题行+计数(0) 立即出现在列表里。
            expandedId = ALL_ID;
            _rerender();
            if (window.showToast) window.showToast(_t('fgGroupCreated'), 'info', 2000);
        });
    }
    function renameGroup(id) {
        var g = _getGroup(id);
        if (!g) return;
        _inputModal(_t('fgRename'), g.name, function (name) {
            g.name = name; save();
            _sync({ type: 'group', id: g.id, name: g.name, sortOrder: g.sortOrder });
            _rerender();
        });
    }
    function dissolveGroup(id) {
        var g = _getGroup(id);
        if (!g) return;
        if (!window.confirm(_t('fgDissolveConfirm'))) return;
        groups = groups.filter(function (x) { return x.id !== id; });
        // 解散的正好是当前展开项 → 回落到「全部电台」，避免整页折叠成一片标题
        if (expandedId === id) expandedId = ALL_ID;
        save();
        _sync({ type: 'group_delete', id: id });
        _rerender();
        if (window.showToast) window.showToast(_t('fgDissolved'), 'info', 2000);
    }
    function toggleGroup(id) {
        if (!id) return;
        expandedId = (expandedId === id) ? null : id;
        _rerender();
    }

    /**
     * 分组内电台的批量加入/移除面板。
     * mode = 'add'  显示所有收藏（已在本组的显示 ✓）
     * mode = 'remove' 只显示本组成员（可勾选移出）
     */
    var _selModal = null;   // 当前打开的面板节点（用于关闭）
    var _selGroup = null;   // 当前操作的分组对象
    var _selMode = null;    // 'add' | 'remove'
    var _selSelected = new Set();

    function _isStationInGroup(g, station) {
        return (g.members || []).some(function (m) { return _stationKeys(station).indexOf(m) !== -1; });
    }

    // 「⋯」更多菜单：低频操作（重命名 / 解散）收进来，给组名腾出宽度
    var _moreMenu = null;
    function _closeGroupMenu() {
        if (_moreMenu) {
            if (_moreMenu._fgEsc) document.removeEventListener('keydown', _moreMenu._fgEsc);
            _moreMenu.remove();
            _moreMenu = null;
        }
    }
    function _showGroupMenu(groupId) {
        var g = _getGroup(groupId);
        if (!g) return;
        _closeGroupMenu();

        var overlay = document.createElement('div');
        overlay.className = 'fg-select-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.innerHTML =
            '<div class="fg-action-sheet">' +
            '<div class="fg-action-sheet-title">' + _escapeHtml(g.name) + '</div>' +
            '<button type="button" class="fg-action-item" data-act="rename">' + _t('fgRename') + '</button>' +
            '<button type="button" class="fg-action-item danger" data-act="dissolve">' + _t('fgDissolve') + '</button>' +
            '<button type="button" class="fg-action-item cancel" data-act="cancel">' + _t('fgCancel') + '</button>' +
            '</div>';

        overlay.addEventListener('click', function (e) {
            if (e.target === overlay) { _closeGroupMenu(); return; }
            var btn = e.target.closest ? e.target.closest('[data-act]') : null;
            if (!btn) return;
            var act = btn.getAttribute('data-act');
            _closeGroupMenu();
            if (act === 'rename') renameGroup(groupId);
            else if (act === 'dissolve') dissolveGroup(groupId);
        });

        function _esc(e) { if (e.key === 'Escape') { e.preventDefault(); _closeGroupMenu(); } }
        document.addEventListener('keydown', _esc);
        overlay._fgEsc = _esc;

        document.body.appendChild(overlay);
        _moreMenu = overlay;
    }

    function _closeSelectionModal() {
        if (_selModal) {
            if (_selModal._fgEsc) document.removeEventListener('keydown', _selModal._fgEsc);
            _selModal.remove();
            _selModal = null;
        }
        _selGroup = null; _selMode = null; _selSelected.clear();
    }

    function _showSelectionModal(groupId, mode) {
        var g = _getGroup(groupId);
        if (!g) return;
        _selGroup = g;
        _selMode = mode;
        _selSelected.clear();

        var _t = window.t || function(k) { return k; };

        // 准备数据源：add 用 favorites；remove 用本组成员解析出的 station 对象
        var sourceStations = [];
        if (mode === 'add') {
            // 遍历所有收藏，过滤掉已在本组中的（不可重复添加）
            (favorites || []).forEach(function (s) {
                if (!s || _isStationInGroup(g, s)) return;
                sourceStations.push(s);
            });
            if (!sourceStations.length) {
                if (window.showToast) window.showToast(_t('fgAllInGroup') || '全部已在分组中', 'info', 2000);
                return;
            }
        } else {
            // mode === 'remove'：把本组成员 key 反查回 station 对象
            var keyToStation = {};
            (favorites || []).forEach(function (s) {
                if (!s) return;
                _stationKeys(s).forEach(function (k) { if (!keyToStation[k]) keyToStation[k] = s; });
            });
            (g.members || []).forEach(function (key) {
                var s = keyToStation[key];
                if (s && !sourceStations.some(function (x) { return x === s; })) sourceStations.push(s);
            });
            if (!sourceStations.length) {
                if (window.showToast) window.showToast(_t('fgGroupEmpty') || '该分组暂无电台', 'info', 2000);
                return;
            }
        }

        var overlay = document.createElement('div');
        overlay.className = 'fg-select-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', _t('fgSelectStations') || '选择电台');

        var panel = document.createElement('div');
        panel.className = 'fg-select-panel';

        // 标题栏
        var header = document.createElement('div');
        header.className = 'fg-select-header';
        header.innerHTML = '<span class="fg-select-title">' + _escapeHtml(g.name) + '</span>';
        var closeBtn = document.createElement('button');
        closeBtn.className = 'fg-select-close';
        closeBtn.textContent = '×';
        closeBtn.setAttribute('aria-label', '关闭');
        closeBtn.addEventListener('click', _closeSelectionModal);
        header.appendChild(closeBtn);

        // 控制栏：全选 / 计数
        var controls = document.createElement('div');
        controls.className = 'fg-select-controls';
        controls.innerHTML =
            '<button type="button" class="fg-select-toggle-btn" data-ctrl="toggle-all">'
            + _t('fgSelectAll') + '</button>'
            + '<span class="fg-select-count"></span>';
        controls.querySelector('[data-ctrl="toggle-all"]').addEventListener('click', function () {
            var allSelected = sourceStations.every(function (s) { return _selSelected.has(s); });
            if (allSelected) { sourceStations.forEach(function (s) { _selSelected.delete(s); }); }
            else { sourceStations.forEach(function (s) { _selSelected.add(s); }); }
            _renderSelectionBody(sourceStations, g, mode);
            _updateSelectionFooter(sourceStations.length);
        });
        var countEl = controls.querySelector('.fg-select-count');
        countEl.textContent = '';

        // 卡片列表（先占位，后渲染）
        var body = document.createElement('div');
        body.className = 'fg-select-body';

        // 底部按钮
        var footer = document.createElement('div');
        footer.className = 'fg-select-footer';
        footer.innerHTML =
            '<button type="button" class="fg-select-cancel-btn">' + _t('fgCancel') + '</button>'
            + '<button type="button" class="fg-select-confirm-btn" disabled>'
            + (mode === 'add' ? _t('fgSelectConfirm') : _t('fgSelectConfirmRemove'))
            + ' (<span class="fg-select-num">0</span>)</button>';
        footer.querySelector('.fg-select-cancel-btn').addEventListener('click', _closeSelectionModal);
        // 确认：批量加入 / 批量移出（一次保存 + 一次重绘，避免逐条触发）
        footer.querySelector('.fg-select-confirm-btn').addEventListener('click', function () {
            var picked = sourceStations.filter(function (s) { return _selSelected.has(s); });
            if (!picked.length) return;
            var changed = 0;
            picked.forEach(function (s) {
                if (mode === 'add') {
                    if (_addMember(g, s)) {
                        changed++;
                        _sync({ type: 'item_add', gid: g.id, key: _canonKey(s), name: s.name || '' });
                    }
                } else if (_removeMember(g, s)) {
                    changed++;
                    _sync({ type: 'item_del', gid: g.id, key: _canonKey(s) });
                }
            });
            _closeSelectionModal();
            if (changed) {
                save();
                _rerender();
                if (window.showToast) {
                    var msg = (mode === 'add'
                        ? (_t('fgAddedCount') || '已加入 {0} 台')
                        : (_t('fgRemovedCount') || '已移出 {0} 台')).replace('{0}', changed);
                    window.showToast(msg, 'info', 2000);
                }
            }
        });

        panel.appendChild(header);
        panel.appendChild(controls);
        panel.appendChild(body);
        panel.appendChild(footer);
        overlay.appendChild(panel);

        // 点击遮罩关闭
        overlay.addEventListener('click', function (e) { if (e.target === overlay) _closeSelectionModal(); });
        // ESC 关闭
        function _esc(e) { if (e.key === 'Escape') { e.preventDefault(); _closeSelectionModal(); } }
        document.addEventListener('keydown', _esc);
        overlay._fgEsc = _esc;

        document.body.appendChild(overlay);
        _selModal = overlay;

        // 渲染卡片（复用 _buildStationCard；它本身返回 <button class="station-card">，
        // 所以外层只能用中性容器 .fg-select-item 包一层，不能再套一个 .station-card）
        function _renderSelectionBody(stns, grp, m) {
            body.innerHTML = '';
            var idx = 0;
            stns.forEach(function (s) {
                if (!s) return;
                var item = document.createElement('div');
                item.className = 'fg-select-item';

                var inner = '';
                try {
                    if (typeof window._buildStationCard === 'function') {
                        inner = window._buildStationCard(s, idx, 'fav');
                    }
                } catch (e) {}
                if (!inner) {
                    inner = '<div class="station-card"><span class="station-card-name">'
                        + _escapeHtml(s.name || '') + '</span></div>';
                }
                item.innerHTML = inner;

                var card = item.querySelector('.station-card') || item;
                var isSelected = _selSelected.has(s);
                card.classList.toggle('fg-selected', isSelected);

                // 勾选圈：叠在卡片右上角（用 span：卡片本身是 <button>，不能嵌 div/按钮）
                var chk = document.createElement('span');
                chk.className = 'fg-select-check' + (isSelected ? ' fg-checked' : '');
                chk.textContent = isSelected ? '✓' : '';
                card.appendChild(chk);

                // 整张卡片可点击：点卡片或右上角圆圈都算切换选中
                item.addEventListener('click', function (e) {
                    if (e.preventDefault) e.preventDefault();
                    var checked = _selSelected.has(s);
                    if (checked) _selSelected.delete(s); else _selSelected.add(s);
                    card.classList.toggle('fg-selected', !checked);
                    chk.textContent = !checked ? '✓' : '';
                    chk.classList.toggle('fg-checked', !checked);
                    _updateSelectionFooter(stns.length);
                });

                body.appendChild(item);
                idx++;
            });
        }

        function _updateSelectionFooter(total) {
            var n = _selSelected.size;
            countEl.textContent = (_t('selectedCount') || '{0} selected').replace('{0}', n);
            var btn = footer.querySelector('.fg-select-confirm-btn');
            btn.disabled = (n === 0);
            btn.querySelector('.fg-select-num').textContent = n;
        }

        _renderSelectionBody(sourceStations, g, mode);
        _updateSelectionFooter(sourceStations.length);
    }

    // ============ 排序模式（「全部电台」手动序） ============
    function enterSortMode() {
        if (__sortMode) return;
        __sortMode = true;
        _normalizeManualOrder();
        expandedId = ALL_ID; // 展开「全部电台」，排序目标可见
        _rerender();
        if (window.showToast) window.showToast(_t('fgSortTip'), 'info', 3000);
    }
    function exitSortMode() {
        if (!__sortMode) return;
        __sortMode = false;
        _rerender();
        if (hasManualAllOrder() && window.showToast) window.showToast(_t('fgSortDone'), 'info', 2000);
    }
    function isSortMode() { return __sortMode; }
    // 提交拖拽结果：DOM 行序 → 手动序（规范 key），落盘
    function _commitDragOrder(grid) {
        var keys = [];
        for (var i = 0; i < grid.children.length; i++) {
            var k = grid.children[i].getAttribute ? grid.children[i].getAttribute('data-key') : null;
            if (k) keys.push(k);
        }
        if (keys.length) { __manualAllOrder = keys; saveManualOrder(); return true; }
        return false;
    }

    // ============ 排序模式（「全部电台」手动序） ============
    function enterSortMode() {
        if (__sortMode) return;
        __sortMode = true;
        _normalizeManualOrder();
        expandedId = ALL_ID; // 展开「全部电台」，排序目标可见
        _rerender();
        if (window.showToast) window.showToast(_t('fgSortTip'), 'info', 3000);
    }
    function exitSortMode() {
        if (!__sortMode) return;
        __sortMode = false;
        _rerender();
        if (hasManualAllOrder() && window.showToast) window.showToast(_t('fgSortDone'), 'info', 2000);
    }
    function isSortMode() { return __sortMode; }
    // 提交拖拽结果：DOM 行序 → 手动序（规范 key），落盘
    function _commitDragOrder(grid) {
        var keys = [];
        for (var i = 0; i < grid.children.length; i++) {
            var k = grid.children[i].getAttribute ? grid.children[i].getAttribute('data-key') : null;
            if (k) keys.push(k);
        }
        if (keys.length) { __manualAllOrder = keys; saveManualOrder(); return true; }
        return false;
    }

    // 绑定收藏页交互：每次重绘后调用
    function bind(container) {
        if (!container) return;
        // 新建分组按钮（位于「我的分组」区块头，每次重绘都重建 DOM）
        var newBtn = container.querySelector('#fgNewGroupBtn');
        if (newBtn) {
            newBtn.addEventListener('click', function (e) { e.stopPropagation(); createGroup(); });
        }
        // 排序按钮（全部电台手动序；切换时展开全部电台视图）
        var sortBtn = container.querySelector('#fgSortBtn');
        if (sortBtn) {
            sortBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                if (__sortMode) { exitSortMode(); }
                else { enterSortMode(); }
            });
        }
        var resetBtn = container.querySelector('#fgSortResetBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                clearManualOrder();
                if (__sortMode) { __sortMode = false; _rerender(); }
                if (window.showToast) window.showToast(_t('fgSortReset') + ' · ' + _t('fgSortTip'), 'info', 2500);
            });
        }
        // 分组区交互（事件委托；container 每次重绘元素不变、子元素重建，故仅绑定一次）
        // 同时覆盖「全部电台」折叠头（id = ALL_ID）与自定义分组，共用同一套手风琴逻辑。
        // 回归说明：commit 0f23cd2f 删拖拽时误删了这段 [data-action] 委托，导致分组头点击失效。
        if (!container._fgClickBound) {
            container.addEventListener('click', function (e) {
                var el = e.target.closest ? e.target.closest('[data-action]') : null;
                if (!el) return;
                var action = el.getAttribute('data-action');
                // 分组 id 从最近的 [data-group-id] 取：点击名称/箭头时被点的是内层 span，
                // 该属性在头部 .fav-group-header 上，不能只看被点元素本身
                var gidEl = el.closest ? el.closest('[data-group-id]') : null;
                var gid = gidEl ? gidEl.getAttribute('data-group-id') : null;
                if (action === 'toggle') toggleGroup(gid);
                else if (action === 'add') _showSelectionModal(gid, 'add');
                else if (action === 'remove') _showSelectionModal(gid, 'remove');
                else if (action === 'more') _showGroupMenu(gid);
            });
            container._fgClickBound = true;
        }
        // 排序拖拽（指针事件，移动端兼容）：仅「全部电台」组可拖，拖动结果写入手动序
        if (!container._fgDragBound) {
            container._fgDragBound = true;
            var _drag = null;
            container.addEventListener('pointerdown', function (e) {
                if (!__sortMode) return;
                var handle = e.target.closest ? e.target.closest('.fg-drag-handle') : null;
                if (!handle) return;
                var cell = handle.closest('.fg-sort-cell');
                if (!cell) return;
                e.preventDefault();
                try { handle.setPointerCapture(e.pointerId); } catch (err) {}
                _drag = { cell: cell, pid: e.pointerId, moved: false, sx: e.clientX, sy: e.clientY, grid: cell.parentElement };
            });
            container.addEventListener('pointermove', function (e) {
                if (!_drag || e.pointerId !== _drag.pid) return;
                if (!_drag.moved) {
                    if (Math.abs(e.clientX - _drag.sx) + Math.abs(e.clientY - _drag.sy) < 8) return;
                    _drag.moved = true;
                    _drag.cell.classList.add('fg-dragging');
                    _drag.grid.classList.add('fg-drag-active');
                }
                var target = null, at = document.elementFromPoint(e.clientX, e.clientY);
                if (at) {
                    var c = at.closest ? at.closest('.fg-sort-cell') : null;
                    if (c && c !== _drag.cell && _drag.grid.contains(c)) target = c;
                }
                if (target) {
                    var before = e.clientY < (target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2);
                    _drag.grid.insertBefore(_drag.cell, before ? target : target.nextSibling);
                }
            });
            function _endDrag(e) {
                if (!_drag || e.pointerId !== _drag.pid) return;
                var d = _drag; _drag = null;
                d.cell.classList.remove('fg-dragging');
                d.grid.classList.remove('fg-drag-active');
                if (!d.moved) return;
                if (_commitDragOrder(d.grid)) {
                    if (window.showToast) window.showToast(_t('fgSortTip'), 'info', 1500);
                }
                _rerender(); // 按新序重绘，手柄、顺序及提示同步
            }
            container.addEventListener('pointerup', _endDrag);
            container.addEventListener('pointercancel', _endDrag);
        }
    }

    load();
    loadManualOrder();
console.log('DBG module', JSON.stringify(localStorage?localStorage:_s))

    window.FavGroups = {
        ALL_ID: ALL_ID, // 「全部电台」在同一个手风琴里的 id，供 station-manager 渲染其折叠头
        renderSectionHTML: renderSectionHTML,
        isOpen: function (id) { return expandedId === id; },
        expand: function (id) { expandedId = id; _rerender(); },
        isSortMode: function () { return __sortMode; },
        enterSortMode: enterSortMode,
        exitSortMode: exitSortMode,
        hasManualAllOrder: hasManualAllOrder,
        clearManualOrder: clearManualOrder,
        allDisplayStations: allDisplayStations,
        allOrderedStations: allOrderedStations,
        allOrderIndexMap: allOrderIndexMap,
        reorderByAllOrder: reorderByAllOrder,
        canonKey: _canonKey,
        bind: bind,
        getGroupStations: getGroupStations,
        load: load,
        // ── 跨设备同步（fav-groups-sync.js）用到的接口 ──
        getGroups: function () { return groups; },
        /** 用服务端快照替换本地分组（保留展开状态，墓碑组自然消失） */
        replaceGroups: function (next) {
            groups = (next || []).map(function (g) {
                return { id: g.id, name: g.name, members: (g.members || []).slice(), sortOrder: g.sortOrder || 0 };
            });
            if (expandedId !== ALL_ID && !_getGroup(expandedId)) expandedId = ALL_ID;
            save();
            _rerender();
        },
        /** 按成员 key 反查本地收藏对象（同步上传时补 name、提升服务端解析成功率） */
        stationForKey: function (key) {
            var favs = favorites || [];
            for (var i = 0; i < favs.length; i++) {
                if (_stationKeys(favs[i]).indexOf(key) !== -1) return favs[i];
            }
            return null;
        },
        /** 成员 key 规范化（url 优先），同步模块也用同一套规则 */
        canonKey: _canonKey
    };
})();
