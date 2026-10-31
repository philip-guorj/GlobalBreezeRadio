/**
 * sandbox-bridge.js — 沙箱 APK 专用桥梁（仅存在于沙箱构建，不进 git）
 *
 * 作用：APK 内 WebView 的 origin 是 https://localhost，而前端所有请求指向
 *       https://dev.breezeradio.com.cn —— 属跨源；沙箱站点由 token 三档放行，
 *       因此凡发往沙箱域名的请求都必须带 ?sb=<token>（查询串方式可避开自定义头预检）。
 *
 * 覆盖范围：fetch / XMLHttpRequest / <img> / <audio|video> / <source> / setAttribute(src|href)
 *          + MutationObserver 兜底（innerHTML 注入的标签也能被改写）。
 */
(function () {
  'use strict';
  var HOST = 'dev.breezeradio.com.cn';
  var TOKEN = '00d8c2426a655f39c4f00d8d0edc4615';

  window.__BR_SANDBOX__ = { host: HOST, token: TOKEN, bridge: 'v1-970' };

  // 已带 sb= 的（仅查真实查询串位置；编码过的 sb%3D 不会误命中）
  function hasSb(u) { return /[?&]sb=/.test(u); }

  function withSb(u) {
    if (typeof u !== 'string' || !u) return u;
    // 非 http(s) 方案（blob:/data:/filesystem: 等）直接原样返回，绝不追加 sb=：
    //   blob: URL 的形态是 blob:https://<origin>/<uuid>，其“域名”只是该 blob 的
    //   origin、并非网络请求；追加 ?sb= 会让它变成非法 URL，媒体源随即失效
    //   （MEDIA_ERR_SRC_NOT_SUPPORTED）。hls.js(MSE)/离线缓存播放的都是 blob:。
    if (/^(blob|data|filesystem|about|javascript|mailto|tel):/i.test(u)) return u;
    if (u.indexOf(HOST) < 0) return u;
    if (hasSb(u)) return u;
    return u + (u.indexOf('?') < 0 ? '?' : '&') + 'sb=' + TOKEN;
  }
  window.__brSb = withSb;
  window.__brSbURL = function (u) {
    try { var a = new URL(u, location.href); return withSb(a.href); } catch (e) { return withSb(u); }
  };

  // ---------- 1) fetch ----------
  if (window.fetch) {
    var _fetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          input = withSb(input);
        } else if (input && typeof input.url === 'string') {
          var n = withSb(input.url);
          if (n !== input.url) input = new Request(n, input);
        }
      } catch (e) { /* 改写失败则原样发出 */ }
      return _fetch.call(this, input, init);
    };
  }

  // ---------- 2) XMLHttpRequest ----------
  if (window.XMLHttpRequest) {
    var _open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) {
      try { arguments[1] = withSb(u); } catch (e) { /* ignore */ }
      return _open.apply(this, arguments);
    };
  }

  // ---------- 3) 元素 URL 属性 ----------
  var URL_ATTRS = { src: 1, href: 1, poster: 1, data: 1 };

  if (window.Element && Element.prototype.setAttribute) {
    var _setAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      try {
        if (URL_ATTRS[String(name).toLowerCase()]) value = withSb(value);
      } catch (e) { /* ignore */ }
      return _setAttr.call(this, name, value);
    };
  }

  function patchProp(proto, prop) {
    if (!proto) return;
    var d = Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: d.enumerable,
      get: d.get,
      set: function (v) { return d.set.call(this, withSb(v)); }
    });
  }
  if (window.HTMLImageElement) patchProp(HTMLImageElement.prototype, 'src');
  if (window.HTMLMediaElement) patchProp(HTMLMediaElement.prototype, 'src');
  if (window.HTMLSourceElement) patchProp(HTMLSourceElement.prototype, 'src');

  // ---------- 4) MutationObserver 兜底（innerHTML 注入） ----------
  function sweep(root) {
    if (!root || root.nodeType !== 1) return;
    var tags = ['IMG', 'AUDIO', 'VIDEO', 'SOURCE', 'LINK', 'IFRAME'];
    var list = root.tagName && tags.indexOf(root.tagName) >= 0 ? [root] : root.querySelectorAll(tags.join(','));
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      ['src', 'href', 'poster'].forEach(function (a) {
        var v = el.getAttribute && el.getAttribute(a);
        if (v && v.indexOf(HOST) >= 0) {
          var fixed = withSb(v);
          if (fixed !== v) el.setAttribute(a, fixed);
        }
      });
    }
  }

  function boot() {
    sweep(document.documentElement);
    if (window.MutationObserver) {
      try {
        new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var m = muts[i];
            if (m.type === 'childList') {
              for (var j = 0; j < m.addedNodes.length; j++) sweep(m.addedNodes[j]);
            } else if (m.type === 'attributes') {
              sweep(m.target);
            }
          }
        }).observe(document.documentElement, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ['src', 'href', 'poster']
        });
      } catch (e) { /* ignore */ }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  console.log('[sandbox-bridge] 已加载 | host=' + HOST + ' | token=' + TOKEN.slice(0, 6) + '…');
})();
