/**
 * 探针：旋转时左右分屏 ↔ 上下分屏直接切换，**不经过满屏状态**（1575）
 *
 * 用户口径（2026-11-14）：「随着屏幕旋转，左右分屏和上下分屏直接切换，
 * 不经过满屏状态，可行？」
 * 旧实现：applyMainSplit() 用 canMainSplit()（含方向判定）清 _mainSplitActive，
 * 旋转到 v 方向就走 else 分支 closeEmbed()，播放页整个关掉、露出满屏主界面。
 *
 * 本探针用 MutationObserver 盯 #pureListenView 的 class：
 * 只要 .pl-active 在整段旋转过程中被摘掉过一次，就说明经过过「满屏状态」。
 * 同时核对形态迁移的副作用（inert / body.pl-open / aria-modal / pl-fold-*）。
 *
 * 跑法：先部署沙箱，再 `node scripts/probe_split_rotate.cjs`
 */
const { chromium } = require('playwright');
const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';

(async () => {
    const b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: 1000, height: 800 } }); // h 方向：左右双栏
    await p.goto(URL, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(2200);
    await p.evaluate(() => {
        document.body.classList.add('br-authenticated');
        // 探针无法真登录：user-auth.js 的登录遮罩此前给主界面四个容器设过
        // inert / aria-hidden，真实登录时 _setAuthBackgroundInert(false) 会清掉。
        // 这里补上等价清理，否则 inert=true 是登录遮罩的产物，会污染断言。
        ['#stickyHeader', '.app-container', '#bottomNav', '#bottomPlayerBar'].forEach((s) => {
            const n = document.querySelector(s);
            if (n) { n.inert = false; n.removeAttribute('aria-hidden'); }
        });
        window.PureListen.refreshMainSplit();
        window.PureListen.enterMainSplit();
    });
    await p.waitForTimeout(600);

    // 从这一刻起盯住播放页：任何一次 .pl-active 消失都算「经过满屏」
    await p.evaluate(() => {
        window.__lostActive = 0;
        const root = document.getElementById('pureListenView');
        window.__obs = new MutationObserver(() => {
            if (!root.classList.contains('pl-active')) window.__lostActive++;
        });
        window.__obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    });

    const snap = () => p.evaluate(() => {
        const root = document.getElementById('pureListenView');
        const app = document.querySelector('.app-container');
        return {
            dir: window.PureListen.getSplitDirection(),
            open: window.PureListen.isOpen(),
            split: document.documentElement.classList.contains('br-main-split'),
            fold: document.documentElement.classList.contains('pl-fold-split'),
            vsplit: document.documentElement.classList.contains('pl-fold-vsplit'),
            foldY: document.documentElement.style.getPropertyValue('--pl-fold-y'),
            active: root?.classList.contains('pl-active') || false,
            embed: root?.classList.contains('pl-embed') || false,
            modal: root?.getAttribute('aria-modal'),
            inert: app.inert === true,
            plOpen: document.body.classList.contains('pl-open'),
            embedOpen: document.body.classList.contains('pl-embed-open'),
            lostActive: window.__lostActive
        };
    });

    const s0 = await snap();
    await p.setViewportSize({ width: 720, height: 1000 });   // 旋转 → v 方向
    await p.waitForTimeout(700);
    const s1 = await snap();
    await p.setViewportSize({ width: 1000, height: 800 });   // 旋转 → h 方向
    await p.waitForTimeout(700);
    const s2 = await snap();

    console.log('h 初始 :', JSON.stringify(s0));
    console.log('h → v  :', JSON.stringify(s1));
    console.log('v → h  :', JSON.stringify(s2));

    const checks = [
        ['h 初始为左右双栏（br-main-split + pl-embed）', s0.split && s0.embed && s0.active],
        ['h 初始不锁背景（无 inert / 无 pl-open）', !s0.inert && !s0.plOpen && s0.embedOpen],
        ['h → v 方向变为 v', s1.dir === 'v'],
        ['h → v 摘掉 br-main-split', !s1.split],
        ['h → v 直接挂 pl-fold-split 上下分栏', s1.fold && !s1.vsplit && s1.foldY === '0.5'],
        ['h → v 播放页仍是打开的（未经过满屏）', s1.open && s1.active],
        ['h → v 切回全屏 modal（aria-modal=true、无 pl-embed）', s1.modal === 'true' && !s1.embed],
        ['h → v 背景 inert + 锁滚已补上', s1.inert && s1.plOpen && !s1.embedOpen],
        ['v → h 方向变回 h', s2.dir === 'h'],
        ['v → h 直接挂回 br-main-split', s2.split && s2.embed],
        ['v → h 播放页仍是打开的', s2.open && s2.active],
        ['v → h 摘掉 pl-fold-*（两套分栏互斥）', !s2.fold && !s2.vsplit],
        ['v → h 解除 inert / 解锁滚动', !s2.inert && !s2.plOpen && s2.embedOpen],
        ['整段旋转 .pl-active 从未消失（lostActive=0）', s2.lostActive === 0, `实测 ${s2.lostActive}`]
    ];
    let f = 0;
    for (const [n, c, extra] of checks) {
        console.log((c ? 'PASS  ' : 'FAIL  ') + n + (extra ? '  :: ' + extra : ''));
        if (!c) f++;
    }
    await b.close();
    console.log(f === 0 ? '\nALL PASS' : `\n${f} FAILED`);
    process.exit(f ? 1 : 0);
})();
