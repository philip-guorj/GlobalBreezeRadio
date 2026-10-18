/**
 * fav-groups-sync.js — 收藏电台分组 跨设备同步（客户端）
 *
 * 依赖：
 *   - station-groups.js：window.FavGroups（getGroups / replaceGroups / stationForKey / load）
 *   - user-auth.js：window.isLoggedIn / authGetV2 / authPostV2（必须在它之后加载）
 *
 * 设计原则（详见 docs/fav-groups-sync-plan.md）：
 *   1) **先推后拉**：本地有未上传变更时先提交，成功后才用服务端快照覆盖本地；
 *      推不上去（断网/未登录）就整轮跳过，绝不用云端覆盖掉本地还没上传的改动。
 *   2) **只上传变更集（delta）**，不做全量替换 —— 服务端只按行 upsert，
 *      结构上不存在「某设备本地为空 → 清空云端分组」的事故类型。
 *   3) **成员并集 + 墓碑**：A 加台、B 加另一台 → 都不丢；显式移出才算删。
 *   4) 时间戳/裁决全在服务端（server/api_server.py 的 /me/fav-groups/sync），
 *      客户端不参与「谁更新」的比较 → 免设备时钟偏差。
 */
(function () {
    var OPS_KEY = 'radioFavGroupsOps';    // 待上传操作队列
    var META_KEY = 'radioFavGroupsMeta';  // { lastSyncAt, bootstrapFor, unresolved: {'gid|key':1} }
    var API_LIST = '/me/fav-groups';
    var API_SYNC = '/me/fav-groups/sync';

    var DEBOUNCE_MS = 1500;
    var PULL_THROTTLE_MS = 5 * 60 * 1000;
    var MAX_BACKOFF_MS = 60 * 1000;

    var _timer = null;
    var _busy = false;
    var _retry = 0;
    var _vipBlocked = false;

    // ==================== 纯函数（供 tests/fav-groups-sync.test.js 单测） ====================

    /** 电台 → 本地成员 key（与 station-groups.js 的 _stationKeys 首选顺序一致） */
    function canonicalKey(s) {
        if (!s) return '';
        if (typeof s === 'string') return s;
        return s.url_resolved || s.url || s.station_uuid || s.stationuuid
            || (s.id != null ? String(s.id) : '');
    }

    /**
     * 操作队列 → 提交给服务端的 payload。
     * 同一实体多次操作时「后写的赢」（组改名、反复加入/移出都归并成一条）。
     */
    function payloadFromOps(ops) {
        var gMap = {}, iMap = {}, order = [], reorder = null;
        (ops || []).forEach(function (op) {
            if (!op || !op.type) return;
            if (op.type === 'group') {
                gMap[op.id] = { group_id: op.id, name: op.name || '分组', sort_order: op.sortOrder || 0, deleted: false };
            } else if (op.type === 'group_delete') {
                gMap[op.id] = { group_id: op.id, name: '', sort_order: 0, deleted: true };
            } else if (op.type === 'item_add' || op.type === 'item_del') {
                var k = op.gid + '|' + op.key;
                iMap[k] = {
                    group_id: op.gid,
                    station_id: op.key,
                    name: op.name || '',
                    deleted: op.type === 'item_del'
                };
            } else if (op.type === 'reorder' && op.ids) {
                reorder = op.ids.slice();   // 整组顺序：最后一次拖拽为准
            }
        });
        Object.keys(gMap).forEach(function (k) { order.push(gMap[k]); });
        return {
            groups: order,
            items: Object.keys(iMap).map(function (k) { return iMap[k]; }),
            reorder: reorder || []
        };
    }

    /** 服务端快照 → 本地分组结构（墓碑组/成员跳过，成员 key 还原成 url 优先） */
    function groupsFromSnapshot(snap) {
        var rows = (snap && snap.groups) || [];
        var items = (snap && snap.items) || [];
        var stations = (snap && snap.stations) || {};
        var byGroup = {};
        items.forEach(function (it) {
            if (!it || it.deleted_at) return;
            (byGroup[it.group_id] = byGroup[it.group_id] || []).push(it);
        });
        var out = [];
        rows.forEach(function (g) {
            if (!g || g.deleted_at) return;
            var members = [], seen = {};
            (byGroup[g.group_id] || []).forEach(function (it) {
                var st = stations[String(it.station_id)];
                var key = canonicalKey(st) || String(it.station_id);
                if (!key || seen[key]) return;
                seen[key] = 1;
                members.push(key);
            });
            out.push({
                id: g.group_id,
                name: g.name,
                sortOrder: typeof g.sort_order === 'number' ? g.sort_order : 0,
                members: members
            });
        });
        out.sort(function (a, b) { return (a.sortOrder - b.sortOrder) || (a.id < b.id ? -1 : 1); });
        return out;
    }

    /**
     * 把「服务端解析不了的本地成员」接回对应分组。
     * 这类成员只存在于本机（例如电台已从收藏消失），既不上传也不删除。
     */
    function attachUnresolved(groups, unresolved) {
        if (!unresolved) return groups;
        var byId = {};
        groups.forEach(function (g) { byId[g.id] = g; });
        Object.keys(unresolved).forEach(function (k) {
            var sep = k.indexOf('|');
            if (sep < 0) return;
            var gid = k.slice(0, sep), key = k.slice(sep + 1);
            var g = byId[gid];
            if (!g || !key) return;
            if (g.members.indexOf(key) === -1) g.members.push(key);
        });
        return groups;
    }

    // ==================== 本地存储 ====================

    function _read(key, fallback) {
        try {
            var raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (e) { return fallback; }
    }

    function _write(key, val) {
        try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
    }

    function readQueue() {
        var q = _read(OPS_KEY, []);
        return Array.isArray(q) ? q : [];
    }
    function writeQueue(q) { _write(OPS_KEY, Array.isArray(q) ? q : []); }

    function meta() {
        var m = _read(META_KEY, {});
        return (m && typeof m === 'object') ? m : {};
    }
    function saveMeta(patch) {
        var m = meta();
        Object.keys(patch || {}).forEach(function (k) { m[k] = patch[k]; });
        _write(META_KEY, m);
        return m;
    }

    function _loggedIn() {
        return !!(window.isLoggedIn && window.isLoggedIn());
    }

    function _emit(name, data) {
        if (window.eventBus && window.eventBus.emit) window.eventBus.emit(name, data || {});
    }

    // ==================== 队列：入队 / 节流上传 ====================

    function enqueue(op) {
        if (!op || !op.type) return;
        var q = readQueue();
        // 同一实体的「加入/移出」互相抵消，避免队列无限增长
        if (op.type === 'item_add' || op.type === 'item_del') {
            var k = op.gid + '|' + op.key;
            q = q.filter(function (x) {
                return !((x.type === 'item_add' || x.type === 'item_del') && (x.gid + '|' + x.key) === k);
            });
        }
        q.push(op);
        writeQueue(q);

        // 用户显式移出某个「服务端解析不了」的成员 → 丢弃该未解析记录
        if (op.type === 'item_del') {
            var u = meta().unresolved;
            if (u && u[op.gid + '|' + op.key]) {
                delete u[op.gid + '|' + op.key];
                saveMeta({ unresolved: u });
            }
        }
        scheduleFlush(DEBOUNCE_MS);
    }

    function scheduleFlush(delay) {
        if (_timer) clearTimeout(_timer);
        _timer = setTimeout(function () {
            _timer = null;
            flush().catch(function () {});
        }, Math.max(200, delay || DEBOUNCE_MS));
    }

    /**
     * 上传本地变更集。
     * @returns {Promise<boolean>} true=队列已清空（无待上传 / 已提交成功）
     */
    function flush() {
        if (_busy) return Promise.resolve(false);
        var ops = readQueue();
        if (!ops.length) return Promise.resolve(true);
        if (!_loggedIn() || typeof window.authPostV2 !== 'function') return Promise.resolve(false);
        if (_vipBlocked) return Promise.resolve(false);

        _busy = true;
        var payload = payloadFromOps(ops);
        return window.authPostV2(API_SYNC, payload).then(function (resp) {
            if (!resp || resp.status !== 'ok') throw new Error('bad sync response');
            writeQueue([]);
            _retry = 0;
            applySnapshot(resp);
            return true;
        }).catch(function (err) {
            var detail = err && (err.detail || err);
            if (detail && detail.code === 'VIP_REQUIRED') {
                _vipBlocked = true;             // 保留队列：开会员后仍可补传
                _emit('fav-groups-vip-required', {});
                return false;
            }
            _retry++;
            scheduleFlush(Math.min(MAX_BACKOFF_MS, 2000 * Math.pow(2, _retry)));
            if (window.console) console.warn('[favGroupsSync] 上传失败，稍后重试:', err);
            return false;
        }).then(function (ok) {
            _busy = false;
            return ok;
        }, function (e) {
            _busy = false;
            throw e;
        });
    }

    /** 拉取云端快照并覆盖本地（调用方必须保证本地队列已清空） */
    function pull() {
        if (!_loggedIn() || typeof window.authGetV2 !== 'function') return Promise.resolve(false);
        return window.authGetV2(API_LIST).then(function (resp) {
            applySnapshot(resp);
            saveMeta({ lastSyncAt: Date.now() });
            return true;
        });
    }

    /** 应用服务端权威快照：替换本地分组（未解析成员接回、墓碑组消失） */
    function applySnapshot(snap) {
        if (!window.FavGroups || typeof window.FavGroups.replaceGroups !== 'function') return;
        var next = groupsFromSnapshot(snap);

        var u = meta().unresolved || {};
        (snap && snap.not_found || []).forEach(function (x) {
            if (x && x.group_id && x.station_id) u[x.group_id + '|' + x.station_id] = 1;
        });
        // 组被删/不存在时清掉它的未解析记录
        Object.keys(u).forEach(function (k) {
            var gid = k.split('|')[0];
            var alive = false;
            for (var i = 0; i < next.length; i++) if (next[i].id === gid) { alive = true; break; }
            if (!alive) delete u[k];
        });
        attachUnresolved(next, u);

        saveMeta({ unresolved: u, lastSyncAt: Date.now() });
        window.FavGroups.replaceGroups(next);
        _emit('fav-groups-synced', { count: next.length });
    }

    /** 首次在新设备/新账号上同步：把本地既有分组整份作为变更推上去（并集语义，不会覆盖云端） */
    function bootstrapLocal() {
        var gs = (window.FavGroups && window.FavGroups.getGroups) ? window.FavGroups.getGroups() : [];
        if (!gs.length) return;
        var ops = [];
        gs.forEach(function (g) {
            ops.push({ type: 'group', id: g.id, name: g.name, sortOrder: g.sortOrder || 0 });
            (g.members || []).forEach(function (key) {
                var st = (window.FavGroups.stationForKey ? window.FavGroups.stationForKey(key) : null);
                ops.push({
                    type: 'item_add', gid: g.id, key: key,
                    name: (st && st.name) || ''
                });
            });
        });
        ops.push({ type: 'reorder', ids: gs.map(function (g) { return g.id; }) });
        writeQueue(ops);
    }

    /**
     * 一轮完整同步：先推后拉。
     * @param {string} mode 'auto' | 'manual'
     */
    function sync(mode) {
        if (!_loggedIn()) return Promise.reject(new Error('未登录'));
        var info = (window.getUserInfo && window.getUserInfo()) || {};
        var account = String(info.email || '').toLowerCase();
        var m = meta();

        // 新设备/新账号：本地已有分组 → 先把本地整份推上去（服务端按行合并，不丢任何一方的组）
        if (account && m.bootstrapFor !== account) {
            bootstrapLocal();
            saveMeta({ bootstrapFor: account });
        }
        _vipBlocked = false;

        return flush().then(function (ok) {
            if (readQueue().length) {
                // 还有没推上去的 → 整轮跳过，绝不让云端覆盖本地
                return { skipped: true, reason: ok ? 'pending' : 'offline' };
            }
            return pull().then(function () {
                return { skipped: false, mode: mode || 'auto' };
            });
        }).then(function (r) {
            _emit('fav-groups-sync-done', r);
            return r;
        });
    }

    /** 登出清理：队列/未解析记录属于上一个账号，必须丢掉 */
    function resetForLogout() {
        writeQueue([]);
        var m = meta();
        _write(META_KEY, { lastSyncAt: 0 });
        if (window.console) console.log('[favGroupsSync] 已清理同步状态', m.bootstrapFor || '');
    }

    // ==================== 自动触发 ====================

    function _autoPullIfStale() {
        if (!_loggedIn()) return;
        var last = meta().lastSyncAt || 0;
        if (Date.now() - last < PULL_THROTTLE_MS) return;
        sync('auto').catch(function () {});
    }

    // 回到前台（iOS 切回 App / 解锁）与网络恢复时各试一次
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') _autoPullIfStale();
    });
    window.addEventListener('online', function () {
        if (readQueue().length) scheduleFlush(500);
        else _autoPullIfStale();
    });

    // 启动：登录态下延迟拉一次（等收藏先同步完，成员 key 才能解析成 station_id）
    setTimeout(_autoPullIfStale, 4000);

    window.FavGroupsSync = {
        enqueue: enqueue,
        flush: flush,
        pull: pull,
        sync: sync,
        resetForLogout: resetForLogout,
        pendingCount: function () { return readQueue().length; },
        isVipBlocked: function () { return _vipBlocked; },
        // 纯函数（单测用）
        _pure: {
            canonicalKey: canonicalKey,
            payloadFromOps: payloadFromOps,
            groupsFromSnapshot: groupsFromSnapshot,
            attachUnresolved: attachUnresolved
        }
    };
})();
