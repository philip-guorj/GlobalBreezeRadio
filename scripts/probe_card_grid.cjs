/**
 * 探针：折叠屏内外屏电台卡片尺寸恒定 / 只扩列不放大（1575）
 *
 * 用户口径（2026-11-14）：「在内屏和外屏可否保持电台卡片尺寸不变」
 *   + 「外屏显示 4 列卡片，展开后内屏只能显示 7 列卡片」。
 * 真机截图像素扫描（外屏 1140×2616 / 内屏 2248×2480）：
 *   网格容器 1036→2144px（×2.07）、卡片 235→278px（+18.3%）、列数 4→7（×1.75）。
 *   2.07 / 1.75 = 1.18 ≈ 卡片增幅 → 多出来的宽度被 1fr 拿去拉宽每张卡片。
 *
 * 修法：@media (min-width:480px) 档把
 *   repeat(auto-fill, minmax(110px, 1fr)) / gap:16px
 * 换成 repeat(auto-fill, 110px) / gap:12px / justify-content:center。
 * 列宽钉死 = 卡片宽，步进 122px，余量只落在网格两侧：
 *   外屏容器 508px → 4 列；内屏容器 968px → 8 列；卡片恒 110px。
 * 关键：不再依赖 max-width:110px 那层兜底补丁（沙箱 APP 实测该补丁未生效）。
 *
 * 跑法：先部署沙箱，再 `node scripts/probe_card_grid.cjs`
 */
const { chromium } = require('playwright');
const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';

// 容器宽 = 视口宽 - 32（左右各 16px 内边距）；列数 = floor((容器 + 12) / 122)
const CASES = [
    { w: 540, h: 932, tag: '外屏（4 列）', cols: 4 },
    { w: 780, h: 700, tag: '折叠内屏横（6 列）', cols: 6 },
    { w: 1000, h: 900, tag: '内屏展开（8 列）', cols: 8 },
    { w: 1200, h: 900, tag: '平板宽屏（9 列）', cols: 9 }
];

(async () => {
    const browser = await chromium.launch();
    const rows = [];
    let fails = 0;
    const check = (name, ok, extra) => {
        console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (extra !== undefined ? '  :: ' + extra : ''));
        if (!ok) fails++;
    };

    for (const c of CASES) {
        const page = await browser.newPage({ viewport: { width: c.w, height: c.h } });
        await page.goto(URL, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2600);
        const r = await page.evaluate(() => {
            // 未登录态会隐藏 .app-container，探针无法真登录 → 只做几何伪造
            const s = document.createElement('style');
            s.textContent = `#brAuthOverlay,.br-auth-overlay{display:none!important;visibility:hidden!important;pointer-events:none!important;}
                body:not(.br-authenticated) .app-container{display:flex!important;}
                body:not(.br-authenticated) .bottom-nav{display:flex!important;}`;
            document.head.appendChild(s);
            document.body.classList.add('br-authenticated');
            const g = document.querySelector('#pageHome .recommend-grid') || document.querySelector('.recommend-grid');
            if (!g) return null;
            const cs = getComputedStyle(g);
            const cols = cs.gridTemplateColumns.split(' ').filter(Boolean);
            const card = g.querySelector('.recommend-card,.station-card,.category-card');
            if (!card) return null;
            const bb = card.getBoundingClientRect();
            const icon = card.querySelector('[class$="-icon"]');
            const name = card.querySelector('[class$="-name"]');
            return {
                gridW: +g.getBoundingClientRect().width.toFixed(1),
                n: cols.length, colWidths: cols,
                gap: cs.columnGap, justify: cs.justifyContent,
                cardW: +bb.width.toFixed(1), cardH: +bb.height.toFixed(1),
                iconW: icon ? +icon.getBoundingClientRect().width.toFixed(1) : null,
                nameFont: name ? getComputedStyle(name).fontSize : null
            };
        });
        await page.close();
        if (!r) { check(`${c.tag} 网格可读`, false, '未找到 .recommend-grid'); continue; }
        rows.push({ tag: c.tag, ...r });
        check(`${c.tag} 列数 = ${c.cols}`, r.n === c.cols, `${r.n} 列 / 容器 ${r.gridW}px`);
        check(`${c.tag} 每列宽恒为 110px（1fr 拉伸已去除）`,
            r.colWidths.every((v) => Math.abs(parseFloat(v) - 110) < 0.6), r.colWidths[0]);
        check(`${c.tag} gap = 12px`, r.gap === '12px', r.gap);
        check(`${c.tag} justify-content = center（余量不摊进列间）`, r.justify === 'center', r.justify);
        check(`${c.tag} 卡片宽 = 110px`, Math.abs(r.cardW - 110) < 0.6, String(r.cardW));
    }

    // 跨视口一致性：卡片本体尺寸/台标/台名字号必须完全相同
    const base = rows[0];
    if (base) {
        const dims = (x) => `${x.cardW}x${x.cardH} icon=${x.iconW} font=${x.nameFont}`;
        const same = rows.every((r) => dims(r) === dims(base));
        check('全部视口卡片尺寸/台标/台名字号完全一致（内外屏不变大）', same,
            rows.map((r) => `${r.tag}:${dims(r)}`).join(' | '));
        check('外屏 4 列 → 内屏 8 列（宽度翻倍、列数翻倍）',
            rows.find((r) => r.tag.startsWith('外屏'))?.n === 4 &&
            rows.find((r) => r.tag.startsWith('内屏'))?.n === 8);
    }

    await browser.close();
    console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
    process.exit(fails ? 1 : 0);
})();
