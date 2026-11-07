/**
 * 实时收听心跳
 *
 * 为什么需要：
 *   CF worker 的 _telemetryReport() 只在「代理请求开始」时上报一次。MP3/AAC 这类
 *   icecast 长连接一个请求要持续几分钟到几十分钟，于是 listening_active 里
 *   last_seen 只更新到播放开始那一刻，90 秒窗口一过，仪表盘就显示 0 人在听。
 *   直连第三方源的台更是完全不经过代理，一条记录都不会产生。
 *
 * 做法：
 *   播放中每 30 秒 POST 一次 /api/telemetry/active（source=web）。
 *   只依赖 <audio id="audioPlayer"> 的真实状态，不碰播放器内部变量，
 *   因此直连 / CF / 腾讯代理三条链路都能覆盖。
 */
(function () {
  'use strict';

  var INTERVAL_MS = 30000;   // 心跳间隔
  var WATCH_MS = 5000;       // 观察 audio 元素状态（元素可能被重建）

  var _timer = null;
  var _boundEl = null;

  function apiBase() {
    try {
      if (typeof window.getApiUrl === 'function') {
        var b = window.getApiUrl('') || '';
        if (b) return b.replace(/\/v1\/?$/, '');
      }
    } catch (e) {}
    return 'https://breezeradio.com.cn/api';
  }

  function audioEl() {
    return document.getElementById('audioPlayer');
  }

  function isPlaying() {
    var a = audioEl();
    if (!a) return false;
    return !a.paused && !a.ended && a.currentTime > 0 && a.readyState >= 2;
  }

  function stationUuid() {
    try {
      var s = window.currentStation;
      if (!s && Array.isArray(window.stations) && window.currentStationIndex >= 0) {
        s = window.stations[window.currentStationIndex];
      }
      if (s) return s.station_uuid || s.stationuuid || s.uuid || '';
    } catch (e) {}
    return '';
  }

  function report() {
    if (!isPlaying()) return;
    var a = audioEl();
    var body = JSON.stringify({
      source: 'web',
      station_uuid: stationUuid(),
      url: (a.currentSrc || a.src || '').slice(0, 500)
    });
    try {
      fetch(apiBase() + '/telemetry/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  }

  function start() {
    if (_timer) return;
    report();
    _timer = setInterval(report, INTERVAL_MS);
  }

  function stop() {
    if (_timer) {
      clearInterval(_timer);
      _timer = null;
    }
  }

  function sync() {
    if (isPlaying()) start(); else stop();
  }

  function bind() {
    var a = audioEl();
    if (!a || a === _boundEl) return;
    _boundEl = a;
    ['play', 'playing', 'pause', 'ended', 'emptied'].forEach(function (ev) {
      a.addEventListener(ev, sync);
    });
  }

  function boot() {
    bind();
    sync();
    setInterval(function () { bind(); sync(); }, WATCH_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) sync();
    });
    // 离开页面前补一枪，让仪表盘尽快知道这个人还在
    window.addEventListener('pagehide', report);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
