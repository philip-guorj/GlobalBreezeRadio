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
            groups.forEach(function (g) {
                if (!g || typeof g !== 'object') return;
                if (typeof g.id !== 'string') g.id = _genId();
                if (typeof g.name !== 'string') g.name = '分组';
                if (!Array.isArray(g.members)) g.members = [];
            });
        } catch (e) { groups = []; }
    }

    function save() {
        try { localStorage.setItem(GROUPS_KEY, JSON.stringify(groups)); } catch (e) {}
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
    function _isMember(g, s) {
        var ks = _stationKeys(s);
        for (var i = 0; i < ks.length; i++) if (g.members.indexOf(ks[i]) !== -1) return true;
        return false;
    }
    function _addMember(g, s) {
        var ks = _stationKeys(s), added = false;
        ks.forEach(function (key) { if (g.members.indexOf(key) === -1) { g.members.push(key); added = true; } });
        return added;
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
            var idk = f.url_resolved || f.url || f.station_uuid || f.stationuuid || String(f.id != null ? f.id : '');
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

    // 清理已取消收藏的孤儿成员（每次渲染时执行，保持分组整洁）
    function _pruneOrphans() {
        var favs = favorites || [];
        var keys = {};
        favs.forEach(function (f) { _stationKeys(f).forEach(function (k) { keys[k] = 1; }); });
        var changed = false;
        groups.forEach(function (g) {
            var before = g.members.length;
            g.members = g.members.filter(function (m) { return keys[m]; });
            if (g.members.length !== before) changed = true;
        });
        if (changed) save();
    }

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
        _pruneOrphans();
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
                html += '<span class="fav-group-caret">' + (open ? '▾' : '▸') + '</span>';
                html += '<span class="fav-group-name">' + _escapeHtml(g.name) + '</span>';
                // 头部常驻「重命名 / 解散」：不再有「管理模式」，分组卡片直接可拖拽整理
                // （拖到「全部电台」移出本组、拖到其它分组加入）。「解散」虽是危险操作，但已有
                // window.confirm 二次确认，且只贴在展开分组头部右端，误触面可控。
                html += '<span class="fav-group-actions">';
                html += '<button type="button" class="fav-group-btn" data-action="rename" data-group-id="' + g.id + '">' + _t('fgRename') + '</button>';
                html += '<button type="button" class="fav-group-btn danger" data-action="dissolve" data-group-id="' + g.id + '">' + _t('fgDissolve') + '</button>';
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
            save();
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
            g.name = name; save(); _rerender();
        });
    }
    function dissolveGroup(id) {
        var g = _getGroup(id);
        if (!g) return;
        if (!window.confirm(_t('fgDissolveConfirm'))) return;
        groups = groups.filter(function (x) { return x.id !== id; });
        // 解散的正好是当前展开项 → 回落到「全部电台」，避免整页折叠成一片标题
        if (expandedId === id) expandedId = ALL_ID;
        save(); _rerender();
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
                if (obj && (obj.url_resolved || obj.url || obj.station_uuid || obj.id != null)) return obj;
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
                    _rerender();
                    if (window.showToast) window.showToast(_t('fgRemoveFromGroup'), 'info', 2000);
                }
            }
            return;
        }
        if (sourceId === targetId) return; // 拖回原组，无操作
        addStationToGroup(targetId, station); // 加入（保留来源组）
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

    // 绑定收藏页交互：每次重绘后调用
    function bind(container) {
        if (!container) return;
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
        load: load
    };
})();
