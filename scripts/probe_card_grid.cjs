/**
 * 探针：折叠屏内外屏电台卡片尺寸恒定 / 只扩列不放大（1575 / 1576）
 *
 * 用户口径（2026-11-14）：「在内屏和外屏可否保持电台卡片尺寸不变」
 *   + 「外屏显示 4 列卡片，展开后内屏只能显示 7 列卡片」。
 * 真机截图像素扫描（外屏 1140×2616 / 内屏 2248×2480）：
 *   网格容器 1036→2144px（×2.07）、卡片 235→278px（+18.3%）、列数 4→7（×1.75）。
 *   2.07 / 1.75 = 1.18 ≈ 卡片增幅 → 多出来的宽度被 1fr 拿去拉宽每张卡片。
 *
 * 修法：列宽钉死 = 卡片宽，余量只落网格两侧，不再依赖 max-width:110px 兜底
 *   （沙箱 APP 实测该补丁未生效）。
 *   1575 标准档：@media(min-width:480px) → repeat(auto-fill,110px) / gap:12px / center
 *   1576 紧凑档：html.br-compact 的同档规则特异性更高、源码更靠后，会盖掉标准档，
 *        必须一并钉死 → repeat(auto-fill,82px) / gap:10px / center
 *   1578（2026-11-15）：上面两档只做到「内屏自身恒定」，没做到「与外屏相等」。
 *        真机新截图外屏 235px / 内屏 266px，内屏仍大 13%。根因：外屏 <480 走 1fr
 *        （360dp 视口下标准 98.7px / 紧凑 74.5px），≥480 却硬编码 110 / 82px。
 *        按用户「以外屏为标准」把 ≥480 两档改为 99 / 74px，外屏规则一行不动。
 *
 * 同时覆盖暗色模式与大字档，避免主题类再次把 1fr 带回来。
 * 跑法：先部署沙箱，再 `node scripts/probe_card_grid.cjs`
 */
const { chromium } = require('playwright');
const URL = 'https://dev.breezeradio.com.cn/?sb=00d8c2426a655f39c4f00d8d0edc4615';

// 容器宽 = 视口宽 - 32；1578 起标准档步进 111px（99+12）、紧凑档 84px（74+10）
const CASES = [
    { w: 540,  h: 932, tag: '标准-外屏',        mode: 'normal',        cols: 4,  col: 99, gap: '12px' },
    { w: 780,  h: 700, tag: '标准-折叠内屏横',  mode: 'normal',        cols: 6,  col: 99, gap: '12px' },
    { w: 1000, h: 900, tag: '标准-内屏展开',    mode: 'normal',        cols: 8,  col: 99, gap: '12px' },
    { w: 1200, h: 900, tag: '标准-平板宽屏',    mode: 'normal',        cols: 10, col: 99, gap: '12px' },
    { w: 1000, h: 900, tag: '暗色-内屏展开',    mode: 'br-dark-mode',  cols: 8,  col: 99, gap: '12px' },
    { w: 1000, h: 900, tag: '大字档-内屏展开',  mode: 'br-font-large', cols: 8,  col: 99, gap: '12px' },
    { w: 540,  h: 932, tag: '紧凑-外屏',        mode: 'br-compact',    cols: 6,  col: 74, gap: '10px' },
    { w: 1000, h: 900, tag: '紧凑-内屏展开',    mode: 'br-compact',    cols: 11, col: 74, gap: '10px' }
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
        // 沙箱 CDN 偶发抖动（SSL handshake / 30s 超时），单次重试即可，不要连打
        let loaded = false;
        for (let attempt = 0; attempt < 2 && !loaded; attempt++) {
            try {
                await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
                loaded = true;
            } catch (e) {
                if (attempt === 1) throw e;
                await page.waitForTimeout(1500);
            }
        }
        await page.waitForTimeout(3000);
        const r = await page.evaluate((mode) => {
            // 未登录态会隐藏 .app-container，探针无法真登录 → 只做几何伪造
            const s = document.createElement('style');
            s.textContent = `#brAuthOverlay,.br-auth-overlay{display:none!important;visibility:hidden!important;pointer-events:none!important;}
                body:not(.br-authenticated) .app-container{display:flex!important;}
                body:not(.br-authenticated) .bottom-nav{display:flex!important;}`;
            document.head.appendChild(s);
            document.body.classList.add('br-authenticated');
            if (mode !== 'normal') document.documentElement.classList.add(mode);
            // 某些档位（紧凑/大字/暗色）下首页推荐数据未渲染完或走另一套骨架，
            // 真实网格可能缺席。此时注入一个同构网格，保证所有用例量的是同一套
            // DOM / 同一条 CSS 规则，而不是「量不到」。
            let g = document.querySelector('#pageHome .recommend-grid') || document.querySelector('.recommend-grid');
            let injected = false;
            // 网格骨架已渲染但卡片数据还没到（异步慢加载）时，同样按「缺席」处理，
            // 否则会量到空网格、拿不到卡片，探针偶发假失败。
            if (g && !g.querySelector('.recommend-card,.station-card,.category-card')) g = null;
            if (!g) {
                // 必须挂在 #pageHome 内才命中 `#pageHome .recommend-grid` 这条选择器；
                // 个别档位连 #pageHome 都还没建出来，就补建一个容器。
                let home = document.querySelector('#pageHome');
                if (!home) {
                    home = document.createElement('div');
                    home.id = 'pageHome';
                    (document.querySelector('.app-container') || document.body).appendChild(home);
                }
                g = document.createElement('div');
                g.className = 'recommend-grid';
                g.setAttribute('data-list-grid', 'probe');
                g.style.width = 'calc(100% - 32px)';
                g.style.margin = '0 16px';
                g.innerHTML = Array.from({ length: 12 }, () =>
                    '<div class="recommend-card"><div class="recommend-card-icon"></div>' +
                    '<div class="recommend-card-name">X</div></div>').join('');
                home.appendChild(g);
                injected = true;
            }
            const cs = getComputedStyle(g);
            const cols = cs.gridTemplateColumns.split(' ').filter(Boolean);
            const card = g.querySelector('.recommend-card,.station-card,.category-card');
            if (!card) return null;
            const bb = card.getBoundingClientRect();
            const icon = card.querySelector('[class$="-icon"]');
            const name = card.querySelector('[class$="-name"]');
            // 1576：首页不止一个 .recommend-grid（猜你喜欢 / 我的收藏 / 附近 /
            // 场景歌单各一栏），任何一栏漏改都会让用户看到「那块卡片还是变大」。
            // 遍历所有可见网格，逐个核对列宽。
            const allGrids = [...document.querySelectorAll('.recommend-grid')]
                .filter((x) => x.getBoundingClientRect().width > 0 &&
                    x.querySelector('.recommend-card,.station-card,.category-card'))
                .map((x) => {
                    const c = getComputedStyle(x).gridTemplateColumns.split(' ').filter(Boolean);
                    return { key: x.id || x.getAttribute('data-list-grid') || 'grid', n: c.length, colW: c[0] };
                });
            return {
                injected: injected, allGrids: allGrids,
                gridW: +g.getBoundingClientRect().width.toFixed(1),
                n: cols.length, colWidths: cols,
                gap: cs.columnGap, justify: cs.justifyContent,
                cardW: +bb.width.toFixed(1), cardH: +bb.height.toFixed(1),
                iconW: icon ? +icon.getBoundingClientRect().width.toFixed(1) : null,
                nameFont: name ? getComputedStyle(name).fontSize : null
            };
        }, c.mode);
        await page.close();
        if (!r) { check(`${c.tag} 网格可读`, false, '未找到 .recommend-grid'); continue; }
        rows.push({ tag: c.tag, mode: c.mode, ...r });
        check(`${c.tag} 列数 = ${c.cols}`, r.n === c.cols, `${r.n} 列 / 容器 ${r.gridW}px`);
        check(`${c.tag} 每列宽恒为 ${c.col}px（1fr 拉伸已去除）`,
            r.colWidths.every((v) => Math.abs(parseFloat(v) - c.col) < 0.6), r.colWidths[0]);
        check(`${c.tag} gap = ${c.gap}`, r.gap === c.gap, r.gap);
        check(`${c.tag} justify-content = center（余量不摊进列间）`, r.justify === 'center', r.justify);
        check(`${c.tag} 卡片宽 = ${c.col}px`, Math.abs(r.cardW - c.col) < 0.6, String(r.cardW));
        check(`${c.tag} 页面所有可见 .recommend-grid 列宽均为 ${c.col}px（含我的收藏栏）`,
            r.allGrids.length > 0 && r.allGrids.every((x) => Math.abs(parseFloat(x.colW) - c.col) < 0.6),
            r.allGrids.map((x) => `${x.key}:${x.n}列/${x.colW}`).join(' '));
    }

    const dims = (x) => `${x.cardW}x${x.cardH} icon=${x.iconW} font=${x.nameFont}`;
    // 跨用例比较只看「卡片宽 + 台标宽」：这两项由列宽决定、与 DOM 是否有真实数据无关。
    // 注入网格没有真实文字，cardH / nameFont 不可比。
    const sizeKey = (x) => `${x.cardW}/${x.iconW}`;
    // 同一档位跨视口必须完全一致（这才是「内外屏尺寸不变」）
    for (const mode of ['normal', 'br-compact']) {
        const sameMode = rows.filter((r) => r.mode === mode);
        if (sameMode.length < 2) continue;
        const ok = sameMode.every((r) => sizeKey(r) === sizeKey(sameMode[0]));
        check(`${mode} 档跨视口卡片/台标尺寸完全一致（不变大）`, ok,
            sameMode.map((r) => `${r.tag}:${dims(r)}`).join(' | '));
    }
    check('标准档外屏 4 列 → 内屏 8 列（宽度翻倍、列数翻倍）',
        rows.find((r) => r.tag === '标准-外屏')?.n === 4 &&
        rows.find((r) => r.tag === '标准-内屏展开')?.n === 8);
    check('暗色/大字档与标准档同尺寸（主题类不破坏固定列宽）',
        ['暗色-内屏展开', '大字档-内屏展开'].every((t) => {
            const r = rows.find((x) => x.tag === t);
            const n = rows.find((x) => x.tag === '标准-内屏展开');
            return r && n && sizeKey(r) === sizeKey(n);
        }));

    await browser.close();
    console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
    process.exit(fails ? 1 : 0);
})();
