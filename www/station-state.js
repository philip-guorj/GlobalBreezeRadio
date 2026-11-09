// station-state.js - BR 显式状态 store（取代裸 window.* 隐式耦合的接缝）
// 由 improve-codebase-architecture 评审候选 A 抽出；P1 升格为 mutation 权限点 + 变更通知中枢；
// P2 把 setFavorites/setDisplayList 改为「原地调和」（保留数组引用、就地改内容），
// 灭引用断裂类 bug（记忆 37265186 / 49952152 / 74676084）。
// P3 把 setDisplayList 内的「重推原生」副作用改为订阅 displaylist 事件（去隐式副作用，写操作与副作用解耦）。
//
// 说明（逻辑收权，非物理收权）：
//   真源数组仍由 station-media.js 的顶层 let（stations/favorites/_currentDisplayList）持有，
//   BRState 通过 window 镜像成为「唯一 sanctioned 写入口 + 变更通知中枢」。读仍走 window（零风险）；
//   所有重赋值必经 BRState.setX；setX 内原地调和，绝不替换数组引用（避免持有方拿到孤儿引用）。
(function () {
  'use strict';

  // 订阅表：event -> [fn]
  var _subs = {};

  function _emit(evt) {
    var list = _subs[evt];
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try { list[i](); } catch (e) { console.error('[BRState] subscriber error for ' + evt, e); }
    }
  }

  // 显式接缝：把"当前界面列表变化即重推原生"的副作用从隐式 setter 收敛到一处。
  function pushDisplayListToNative() {
    if (window.PlayerCore && window.PlayerCore.syncPlaylistToNative) {
      window.PlayerCore.syncPlaylistToNative();
    }
  }

  // 原地调和：保留 cur 引用，清空后按 v 重建内容。
  // 避免「替换数组引用」导致持有方拿到孤儿引用（记忆 37265186 / 49952152）。
  function _reconcileInPlace(cur, v) {
    if (v === cur) return; // 自引用（传入的恰是当前数组）直接跳过，避免清空自身
    cur.length = 0;
    if (v && v.length) {
      for (var i = 0; i < v.length; i++) cur.push(v[i]);
    }
  }

  window.BRState = {
    // ---- 读接口（委托 window 镜像，零风险）----
    getStations: function () { return window.stations || []; },
    getFavorites: function () { return window.favorites || []; },
    getDisplayList: function () { return window._currentDisplayList || []; },

    // ---- 写接口（唯一 sanctioned 入口 + 通知）----
    // stations 是主电台目录，整体替换语义正确，故保留整批赋值；
    // favorites / _currentDisplayList 采用原地调和（不换引用），灭引用断裂。
    // P4：直接写全局词法源 stations（station-media.js 顶层 let，跨脚本共享），
    // 不再经 window.stations= 直写；window.stations 已改为只读镜像（station-data.js getter-only）。
    setStations: function (v) {
      // 1444：数据级回填——API/缓存行 favicon 缺失时用内置快照同台台标（趋势：图标不再依赖数据库字段齐备）
      try {
        if (Array.isArray(v) && typeof window._favBuiltinFavicon === 'function') {
          for (var _i = 0; _i < v.length; _i++) {
            var _st = v[_i];
            if (!_st) continue;
            var _f = _st.favicon;
            if (_f && String(_f).trim() && String(_f).trim() !== 'null') continue;
            var _sf = window._favBuiltinFavicon(_st);
            if (_sf) _st.favicon = _sf;
          }
        }
      } catch (e) {}
      stations = v; _emit('stations');
    },

    setFavorites: function (v) {
      var cur = window.favorites;
      if (!cur) cur = [];
      _reconcileInPlace(cur, v);
      _emit('favorites');
    },

    setDisplayList: function (v) {
      var cur = window._currentDisplayList;
      if (!cur) cur = [];
      _reconcileInPlace(cur, v);
      // 原生同步不再硬编码于此：经订阅 displaylist 事件的副作用完成（见文件尾 P3 注册）
      _emit('displaylist');
    },

    // ---- 订阅（P2 起用于 UI/原生同步解耦）----
    subscribe: function (evt, fn) {
      if (!_subs[evt]) _subs[evt] = [];
      _subs[evt].push(fn);
      return function () {
        var arr = _subs[evt];
        if (!arr) return;
        var idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },

    // ---- 既有 facade 接口（保持不变，沿用 D 阶段抽出）----
    isFavorite: window.isFavorite,
    resolveStreamUrl: window.resolveStreamUrl,
    pushDisplayListToNative: pushDisplayListToNative,
  };

  // P3：把「界面列表变化即重推原生」从 setDisplayList 内的硬编码副作用，
  // 改为订阅 displaylist 事件的显式反应——彻底去隐式副作用，副作用与写操作解耦。
  window.BRState.subscribe('displaylist', pushDisplayListToNative);
})();
