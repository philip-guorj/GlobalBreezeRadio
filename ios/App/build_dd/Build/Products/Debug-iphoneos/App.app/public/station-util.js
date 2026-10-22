// station-util.js - 跨模块共享纯函数（无副作用，单一真相源）
// 由 improve-codebase-architecture 评审候选 D 抽出，消灭 ~90 处复制与双实现。
(function () {
  'use strict';

  // 判断某电台是否为当前收藏。
  // 统一两处历史实现：station-manager 的 url/url_resolved 内联判定，
  // 与 player-core 的 _isActualFavorite（含引用失配兜底）。
  // station 可为完整电台对象，也可为 {url: '...'} 这种仅含 url 的轻量对象。
  function isFavorite(station) {
    if (!station || !Array.isArray(window.favorites)) return false;
    var ou = station.station_uuid || station.stationuuid;
    for (var i = 0; i < window.favorites.length; i++) {
      var f = window.favorites[i];
      if (!f) continue;
      if (f === station) return true;
      if (station.url && f.url && f.url === station.url) return true;
      if (station.url_resolved && f.url_resolved && f.url_resolved === station.url_resolved) return true;
      var fu = f.station_uuid || f.stationuuid;
      if (ou && fu && String(ou) === String(fu)) return true;
      if (station.name && f.name && station.name === f.name) return true;
    }
    return false;
  }

  // 解析电台实际播放地址：优先 url_resolved，回退 url。
  function resolveStreamUrl(station) {
    if (!station) return '';
    return station.url_resolved || station.url || '';
  }

  window.isFavorite = isFavorite;
  window.resolveStreamUrl = resolveStreamUrl;

  // ===== 触感反馈 =====
  // iOS(WKWebView) 不支持 navigator.vibrate —— 必须走原生 @capacitor/haptics；
  // Android/浏览器回退到 Vibration API；都没有就静默跳过（不可抛错，避免中断手势）。
  // 注意：本项目无打包器，@capacitor/haptics 的 JS 包装不会被加载，
  // 所以 Capacitor.Plugins.Haptics 通常不存在，需要用 Capacitor.registerPlugin('Haptics')
  // 现场拿到桥接代理（原生 HapticsPlugin 已由 cap sync 注册进 packageClassList）。
  var _hapticsProxy = null;
  function _getHaptics() {
    if (_hapticsProxy) return _hapticsProxy;
    var Cap = window.Capacitor;
    if (!Cap) return null;
    var H = (Cap.Plugins && Cap.Plugins.Haptics) || null;
    if (!H && typeof Cap.registerPlugin === 'function') {
      try { H = Cap.registerPlugin('Haptics'); } catch (e) { H = null; }
    }
    if (H) _hapticsProxy = H;
    return H;
  }

  function haptic(style) {
    try {
      var H = _getHaptics();
      if (H && typeof H.impact === 'function') {
        var p = H.impact({ style: String(style || 'medium').toUpperCase() });
        if (p && typeof p.catch === 'function') p.catch(function () {});
        return true;
      }
    } catch (e) { /* ignore */ }
    try {
      if (navigator.vibrate) { navigator.vibrate(20); return true; }
    } catch (e) { /* ignore */ }
    return false;
  }
  window.brHaptic = haptic;
})();
