// 验证 P0 埋点链路：真实加载 user-behavior.js，捕获 sendBeacon，断言事件结构正确
const fs = require('fs');
const vm = require('vm');

const sent = [];
const sandbox = {
    console,
    navigator: {
        sendBeacon: (url, blob) => { sent.push({ url, blob }); return true; },
        userAgent: 'node-test-agent',
    },
    location: { pathname: '/', search: '', href: 'https://breezeradio.com.cn/' },
    history: { pushState() {}, replaceState() {} },
    addEventListener() {}, removeEventListener() {},
    document: { addEventListener() {}, title: '寰宇听风', visibilityState: 'visible' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Blob: typeof Blob !== 'undefined' ? Blob : undefined,
    XMLHttpRequest: undefined,
    // setTimeout 用微任务异步执行：模拟真实浏览器（timerId 先赋值再回调），
    // page-view 攒批(3s)在微任务中 flush，测试无需真实等待 3 秒
    setTimeout: (fn) => { Promise.resolve().then(() => fn()); return 1; },
    clearTimeout, setInterval, clearInterval,
    getOrCreateDeviceId: () => 'test-dev-1',   // 浏览器侧由其它脚本注入，此处 mock
    isLoggedIn: () => false,
    Date, JSON, Math, Number, String, Object, Array,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const code = fs.readFileSync('d:/Working/Claw/radio-pwa/www/js/user-behavior.js', 'utf8');
vm.runInContext(code, sandbox);

(async () => {
    const tb = sandbox.window.trackBehavior;
    if (!tb || !tb.event || !tb.pageView) throw new Error('trackBehavior 未导出');

    // ---- 模拟 P0 埋点调用 ----
    tb.event('enter_home');                                        // switchPage('home')
    tb.event('enter_cat_favorites');                               // switchCategory('favorites')
    tb.event('play', 'station-uuid-abc', { name: 'CNN Radio' });   // trackPlay
    tb.pageView('/station/station-uuid-abc', 'CNN Radio', 45);     // SPP 停留 45s
    tb.pageView('/station/station-uuid-abc', 'CNN Radio', 5);      // 同台第二次独立上报（可重复）

    await new Promise(r => setTimeout(r, 0));  // 让 sandbox 微任务 flush 完成

    let eventCnt = 0, pageCnt = 0;
    const evt = {}, pgv = [];
    for (const m of sent) {
        const body = m.blob ? await m.blob.text() : '';
        const obj = JSON.parse(body);
        if (m.url.endsWith('/api/v2/usage/event')) {
            eventCnt++;
            evt[obj.feature] = obj;
        } else if (m.url.endsWith('/api/v2/usage/page-view')) {
            pageCnt++;
            pgv.push(obj);
        }
    }

    const assert = (cond, msg) => {
        if (!cond) { console.error('FAIL: ' + msg); process.exitCode = 1; }
        else console.log('PASS: ' + msg);
    };

    assert(eventCnt === 3, 'event 应发 3 条，实际 ' + eventCnt);
    assert(evt['enter_home'] && evt['enter_home'].target_id === null, 'enter_home 已发（target_id=null）');
    assert(evt['enter_cat_favorites'] && evt['enter_cat_favorites'].target_id === null, 'enter_cat_favorites 已发');
    assert(evt['play'] && evt['play'].target_id === 'station-uuid-abc', 'play target_id 正确');
    assert(evt['play'].meta === JSON.stringify({ name: 'CNN Radio' }), 'play meta 正确: ' + evt['play'].meta);
    assert(pageCnt === 2, 'page-view 应发 2 条，实际 ' + pageCnt);
    assert(pgv[0].page_url === '/station/station-uuid-abc' && pgv[0].duration_seconds === 45, 'SPP page_view url/时长正确');
    assert(pgv[0].page_title === 'CNN Radio', 'page_title 正确');
    assert(evt['enter_home'].device_id && evt['enter_home'].device_id.length > 0, 'device_id 自动生成');

    console.log('\n===== 发送明细 =====');
    for (const m of sent) {
        const o = JSON.parse(m.blob ? await m.blob.text() : '{}');
        console.log('URL:', m.url, '→', o.feature || ('page:' + o.page_url), '|', o.target_id || ('dur=' + o.duration_seconds + 's'));
    }
    console.log('\n测试' + (process.exitCode ? '失败' : '全部通过'));
    process.exit(process.exitCode || 0);  // 清掉 sandbox 残留 timer，避免进程挂起
})();
