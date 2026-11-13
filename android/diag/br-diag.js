/**
 * br-diag.js —— 安卓真机诊断（仅存在于 android assets，不进 www/ 源码）
 *
 * 为什么走 console 而不是 HTTP：页面 origin 是 https://localhost，向
 * http://127.0.0.1 发请求会被 WebView 混合内容策略拦掉。而 Capacitor 的
 * BridgeWebChromeClient.onConsoleMessage 会把 console 转发到 logcat
 * （tag: Console），所以用 console.log 上报最稳，adb logcat 直接读。
 *
 * 上报前缀 BRDIAG| 便于 grep。
 */
(function () {
  var P = 'BRDIAG|';
  function send(kind, data) {
    try {
      // 单行 JSON，避免 logcat 换行截断
      console.log(P + kind + '|' + JSON.stringify(data));
    } catch (e) {}
  }

  function px(v) { return Math.round(v); }

  function snap(tag) {
    var doc = document.documentElement;
    var ps = Array.prototype.slice.call(document.querySelectorAll('.pl-panel'));
    var panels = ps.map(function (p, i) {
      var cs = getComputedStyle(p);
      var r = p.getBoundingClientRect();
      return {
        i: i,
        on: p.classList.contains('pl-pane-on'),
        op: Number(cs.opacity),
        inert: p.hasAttribute('inert'),
        rect: [px(r.left), px(r.top), px(r.right), px(r.bottom)]
      };
    });
    // 可见面板两两相交检测（>4px 才算真重叠）
    var vis = panels.filter(function (p) { return p.op > 0.01; });
    var hits = [];
    for (var a = 0; a < vis.length; a++) {
      for (var b = a + 1; b < vis.length; b++) {
        var A = vis[a].rect, B = vis[b].rect;
        var ox = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
        var oy = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
        if (ox > 4 && oy > 4) hits.push(vis[a].i + 'x' + vis[b].i + ':' + ox + 'x' + oy);
      }
    }
    function box(sel) {
      var e = document.querySelector(sel);
      if (!e) return null;
      var r = e.getBoundingClientRect();
      var cs2 = getComputedStyle(e);
      return { t: px(r.top), b: px(r.bottom), l: px(r.left), r: px(r.right), pe: cs2.pointerEvents, disp: cs2.display };
    }
    // safe-area 实测：读一个探针元素的 padding（CSS 里用 env() 计算）
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;'
      + 'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);'
      + 'padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px);';
    document.body.appendChild(probe);
    var pcs = getComputedStyle(probe);
    var safe = {
      t: parseFloat(pcs.paddingTop) || 0,
      b: parseFloat(pcs.paddingBottom) || 0,
      l: parseFloat(pcs.paddingLeft) || 0,
      r: parseFloat(pcs.paddingRight) || 0
    };
    probe.remove();

    return {
      tag: tag,
      iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio,
      orient: (innerWidth > innerHeight ? 'L' : 'P'),
      cls: doc.className,
      hasV: doc.classList.contains('pl-fold-vsplit'),
      hasS: doc.classList.contains('pl-fold-split'),
      isNative: !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()),
      platform: (window.Capacitor && window.Capacitor.getPlatform) ? window.Capacitor.getPlatform() : '?',
      proto: location.protocol,
      safe: safe,
      onPanes: panels.filter(function (p) { return p.on; }).map(function (p) { return p.i; }),
      visPanes: vis.map(function (p) { return p.i; }),
      overlaps: hits,
      panels: panels,
      hero: box('.pl-hero'),
      dial: box('.pl-dial'),
      name: box('.pl-name'),
      src: box('.pl-src'),
      ctrls: box('.pl-ctrls'),
      play: box('.pl-play'),
      dots: box('.pl-dots'),
      close: box('.pl-close'),
      title: box('.pl-panel-title'),
      infoCard: box('.pl-info-card'),
      simGrid: box('.pl-sim-grid'),
      hint: box('.pl-hint')
    };
  }

  function boot() {
    send('boot', snap('boot'));
    setTimeout(function () { send('late', snap('late')); }, 3000);
  }

  // 布局变化（折叠/转屏）时再报一次，用于对比切换后的状态
  var lastKey = '';
  function onResize() {
    setTimeout(function () {
      var s = snap('resize');
      var key = s.iw + 'x' + s.ih + '|' + s.cls;
      if (key === lastKey) return;
      lastKey = key;
      send('resize', s);
    }, 900);
  }
  lastKey = innerWidth + 'x' + innerHeight + '|' + document.documentElement.className;
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  window.addEventListener('error', function (e) {
    send('jserror', { msg: String(e.message), src: (e.filename || '') + ':' + e.lineno });
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
