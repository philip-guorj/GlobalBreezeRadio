
import { chromium } from 'playwright';
(async () => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36'
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto('http://127.0.0.1:8127/www/', { waitUntil: 'load', timeout: 15000 });
    await page.waitForTimeout(2000);

    // Check initAudioContext accessible from PlayerCore
    const result = await page.evaluate(() => {
        const r = {};
        try {
            r['window.initAudioContext'] = typeof window.initAudioContext === 'function';
            // Try calling it - should not throw
            window.initAudioContext();
            r['initAudioContext_call_ok'] = true;
        } catch(e) {
            r['initAudioContext_call_ok'] = false;
            r['initAudioContext_error'] = e.message;
        }

        r['PlayerCore'] = typeof window.PlayerCore === 'object';

        // Try calling playStation stub via multi-level chain
        try {
            const stubBody = window.playStation.toString();
            r['stub_delegates'] = stubBody.includes('PlayerCore.playStation') || stubBody.includes('origPlayStation');
        } catch(e) {
            r['stub_delegates'] = false;
            r['stub_error'] = e.message;
        }

        return r;
    });

    let pass = 0, fail = 0;
    for (const [k, v] of Object.entries(result)) {
        const status = 'PASS' if v === true else 'FAIL';
        if (v === true) pass++; else fail++;
        console.log(`[${status}] ${k}: ${JSON.stringify(v)}`);
    }

    // Errors
    const ourErrors = errors.filter(e => !e.includes('_selectByDate'));
    console.log(`\nJS Errors: ${ourErrors.length}`);
    for (const e of ourErrors) console.log(`  ERROR: ${e}`);

    console.log(`\nResult: ${pass} pass, ${fail} fail, ${ourErrors.length} errors`);
    if (fail > 0 || ourErrors.length > 0) process.exit(1);

    await browser.close();
})().catch(e => { console.error('CRASH:', e.message); process.exit(1); });
