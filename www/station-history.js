/**
 * station-history.js — 收听历史页面（底部导航第 2 个 Tab「历史」，位于「下载」左侧）
 *
 * 展示最近 7 个自然日收听过的电台名录，按日期分组（同日同台只保留一条）。
 * 按用户要求：只显示电台名录（图标 / 电台名 / 国家），不显示任何收听时长。
 *
 * 数据源：
 *   - 已登录：GET /me/history（服务端已 JOIN stations，
 *     记录含 station_id / station_name / favicon / country / url_resolved / played_at）
 *   - 匿名：本地 localStorage('brListeningHistory') + 服务端设备历史
 *     （设备历史仅有 station_id 等基础字段，缺名字时尽量从已加载电台数据补全；
 *      补全不了则显示占位名且不可回播，避免误点。）
 */
(function () {
    'use strict';

    var HISTORY_DAYS = 7;   // 展示最近 7 个自然日
    var PAGE_SIZE = 100;    // /me/history 单页条数
    var MAX_PAGES = 6;      // 登录用户分页拉取上限（防御：最多 600 条）
    var _loading = false;   // 防重入
    var _loadFailed = false;
    var _rows = [];         // 已渲染行数据（事件委托查表）

    function _el(id) { return document.getElementById(id); }

    /** i18n 取词（带默认值兜底，字典缺失时回退中文，页面永不空白） */
    function _t(k, d) {
        try {
            var fn = (typeof globalThis !== 'undefined' && globalThis.t) ||
                    (typeof window !== 'undefined' && window.t);
            if (typeof fn === 'function') {
                var s = fn(k);
                if (s && s !== k) return s;
            }
        } catch (e) { /* ignore */ }
        return d;
    }

    function _pad(n) { return (n < 10 ? '0' : '') + n; }

    function _esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * 时间解析到毫秒；解析失败返回 0。
     * 带时区标记（Z / ±HH:MM）的字符串交给 Date.parse 自行换算；
     * 不带时区的字符串（旧接口会返回 'YYYY-MM-DD HH:MM:SS'）按「设备本地时间」解析——
     * 服务端 user_history.played_at 是 timestamp without time zone，存的就是服务器本地墙上时间
     * （生产 Asia/Shanghai），若当成 UTC 会整体偏移 8 小时、把深夜的记录算到前一天/后一天。
     * 新接口已随带偏移返回，此处只作旧数据兜底。
     */
    function _toMs(v) {
        if (v === null || v === undefined || v === '') return 0;
        if (typeof v === 'number') return v > 1e12 ? v : v * 1000; // ms 或 s
        if (v instanceof Date) return v.getTime();
        var s = String(v).trim();
        if (!s) return 0;
        // 截断微秒/纳秒为毫秒（部分引擎拒绝 >3 位小数）
        s = s.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\.(\d{3})\d+/, '$1T$2.$3');
        // 无时区标记 → 保持原样（按本地时间解析），仅统一分隔符
        s = s.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/, '$1T$2');
        s = s.replace(' ', 'T');
        var t = Date.parse(s);
        return isNaN(t) ? 0 : t;
    }

    /** 窗口起点：今天 0 点往前数 (HISTORY_DAYS - 1) 天 */
    function _cutoffMs() {
        var now = new Date();
        var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        return startOfToday - (HISTORY_DAYS - 1) * 86400000;
    }

    function _dayKey(d) {
        return d.getFullYear() + '-' + _pad(d.getMonth() + 1) + '-' + _pad(d.getDate());
    }

    function _dayLabel(d) {
        var now = new Date();
        var k = _dayKey(d);
        if (k === _dayKey(now)) return _t('phToday', '今天');
        if (k === _dayKey(new Date(now.getTime() - 86400000))) return _t('phYesterday', '昨天');
        var weekdays = _t('phWeekday', ['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
        var wd = (Array.isArray(weekdays) ? weekdays : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'])[d.getDay()];
        return _t('phDay', '{0}月{1}日').replace('{0}', d.getMonth() + 1).replace('{1}', d.getDate()) + ' ' + wd;
    }

    /** 从已加载电台数据按 sid（uuid 或内部 id）查台，用于匿名记录补全展示信息 */
    function _lookupBySid(sid) {
        var all = window.stations;
        if (!Array.isArray(all) || !sid) return null;
        sid = String(sid);
        for (var i = 0; i < all.length; i++) {
            var s = all[i];
            if (!s) continue;
            if (String(s.station_uuid) === sid || String(s.id) === sid ||
                String(s.station_id) === sid || String(s.uid) === sid) return s;
        }
        return null;
    }

    /** 归一化为统一记录；无 sid 或无时间则返回 null */
    function _norm(r, ts) {
        if (!r || !ts) return null;
        var sid = r.station_id != null ? r.station_id : (r.stationId != null ? r.stationId : '');
        if (sid === null || sid === undefined || String(sid) === '') return null;
        var rec = {
            sid: String(sid),
            name: r.station_name || r.name || '',
            url: resolveStreamUrl(r) || '',
            favicon: r.favicon || '',
            country: r.country || '',
            cc: r.countrycode || r.cc || '',
            ts: ts
        };
        if (!rec.name || !rec.url) {
            var s = _lookupBySid(rec.sid);
            if (s) {
                if (!rec.name) rec.name = s.name || s.n || '';
                if (!rec.url) rec.url = s.url_resolved || s.r || '';
                if (!rec.favicon) rec.favicon = s.favicon || s.f || '';
                if (!rec.country) rec.country = s.country || s.c || '';
                if (!rec.cc) rec.cc = s.countrycode || '';
            }
        }
        return rec;
    }

    /** 登录用户：/me/history 分页拉取，直到记录已越过 7 天窗口或达到页数上限 */
    function _loadLoggedIn() {
        var cutoff = _cutoffMs();
        var out = [];
        function page(offset) {
            return window.fetchListeningHistory(PAGE_SIZE, offset).then(function (resp) {
                var rows = (resp && resp.data) || [];
                for (var i = 0; i < rows.length; i++) {
                    var ts = _toMs(rows[i].played_at != null ? rows[i].played_at : rows[i].created_at);
                    if (!ts) continue;
                    if (ts < cutoff) return out; // 之后（更早）的记录都不用再拉
                    var n = _norm(rows[i], ts);
                    if (n) out.push(n);
                }
                if (rows.length < PAGE_SIZE || offset >= (MAX_PAGES - 1) * PAGE_SIZE) return out;
                return page(offset + PAGE_SIZE);
            });
        }
        return page(0).catch(function () { return out; });
    }

    /** 匿名：本地历史 + 服务端设备历史（最多合并 2 页各 200 条） */
    function _loadAnonymous() {
        var cutoff = _cutoffMs();
        var out = [];
        function collect(rows) {
            for (var i = 0; i < rows.length; i++) {
                var raw = rows[i];
                var ts = _toMs(raw._t != null ? raw._t : (raw.played_at != null ? raw.played_at : raw.created_at));
                if (!ts || ts < cutoff) continue;
                var n = _norm(raw, ts);
                if (n) out.push(n);
            }
        }
        var p1 = window.fetchListeningHistory(200, 0);
        var p2 = window.fetchListeningHistory(200, 200);
        return Promise.all([p1, p2]).then(function (results) {
            for (var i = 0; i < results.length; i++) {
                collect((results[i] && results[i].data) || []);
            }
            return out;
        }).catch(function () {
            try { collect(JSON.parse(localStorage.getItem('brListeningHistory') || '[]')); }
            catch (e) { /* 忽略损坏数据 */ }
            return out;
        });
    }

    function _loadAll() {
        var logged = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
        return logged ? _loadLoggedIn() : _loadAnonymous();
    }

    /** 按日期分组 + 同日同台去重（名录）；结果按日期从新到旧 */
    function _groupByDay(list) {
        list.sort(function (a, b) { return b.ts - a.ts; });
        var days = [];
        var byKey = {};
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            var key = _dayKey(new Date(r.ts));
            var g = byKey[key];
            if (!g) {
                g = byKey[key] = { label: _dayLabel(new Date(r.ts)), stations: [] };
                days.push(g);
            }
            var hit = null;
            for (var j = 0; j < g.stations.length; j++) {
                if (g.stations[j].sid === r.sid) { hit = g.stations[j]; break; }
            }
            if (hit) {
                if (!hit.url && r.url) { hit.url = r.url; hit.name = hit.name || r.name; }
                if (!hit.favicon && r.favicon) hit.favicon = r.favicon;
                if (!hit.country && r.country) hit.country = r.country;
                if (!hit.cc && r.cc) hit.cc = r.cc;
                hit.ts = Math.max(hit.ts, r.ts);
            } else {
                g.stations.push(r);
            }
        }
        return days;
    }

    function _fallbackName(sid) {
        return sid ? _t('phStationPrefix', '电台 #') + String(sid).slice(0, 8) : _t('phUnknownStation', '未知电台');
    }

    /** 渲染日期分组 + 电台名录行（不显示任何时长信息） */
    function _render(days) {
        var list = _el('historyList');
        if (!list) return;
        _rows = [];
        if (!days || !days.length) {
            list.innerHTML = '<div class="history-empty">'
                + (_loadFailed ? _t('phFailed', '收听历史加载失败，请检查网络后重试。')
                    : _t('phEmpty', '过去 7 天还没有收听记录。'))
                + '<div class="history-empty-sub">' + _t('phEmptySub', '打开任意电台收听 30 秒以上，就会出现在这里。') + '</div></div>';
            return;
        }
        var h = '';
        var opened = false;
        for (var i = 0; i < days.length; i++) {
            var g = days[i];
            if (!g.stations.length) continue;
            // 默认仅展开第一组（最近一天，通常为今天），其余日期折叠
            var isOpen = !opened;
            opened = true;
            var _countKey = g.stations.length === 1 ? 'phCountOne' : 'phCount';
            var _count = _t(_countKey, '{0} 个电台').replace('{0}', g.stations.length);
            h += '<div class="history-date-item' + (isOpen ? ' history-open' : '') + '">'
                + '<div class="history-date-group" role="button" tabindex="0" aria-expanded="'
                + (isOpen ? 'true' : 'false') + '" aria-label="' + _esc(g.label)
                + (g.stations.length > 1 ? ',' : ' ') + ' ' + _esc(_count) + '">'
                + '<span class="history-date-label">' + _esc(g.label) + '</span>'
                + '<span class="history-date-count">' + _esc(_count) + '</span>'
                + '<span class="history-date-arrow" aria-hidden="true">▾</span>'
                + '</div>'
                + '<div class="history-date-body">';
            for (var j = 0; j < g.stations.length; j++) {
                var s = g.stations[j];
                var idx = _rows.length;
                _rows.push(s);
                var name = _esc(s.name || _fallbackName(s.sid));
                var sub = _esc(s.country || s.cc || '');
                var hasUrl = !!s.url;
                var favicon = (s.favicon && /^(https?:)?\/\//i.test(s.favicon)) ? s.favicon : '';
                var rowCls = 'history-row' + (hasUrl ? '' : ' history-row-disabled');
                var icon = favicon
                    ? window._faviconImgTag(favicon, '', '', '', s)
                    : '';
                h += '<div class="' + rowCls + '" role="button" tabindex="0" data-i="' + idx
                    + '" aria-label="' + _esc(_t('phPlayAria', '播放')) + ' ' + name + '">'
                    + '<div class="history-row-icon">' + icon + '</div>'
                    + '<div class="history-row-info"><div class="history-row-name">' + name + '</div>'
                    + (sub ? '<div class="history-row-sub">' + sub + '</div>' : '')
                    + '</div></div>';
            }
            h += '</div></div>';
        }
        list.innerHTML = h;
    }

    function _play(s) {
        var name = s.name || _fallbackName(s.sid);
        var extra = {};
        if (s.country) extra.country = s.country;
        if (s.cc) extra.countrycode = s.cc;
        if (typeof window.playStationByUrl === 'function') {
            window.playStationByUrl(s.url, name, s.favicon || '', s.sid, extra);
        }
    }

    /** 切换某个日期组的展开/收起（手风琴：同一时刻只展开一个分组，点已展开的分组则收起） */
    function _toggleDay(header) {
        var item = header && header.parentElement;
        if (!item || !item.classList) return;
        // 先收起其它所有已展开的分组
        var container = item.parentElement;
        if (container && container.querySelectorAll) {
            var others = container.querySelectorAll('.history-date-item.history-open');
            for (var i = 0; i < others.length; i++) {
                if (others[i] === item) continue;
                others[i].classList.remove('history-open');
                var hd = others[i].querySelector('.history-date-group');
                if (hd) hd.setAttribute('aria-expanded', 'false');
            }
        }
        // 再切换当前分组
        var open = item.classList.toggle('history-open');
        header.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function _onListClick(e) {
        var header = e.target && e.target.closest ? e.target.closest('.history-date-group') : null;
        if (header) { _toggleDay(header); return; }
        var row = e.target && e.target.closest ? e.target.closest('.history-row') : null;
        if (!row || row.classList.contains('history-row-disabled')) return;
        var s = _rows[row.getAttribute('data-i')];
        if (s && s.url) _play(s);
    }

    function _onListKey(e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var t = e.target;
        if (t && t.classList && t.classList.contains('history-date-group')) {
            e.preventDefault();
            _toggleDay(t);
            return;
        }
        var row = t && t.closest ? t.closest('.history-row') : null;
        if (row) { e.preventDefault(); row.click(); }
    }

    /**
     * 切换到「历史」Tab 时刷新页面（由 page-router.js 调用）
     * 已有内容时先保留旧列表，数据到达后整体替换，避免闪烁。
     */
    window.refreshHistoryPage = function () {
        if (_loading) return;
        var list = _el('historyList');
        if (!list) return;
        _ensureListBinding();
        var hadContent = list.children.length > 0 &&
            !list.querySelector('.history-loading, .history-empty');
        if (!hadContent) {
            list.innerHTML = '<div class="history-loading">' + _historySkeleton() + '</div>';
        }
        _loading = true;
        _loadFailed = false;
        _loadAll().then(function (rows) {
            _loading = false;
            _render(_groupByDay(rows || []));
        }).catch(function () {
            _loading = false;
            _loadFailed = true;
            _render([]);
        });
    };

    // 事件委托：每个 #historyList 节点绑定一次，行点击播放。
    // 历史视图 2026-11-06 起为首页内动态注入视图：节点每次切换重建，
    // 旧节点丢弃、新节点无标记 → 按节点重绑，永不漏绑/重绑。
    var _boundList = null;
    function _ensureListBinding() {
        var list = _el('historyList');
        if (!list || list === _boundList) return;
        _boundList = list;
        list.addEventListener('click', _onListClick);
        list.addEventListener('keydown', _onListKey);
    }

    // 语言切换时刷新已渲染的历史列表（动态内容不会自动跟随 applyTranslations）
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        window.eventBus.on('language-changed', function () {
            var list = _el('historyList');
            if (list && list.children.length && !list.querySelector('.history-loading')) {
                _render(_groupByDay(_rows));
            }
        });
    }
})();
function _historySkeleton() {
    var rows = '';
    for (var i = 0; i < 5; i++) rows += '<div class="skeleton-grid-cell" style="height:56px"></div>';
    return '<div class="skeleton-grid" style="grid-template-columns:1fr; gap:8px" aria-hidden="true">' + rows + '</div>';
}

