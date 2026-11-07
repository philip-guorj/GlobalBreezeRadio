/**
 * safe-sources.js —— 分版本源开关
 *
 * 同一个前端，两种取台口径：
 *   Web / 安卓 / 浏览器 PWA  → 全量（含蜻蜓 / 喜马拉雅 / 荔枝等商业聚合源）
 *   iOS 包（Capacitor）        → 过滤掉商业平台直链，只留官方源与公有源
 *
 * 为什么：App Store 审核（Guideline 5.2.2 第三方版权内容）看的是"有没有权利分发这些流"，
 * 带商业平台直链等于自证侵权；去掉之后剩下的是各省广电 / CNR / 各类公开流。
 *
 * 判定顺序（任一命中即为安全模式）：
 *   1. localStorage.br_safe_sources === '1'   —— 手动强制开（调试 / 审核演示）
 *   2. localStorage.br_safe_sources === '0'   —— 手动强制关
 *   3. URL 带 ?safe=1
 *   4. Capacitor 平台为 ios
 *   5. UA 含 Capacitor/iOS 或 BreezeRadioiOS
 */
(function () {
    'use strict';

    var BLOCK_RE = /(qtfm\.cn|qingting\.fm|ximalaya|xmcdn|lizhi|ajmide)/i;

    var _cached = null;

    function _platform() {
        try {
            if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
                return String(window.Capacitor.getPlatform() || '');
            }
        } catch (e) { /* ignore */ }
        return '';
    }

    function isSafeMode() {
        if (_cached !== null) return _cached;
        var on = false;
        try {
            var forced = localStorage.getItem('br_safe_sources');
            if (forced === '1') on = true;
            else if (forced === '0') on = false;
            else if (/[?&]safe=1(?:&|$)/.test(location.search)) on = true;
            else if (_platform() === 'ios') on = true;
            else if (/Capacitor\/iOS|BreezeRadioiOS/i.test(navigator.userAgent || '')) on = true;
        } catch (e) { /* localStorage 不可用时按 UA 兜底 */ }
        _cached = on;
        return on;
    }

    /** 该 URL 是否指向商业聚合平台 */
    function isBlockedUrl(url) {
        return BLOCK_RE.test(String(url || ''));
    }

    /** 取一台的播放地址（兼容字段名差异） */
    function urlOf(st) {
        if (!st) return '';
        return st.url_resolved || st.urlResolved || st.url || st.streamUrl || '';
    }

    /** 过滤电台列表；非安全模式原样返回（不复制数组） */
    function filterList(list) {
        if (!isSafeMode() || !Array.isArray(list)) return list;
        var out = [];
        for (var i = 0; i < list.length; i++) {
            if (!isBlockedUrl(urlOf(list[i]))) out.push(list[i]);
        }
        if (out.length !== list.length) {
            console.log('[SafeSources] 过滤商业源 ' + (list.length - out.length) + ' 台 → ' + out.length);
        }
        return out;
    }

    /** 给 API URL 追加 safe=1（apiFetch 里调用） */
    function decorateUrl(url) {
        if (!isSafeMode() || typeof url !== 'string') return url;
        if (url.indexOf('/api/v1/') === -1) return url;
        if (/[?&]safe=/.test(url)) return url;
        return url + (url.indexOf('?') === -1 ? '?' : '&') + 'safe=1';
    }

    window.SafeSources = {
        isSafeMode: isSafeMode,
        isBlockedUrl: isBlockedUrl,
        filterList: filterList,
        decorateUrl: decorateUrl,
        urlOf: urlOf,
        /* 调试用：localStorage.br_safe_sources = '1' / '0' / 删除 */
        setMode: function (mode) {
            try {
                if (mode === null || mode === undefined) localStorage.removeItem('br_safe_sources');
                else localStorage.setItem('br_safe_sources', mode ? '1' : '0');
            } catch (e) {}
            _cached = null;
            console.log('[SafeSources] 当前模式：' + (isSafeMode() ? '安全（过滤商业源）' : '全量'));
        }
    };
})();
