// 探针：相似卡图标在所有形态下都不放大 + 自动多列换行
// 重点验证老非反馈的「外屏横放」——它是单栏(无 pl-fold class)，之前的分屏特例没覆盖到。
// 机制：构造 .pl-sim-grid(16 卡)，按形态强制 html class + 固定容器宽，读计算样式断言：
//   1) 图标(.pl-sim-box)渲染宽 <= 72px（手机态约 56px，超过即「放大」）
//   2) 列数 >= 3（多行折叠，而非撑大单卡变 1~2 列）
import { chromium } from 'playwright';

const CSS_PATH = '/Users/apple/radio-pwa/www/styles.css';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
await page.setContent('<!doctype html><html><head></head><body><div id="host"></div></body></html>');
await page.addStyleTag({ path: CSS_PATH });

async function measure(mode, width) {
  await page.evaluate(({ mode, width }) => {
    document.documentElement.className = mode; // ''=单栏 | 'pl-fold-split' | 'pl-fold-vsplit'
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
  }, { mode, width });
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
  ['', 360, '单栏窄屏(外屏竖/窄，无class)'],
  ['', 380, '普通手机(无class)'],
  ['', 840, '外屏横放宽屏(单栏，无class) ← 老非反馈场景'],
  ['pl-fold-split', 840, '上下分屏'],
  ['pl-fold-vsplit', 840, '左右分栏'],
];
const results = {};
for (const [mode, w, label] of cases) results[label] = await measure(mode, w);
console.log(JSON.stringify(results, null, 2));

let pass = true;
for (const [mode, w, label] of cases) {
  const r = results[label];
  const ok = r.boxW <= 72 && r.cols >= 3;
  if (!ok) pass = false;
  console.log(`${ok ? '✅' : '❌'} ${label}: 图标${r.boxW}px 列数${r.cols}`);
}
console.log('PASS:', pass);
await browser.close();
process.exit(pass ? 0 : 1);
