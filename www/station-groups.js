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
            return (typeof window.buildFavoritesDisplayList === 'function')
                ? window.buildFavoritesDisplayList() : [];
        }
        var g = _getGroup(id);
        if (!g) return [];
        return _groupStations(g);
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
        html += '<button type="button" class="fg-new-group-btn" id="fgNewGroupBtn">＋ ' + _t('fgNewGroup') + '</button>';
        html += '</div>';
        if (!groups.length) {
            html += '<div class="fg-empty-hint">' + _t('fgNoGroups') + '</div>';
        } else {
            groups.forEach(function (g) {
                var open = (g.id === expandedId);
                var sts = _groupStations(g);
                html += '<div class="fav-group' + (open ? ' open' : '') + '" data-group-id="' + g.id + '">';
                // 头部自身必须带 data-group-id：点击名称/箭头时由事件委托 closest('[data-group-id]')
                // 取分组 id，此前该属性只在外层 .fav-group 上，取到 null → 点名称无反应
                html += '<div class="fav-group-header" data-action="toggle" data-group-id="' + g.id + '">';
                // 排序手柄：按住上下拖动调整分组顺序（顺序会同步到其它设备）
                html += '<span class="fg-reorder-handle" data-action="reorder" data-group-id="' + g.id + '" role="button" aria-label="' + _escapeHtml(_t('fgReorder')) + '">⠿</span>';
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
                    html += '<div class="fg-group-hint">' + _t('fgDragHint') + '</div>';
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
    function addStationToGroup(id, station) {
        var g = _getGroup(id);
        if (!g || !station) return false; // 「全部电台」(ALL_ID) 不是拖拽目标，静默忽略
        var added = _addMember(g, station);
        save();
        if (added) {
            _sync({ type: 'item_add', gid: g.id, key: _canonKey(station), name: station.name || '' });
        }
        // 故意不动 expandedId：一次拖拽后保持「全部电台」展开，方便连续拖多个；
        // 目标分组的计数徽标会立刻 +1，若该分组本来就是展开的，卡片也会实时出现。
        _rerender();
        if (window.showToast) window.showToast(added ? _t('fgAddedToGroup') : _t('fgAlreadyInGroup'), added ? 'info' : 'warning', 2000);
        return added;
    }
    // 从卡片还原电台对象（优先 data-station JSON，回退 data-url 反查收藏）
    function _parseStation(card) {
        try {
            var raw = card.getAttribute('data-station');
            if (raw) {
                var obj = JSON.parse(raw);
                if (obj && (resolveStreamUrl(obj) || obj.station_uuid || obj.id != null)) return obj;
            }
        } catch (e) {}
        var url = card.getAttribute('data-url');
        var favs = favorites || [];
        for (var i = 0; i < favs.length; i++) {
            var s = favs[i];
            if (s && (s.url_resolved === url || s.url === url)) return s;
        }
        return null;
    }

    // ============ 拖拽入组（由卡片左侧的专用拖动按钮发起） ============
    // 卡片上已有两个手势：点按=播放、长按=切换收藏（见 station-manager.js 全局长按逻辑）。
    // 若把拖拽再压在卡片上，三者必然互相抢占（曾导致收藏页完全无法滚动）。
    // 独立按钮：只在按钮上启动拖拽，页面滚动与长按收藏都不受影响。
    var drag = null; // { card, startX, startY, station, clone, offX, offY, prevGrp }
    // 拖拽中自动滚动：手指贴近视口顶/底边缘时，自动滚动容器以露出上方/下方内容
    // （例如把「全部电台」里的电台拖到被遮挡在上方的「我的分组」），避免拖到顶部就够不着目标。
    var _dragScrollRAF = null;
    var _dragScrollDir = 0;
    var TOP_EDGE = 64;     // 距视口顶多少 px 触发向上自动滚动（露出「我的分组」）
    var BOTTOM_EDGE = 64;  // 距视口底多少 px 触发向下自动滚动
    var SCROLL_STEP = 7;   // 每帧滚动像素

    // 找到真正可滚动的祖先容器（向上遍历 overflow-y 为 scroll/auto 且内容溢出的元素）
    function _dragScroller() {
        var el = drag ? drag.card : null;
        while (el && el !== document.body && el !== document.documentElement) {
            var st = getComputedStyle(el);
            var oy = st.overflowY;
            if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1) return el;
            el = el.parentElement;
        }
        return document.scrollingElement || document.documentElement;
    }

    function _autoScrollTick() {
        if (!drag) { _stopAutoScroll(); return; }
        var sc = _dragScroller();
        if (!sc) { _stopAutoScroll(); return; }
        if (_dragScrollDir < 0) {
            var up = sc.scrollTop - SCROLL_STEP;
            if (up <= 0) { sc.scrollTop = 0; _stopAutoScroll(); return; }
            sc.scrollTop = up;
        } else if (_dragScrollDir > 0) {
            var max = sc.scrollHeight - sc.clientHeight;
            var down = sc.scrollTop + SCROLL_STEP;
            if (down >= max) { sc.scrollTop = max; _stopAutoScroll(); return; }
            sc.scrollTop = down;
        }
    }

    function _startAutoScroll(dir) {
        if (!drag) return;
        if (_dragScrollDir === dir && _dragScrollRAF) return;
        _stopAutoScroll();
        _dragScrollDir = dir;
        var last = 0;
        function loop(ts) {
            if (!drag) return;
            if (!last) last = ts;
            if (ts - last >= 16) { last = ts; _autoScrollTick(); }
            _dragScrollRAF = requestAnimationFrame(loop);
        }
        _dragScrollRAF = requestAnimationFrame(loop);
    }

    function _stopAutoScroll() {
        if (_dragScrollRAF) { cancelAnimationFrame(_dragScrollRAF); _dragScrollRAF = null; }
        _dragScrollDir = 0;
    }

    function _clearDrag() {
        _stopAutoScroll();
        if (drag && drag.clone && drag.clone.parentNode) drag.clone.parentNode.removeChild(drag.clone);
        if (drag && drag.prevGrp) drag.prevGrp.classList.remove('drag-over');
        drag = null;
    }

    /**
     * 取坐标下方「可投放分组」的外层 .fav-group 元素。
     * 「全部电台」(ALL_ID) 仅在「从自定义分组拖出」时才是有效投放目标（拖到它身上=把电台移出来源分组）；
     * 从「全部电台」自身拖出时落在它身上无意义，返回 null（不高亮也不处理）。
     * 返回外层 .fav-group 而非内层 .grp-card-wrap，保证整个分组区域都有 drag-over 高亮。
     */
    function _dropGroupAt(x, y) {
        var el = document.elementFromPoint(x, y);
        if (!el || !el.closest) return null;
        var holder = el.closest('[data-group-id]');
        if (!holder) return null;
        var id = holder.getAttribute('data-group-id');
        if (!id) return null;
        if (id === ALL_ID && drag && drag.sourceGroupId === ALL_ID) return null;
        return el.closest('.fav-group') || holder;
    }

    /**
     * 处理一次拖放：根据来源分组与目标分组决定「加入 / 移出 / 无操作」。
     *  - 目标=全部电台：仅当来源是某自定义分组时，把电台从来源分组「移出」。
     *  - 目标=自定义分组：
     *      来源=全部电台 → 加入该分组；
     *      来源=其它自定义分组 → 加入该分组（保留来源，一个台可同时存在于多个分组）；
     *      来源=自身 → 无操作。
     */
    function _handleDrop(sourceId, targetId, station) {
        if (!targetId || !station) return;
        if (targetId === ALL_ID) {
            if (sourceId && sourceId !== ALL_ID) {
                var sg = _getGroup(sourceId);
                if (sg && _removeMember(sg, station)) {
                    save();
                    _sync({ type: 'item_del', gid: sg.id, key: _canonKey(station) });
                    _rerender();
                    if (window.showToast) window.showToast(_t('fgRemoveFromGroup'), 'info', 2000);
                }
            }
            return;
        }
        if (sourceId === targetId) return; // 拖回原组，无操作
        addStationToGroup(targetId, station); // 加入（保留来源组）
    }

    /**
     * 提交新的分组顺序（拖拽排序后调用）。
     * 顺序是「整份列表」语义：同步时也整份上报，避免逐组比较拼错。
     */
    function commitOrder(ids) {
        if (!ids || !ids.length) return;
        var byId = {};
        groups.forEach(function (g) { byId[g.id] = g; });
        var ordered = [];
        ids.forEach(function (id) {
            if (byId[id]) { ordered.push(byId[id]); delete byId[id]; }
        });
        groups.forEach(function (g) { if (byId[g.id]) ordered.push(g); });
        if (ordered.length !== groups.length) return;
        groups = ordered;
        groups.forEach(function (g, i) { g.sortOrder = (i + 1) * 10; });
        save();
        _sync({ type: 'reorder', ids: groups.map(function (g) { return g.id; }) });
        _rerender();
    }

    function _bindCardDrag(card) {
        if (!card || card._fgDragBound) return;
        card._fgDragBound = true;

        // 在卡片最左侧注入拖动按钮（必须是 span：外层卡片本身已是 <button>）
        var handle = document.createElement('span');
        handle.className = 'fav-drag-handle';
        handle.setAttribute('role', 'button');
        handle.setAttribute('aria-label', _t('fgDragHandle'));
        handle.textContent = '⠿';
        card.insertBefore(handle, card.firstChild);

        // 拖动按钮上按下即进入拖拽（touch-action:none 已保证这里不会滚动页面）
        handle.addEventListener('touchstart', function (e) {
            if (e.touches.length !== 1) return;
            var t = e.touches[0];
            var rect = card.getBoundingClientRect();
            // 来源分组：卡片最近 [data-group-id] 祖先即外层 .fav-group（其 header 上挂了该属性）；
            // 「全部电台」卡片对应 .fav-group 的 id=ALL_ID，自定义分组卡片对应各自的 g_xxx。
            var wrap = card.closest('[data-group-id]');
            var sgid = wrap ? wrap.getAttribute('data-group-id') : ALL_ID;
            drag = {
                card: card,
                startX: t.clientX, startY: t.clientY,
                station: _parseStation(card),
                sourceGroupId: sgid,
                clone: null, offX: t.clientX - rect.left, offY: t.clientY - rect.top,
                prevGrp: null
            };
            card._didDrag = true; // 抑制松手时卡片自身的「播放」点击
            drag.clone = card.cloneNode(true);
            drag.clone.className = 'station-card fav-drag-clone';
            drag.clone.style.width = rect.width + 'px';
            drag.clone.style.height = rect.height + 'px';
            drag.clone.style.left = rect.left + 'px';
            drag.clone.style.top = rect.top + 'px';
            document.body.appendChild(drag.clone);
            if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) {} }
            if (e.cancelable) e.preventDefault();
        }, { passive: false });

        handle.addEventListener('touchmove', function (e) {
            if (!drag || drag.card !== card) return;
            if (e.cancelable) e.preventDefault(); // 仅在拖动按钮上禁止页面滚动
            var t = e.touches[0];
            var x = t.clientX, y = t.clientY;
            drag.clone.style.left = (x - drag.offX) + 'px';
            drag.clone.style.top = (y - drag.offY) + 'px';
            var grp = _dropGroupAt(x, y);
            if (drag.prevGrp && drag.prevGrp !== grp) drag.prevGrp.classList.remove('drag-over');
            if (grp) grp.classList.add('drag-over');
            drag.prevGrp = grp;
            // 拖到视口顶/底边缘 → 自动滚动容器，露出上方/下方被遮挡的内容（如「我的分组」）
            if (y <= TOP_EDGE) {
                _startAutoScroll(-1);
            } else if (y >= (window.innerHeight - BOTTOM_EDGE)) {
                _startAutoScroll(1);
            } else {
                _stopAutoScroll();
            }
        }, { passive: false });

        function _end(e) {
            if (!drag || drag.card !== card) return;
            var t = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
            if (t) {
                var grp = _dropGroupAt(t.clientX, t.clientY);
                if (grp && drag.station) {
                    _handleDrop(drag.sourceGroupId, grp.getAttribute('data-group-id'), drag.station);
                }
            }
            if (e.cancelable) e.preventDefault();
            _clearDrag();
            setTimeout(function () { card._didDrag = false; }, 0);
        }
        handle.addEventListener('touchend', _end, { passive: false });
        handle.addEventListener('touchcancel', function () { _clearDrag(); }, { passive: true });

        // 拖拽后抑制卡片自身的「播放」点击（capture 阶段拦截，避免误触播放）
        card.addEventListener('click', function (e) {
            if (card._didDrag) { e.stopPropagation(); e.preventDefault(); card._didDrag = false; }
        }, true);
    }

    /**
     * 分组拖拽排序：按住标题行左侧的 ⠿ 手柄上下拖动。
     * 移动过程中直接重排 DOM（所见即所得），松手时按 DOM 顺序提交。
     * 优先用 Pointer Events（鼠标/触摸/触控笔统一，桌面浏览器也能拖），
     * 老 WebView 无 PointerEvent 时回退到 touch 事件。
     * 只绑定一次（容器在重绘时元素不变），与卡片拖拽互不干扰。
     */
    function _bindGroupReorder(container) {
        if (!container || container._fgReorderBound) return;
        container._fgReorderBound = true;

        var dragEl = null, startY = 0, moved = false;

        function _customGroups() {
            return [].slice.call(container.querySelectorAll('.fav-group[data-group-id]'))
                .filter(function (el) {
                    var id = el.getAttribute('data-group-id');
                    return id && id !== ALL_ID && el !== dragEl;
                });
        }

        function _down(target, y) {
            var h = target && target.closest ? target.closest('.fg-reorder-handle') : null;
            if (!h) return false;
            var grp = h.closest('.fav-group');
            if (!grp || !grp.getAttribute('data-group-id')) return false;
            dragEl = grp;
            moved = false;
            startY = y;
            return true;
        }

        function _move(y, evt) {
            if (!dragEl) return;
            if (!moved && Math.abs(y - startY) < 6) return;
            if (!moved) { moved = true; dragEl.classList.add('fg-reordering'); }
            if (evt && evt.cancelable) evt.preventDefault();
            var list = _customGroups();
            if (!list.length) return;
            var before = null;
            for (var i = 0; i < list.length; i++) {
                var r = list[i].getBoundingClientRect();
                if (y < r.top + r.height / 2) { before = list[i]; break; }
            }
            if (before) {
                if (dragEl.nextSibling !== before) before.parentNode.insertBefore(dragEl, before);
            } else {
                var last = list[list.length - 1];
                if (dragEl.previousSibling !== last) last.parentNode.insertBefore(dragEl, last.nextSibling);
            }
        }

        function _finish() {
            if (!dragEl) return;
            var el = dragEl;
            dragEl = null;
            el.classList.remove('fg-reordering');
            if (!moved) return;
            var ids = [].slice.call(container.querySelectorAll('.fav-group[data-group-id]'))
                .map(function (x) { return x.getAttribute('data-group-id'); })
                .filter(function (id) { return id && id !== ALL_ID; });
            commitOrder(ids);
        }

        if (window.PointerEvent) {
            container.addEventListener('pointerdown', function (e) {
                if (e.button != null && e.button !== 0) return;
                _down(e.target, e.clientY);
            }, { passive: true });
            document.addEventListener('pointermove', function (e) { _move(e.clientY, e); }, { passive: false });
            document.addEventListener('pointerup', _finish, { passive: true });
            document.addEventListener('pointercancel', _finish, { passive: true });
            return;
        }

        // 回退：老 WebView 只有 touch 事件
        container.addEventListener('touchstart', function (e) {
            if (e.touches.length !== 1) return;
            _down(e.target, e.touches[0].clientY);
        }, { passive: true });
        container.addEventListener('touchmove', function (e) {
            if (!dragEl) return;
            _move(e.touches[0].clientY, e);
        }, { passive: false });
        container.addEventListener('touchend', _finish, { passive: true });
        container.addEventListener('touchcancel', _finish, { passive: true });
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

    // 绑定收藏页交互：每次重绘后调用
    function bind(container) {
        if (!container) return;
        _bindGroupReorder(container);
        // 拖拽源：收藏页所有电台卡片（「全部电台」网格 + 各自定义分组的卡片），均带左侧拖动按钮
        container.querySelectorAll('.fav-group-body .station-card').forEach(function (card) {
            _bindCardDrag(card);
        });
        // 新建分组按钮（位于「我的分组」区块头，每次重绘都重建 DOM）
        var newBtn = container.querySelector('#fgNewGroupBtn');
        if (newBtn) {
            newBtn.addEventListener('click', function (e) { e.stopPropagation(); createGroup(); });
        }
        // 分组区交互（事件委托；container 在重绘时元素不变，仅绑定一次）
        // 该委托同时覆盖「全部电台」的折叠头（id = ALL_ID），两者共用一套手风琴逻辑
        if (!container._fgClickBound) {
            container.addEventListener('click', function (e) {
                var el = e.target.closest ? e.target.closest('[data-action]') : null;
                if (!el) return;
                var action = el.getAttribute('data-action');
                // 分组 id 从最近的 [data-group-id] 上取，不只看被点元素本身：
                // 点击名称/箭头时被点的是内层 span，id 在头部 .fav-group-header 上
                var gidEl = el.closest ? el.closest('[data-group-id]') : null;
                var gid = gidEl ? gidEl.getAttribute('data-group-id') : el.getAttribute('data-group-id');
                if (action === 'toggle') toggleGroup(gid);
                else if (action === 'rename') renameGroup(gid);
                else if (action === 'dissolve') dissolveGroup(gid);
                else if (action === 'add') _showSelectionModal(gid, 'add');
                else if (action === 'remove') _showSelectionModal(gid, 'remove');
                else if (action === 'more') _showGroupMenu(gid);
                else if (action === 'reorder') { /* 排序手柄：按下拖动，不触发折叠 */ }
            });
            container._fgClickBound = true;
        }
    }

    load();

    window.FavGroups = {
        ALL_ID: ALL_ID, // 「全部电台」在同一个手风琴里的 id，供 station-manager 渲染其折叠头
        renderSectionHTML: renderSectionHTML,
        isOpen: function (id) { return expandedId === id; },
        expand: function (id) { expandedId = id; _rerender(); },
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
