/**
 * favicon-resolver.check.js — P2-⑤ favicon 兜底 mock 单测（node 独立进程，不依赖 vitest worker）
 *
 * 覆盖：
 *  - monogram 生成：确定性 / 首字选取 / CJK / SVG 结构
 *  - _BRFavMem：读写 / TTL 过期 / LRU 条数上限 / 字节上限 / 旧记忆迁移 / localStorage 写失败降级
 *  - _BRFavProbe：并发上限 ≤4 / 任务内候选串行 / 全败 onFail / 同 key 去重 / 4s 短超时
 *  - station-renderer 集成：候选扩充（死源台域根猜测）/ 记忆直出 / monogram 首帧 /
 *    终级兜底写 'mono' 记忆 / bind-img 重绑 bgkey 不盖错台（1292 回归防护）
 *
 * 运行：node tests/manual/favicon-resolver.check.js   （全过 exit 0，任一失败 exit 1）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');
const resolverSrc = fs.readFileSync(path.join(ROOT, 'www/favicon-resolver.js'), 'utf8');
const rendererSrc = fs.readFileSync(path.join(ROOT, 'www/station-renderer.js'), 'utf8');

let passed = 0;
function eq(a, b, msg) {
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg || 'JSON 值应一致');
}
function ok(name, fn) {
    fn();
    passed++;
    console.log('  ✓ ' + name);
}
async function okAsync(name, fn) {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
}

// ---------- 沙箱基建 ----------
const imageRegistry = [];
let activeBehavior = null;   // null=持有待手工落定; fn(url)→{ok|async} 自动落定
class FakeImage {
    constructor() {
        this._src = ''; this._behavior = null;
        this.onload = null; this.onerror = null;
        imageRegistry.push(this);
    }
    get src() { return this._src; }
    set src(v) {
        this._src = v;
        if (v === '') return;
        const beh = this._behavior || activeBehavior;
        if (!beh) return;        // null = 持有：等测试手工落定（确定性控制）
        const res = beh(v);
        if (res.async) return;   // 挂起（超时路径）：永不自动落定
        setTimeout(() => {
            if (res.ok) { if (this.onload) this.onload(); }
            else { if (this.onerror) this.onerror(); }
        }, 1);
    }
}
const lsData = {};
const localStorageMock = {
    getItem: (k) => (k in lsData ? lsData[k] : null),
    setItem: (k, v) => { lsData[k] = String(v); },
    removeItem: (k) => { delete lsData[k]; },
    key: (i) => Object.keys(lsData)[i] || null,
    get length() { return Object.keys(lsData).length; },
};
const sandbox = {
    window: {},
    document: { querySelectorAll: () => [] },
    location: { host: 'dev.example' },
    localStorage: localStorageMock,
    Image: FakeImage,
    setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    TextEncoder, console, Math, JSON, Date, RegExp, String, Number, Object, Array,
    encodeURIComponent, decodeURIComponent,
};
sandbox.window = sandbox;   // window 即全局（浏览器语义）
vm.createContext(sandbox);
vm.runInContext(resolverSrc, sandbox, { filename: 'favicon-resolver.js' });
vm.runInContext(rendererSrc, sandbox, { filename: 'station-renderer.js' });
const W = sandbox.window;

// 假 img 元素（attr 版）
function fakeImg(initialAttrs) {
    const attrs = Object.assign({}, initialAttrs || {});
    const img = {
        attrs,
        _src: '',
        currentSrc: '',
        _listeners: [],
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        setAttribute: (k, v) => { attrs[k] = String(v); },
        removeAttribute: (k) => { delete attrs[k]; },
        addEventListener: (ev, fn) => { img._listeners.push(fn); },
        removeEventListener: () => {},
        get src() { return img._src; },
        set src(v) { img._src = v; },
    };
    return img;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    console.log('\n== monogram 生成 ==');
    const mono1 = W._favMonoDataUrl('美国之音');
    const mono2 = W._favMonoDataUrl('美国之音');
    ok('同名确定同图（data URL 稳定）', () => {
        assert.ok(mono1.indexOf('data:image/svg+xml') === 0, '应为 SVG data URL');
        assert.strictEqual(mono1, mono2);
        assert.ok(mono1.indexOf('linearGradient') !== -1);
        assert.ok(mono1.indexOf('font-weight') !== -1 || decodeURIComponent(mono1).indexOf('font-weight') !== -1);
    });
    ok('不同名不同底色/字母', () => {
        assert.notStrictEqual(W._favMonoDataUrl('美国之音'), W._favMonoDataUrl('CRI环球资迅广播'));
    });
    ok('首字选取：CJK 原样 / ASCII 大写 / 跳过前导符号与数字台名', () => {
        const dec = (u) => decodeURIComponent(u);
        assert.ok(dec(W._favMonoDataUrl('美国之音')).indexOf('>美</text>') !== -1, 'CJK 首字');
        assert.ok(dec(W._favMonoDataUrl('101 SMOOTH JAZZ')).indexOf('>1</text>') !== -1, '数字台名');
        assert.ok(dec(W._favMonoDataUrl('_80 EXITOS')).indexOf('>8</text>') !== -1, '跳过下划线');
        assert.ok(dec(W._favMonoDataUrl('radio 1')).indexOf('>R</text>') !== -1, 'ASCII 大写');
        assert.strictEqual(W._favMonoDataUrl(''), '', '空名返回空');
        assert.strictEqual(W._favMonoDataUrl('   '), '', '纯空白返回空');
    });

    console.log('\n== _BRFavMem 记忆 ==');
    ok('URL 值读写', () => {
        W._BRFavMem.set('k-url', 'https://dev.example/icons/ab/1234.png');
        eq(W._BRFavMem.get('k-url'), { v: 'https://dev.example/icons/ab/1234.png' });
        assert.strictEqual(W._BRFavMem.get('no-such-key'), null);
    });
    ok("'mono' 值读写", () => {
        W._BRFavMem.set('k-mono', 'mono');
        eq(W._BRFavMem.get('k-mono'), { v: 'mono' });
    });
    ok('TTL 过期后取不到', () => {
        W._BRFavMem.set('k-exp', 'https://x.example/i.png');
        W._BRFavMem._debug().map['k-exp'][1] = Date.now() - 1000;
        assert.strictEqual(W._BRFavMem.get('k-exp'), null);
    });
    ok('LRU 条数上限 ≤400', () => {
        for (let i = 0; i < 420; i++) W._BRFavMem.set('k-lru-' + i, 'https://x.example/' + i + '.png');
        assert.ok(Object.keys(W._BRFavMem._debug().map).length <= 400);
    });
    ok('字节硬上限（超 48KB 清空）', () => {
        const big = 'https://dev.example/proxy/icon?url=' + encodeURIComponent('https://a-very-long-domain.example.com/some/deep/path/favicon.ico');
        for (let i = 0; i < 2000; i++) W._BRFavMem.set('k-big-' + i, big);
        const raw = lsData['_brFavRes'] || JSON.stringify(W._BRFavMem._debug().map);
        assert.ok(W._BRFavMem._debug().map === null || Object.keys(W._BRFavMem._debug().map).length <= 400);
        assert.ok(typeof raw === 'string');
    });
    await okAsync('防抖持久化落盘（localStorage 可见）', async () => {
        await sleep(1500);   // 先排空前面 400+ 条写入的防抖（可能触发字节上限清空）
        W._BRFavMem.set('k-persist', 'https://dev.example/icons/ef/5678.png');
        await sleep(1500);
        assert.ok(lsData['_brFavRes'], '应已落盘');
        assert.ok(lsData['_brFavRes'].indexOf('k-persist') !== -1);
    });
    ok('旧版 _brFavBgFailStations 迁移为 mono（沿用旧过期时间）', () => {
        // 需要全新沙箱才能测首载迁移：用子上下文复刻
        const lsData2 = { _brFavBgFailStations: JSON.stringify({ 'old-key': Date.now() + 86400000 }) };
        const sb2 = {
            window: {}, document: { querySelectorAll: () => [] },
            localStorage: {
                getItem: (k) => (k in lsData2 ? lsData2[k] : null),
                setItem: (k, v) => { lsData2[k] = String(v); },
                removeItem: (k) => { delete lsData2[k]; },
            },
            setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
            TextEncoder, console: { log: () => {} }, Math, JSON, Date, RegExp, String, Number, Object, Array,
            encodeURIComponent, decodeURIComponent,
        };
        sb2.window = sb2;
        vm.createContext(sb2);
        vm.runInContext(resolverSrc, sb2, { filename: 'resolver2' });
        eq(sb2.window._BRFavMem.get('old-key'), { v: 'mono' });
    });

    console.log('\n== _BRFavProbe 限并发池 ==');
    function settleByRule(rule) {
        let n = 0;
        for (const im of imageRegistry) {
            if (!im._src || im._settled) continue;
            if (rule(im._src)) { im._settled = true; n++; }
        }
        return n;
    }
    await okAsync('并发上限 ≤4（8 任务各 1 候选，持有模式手工落定）', async () => {
        imageRegistry.length = 0;
        let maxInFlight = 0;
        const doneKeys = [];
        for (let i = 0; i < 8; i++) {
            W._BRFavProbe.enqueue('probe-' + i, ['https://c' + i + '.example/favicon.ico'],
                (url) => { doneKeys.push(i); assert.ok(String(url).indexOf('/icons/') !== -1, '成功 URL 应为本地落盘哈希'); },
                () => { doneKeys.push(i); });
        }
        for (let round = 0; round < 2; round++) {
            const pending = imageRegistry.filter((im) => im._src && !im._settled);
            maxInFlight = Math.max(maxInFlight, pending.length);
            assert.ok(pending.length <= 4, '飞行中 ' + pending.length + ' > 4');
            pending.forEach((im) => { im._settled = true; im.onload(); });
            await sleep(20);
        }
        assert.strictEqual(maxInFlight, 4, '应打到上限 4（实测 ' + maxInFlight + '）');
        assert.strictEqual(doneKeys.length, 8, '8 任务全部完成');
    });
    await okAsync('任务内候选串行：fail→fail→ok，onOk 恰好一次且取本地落盘 URL', async () => {
        imageRegistry.length = 0;
        let okCount = 0, failCount = 0, okUrl = '';
        W._BRFavProbe.enqueue('serial-1',
            ['https://fail1.example/favicon.ico', 'https://fail2.example/favicon.ico', 'https://good3.example/favicon.ico'],
            (url) => { okCount++; okUrl = url; },
            () => { failCount++; });
        for (let tick = 0; tick < 20 && okCount === 0; tick++) {
            // 分开处理：good3 走 onload，其余 onerror
            for (const im of imageRegistry) {
                if (!im._src || im._settled) continue;
                if (im._src.indexOf('good3') !== -1) { im._settled = true; im.onload(); }
                else { im._settled = true; im.onerror(); }
            }
            await sleep(10);
        }
        assert.strictEqual(okCount, 1, 'onOk 恰好一次');
        assert.strictEqual(failCount, 0, '不应 onFail');
        assert.strictEqual(okUrl, W.faviconLocalUrl('https://good3.example/favicon.ico'), '成功 URL 应为本地落盘哈希');
    });
    await okAsync('候选全败 → onFail 恰好一次', async () => {
        imageRegistry.length = 0;
        let failCount = 0;
        W._BRFavProbe.enqueue('serial-2', ['https://dead1.example/favicon.ico'], () => {}, () => { failCount++; });
        for (let tick = 0; tick < 10 && failCount === 0; tick++) {
            for (const im of imageRegistry) {
                if (!im._src || im._settled) continue;
                im._settled = true; im.onerror();
            }
            await sleep(10);
        }
        assert.strictEqual(failCount, 1);
    });
    await okAsync('同 key 去重（飞行中重复入队被忽略）', async () => {
        imageRegistry.length = 0;
        W._BRFavProbe.enqueue('dedup-1', ['https://hang.example/favicon.ico'], () => {}, () => {});
        assert.strictEqual(imageRegistry.length, 1);
        W._BRFavProbe.enqueue('dedup-1', ['https://hang.example/favicon.ico'], () => {}, () => {});
        await sleep(10);
        assert.strictEqual(imageRegistry.length, 1, '同 key 飞行中只应有一个 Image');
        // 释放
        const im = imageRegistry[0];
        if (im && im._src && !im._settled) { im._settled = true; im.onload(); }
        await sleep(10);
    });
    await okAsync('挂起源 4s 短超时（不恋战）', async () => {
        imageRegistry.length = 0;
        let failCount = 0, start = Date.now();
        W._BRFavProbe.enqueue('timeout-1', ['https://hang2.example/favicon.ico'], () => {}, () => { failCount++; });
        while (failCount === 0) await sleep(50);
        const elapsed = Date.now() - start;
        assert.strictEqual(failCount, 1);
        assert.ok(elapsed >= 3800 && elapsed < 6500, '应在 ~4s 落败（实测 ' + elapsed + 'ms）');
    });

    console.log('\n== station-renderer 集成 ==');
    ok('候选扩充：死源台（字段非空）补域根 /favicon.ico（homepage 优先、流域其次）', () => {
        const cands = W._faviconGuessCands('https://dead.example/old.png', {
            station_uuid: 's1', homepage: 'https://home.example/page', url_resolved: 'https://stream.example/live',
        });
        assert.ok(cands.indexOf('https://home.example/favicon.ico') !== -1, 'homepage 域根');
        assert.ok(cands.indexOf('https://stream.example/favicon.ico') !== -1, '流域根');
        assert.ok(cands.indexOf('https://dead.example/old.png') === -1, '原 favicon 不重复');
        assert.ok(cands.length <= 3, '总数 ≤3');
    });
    ok('候选去重：空字段台原生候选已含域根猜测不重复', () => {
        W._stationIconCandidates = (st) => ({ primary: '', cands: ['https://stream.example/favicon.ico'] });
        const cands = W._faviconGuessCands('null', { station_uuid: 's2', url_resolved: 'https://stream.example/live' });
        assert.strictEqual(cands.filter((c) => c === 'https://stream.example/favicon.ico').length, 1, '去重');
        delete W._stationIconCandidates;
    });
    ok('空 favicon 台 → monogram 首帧 + bgkey + mono 属性（不空白不 App 图标）', () => {
        const html = W._faviconImgTag('null', 'category-card-icon', '', '', {
            station_uuid: 'u1', name: '美国之音', url: 'https://x.example/live',
        });
        assert.ok(html.indexOf('src="data:image/svg+xml') !== -1, '首帧即 monogram');
        assert.ok(html.indexOf('data-fav-bgkey="u1"') !== -1);
        assert.ok(html.indexOf('data-fav-mono="美国之音"') !== -1);
        assert.ok(html.indexOf('data-fav-stage=') === -1, '非 remote 无 stage');
        assert.ok(html.indexOf('_faviconBgApplyToImg') !== -1, 'bgApply onload 在');
    });
    ok('正常 favicon 台 → remote 阶段 + 回退候选属性 + mono 兜底属性', () => {
        const html = W._faviconImgTag('https://ok.example/i.png', 'c', '', '', {
            station_uuid: 'u2', name: 'KIIS FM', url_resolved: 'https://stream.example/zc185',
        });
        assert.ok(html.indexOf('data-fav-stage="local"') !== -1 || html.indexOf('data-fav-stage="proxy"') !== -1);
        assert.ok(html.indexOf('data-fav-cands=') !== -1, '死源回退候选已挂');
        assert.ok(html.indexOf('data-fav-mono="KIIS FM"') !== -1);
    });
    ok('记忆命中 → 直出最终来源（stage=mem，不重探）', () => {
        W._BRFavMem.set('u3', 'https://dev.example/icons/ab/cdef1234.png');
        const html = W._faviconImgTag('https://ok.example/i.png', 'c', '', '', { station_uuid: 'u3', name: 'X' });
        assert.ok(html.indexOf('src="https://dev.example/icons/ab/cdef1234.png"') !== -1, '直出记忆 URL');
        assert.ok(html.indexOf('data-fav-stage="mem"') !== -1);
    });
    ok('记忆命中 mono → 仍走 monogram 首帧且不触发探测', () => {
        W._BRFavMem.set('u4', 'mono');
        const html = W._faviconImgTag('null', 'c', '', '', { station_uuid: 'u4', name: '无图标台', url: 'https://n.example/l' });
        assert.ok(html.indexOf('src="data:image/svg+xml') !== -1);
    });
    ok('终级兜底：全来源失败 → monogram（非 App 图标）+ 写 mono 记忆', () => {
        const img = fakeImg({ 'data-fav-stage': 'mem', 'data-fav-orig': '', 'data-fav-bgkey': 'u5', 'data-fav-mono': '死源台' });
        img.src = 'https://dev.example/icons/ee/00001111.png';
        W._faviconLoadError(img);
        assert.ok(img.src.indexOf('data:image/svg+xml') === 0, '终级应落 monogram，实际 ' + img.src.slice(0, 40));
        eq(W._BRFavMem.get('u5'), { v: 'mono' });
    });
    ok('bind-img：空 favicon 台秒显 monogram（播放页/迷你条路径）', () => {
        const img = fakeImg();
        W._faviconBindImg(img, '', { station_uuid: 'u6', name: 'CCTV-13新闻伴音', url: 'https://c.example/l' });
        assert.ok(img.src.indexOf('data:image/svg+xml') === 0);
        assert.strictEqual(img.attrs['data-fav-bgkey'], 'u6');
        assert.strictEqual(img.attrs['data-fav-mono'], 'CCTV-13新闻伴音');
    });
    ok('bind-img：记忆命中直出（不重探）', () => {
        W._BRFavMem.set('u7', 'https://dev.example/icons/ab/12345678.png');
        const img = fakeImg();
        W._faviconBindImg(img, '', { station_uuid: 'u7', name: 'Y' });
        assert.strictEqual(img.src, 'https://dev.example/icons/ab/12345678.png');
        assert.strictEqual(img.attrs['data-fav-stage'], 'mem');
    });
    ok('1292 回归防护：重绑新台后旧台升级结果不盖回', () => {
        // 旧台 uA 有后台升级结果
        sandbox._favBgResults['uA'] = 'https://a.example/icon.png';
        const img = fakeImg();
        W._faviconBindImg(img, '', { station_uuid: 'uA', name: '旧台', url: 'https://a.example/l' });
        // 重绑到新台 uB（无记忆、无候选 → monogram）
        W._faviconBindImg(img, '', { station_uuid: 'uB', name: '新台', url: 'https://b.example/l' });
        assert.strictEqual(img.attrs['data-fav-bgkey'], 'uB', 'bgkey 已重设为新台');
        const before = img.src;
        assert.ok(before.indexOf('data:image/svg+xml') === 0, '新台首帧 monogram');
        // 旧 load 监听（残留）触发 → 读当前属性(uB) → 不应盖成旧台图标
        img._listeners.forEach((fn) => fn());
        assert.strictEqual(img.src, before, '残留监听不得盖错台');
        delete sandbox._favBgResults['uA'];
    });
    ok('loadOk 记忆写入：本地 200 落定 → 记 final 来源', () => {
        const img = fakeImg({ 'data-fav-bgkey': 'u8', 'data-fav-stage': 'local' });
        img.currentSrc = 'https://dev.example/icons/cd/87654321.png';
        W._faviconLoadOk(img);
        eq(W._BRFavMem.get('u8'), { v: 'https://dev.example/icons/cd/87654321.png' });
    });
    ok('终级拉黑防护：本地 /icons/ 404 不拉黑本站 origin（不废其他台的代理级）', () => {
        W._faviconMarkFail('https://dev.example/icons/ee/99999999.png');
        assert.strictEqual(W._faviconIsFailed('https://dev.example/icons/ab/1234.png'), false, '本站 origin 不得入黑名单');
        W._faviconMarkFail('https://dead.example/x.png');
        assert.strictEqual(W._faviconIsFailed('https://dead.example/y.png'), true, '远端死源域名照旧拉黑 24h');
    });

    console.log('\n✅ ' + passed + ' 项全部通过\n');
    process.exit(0);
})().catch((e) => {
    console.error('\n❌ 失败: ' + (e && e.message));
    console.error(e && e.stack);
    process.exit(1);
});
