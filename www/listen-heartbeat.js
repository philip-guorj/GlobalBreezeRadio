/**
 * 实时收听心跳
 *
 * 为什么需要：
 *   CF worker 的 _telemetryReport() 只在「代理请求开始」时上报一次，而且每转发一个
 *   HLS 分片就报一条、按目标域名分会话（播放列表在 akamaized.net、分片在 bbci.co.uk
 *   这类情况会把一个台算成好几台）。MP3/AAC 长连接又只在开头报一次，90 秒后就过期。
 *   所以改由客户端在播放中持续打点，并且明确指出「我在听哪个台」。
 *
 * 上报字段：
 *   source=web、station_uuid（电台身份）、url（原始流地址，blob: 不上报）
 *   服务端对 source=web 固定用 `web|<ip>` 做会话键 —— 一个人只占一行，切台只更新
 *   当前台，不会在 5 分钟窗口里堆出 N 条会话。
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

  /**
   * 当前正在播放的电台对象。
   * 顺序：播放中的卡片（带 data-station JSON）→ PlayerCore → stations[currentStationIndex]。
   * 只靠 window.stations 不够：首页卡片来自 displayList，索引与 stations 不同源。
   */
  function currentStation() {
    try {
      var card = document.querySelector('[data-station].playing');
      if (card && card.dataset && card.dataset.station) {
        var parsed = JSON.parse(card.dataset.station);
        if (parsed && (parsed.station_uuid || parsed.url)) return parsed;
      }
    } catch (e) {}
    try {
      var pc = window.PlayerCore;
      if (pc && typeof pc._findCurrentInDisplayList === 'function') {
        var s = pc._findCurrentInDisplayList();
        if (s && (s.station_uuid || s.url)) return s;
      }
    } catch (e) {}
    try {
      var list = window.stations;
      var idx = window.currentStationIndex;
      if (Array.isArray(list) && typeof idx === 'number' && idx >= 0 && list[idx]) return list[idx];
    } catch (e) {}
    return null;
  }

  function stationUuid() {
    var s = currentStation();
    if (!s) return '';
    var u = s.station_uuid || s.stationuuid || s.su || '';
    // 有些缓存把 uuid 存在 id 上，只在它确实是 uuid 形状时才采用，避免把数字 id 当台
    if (!u && typeof s.id === 'string' && /^[0-9a-f]{8}-/i.test(s.id)) u = s.id;
    // 仍没有 uuid 时退回库里自增 id（同一台恒定），好过上报空身份让「台数」掉成 0
    if (!u && s.id !== undefined && s.id !== null && s.id !== '') u = String(s.id);
    return String(u).slice(0, 64);
  }

  function streamUrl() {
    var s = currentStation();
    var u = (s && (s.url || s.url_resolved)) || '';
    if (!u) {
      var a = audioEl();
      u = (a && (a.currentSrc || a.src)) || '';
    }
    // blob:/data: 是 MSE/本地对象地址，没有可用 host，别当成电台地址上报
    if (!u || u.indexOf('blob:') === 0 || u.indexOf('data:') === 0) return '';
    return String(u).slice(0, 500);
  }

  function report() {
    if (!isPlaying()) return;
    var body = JSON.stringify({
      source: 'web',
      station_uuid: stationUuid(),
      url: streamUrl()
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
