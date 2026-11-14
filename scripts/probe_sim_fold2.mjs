// 探针2：覆盖「紧凑视图」+ 各形态，定位放大真因
// 重点：html.br-compact .pl-sim-grid 用 repeat(4,minmax(0,1fr))，特异性高于基础规则，
// 会覆盖基础 minmax(0,84px)；宽屏下 1fr 把4列撑大 → 图标放大。这正是老非反馈的根因候选。
import { chromium } from 'playwright';

const CSS_PATH = '/Users/apple/radio-pwa/www/styles.css';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
await page.setContent('<!doctype html><html><head></head><body><div id="host"></div></body></html>');
await page.addStyleTag({ path: CSS_PATH });

async function measure(className, width) {
  await page.evaluate(({ className, width }) => {
    document.documentElement.className = className;
    const host = document.getElementById('host');
    host.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'pl-sim-grid';
    grid.style.width = width + 'px';
    grid.style.maxHeight = 'none';
    for (let i = 0; i < 16; i++) {
      const c = document.createElement('div');
      c.className = 'pl-sim-card';
      const b = document.createElement('div');
      b.className = 'pl-sim-box';
      c.appendChild(b);
      grid.appendChild(c);
    }
    host.appendChild(grid);
  }, { className, width });
  await page.waitForTimeout(50);
  return await page.evaluate(() => {
    const grid = document.querySelector('.pl-sim-grid');
    const cs = getComputedStyle(grid);
    const cols = cs.gridTemplateColumns.split(' ').filter((s) => s !== '').length;
    const box = grid.querySelector('.pl-sim-box').getBoundingClientRect();
    return { cols, boxW: Math.round(box.width) };
  });
}

const cases = [
  ['', 360, '单栏窄屏 非紧凑'],
  ['', 380, '普通手机 非紧凑'],
  ['', 840, '外屏横放宽屏 单栏 非紧凑'],
  ['pl-fold-split', 840, '上下分屏 非紧凑'],
  ['pl-fold-vsplit', 840, '左右分栏 非紧凑'],
  ['br-compact', 360, '紧凑 单栏窄屏'],
  ['br-compact', 840, '紧凑 单栏宽屏(外屏横放)'],
  ['br-compact pl-fold-split', 840, '紧凑+上下分屏'],
  ['br-compact pl-fold-vsplit', 840, '紧凑+左右分栏'],
];
const results = {};
for (const [cls, w, label] of cases) results[label] = await measure(cls, w);
console.log(JSON.stringify(results, null, 2));

let pass = true;
for (const [cls, w, label] of cases) {
  const r = results[label];
  const ok = r.boxW <= 72 && r.cols >= 3;
  if (!ok) pass = false;
  console.log(`${ok ? '✅' : '❌'} ${label}: 图标${r.boxW}px 列数${r.cols}`);
}
console.log('PASS:', pass);
await browser.close();
process.exit(pass ? 0 : 1);
