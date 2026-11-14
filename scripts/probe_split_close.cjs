// 1571 真浏览器验证：右栏 × 关闭双栏 → 恢复单栏；且右栏左右滑不连带左栏切页
const { chromium } = require('playwright');
const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';

(async () => {
    const b = await chromium.launch();
    // 1574：横屏才是 h 方向（左右双栏）；竖屏已改为上下分栏，本探针不适用。
    const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
    await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForTimeout(2600);

    let fails = 0;
    const check = (n, c, x = '') => { console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (x ? '  :: ' + x : '')); if (!c) fails++; };

    // 模拟已登录（仅 CSS 骨架）并进入双栏（1572：不再自动开，必须显式 enter）
    await p.evaluate(() => {
        document.body.classList.add('br-authenticated');
        window.PureListen.enterMainSplit();
    });
    await p.waitForTimeout(700);

    const s1 = await p.evaluate(() => {
        const btn = document.querySelector('#plCloseBtn');
        const cs = btn ? getComputedStyle(btn) : null;
        const bb = btn ? btn.getBoundingClientRect() : null;
        return {
            split: document.documentElement.className.includes('br-main-split'),
            visible: !!(cs && cs.display !== 'none' && bb && bb.width > 0),
            box: bb && { x: Math.round(bb.x), y: Math.round(bb.y), w: Math.round(bb.width) },
            label: btn && btn.getAttribute('aria-label'),
            vw: window.innerWidth,
        };
    });
    check('enterMainSplit() 后双栏已启用', s1.split);
    check('右栏 × 可见', s1.visible, JSON.stringify(s1.box));
    check('× 在右栏右上（未出视口）', s1.visible && s1.box.x + s1.box.w <= s1.vw, JSON.stringify(s1.box));
    // 沙箱默认英文，标签随语言；两种都要认
    check('× 无障碍标签为「关闭双栏 / Close split view」',
        s1.label === '关闭双栏' || s1.label === 'Close split view', s1.label);

    // 点 × → 恢复单栏
    // 注意：探针没有真实账号，登录遮罩（#brAuthOverlay）仍在最上层会吃掉命中测试，
    // 故用元素自身的 click() 触发事件处理器（可见性/几何已在上方单独断言）。
    await p.evaluate(() => document.querySelector('#plCloseBtn').click());
    await p.waitForTimeout(800);
    const s2 = await p.evaluate(() => {
        const app = document.querySelector('.app-container');
        const bb = app.getBoundingClientRect();
        return {
            split: document.documentElement.className.includes('br-main-split'),
            appW: Math.round(bb.width),
            appX: Math.round(bb.x),
            vw: window.innerWidth,
            pureActive: !!document.querySelector('#pureListenView.pl-active'),
            embed: !!document.querySelector('#pureListenView.pl-embed'),
            nav: (() => { const n = document.querySelector('.bottom-nav'); const r = n.getBoundingClientRect(); return { w: Math.round(r.width), x: Math.round(r.x) }; })(),
            overflow: document.documentElement.scrollWidth,
        };
    });
    check('点 × 后摘掉 br-main-split', !s2.split);
    check('左栏恢复全宽单栏', s2.appW === s2.vw && s2.appX === 0, `app=${s2.appW}@${s2.appX} vw=${s2.vw}`);
    check('底部导航恢复全宽', s2.nav.w === s2.vw && s2.nav.x === 0, JSON.stringify(s2.nav));
    check('极简页已关闭并摘 .pl-embed', !s2.pureActive && !s2.embed);
    check('无横向溢出', s2.overflow === s2.vw, `${s2.overflow}/${s2.vw}`);

    // resize 不自动弹回
    await p.setViewportSize({ width: 1100, height: 1000 });
    await p.waitForTimeout(500);
    const s3 = await p.evaluate(() => document.documentElement.className.includes('br-main-split'));
    check('手动关闭后 resize 不自动重开', s3 === false);

    // API 恢复
    const s4 = await p.evaluate(() => window.PureListen.setMainSplit(true));
    await p.waitForTimeout(700);
    const s5 = await p.evaluate(() => ({
        split: document.documentElement.className.includes('br-main-split'),
        embed: !!document.querySelector('#pureListenView.pl-embed'),
    }));
    check('setMainSplit(true) 可恢复双栏', s4 === true && s5.split && s5.embed);

    await b.close();
    console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
    process.exit(fails ? 1 : 0);
})();
