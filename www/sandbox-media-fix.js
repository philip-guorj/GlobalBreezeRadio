/**
 * sandbox-media-fix.js — 沙箱 Web 端规避 sandbox-bridge.js 对 blob:/data: URL 的误改写
 *
 * 背景：sandbox-bridge.js（仅沙箱站点/沙箱 APK 注入）会给「字符串里含沙箱域名
 *   dev.breezeradio.com.cn 的 URL」追加 ?sb=<token>。而 blob: URL 的形态是
 *   blob:https://dev.breezeradio.com.cn/<uuid> —— 它的“域名”只是该 blob 的 origin，
 *   并非一次网络请求；追加 ?sb= 会让它变成非法 URL，媒体源直接失效
 *   （MEDIA_ERR_SRC_NOT_SUPPORTED / NotSupportedError）。
 *
 *   受影响的是：hls.js 走 MSE 播放 .m3u8 时 audio.src 是 blob；离线缓存
 *   (cache-system.js) 播放下载内容时也是 blob。于是沙箱页面「自动播放无声」、
 *   迷你播放栏收不到电台信息（markStationConnected 不触发 → 不滚动）。
 *   生产 Android/Web 不注入该桥，故无问题（与「沙箱页面的问题，安卓端没问题」一致）。
 *
 * 做法：仅在沙箱环境（window.__BR_SANDBOX__ 存在）下，对「非 http(s) 方案」
 *   （blob: / data: / filesystem:）绕过桥的改写，并还原可能已被误加的 sb 参数；
 *   http(s) URL 仍照常注入 ?sb=，不影响跨源代理等真实请求。
 *
 *   桥还会用 MutationObserver 回扫元素属性：把干净 blob 再次改坏。本文件对
 *   setAttribute 的非 http 分支同样直通原生并清理——因为「把属性设成它当前本就
 *   相同的值」不会产生新的 mutation，桥下一轮回扫时 fixed===current 便自然收敛，
 *   不会死循环。
 *
 * 生产环境不注入该桥，本文件整体 no-op。
 */
(function () {
    'use strict';
    if (!window.__BR_SANDBOX__) return;

    var NON_HTTP = /^(blob|data|filesystem):/i;
    var ATTR_URL = { src: 1, href: 1, poster: 1, data: 1 };

    // 去掉桥误加的 sb 查询参数（blob:/data:/filesystem: 本就不应带它）
    function clean(u) {
        if (typeof u !== 'string' || !NON_HTTP.test(u)) return u;
        var i = u.indexOf('?');
        if (i < 0) return u;
        var base = u.slice(0, i);
        var kept = [];
        var parts = u.slice(i + 1).split('&');
        for (var k = 0; k < parts.length; k++) {
            if (parts[k] && parts[k].slice(0, 3) !== 'sb=') kept.push(parts[k]);
        }
        return kept.length ? base + '?' + kept.join('&') : base;
    }

    // 借一个临时同源 iframe 取回「未被桥改写过」的原生实现
    function fromIframe(pick) {
        try {
            var f = document.createElement('iframe');
            f.style.display = 'none';
            document.documentElement.appendChild(f);
            var v = pick(f.contentWindow);
            f.parentNode.removeChild(f);
            return v;
        } catch (e) { return null; }
    }

    // 1) 媒体/图片/来源元素的 src 属性访问器
    ['HTMLMediaElement', 'HTMLSourceElement', 'HTMLImageElement'].forEach(function (cn) {
        var C = window[cn];
        if (!C || !C.prototype) return;
        var cur = Object.getOwnPropertyDescriptor(C.prototype, 'src');
        if (!cur || !cur.get || !cur.set) return;
        var nat = fromIframe(function (w) {
            try {
                var d = Object.getOwnPropertyDescriptor(w[cn].prototype, 'src');
                return d && d.set ? d : null;
            } catch (e) { return null; }
        });
        if (!nat) return;
        Object.defineProperty(C.prototype, 'src', {
            configurable: true,
            enumerable: cur.enumerable,
            get: cur.get,
            set: function (v) {
                if (typeof v === 'string' && NON_HTTP.test(v)) return nat.set.call(this, clean(v));
                return cur.set.call(this, v);
            }
        });
    });

    // 2) setAttribute：桥的 MutationObserver 回扫(el.setAttribute(a, fixed))也走这里。
    //    非 http 方案直通原生并还原 sb；但若「还原后与当前属性值相同」则必须直接跳过写入——
    //    setAttribute 即使值不变也会产生 mutation，不跳过就会与桥的回扫形成无限循环（页面卡死）。
    (function () {
        var cur = Element.prototype.setAttribute;
        var nat = fromIframe(function (w) { return w.Element.prototype.setAttribute; });
        if (!nat) return;
        Element.prototype.setAttribute = function (name, value) {
            var k = String(name).toLowerCase();
            if (ATTR_URL[k] && typeof value === 'string' && NON_HTTP.test(value)) {
                var cleaned = clean(value);
                var now = null;
                try { now = this.getAttribute(name); } catch (e) { now = null; }
                if (now === cleaned) return; // 已是目标值，跳过写入以终止回扫循环
                return nat.call(this, name, cleaned);
            }
            return cur.call(this, name, value);
        };
    })();
})();
