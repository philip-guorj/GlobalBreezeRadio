// 收听历史页 UI 验证（本地静态服务器 + Playwright）
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { mkdirSync } from 'fs';

const ROOT = process.cwd();
const PORT = 15231;
mkdirSync('_test_screenshots', { recursive: true });
const server = spawn('python', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1', '--directory', 'www'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', d => process.stdout.write('[http] ' + d));
server.stderr.on('data', d => process.stderr.write('[http-err] ' + d));
server.on('exit', (code, sig) => console.log('[http] server exited', code, sig));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await fetch('http://127.0.0.1:' + PORT + '/index.html'); up = true; break; }
    catch (e) { await sleep(250); }
  }
  console.log('server up:', up);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));

  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await sleep(1500);

  // 跳过登录遮罩 / 强制主界面可见
  await page.evaluate(() => {
    if (window.dismissAuth) window.dismissAuth();
    document.querySelectorAll('#brAuthOverlay,.br-auth-overlay,.auth-overlay').forEach(el => el.remove());
    document.body.classList.add('br-authenticated');
  });
  await sleep(400);

  // 等待内置电台 fallback 加载（本地无 API）
  try {
    await page.waitForFunction(() => (window.stations || []).length > 0, { timeout: 8000 });
    console.log('stations loaded:', await page.evaluate(() => window.stations.length));
  } catch (e) { console.log('stations NOT loaded (fallback names expected)'); }

  // 注入最近 7 天收听历史
  const nInjected = await page.evaluate(() => {
    const now = Date.now();
    const D = 86400000;
    const mk = (daysAgo, hh, mm, station_id) => {
      const d = new Date(now - daysAgo * D);
      d.setHours(hh, mm, 0, 0);
      return { station_id, duration: 360, source: 'web', _t: d.getTime() };
    };
    const recs = [
      mk(0, 9, 12, 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15'),   // 今天 Dance Wave! ×2 → 合并
      mk(0, 14, 30, 'e6171dd0-fa39-47b4-80ee-a5ff26dc8d15'),
      mk(0, 20, 5, 'c76686ca-a8b9-4db9-9839-1470c9599623'),    // 今天 KIIS FM
      mk(1, 8, 0, '98adecf7-2683-4408-9be7-02d3f9098eb8'),     // 昨天 BBC World Service
      mk(1, 19, 45, 'c76686ca-a8b9-4db9-9839-1470c9599623'),   // 昨天 KIIS FM
      mk(2, 12, 0, 'd1a54d2e-623e-4970-ab11-35f7b56c5ec3'),    // 前天 Classic Vinyl HD
      mk(3, 10, 0, 'c4077677-dc2f-11e9-a8ba-52543be04c81'),    // 3 天前 Heart 80s
      mk(5, 22, 0, '33178054-56cd-449c-8cf7-412cc7be936a'),    // 5 天前 CNN
      mk(8, 11, 0, '0a1e0bb0-dc37-11e9-a8ba-52543be04c81'),    // 8 天前 → 窗口外，不应显示
      { station_id: 'unknown-station-xyz', duration: 100, source: 'web', _t: new Date(now).setHours(10, 0, 0, 0) }
    ];
    localStorage.setItem('brListeningHistory', JSON.stringify(recs));
    localStorage.removeItem('br_device_id');
    return recs.length;
  });
  console.log('injected records:', nInjected);

  // 切换到「历史」页
  await page.evaluate(() => window.switchPage('history'));
  await sleep(2000);

  const info = await page.evaluate(() => {
    const pageEl = document.getElementById('pageHistory');
    return {
      pageVisible: getComputedStyle(pageEl).display !== 'none',
      pageTitle: document.getElementById('historyPageTitle').textContent,
      navActive: document.getElementById('navHistory') ? document.getElementById('navHistory').classList.contains('active') : false,
      navOthersActive: ['navHome', 'navRecording', 'navMine'].filter(id => document.getElementById(id).classList.contains('active')),
      groups: [...document.querySelectorAll('#pageHistory .history-date-group')].map(g => g.textContent.trim()),
      rowNames: [...document.querySelectorAll('#pageHistory .history-row-name')].map(n => n.textContent),
      rowCount: document.querySelectorAll('#pageHistory .history-row').length,
      iconImgs: document.querySelectorAll('#pageHistory .history-row img').length,
      disabled: document.querySelectorAll('#pageHistory .history-row-disabled').length,
      empty: document.querySelectorAll('#pageHistory .history-empty').length
    };
  });
  console.log('HISTORY PAGE RESULT:');
  console.log(JSON.stringify(info, null, 2));
  await page.screenshot({ path: '_test_screenshots/history-page.png' });

  // 点击第一行（有 url 的电台）应触发播放
  const beforeIdx = await page.evaluate(() => window.currentStationIndex);
  await page.click('#pageHistory .history-row:not(.history-row-disabled) >> nth=0');
  await sleep(1200);
  const clickInfo = await page.evaluate(() => ({
    currentStationIndex: window.currentStationIndex,
    stationName: (window.stations && window.stations[window.currentStationIndex] && window.stations[window.currentStationIndex].name) || null,
    playing: !!(window.player && window.player.currentState !== undefined ? window.player.currentState === 'playing' : (window.currentPlayingUrl || document.getElementById('audio').paused === false))
  }));
  console.log('CLICK PLAY RESULT:', JSON.stringify(clickInfo), 'beforeIdx:', beforeIdx);

  // 点击 disabled 行（未知电台）应无动作
  const disabledInfo = await page.evaluate(() => {
    const before = window.currentStationIndex;
    const el = document.querySelector('#pageHistory .history-row-disabled');
    if (el) el.click();
    return { before, after: window.currentStationIndex };
  });
  console.log('DISABLED CLICK:', JSON.stringify(disabledInfo));
  await page.screenshot({ path: '_test_screenshots/history-page-clicked.png' });
  console.log('console errors:', errors.length ? errors : 'none');

  await browser.close();
  server.kill();
  process.exit(0);
})().catch(e => {
  console.error('TEST FAIL:', e);
  try { server.kill(); } catch (_) { }
  process.exit(1);
});
