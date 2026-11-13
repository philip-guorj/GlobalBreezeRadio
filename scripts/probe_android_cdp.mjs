/**
 * 安卓真机 CDP 探针：驱动极简播放页并读回真实布局。
 *
 * 前提：debug 包（WebView 调试开启）+ adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
 * 用途：在真机 WebView 里打开纯收听页，读取 .pl-fold-* 类、pl-pane-on 分布、
 *       各元素 rect、safe-area 实测值、以及可见面板是否空间相交。
 *
 * 用法：node scripts/probe_android_cdp.mjs [输出文件]
 */
const WS = process.env.BR_CDP_WS || 'ws://127.0.0.1:9222/devtools/page/';
const OUT = process.argv[2] || 'docs/PROBE-android-fold-cdp.txt';
import { writeFileSync } from 'node:fs';

const getWsUrl = async () => {
  const res = await fetch('http://127.0.0.1:9222/json/list');
  const list = await res.json();
  const page = list.find((t) => t.type === 'page') || list[0];
  if (!page) throw new Error('未找到 page 目标');
  return page.webSocketDebuggerUrl;
};

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async open() {
    // Node 22 自带全局 WebSocket，无需 ws 依赖
    const WSImpl = globalThis.WebSocket;
    if (!WSImpl) throw new Error('当前 Node 无全局 WebSocket（需 Node 22+）');
    this.ws = new WSImpl(this.url);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const SNAP = `(() => {
  const px = v => Math.round(v);
  const ps = Array.from(document.querySelectorAll('.pl-panel'));
  const panels = ps.map((p, i) => {
    const cs = getComputedStyle(p); const r = p.getBoundingClientRect();
    return { i, on: p.classList.contains('pl-pane-on'), op: Number(cs.opacity),
      inert: p.hasAttribute('inert'),
      rect: [px(r.left), px(r.top), px(r.right), px(r.bottom)] };
  });
  const vis = panels.filter(p => p.op > 0.01);
  const hits = [];
  for (let a = 0; a < vis.length; a++) for (let b = a + 1; b < vis.length; b++) {
    const A = vis[a].rect, B = vis[b].rect;
    const ox = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
    const oy = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
    if (ox > 4 && oy > 4) hits.push(vis[a].i + 'x' + vis[b].i + ':' + ox + 'x' + oy);
  }
  const box = sel => { const e = document.querySelector(sel); if (!e) return null;
    const r = e.getBoundingClientRect(); return [px(r.left), px(r.top), px(r.right), px(r.bottom)]; };
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px)';
  document.body.appendChild(probe);
  const pcs = getComputedStyle(probe);
  const safe = { t: parseFloat(pcs.paddingTop)||0, b: parseFloat(pcs.paddingBottom)||0, l: parseFloat(pcs.paddingLeft)||0, r: parseFloat(pcs.paddingRight)||0 };
  probe.remove();
  const de = document.documentElement;
  return {
    iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio,
    orient: innerWidth > innerHeight ? 'landscape' : 'portrait',
    cls: de.className, hasV: de.classList.contains('pl-fold-vsplit'),
    hasS: de.classList.contains('pl-fold-split'),
    fx: de.style.getPropertyValue('--pl-fold-x'), fy: de.style.getPropertyValue('--pl-fold-y'),
    isNative: !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()),
    platform: window.Capacitor && window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : '?',
    proto: location.protocol, safe,
    onPanes: panels.filter(p => p.on).map(p => p.i),
    visPanes: vis.map(p => p.i),
    overlaps: hits, panels,
    plViewActive: !!document.querySelector('.pl-view.pl-active'),
    hero: box('.pl-hero'), dial: box('.pl-dial'), name: box('.pl-name'),
    src: box('.pl-src'), ctrls: box('.pl-ctrls'), play: box('.pl-play'),
    dots: box('.pl-dots'), close: box('.pl-close'), title: box('.pl-panel-title'),
    infoCard: box('.pl-info-card'), simGrid: box('.pl-sim-grid'), hint: box('.pl-hint'),
    dotsDisp: (() => { const e = document.querySelector('.pl-dots'); return e ? getComputedStyle(e).display : null; })(),
    dotsVisible: (() => { const e = document.querySelectorAll('.pl-dot'); return Array.from(e).filter(d => getComputedStyle(d).display !== 'none').length; })(),
    arrowHit: (() => { const b = document.getElementById('plDotNext'); if (!b) return null;
      const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      return { w: px(r.width), h: px(r.height), hitSelf: !!(t && (t.id === 'plDotNext' || (t.closest && t.closest('#plDotNext')))) }; })(),
  };
})()`;

const main = async () => {
  const cdp = new CDP(await getWsUrl());
  await cdp.open();
  const lines = [];
  const log = (s) => { lines.push(s); console.log(s); };

  await cdp.send('Runtime.enable');

  // 打开极简播放页
  await cdp.evaluate(`(() => {
    try {
      document.body.classList.add('br-authenticated');
      const ov = document.getElementById('brAuthOverlay'); if (ov) ov.style.display = 'none';
      window.Entitlement = Object.assign(window.Entitlement || {}, { isVip: () => true, showVipPrompt: () => {} });
      if (window.PureListen) { window.PureListen.setMode('pure'); window.PureListen.open(); }
      const v = document.querySelector('.pl-view');
      if (v && !v.classList.contains('pl-active')) v.classList.add('pl-active');
      return 'opened';
    } catch (e) { return 'err:' + e.message; }
  })()`);
  await new Promise((r) => setTimeout(r, 1500));

  let s = await cdp.evaluate(SNAP);
  log('=== 初始 ===');
  log(`视口 ${s.iw}x${s.ih} dpr=${s.dpr} ${s.orient}`);
  log(`cls="${s.cls}" vsplit=${s.hasV} split=${s.hasS} fx=${s.fx || '-'} fy=${s.fy || '-'}`);
  log(`isNative=${s.isNative} platform=${s.platform} proto=${s.proto}`);
  log(`safe-area t=${s.safe.t} b=${s.safe.b} l=${s.safe.l} r=${s.safe.r}`);
  log(`pl-view active=${s.plViewActive} on=[${s.onPanes.join(',')}] vis=[${s.visPanes.join(',')}] 重叠=${s.overlaps.join(',') || 'none'}`);
  log(`dots display=${s.dotsDisp} 可见点=${s.dotsVisible} 箭头=${JSON.stringify(s.arrowHit)}`);
  log(`hero=${JSON.stringify(s.hero)} dial=${JSON.stringify(s.dial)} name=${JSON.stringify(s.name)}`);
  log(`src=${JSON.stringify(s.src)} ctrls=${JSON.stringify(s.ctrls)} play=${JSON.stringify(s.play)}`);
  log(`title=${JSON.stringify(s.title)} infoCard=${JSON.stringify(s.infoCard)} simGrid=${JSON.stringify(s.simGrid)}`);
  log(`hint=${JSON.stringify(s.hint)} close=${JSON.stringify(s.close)} dots=${JSON.stringify(s.dots)}`);

  // 若在分栏，点「下一页」验证切页
  if (s.hasV) {
    const before = s.onPanes.join(',');
    await cdp.evaluate(`document.getElementById('plDotNext') && document.getElementById('plDotNext').click()`);
    await new Promise((r) => setTimeout(r, 900));
    const s2 = await cdp.evaluate(SNAP);
    log('=== 点下一页后 ===');
    log(`on=[${before} → ${s2.onPanes.join(',')}] vis=[${s2.visPanes.join(',')}] 重叠=${s2.overlaps.join(',') || 'none'}`);
    log(`simGrid=${JSON.stringify(s2.simGrid)}`);
    await cdp.evaluate(`document.getElementById('plDotPrev') && document.getElementById('plDotPrev').click()`);
    await new Promise((r) => setTimeout(r, 900));
    const s3 = await cdp.evaluate(SNAP);
    log(`=== 点上一页后 === on=[${s3.onPanes.join(',')}] 重叠=${s3.overlaps.join(',') || 'none'}`);
  }

  // 触摸命中测试：右屏中心点
  const hit = await cdp.evaluate(`(() => {
    const W = innerWidth, H = innerHeight;
    const pts = [[Math.round(W*0.75), Math.round(H*0.5), '右屏中心'],
                 [Math.round(W*0.25), Math.round(H*0.5), '左屏中心'],
                 [Math.round(W*0.5), Math.round(H*0.1), '顶部中央']];
    return pts.map(([x,y,lab]) => {
      const el = document.elementFromPoint(x,y);
      const d = el ? (el.tagName.toLowerCase() + (el.id?'#'+el.id:'') + (el.className&&typeof el.className==='string'?'.'+el.className.trim().split(/\\s+/).slice(0,2).join('.'):'')) : 'null';
      return lab + ' → ' + d;
    });
  })()`);
  log('=== 命中测试 ===');
  hit.forEach((h) => log('  ' + h));

  cdp.close();
  lines.push('PROBE_DONE');
  writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
  console.log('\n→ ' + OUT);
};

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
