/**
 * audio-prefetch.js 单元测试（Node 环境，无 DOM）
 * 验证：预取调 fetch、TTFB 超阈记出口失败、成功记出口成功、缓存命中不再重复请求。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---- mock 浏览器环境 ----
const calls = { fetch: [], recordExit: [], invalidateExit: [], markDirectFailed: [], clearDirectFailed: [] };

function makeFetch(ttfbMs, ok) {
    return function (url, opts) {
        calls.fetch.push(url);
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => {
                if (opts && opts.signal && opts.signal.aborted) {
                    const e = new Error('Aborted'); e.name = 'AbortError'; reject(e); return;
                }
                resolve({ ok: ok !== false, status: ok === false ? 500 : 200, headers: { get: () => 'audio/mpeg' } });
            }, ttfbMs);
            if (opts && opts.signal) {
                opts.signal.addEventListener('abort', () => {
                    clearTimeout(t);
                    const e = new Error('Aborted'); e.name = 'AbortError'; reject(e);
                });
            }
        });
    };
}

function freshEnv(fetchImpl) {
    calls.fetch = []; calls.recordExit = []; calls.invalidateExit = []; calls.markDirectFailed = []; calls.clearDirectFailed = [];
    const listeners = {};
    const sandbox = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout, clearTimeout,
        AbortController: globalThis.AbortController,
        URL: globalThis.URL,
        fetch: fetchImpl,
        location: { href: 'https://breezeradio.com.cn/' },
        document: { addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); }, visibilityState: 'visible' },
        navigator: {},
    };
    sandbox.window = sandbox;
    sandbox.window.getAudioUrl = function (st) { return st.url; };
    sandbox.window._exitIndexOf = function (url) { return url.indexOf('/proxy/audio') >= 0 ? 1 : 0; };
    sandbox.window.brRecordExit = function (h, e, ms) { calls.recordExit.push({ h, e, ms }); };
    sandbox.window.brInvalidateExit = function (h, e) { calls.invalidateExit.push({ h, e }); };
    sandbox.window.brMarkDirectFailed = function (h) { calls.markDirectFailed.push(h); };
    sandbox.window.brClearDirectFailed = function (h) { calls.clearDirectFailed.push(h); };
    sandbox.Capacitor = undefined;
    sandbox.RadioPlayer = undefined;
    vm.createContext(sandbox);
    const code = fs.readFileSync(path.join(__dirname, '..', 'www/audio-prefetch.js'), 'utf8');
    vm.runInContext(code, sandbox, { filename: 'audio-prefetch.js' });
    return sandbox;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    let pass = 0, fail = 0;
    function check(name, cond) {
        if (cond) { pass++; console.log('  ✅ ' + name); }
        else { fail++; console.log('  ❌ ' + name); }
    }

    // ---- 测试 1：快源站（TTFB 200ms）→ 记成功 ----
    console.log('\n[测试 1] 快源站 200ms → 应记录出口成功');
    let sb = freshEnv(makeFetch(200, true));
    let rec = await sb.AudioPrefetch.warm({ id: 's1', url: 'https://fast.example.com/stream.mp3', url_resolved: 'https://fast.example.com/stream.mp3' });
    check('fetch 被调用', calls.fetch.length === 1);
    check('返回 ok=true', rec && rec.ok === true);
    check('TTFB 约 200ms', rec && rec.ttfb >= 150 && rec.ttfb < 1000);
    check('记录出口成功', calls.recordExit.length === 1 && calls.recordExit[0].e === 0);
    check('未误记失败', calls.invalidateExit.length === 0);

    // ---- 测试 2：慢代理（TTFB 5000ms）→ 记出口失败，驱动备用路径 ----
    console.log('\n[测试 2] 慢代理 5000ms → 应记录出口失败');
    sb = freshEnv(makeFetch(5000, true));
    rec = await sb.AudioPrefetch.warm({ id: 's2', url: 'https://breezeradio.com.cn/proxy/audio?url=x', url_resolved: 'https://slow.example.com/stream.mp3' });
    check('返回 ok=true（响应成功）', rec && rec.ok === true);
    check('TTFB > 3000ms', rec && rec.ttfb >= 3000);
    check('记录出口失败（备用路径触发）', calls.invalidateExit.length === 1 && calls.invalidateExit[0].e === 1);
    check('未记成功', calls.recordExit.length === 0);

    // ---- 测试 3：缓存命中不重复请求 ----
    console.log('\n[测试 3] 90s 内重复 warm → 不应重复 fetch');
    sb = freshEnv(makeFetch(100, true));
    await sb.AudioPrefetch.warm({ id: 's3', url: 'https://c.example.com/a.mp3', url_resolved: 'https://c.example.com/a.mp3' });
    const n1 = calls.fetch.length;
    await sb.AudioPrefetch.warm({ id: 's3', url: 'https://c.example.com/a.mp3', url_resolved: 'https://c.example.com/a.mp3' });
    check('第二次命中缓存，fetch 未增加', calls.fetch.length === n1);

    // ---- 测试 4：并发上限 2 ----
    console.log('\n[测试 4] primeList 6 个 → 并发不超过 2');
    let concurrent = 0, maxConcurrent = 0, total = 0;
    sb = freshEnv(function (url, opts) {
        total++;
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        return new Promise((resolve) => {
            setTimeout(() => { concurrent--; resolve({ ok: true, status: 200 }); }, 120);
        });
    });
    const list = [1, 2, 3, 4, 5, 6].map(i => ({ id: 'p' + i, url: 'https://p' + i + '.example.com/s.mp3', url_resolved: 'https://p' + i + '.example.com/s.mp3' }));
    sb.AudioPrefetch.primeList(list, 6);
    await sleep(900);
    check('全部 6 个都预取', total === 6);
    check('最大并发 ≤ 2', maxConcurrent <= 2);

    // ---- 测试 5：原生环境不预取 ----
    console.log('\n[测试 5] 原生容器 → 不预取');
    sb = freshEnv(makeFetch(100, true));
    sb.Capacitor = {}; sb.RadioPlayer = {};
    rec = await sb.AudioPrefetch.warm({ id: 'n1', url: 'https://native.example.com/s.mp3', url_resolved: 'https://native.example.com/s.mp3' });
    check('原生环境返回 null', rec === null);
    check('未发起 fetch', calls.fetch.length === 0);

    console.log('\n===== 结果: ' + pass + ' 通过, ' + fail + ' 失败 =====');
    process.exit(fail ? 1 : 0);
})();
