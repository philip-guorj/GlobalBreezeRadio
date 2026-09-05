/* 临时冒烟：验证热更下载进度 JS UI（mine 卡进度条 + 设置行同步），跑完即删 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WWW = path.join(__dirname, 'www');
const PORT = 8931;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const fp = path.join(WWW, p);
    if (!fp.startsWith(WWW) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(fp).pipe(res);
});

function log(...a) { console.log('[smoke]', ...a); }
const results = [];
function check(name, cond, extra) {
    results.push({ name, ok: !!cond, extra });
    log((cond ? 'PASS' : 'FAIL') + ' - ' + name + (extra ? ' | ' + extra : ''));
}

server.listen(PORT, async () => {
    let browser;
    try {
        browser = await chromium.launch({ channel: 'msedge', headless: true });
    } catch (e) {
        try { browser = await chromium.launch({ headless: true }); }
        catch (e2) { log('浏览器启动失败: ' + e2.message); process.exit(1); }
    }
    const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
    page.on('console', m => { if (m.type() === 'error') log('console.error:', m.text().slice(0, 200)); });
    page.on('pageerror', e => log('pageerror:', String(e).slice(0, 300)));

    try {
        await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'networkidle', timeout: 30000 });
    } catch (e) { log('goto 超时/失败(忽略等待，继续):', e.message.slice(0, 120)); }

    await page.waitForTimeout(2500);

    // 1) 全局回调兜底（settings.js 模块加载即注册）
    const hasGlobal = await page.evaluate(() => typeof window._onHotUpdateProgress === 'function' && typeof window._onHotUpdateState === 'function');
    check('settings.js 兜底回调已注册', hasGlobal);

    // 2) 切到"我的"页（内部会调 refreshMinePage → mine 卡 IIFE 注册/刷新）
    try {
        await page.evaluate(() => { if (window.switchPage) window.switchPage('mine'); });
        await page.waitForTimeout(1200);
    } catch (e) { log('switchPage(mine) 异常:', String(e).slice(0, 200)); }

    const mineVisible = await page.evaluate(() => {
        const pg = document.getElementById('pageMine');
        return !!(pg && pg.classList.contains('active'));
    });
    check('mine 页已激活', mineVisible);

    // 3) 模拟原生下载进度 42%，512KB/1MB
    const r1 = await page.evaluate(() => {
        window._onHotUpdateProgress(42, 512, 1024);
        const wrap = document.getElementById('mineHotBarWrap');
        const fill = document.getElementById('mineHotBarFill');
        const pct = document.getElementById('mineHotPct');
        const desc = document.getElementById('mineUpdateRowDesc');
        return {
            wrapDisplay: wrap ? wrap.style.display : null,
            fillWidth: fill ? fill.style.width : null,
            pct: pct ? pct.textContent : null,
            desc: desc ? desc.textContent : null
        };
    });
    check('进度条显示(flex)', r1.wrapDisplay === 'flex', r1.wrapDisplay);
    check('进度条宽度 42%', r1.fillWidth === '42%', r1.fillWidth);
    check('百分比文字 42%', r1.pct === '42%', r1.pct);
    check('描述含 42%', !!r1.desc && r1.desc.indexOf('42%') >= 0, r1.desc);
    await page.screenshot({ path: path.join(__dirname, '_tmp_prog_42.png') });

    // 4) 模拟 unzip 阶段
    await page.evaluate(() => window._onHotUpdateState('unzip'));
    const r2 = await page.evaluate(() => ({ desc: document.getElementById('mineUpdateRowDesc')?.textContent, fill: document.getElementById('mineHotBarFill')?.style.width }));
    check('unzip 阶段文案+条100%', !!r2.desc && r2.fill === '100%', r2.desc + ' / ' + r2.fill);

    // 5) 模拟 done
    await page.evaluate(() => window._onHotUpdateState('done'));
    const r3 = await page.evaluate(() => ({
        desc: document.getElementById('mineUpdateRowDesc')?.textContent,
        wrap: document.getElementById('mineHotBarWrap')?.style.display,
        status: document.getElementById('mineUpdateStatus')?.textContent,
        statusColor: document.getElementById('mineUpdateStatus')?.style.color
    }));
    check('done 后进度条隐藏', r3.wrap === 'none', r3.wrap);
    check('done 状态 chip 绿色', !!r3.status && r3.statusColor === 'rgb(34, 197, 94)', r3.status + ' / ' + r3.statusColor);
    await page.screenshot({ path: path.join(__dirname, '_tmp_prog_done.png') });

    // 6) 模拟 error（应先恢复 desc 可点性 + 红色 chip）
    await page.evaluate(() => window._onHotUpdateState('error'));
    const r4 = await page.evaluate(() => ({
        desc: document.getElementById('mineUpdateRowDesc')?.textContent,
        status: document.getElementById('mineUpdateStatus')?.textContent,
        statusColor: document.getElementById('mineUpdateStatus')?.style.color,
        wrap: document.getElementById('mineHotBarWrap')?.style.display
    }));
    check('error 文案/红色 chip/条隐藏', !!r4.desc && r4.statusColor === 'rgb(239, 68, 68)' && r4.wrap === 'none', r4.desc + ' / ' + r4.statusColor);

        // 7) 若 _appUpdate 有值，检验文本版本号前缀（设置一个假更新对象再跑一次）
    const r5 = await page.evaluate(() => {
        window._appUpdate = { versionCode: 999, versionName: '9.9.9', zipUrl: '/x.zip' };
        window._onHotUpdateProgress(50, 512, 1024);
        return document.getElementById('mineUpdateRowDesc')?.textContent;
    });
    check('进度文本含版本前缀', !!r5 && r5.indexOf('v9.9.9') >= 0, r5);

    const failed = results.filter(x => !x.ok);
    log('==== ' + (failed.length === 0 ? 'ALL PASS' : failed.length + ' FAILED') + ' ====');
    await browser.close();
    server.close();
    process.exit(failed.length === 0 ? 0 : 2);
});
