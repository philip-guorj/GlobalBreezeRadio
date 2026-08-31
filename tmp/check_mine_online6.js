// 检查自动播放卡片父链 display，定位隐藏原因
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 420, height: 900 } });

    await page.goto('https://globalbreezeradio.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => console.log('goto err', e.message));
    await page.waitForTimeout(5000);

    await page.evaluate(() => document.getElementById('navMine').click());
    await page.waitForTimeout(2000);

    const result = await page.evaluate(() => {
        const card = document.getElementById('mineAutoPlayCard');
        // 遍历父链
        const chain = [];
        let el = card;
        while (el) {
            const cs = getComputedStyle(el);
            chain.push({
                tag: el.tagName,
                id: el.id || '',
                cls: (el.className || '').toString().slice(0, 60),
                display: cs.display,
                visibility: cs.visibility,
                opacity: cs.opacity,
                position: cs.position,
            });
            el = el.parentElement;
        }
        // 页面所有 mine-card 的 rect
        const cards = Array.from(document.querySelectorAll('.mine-card')).map(c => {
            const r = c.getBoundingClientRect();
            return { id: c.id, text: (c.querySelector('.mine-card-title') || {}).textContent, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
        });
        return { chain, cards };
    });
    console.log('========== 父链 ==========');
    result.chain.forEach((c, i) => console.log(`${'  '.repeat(i)}${c.tag}#${c.id} [${c.cls}] display=${c.display} visibility=${c.visibility} opacity=${c.opacity} pos=${c.position}`));
    console.log('========== 所有 mine-card ==========');
    result.cards.forEach(c => console.log(`  ${c.id} ${c.text} rect=${c.rect}`));
    await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
