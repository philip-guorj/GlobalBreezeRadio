/* global */
/**
 * longpress-favorite.js — 全局动作：电台卡片长按 → 收藏/取消收藏（v7.0.29+）
 *
 * 设计（2026-11-09 用户指定）：
 * - document 级委托 pointerdown，匹配全部卡片面的电台卡片：
 *   .recommend-card（推荐/探索页播放列表卡）· .station-card（栏目面板/收藏列表）
 *   .category-card（探索结果格）· .search-result-item（搜索）· .spp-rec-item（浮播小卡）
 * - 按住 550ms 不动（位移 ≥12px、滚动、抬指即取消）→ 切换收藏 + 轻震动 + 轻提示 toast；
 *   长按命中后的下一次 click 被吞掉（卡片本体点击 = 播放，不被长按误触发）。
 * - 复用 station-favorites.js 的切换函数（本地存 + 服务器同步 + 收藏按钮刷新）：
 *   toggleRecommendFavorite / toggleRankingFavorite / toggleFavorite；
 *   列表都找不到而卡片带 data-station 时兜底 _toggleStationFavorite。
 * - 台数据解析：先 data-station JSON（完整对象），再按 data-station-id / data-url
 *   在 _recommendData / _rankingData / stations 三个已知列表里匹配。
 * - toast 自包含（本应用 window.showToast 是 no-op 兜底桩，不可依赖）。
 */
(function () {
    'use strict';
    if (window.__LPF_INITED) return;
    window.__LPF_INITED = true;

    var HOLD_MS = 550, MOVE_TOL = 12;
    var CARD_SEL = '.recommend-card,.station-card,.category-card,.search-result-item,.spp-rec-item,.playlist-card';
    var NO_LP_SEL = '.favorite-btn,.cache-btn';
    var _ctx = null;         // { card, info, x, y, timer }
    var _suppressUntil = 0;  // 长按命中后的全局吞 click 窗口（收藏切换会重渲染卡片，节点会换，必须用全局时间戳）

    function cardOf(el) { return (el && el.closest) ? el.closest(CARD_SEL) : null; }

    function hit(s, id, url) {
        if (id && (String(s.id) === id || String(s.uuid) === id)) return true;
        if (url && (s.url === url || s.url_resolved === url)) return true;
        return false;
    }

    function resolve(card) {
        var byId = card.getAttribute('data-station-id') || '';
        var byUrl = card.getAttribute('data-url') || card.getAttribute('data-uuid') || '';
        var st = null;
        var raw = card.getAttribute('data-station');
        if (raw) { try { st = JSON.parse(raw); } catch (e) { st = null; } }
        var lists = [
            [window._recommendData, window.toggleRecommendFavorite],
            [window._rankingData, window.toggleRankingFavorite],
            [window.stations, window.toggleFavorite]
        ];
        for (var li = 0; li < lists.length; li++) {
            var arr = lists[li][0], fn = lists[li][1];
            if (!arr || !fn) continue;
            for (var i = 0; i < arr.length; i++) {
                var s = arr[i];
                if (!s) continue;
                if (hit(s, byId, byUrl) || (st && (s === st || (st.url && (s.url === st.url || s.url_resolved === st.url))))) {
                    var idx = i;
                    return { st: s, toggle: function () { fn(idx); } };
                }
            }
        }
        if (st && (st.url || st.url_resolved) && window._toggleStationFavorite) {
            return { st: st, toggle: function () { window._toggleStationFavorite(st, 'lpf-' + Date.now()); } };
        }
        return null;
    }

    function showToast(msg) {
        var el = document.getElementById('lpfToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'lpfToast';
            el.style.cssText = 'position:fixed;left:50%;bottom:calc(30px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:16000;background:rgba(20,16,14,.88);color:#fff;padding:8px 16px;border-radius:9999px;font-size:13px;line-height:1.3;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;pointer-events:none;opacity:0;transition:opacity .18s ease;white-space:nowrap;';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.style.opacity = '1';
        clearTimeout(el._t);
        el._t = setTimeout(function () { el.style.opacity = '0'; }, 1500);
    }

    function onFire() {
        if (!_ctx) return;
        var ctx = _ctx;
        _ctx = null;
        var info = ctx.info;
        // 先落抑制窗口：全局时间戳 + 原卡片 DOM 标记（双保险）
        _suppressUntil = Date.now() + 1200;
        try { ctx.card.setAttribute('data-lpf-suppress', String(Date.now() + 1200)); } catch (e) {}
        var wasFav = (window.isFavorite && info.st) ? !!window.isFavorite(info.st) : false;
        try { info.toggle(); } catch (err) { console.warn('[longpress-fav] 切换失败', err); return; }
        // 即时更新收藏视觉：左边缘竖条由 .favorited 驱动；卡片未被重渲染时手动同步类名
        try {
            var sid = ctx.card.getAttribute('data-station-id') || '';
            var fresh = document.contains(ctx.card) ? ctx.card : null;
            if (!fresh && sid) {
                var all = document.querySelectorAll('[data-station-id]');
                for (var k = 0; k < all.length; k++) {
                    if (all[k].getAttribute('data-station-id') === sid) { fresh = all[k]; break; }
                }
            }
            if (fresh) { fresh.classList.toggle('favorited', !wasFav); }
        } catch (e2) {}
        try {
            if (window.brHaptic) { window.brHaptic('light'); }
            else if (navigator.vibrate) { navigator.vibrate(40); }
        } catch (e) {}
        var key = wasFav ? 'longPressUnfav' : 'longPressFav';
        var dft = wasFav ? '已取消收藏' : '已收藏 ★';
        var msg = (typeof window.t === 'function') ? window.t(key, dft) : dft;
        showToast(msg);
    }

    document.addEventListener('pointerdown', function (e) {
        if (e.target.closest && e.target.closest(NO_LP_SEL)) return;
        var card = cardOf(e.target);
        if (!card) return;
        var info = resolve(card);
        if (!info) return;
        _ctx = { card: card, info: info, x: e.clientX, y: e.clientY, timer: setTimeout(onFire, HOLD_MS) };
    }, { passive: true });

    document.addEventListener('pointermove', function (e) {
        if (!_ctx) return;
        var dx = e.clientX - _ctx.x, dy = e.clientY - _ctx.y;
        if (dx * dx + dy * dy > MOVE_TOL * MOVE_TOL) { clearTimeout(_ctx.timer); _ctx = null; }
    }, { passive: true });

    ['pointerup', 'pointercancel'].forEach(function (ev) {
        document.addEventListener(ev, function () {
            if (_ctx) { clearTimeout(_ctx.timer); _ctx = null; }
        }, { passive: true });
    });

    window.addEventListener('scroll', function () {
        if (_ctx) { clearTimeout(_ctx.timer); _ctx = null; }
    }, { passive: true, capture: true });

    // 吞掉长按命中后卡片本体的一次 click（卡片 onclick = 播放）
    // 判定用卡元素上的 data-lpf-suppress 时间戳（DOM 状态，跨实例/时序稳定）
    document.addEventListener('click', function (e) {
        var card = cardOf(e.target);
        if (!card) return;
        var until = Math.max(_suppressUntil, parseInt(card.getAttribute('data-lpf-suppress') || '0', 10) || 0);
        if (!until || Date.now() > until) return;
        _suppressUntil = 0;
        try { card.removeAttribute('data-lpf-suppress'); } catch (err) {}
        e.preventDefault();
        e.stopPropagation();
    }, true);

    // 触控设备：卡片上的长按会弹系统右键菜单 → 按住期间阻止（桌面右键不受影响）
    if (window.matchMedia && matchMedia('(pointer:coarse)').matches) {
        document.addEventListener('contextmenu', function (e) {
            if (cardOf(e.target)) e.preventDefault();
        });
    }
})();
