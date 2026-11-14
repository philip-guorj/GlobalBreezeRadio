// 真·浏览器版布局探针（Playwright）：1570 主界面折叠双栏
// 目的：jsdom 只能验行为，验不了 CSS 几何。这里在沙箱真实页面上量盒子，
// 确认「左栏收束 + 右栏内嵌 + 折痕死区 + 底部导航不出界」。
//
// 注意：主界面骨架在**未登录**时是 display:none（styles.css 对
// `body:not(.br-authenticated) .app-container/.bottom-nav` 用 !important 隐藏），
// 而探针没有账号，故显式加 body.br-authenticated 再调 PureListen.refreshMainSplit()
// 强制重算——只测 CSS 几何，不涉及服务端鉴权。
const { chromium } = require('playwright');

const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';
const CASES = [
    { name: '折叠机内屏 900x1000', w: 900, h: 1000, expectSplit: true },
    { name: '桌面宽屏 1200x900', w: 1200, h: 900, expectSplit: true },
    { name: '普通手机 430x932', w: 430, h: 932, expectSplit: false },
    { name: '够宽但很矮 844x390', w: 844, h: 390, expectSplit: false },
];

(async () => {
    const browser = await chromium.launch();
    let fails = 0;
    for (const c of CASES) {
        const page = await browser.newPage({ viewport: { width: c.w, height: c.h } });
        await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(2500);
        const r = await page.evaluate(() => {
            document.body.classList.add('br-authenticated');   // 模拟已登录（仅 CSS 骨架）
            const split = window.PureListen ? window.PureListen.refreshMainSplit() : false;
            const q = (s) => document.querySelector(s);
            const box = (el) => {
                if (!el) return null;
                const b = el.getBoundingClientRect();
                return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
            };
            return {
                split,
                cls: document.documentElement.className,
                embed: !!q('#pureListenView.pl-embed'),
                active: !!q('#pureListenView.pl-active'),
                appBox: box(q('.app-container')),
                navBox: box(q('.bottom-nav')),
                headerBox: box(q('#stickyHeader')),
                plBox: box(q('#pureListenView')),
                plName: (q('#plName') || {}).textContent || '',
                miniDisplay: q('#bottomPlayerBar') ? getComputedStyle(q('#bottomPlayerBar')).display : 'none',
                docW: document.documentElement.scrollWidth,
                vw: window.innerWidth,
            };
        });
        const errs = [];
        if (r.split !== c.expectSplit) errs.push(`split=${r.split} 期望 ${c.expectSplit}`);
        if (r.split) {
            if (!r.embed || !r.active) errs.push('pl-embed/pl-active 未挂');
            if (!r.appBox || !r.plBox) errs.push('盒子缺失');
            else {
                const hinge = r.plBox.x - (r.appBox.x + r.appBox.w);
                if (r.appBox.w < 300) errs.push(`左栏宽 ${r.appBox.w} 过窄`);
                if (hinge < 20 || hinge > 30) errs.push(`折痕死区 ${hinge}px（期望 ~24）`);
                if (r.plBox.x + r.plBox.w > r.vw + 1) errs.push('右栏超出视口');
            }
            if (r.navBox && r.appBox && Math.abs(r.navBox.w - r.appBox.w) > 1) errs.push(`底栏宽 ${r.navBox.w} ≠ 左栏 ${r.appBox.w}`);
            if (r.headerBox && r.appBox && Math.abs(r.headerBox.w - r.appBox.w) > 1) errs.push(`顶栏宽 ${r.headerBox.w} ≠ 左栏 ${r.appBox.w}`);
            if (r.miniDisplay !== 'none') errs.push('左栏迷你播放条未隐藏（重复控件）');
            if (r.docW > r.vw + 1) errs.push(`页面横向溢出 ${r.docW}/${r.vw}`);
            if (/pl-fold-/.test(r.cls)) errs.push('残留 pl-fold-*');
        } else if (r.embed) {
            errs.push('未启用双栏却挂 pl-embed');
        }
        console.log(`${errs.length ? 'FAIL' : 'PASS'}  ${c.name}  :: split=${r.split} app=${r.appBox && r.appBox.w} pl=${r.plBox && r.plBox.w}${errs.length ? '\n        ' + errs.join(' | ') : ''}`);
        if (errs.length) fails++;
        await page.close();
    }
    await browser.close();
    console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
    process.exit(fails ? 1 : 0);
})();
