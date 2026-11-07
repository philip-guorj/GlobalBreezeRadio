// favicon-resolver.js - 台标解析兜底层：结果记忆 + 限并发探测 + 单字 monogram（P2-⑤）
// 注意：不使用 'use strict' —— 与 station-renderer.js 同一约定（全局作用域隐式共享）。
//
// 背景（体检 P2「favicon 兜底率」）：约三成电台卡片最终落到通用 App 图标（观感同质化），
// 控制台长期有外部 favicon 404 噪音（无图标台反复重探必然失败的候选）；同一台每次
// 重渲染都逐个重探候选，弱网下 100+ 卡片页面会同时发起上百个 /proxy/icon 抓取。
//
// 本模块提供三个能力，station-renderer.js 是唯一消费方（候选链/升级/兜底同一真源）：
//  1. _BRFavMem —— 按台 id 记「最终走到的来源」的 localStorage 记忆：
//     值为真图标 URL（30 天）或 'mono'（= 确认无图标，7 天）。下次渲染直接出结果，
//     不再逐台重探（失败台不再反复 404 → 控制台噪音下降）。
//     容量防护：LRU ≤400 条 + 总字节硬上限 ~48KB；写入防抖合批（1.2s）。
//     隐私模式等写失败静默降级为无记忆（= 旧行为，零回归）。
//  2. _BRFavProbe —— 全局限并发探测池：≤4 个台同时在探（每任务内部候选串行），
//     单级候选 4s 短超时；超出排队，避免弱网用户被图标探测拖垮。
//  3. _favMonoDataUrl —— 单字 monogram 终级兜底：台名首字母 + 台名 hash 渐变底色，
//     输出 SVG data URL（~600B，任意尺寸清晰）。确定性：同名永远同字母同底色
//     （无盐、无时间因子）。风格参考语言磁贴字形族（.explore-tile-glyph：
//     白色粗字 + 135° 双段渐变 + 轻阴影）。
//
// 红线：不碰原生通知栏链路（player-core.js 的 stationIconCandidates 原样保留，
// 原生端图标行为不变）；不碰 sw.js 缓存策略；不改 API 数据结构。
// ============ 结果记忆（按台 id） ============
var _FAV_MEM_LSKEY = '_brFavRes';
var _FAV_MEM_MAX = 400;               // LRU 条数上限
var _FAV_MEM_MAX_BYTES = 48000;       // 总字节硬上限（几十 KB 级）
var _FAV_MEM_TTL_OK = 30 * 24 * 3600 * 1000;    // 真图标来源记忆 30 天
var _FAV_MEM_TTL_MONO = 7 * 24 * 3600 * 1000;   // 「确认无图标」记忆 7 天
var _favMem = null;                   // { key: [value, expireTs] }
var _favMemPersistTimer = 0;

function _favMemLoad() {
    if (_favMem) return _favMem;
    _favMem = {};
    try {
        var now = Date.now();
        var raw = localStorage.getItem(_FAV_MEM_LSKEY);
        if (raw) {
            var obj = JSON.parse(raw);
            for (var k in obj) {
                var v = obj[k];
                if (v && v.length === 2 && v[1] > now) _favMem[k] = v;
            }
        }
        // 迁移旧版后台失败记忆（_brFavBgFailStations，24h 过期）：那些台同样是
        // 「候选全败」→ 以 'mono' 预置（沿用旧过期时间），升级首夜不重复探测一轮。
        var oldRaw = localStorage.getItem('_brFavBgFailStations');
        if (oldRaw) {
            try {
                var oldObj = JSON.parse(oldRaw);
                for (var ok in oldObj) {
                    if (oldObj[ok] > now && !_favMem[ok]) _favMem[ok] = ['mono', oldObj[ok]];
                }
            } catch (e) { /* ignore */ }
        }
    } catch (e) { /* 隐私模式等：降级为纯内存态（不持久化） */ }
    return _favMem;
}
function _favMemPrune() {
    var keys = Object.keys(_favMem);
    // 预留 1 个名额给即将写入的 key：插入后总量 ≤ _FAV_MEM_MAX
    if (keys.length < _FAV_MEM_MAX) return;
    keys.sort(function (a, b) { return _favMem[a][1] - _favMem[b][1]; });
    // 淘汰最旧（expire 最小）的超出部分，保留最新的 _FAV_MEM_MAX 条
    for (var i = 0; i < keys.length - _FAV_MEM_MAX + 1; i++) delete _favMem[keys[i]];
}
function _favMemPersist() {
    _favMemPersistTimer = 0;
    try {
        var s = JSON.stringify(_favMem);
        if (s.length > _FAV_MEM_MAX_BYTES) {
            _favMemPrune();
            s = JSON.stringify(_favMem);
        }
        if (s.length > _FAV_MEM_MAX_BYTES) { _favMem = {}; s = '{}'; }   // 硬上限：宁可清空
        localStorage.setItem(_FAV_MEM_LSKEY, s);
    } catch (e) { /* 存储满/隐私模式：本次不持久化，内存态仍生效 */ }
}
window._BRFavMem = {
    /** 取记忆。null = 无；否则 { v: '<url>' | 'mono' } */
    get: function (key) {
        if (!key) return null;
        var m = _favMemLoad();
        var v = m[key];
        if (!v) return null;
        if (v[1] <= Date.now()) { delete m[key]; return null; }
        return { v: v[0] };
    },
    /** 写记忆：value = 图标 URL 或 'mono'。同值不刷新不过盘；防抖合批持久化 */
    set: function (key, value) {
        if (!key || !value) return;
        var m = _favMemLoad();
        var cur = m[key];
        if (cur && cur[0] === value) return;
        var ttl = value === 'mono' ? _FAV_MEM_TTL_MONO : _FAV_MEM_TTL_OK;
        _favMemPrune();
        m[key] = [value, Date.now() + ttl];
        if (!_favMemPersistTimer) _favMemPersistTimer = setTimeout(_favMemPersist, 1200);
    },
    /** 删记忆（真实图标台读回 'mono' 陈旧锁时自愈清除）；不存在则无操作 */
    del: function (key) {
        if (!key) return;
        var m = _favMemLoad();
        if (m[key]) {
            delete m[key];
            if (!_favMemPersistTimer) _favMemPersistTimer = setTimeout(_favMemPersist, 1200);
        }
    },
    _debug: function () { return { map: _favMemLoad(), active: _favProbeActive, queued: _favProbeQueue.length }; }
};

// ============ 限并发探测池 ============
// 一个任务 = 一个台的整条候选串行探测（首个成功即停，不再试后面的候选）。
// 池内同时最多 _FAV_PROBE_MAX 个任务，其余排队 —— 每级候选经 /proxy/icon 是服务端
// 对电台源站的真实抓取（秒级），100+ 卡片页面必须限流，否则弱网用户被图标探测拖垮。
var _FAV_PROBE_MAX = 4;
var _FAV_PROBE_TIMEOUT = 4000;   // 单级候选短超时（ms）：挂起源不恋战
var _favProbeActive = 0;
var _favProbeQueue = [];
var _favProbeActiveKeys = {};    // 活跃任务 key 表（入队去重：排队中 + 飞行中都算占用）
function _favProbeResultUrl(cand) {
    // 探测成功后服务端已落盘 → 优先本地固化哈希直出（静态、可缓存），回退代理地址
    try {
        if (window.faviconLocalUrl && window.faviconLocalUrl(cand)) return window.faviconLocalUrl(cand);
    } catch (e) { /* ignore */ }
    try { return window._iconProxyUrl ? window._iconProxyUrl(cand) : cand; } catch (e) { return cand; }
}
function _favProbePump() {
    while (_favProbeActive < _FAV_PROBE_MAX && _favProbeQueue.length) {
        var task = _favProbeQueue.shift();
        _favProbeActiveKeys[task.key] = true;
        _favProbeActive++;
        (function (t) {
            var idx = 0;
            function release() {
                delete _favProbeActiveKeys[t.key];
                _favProbeActive--;
            }
            function next() {
                if (idx >= t.cands.length) {
                    release();
                    try { if (t.onFail) t.onFail(); } catch (e) { /* ignore */ }
                    _favProbePump();
                    return;
                }
                var cand = t.cands[idx++];
                var probe = new Image();
                var settled = false;
                function done(ok) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (ok) {
                        release();
                        try { if (t.onOk) t.onOk(_favProbeResultUrl(cand)); } catch (e) { /* ignore */ }
                        _favProbePump();
                    } else {
                        next();
                    }
                }
                var timer = setTimeout(function () { done(false); }, _FAV_PROBE_TIMEOUT);
                probe.onload = function () { done(true); };
                probe.onerror = function () { done(false); };
                try { probe.src = (typeof window._iconProxyUrl === 'function') ? window._iconProxyUrl(cand) : cand; }
                catch (e) { done(false); }
            }
            next();
        })(task);
    }
}
window._BRFavProbe = {
    /** 入队探测任务；同 key 已排队或飞行中则去重。onOk(url) / onFail() 恰好一个 */
    enqueue: function (key, cands, onOk, onFail) {
        if (!cands || !cands.length) { try { if (onFail) onFail(); } catch (e) { /* ignore */ } return; }
        if (key && _favProbeActiveKeys[key]) return;
        for (var i = 0; i < _favProbeQueue.length; i++) {
            if (_favProbeQueue[i].key === key) return;
        }
        _favProbeQueue.push({ key: key, cands: cands, onOk: onOk, onFail: onFail });
        _favProbePump();
    },
    _debug: function () {
        return { active: _favProbeActive, queued: _favProbeQueue.length, max: _FAV_PROBE_MAX
            , activeKeys: Object.keys(_favProbeActiveKeys) };
    }
};

// ============ 单字 monogram（终级兜底） ============
// 全部候选失败/为空时不再落通用 App 图标：用「台名首字符 + 台名 hash 渐变底色」
// 生成 SVG data URL。确定性保证同台永远同字母同底色（同名 → 同 hash → 同 hue）。
var _favMonoCache = {};
function _favNameHash(name) {
    var h = 2166136261;   // FNV-1a 32bit（与 _brIconHash 同族，确定性跨端一致）
    for (var i = 0; i < name.length; i++) {
        h ^= name.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
function _favMonoLetter(name) {
    var n = String(name || '').replace(/^\s+/, '');
    if (!n) return '';
    var m = null;
    try { m = n.match(/[\p{L}\p{N}]/u); } catch (e) { m = n.match(/[\w\u00c0-\uffff]/); }
    var ch = m ? m[0] : n.charAt(0);
    if (ch >= 'a' && ch <= 'z') ch = ch.toUpperCase();
    return ch;
}
/** 台名 → monogram SVG data URL；无可用字符返回 ''（调用方回落 App 图标） */
window._favMonoDataUrl = function (name) {
    name = String(name || '');
    if (!name) return '';
    if (_favMonoCache[name]) return _favMonoCache[name];
    var letter = _favMonoLetter(name);
    if (!letter) return '';
    var hue = _favNameHash(name) % 360;
    var hue2 = (hue + 42) % 360;
    var escLetter = letter.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='128' height='128' viewBox='0 0 128 128'>"
        + "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>"
        + "<stop offset='0' stop-color='hsl(" + hue + ",62%,42%)'/>"
        + "<stop offset='1' stop-color='hsl(" + hue2 + ",68%,58%)'/>"
        + "</linearGradient></defs>"
        + "<rect width='128' height='128' rx='28' fill='url(#g)'/>"
        + "<text x='64' y='68' text-anchor='middle' dominant-baseline='middle' "
        + "font-family='-apple-system, \"Segoe UI\", Roboto, \"PingFang SC\", \"Microsoft YaHei\", sans-serif' "
        + "font-size='62' font-weight='700' fill='#fff' fill-opacity='0.95'>" + escLetter + "</text></svg>";
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    _favMonoCache[name] = url;
    return url;
};

/**
 * 台名 → 服务端渲染的 monogram PNG 地址（与 _favMonoDataUrl 同一视觉契约，
 * 见 server /proxy/monogram：同字母同 hue 渐变同圆角，512 落盘 /icons/mono/）。
 * 仅用于「系统按 URL 直拉 artwork」的场景（iOS 锁屏/控制中心、Web mediaSession——
 * 系统拉取不经过页面，data: SVG 不可用）；页面卡片/迷你栏继续用 _favMonoDataUrl（零请求）。
 */
window._favMonoUrl = function (name) {
    name = String(name || '');
    if (!name) return '';
    var base = '';
    try { base = (typeof _FAV_LOCAL_BASE !== 'undefined' && _FAV_LOCAL_BASE) ? _FAV_LOCAL_BASE : location.origin; } catch (e) { base = ''; }
    return base + '/proxy/monogram?name=' + encodeURIComponent(name);
};
