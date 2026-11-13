import { chromium } from 'playwright';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname } from 'node:path';
const WWW = resolve(process.cwd(), 'www');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml', '.jpg':'image/jpeg' };
const b = await chromium.launch();
const ctx = await b.newContext({ viewport:{width:380,height:872}, deviceScaleFactor:3, hasTouch:true, locale:'zh-CN', colorScheme:'light' });
const p = await ctx.newPage();
await p.route('**/*', async r => { const u=new URL(r.request().url());
  if(u.hostname==='dev.breezeradio.com.cn'){ if(u.pathname==='/sw.js'){await r.abort();return;}
    const rel=decodeURIComponent(u.pathname).replace(/^\/+/,'')||'index.html'; const fp=resolve(WWW,rel);
    if(!fp.startsWith(WWW)||!existsSync(fp)||!statSync(fp).isFile()){await r.abort();return;}
    await r.fulfill({status:200,body:readFileSync(fp),contentType:MIME[extname(fp).toLowerCase()]||'application/octet-stream'});
  } else if(u.protocol==='data:'||u.protocol==='blob:'){ await r.continue(); } else { await r.abort(); } });
await p.goto('http://dev.breezeradio.com.cn/index.html',{waitUntil:'domcontentloaded',timeout:30000});
await p.waitForTimeout(2300);
await p.evaluate(()=>{
  document.body.classList.add('br-authenticated');
  document.documentElement.classList.add('br-light-mode');
  const ov=document.getElementById('brAuthOverlay'); if(ov) ov.style.display='none';
  try{ window.Entitlement=Object.assign(window.Entitlement||{},{isVip:()=>true,showVipPrompt:()=>{}});
       window.PureListen.setMode('pure'); window.PureListen.open();
       const v=document.querySelector('.pl-view'); if(v&&!v.classList.contains('pl-active')) v.classList.add('pl-active'); }catch(e){}
});
await p.waitForTimeout(2200);
await p.evaluate(()=>{
  const panel=document.querySelector('.pl-panel-similar'); if(panel) panel.classList.add('pl-pane-on');
  const sl=document.getElementById('plSimList');
  if(sl) sl.innerHTML=Array.from({length:8},(_,i)=>
    '<div class="pl-sim-card"><span class="pl-sim-box"><img class="pl-sim-art" src="app-icon.png"></span>'+
    '<span class="pl-sim-name">中央人民广播电台'+(i+1)+'</span>'+
    '<span class="pl-sim-meta"><span class="pl-sim-dot delay-good">●</span></span></div>').join('');
});
await p.waitForTimeout(600);

const cases = [
  ['当前', null],
  ['gray-100 #f9f7f4', '#f9f7f4'],
  ['gray-200 #edeae4', '#edeae4'],
  ['gray-300 #dcd7cf', '#dcd7cf'],
  ['白70%', 'rgba(255,255,255,0.70)'],
  ['白55%', 'rgba(255,255,255,0.55)'],
];
for (const [name, bg] of cases) {
  await p.evaluate((bgv)=>{
    document.querySelectorAll('.pl-sim-card').forEach(el=>{
      if(bgv===null){ el.style.removeProperty('background-color'); }
      else { el.style.setProperty('background-color', bgv, 'important'); }
    });
  }, bg);
  await p.waitForTimeout(300);
  const r = await p.evaluate(()=>{
    const card=document.querySelector('.pl-sim-card');
    const view=document.querySelector('.pl-view');
    return { 卡:getComputedStyle(card).backgroundColor, view底:getComputedStyle(view).backgroundColor };
  });
  // 截图取真实渲染像素（scrim 会叠加，必须看实际）
  const shot = await p.screenshot({ clip: { x: 20, y: 560, width: 1100, height: 420 } });
  const fs = await import('node:fs');
  fs.writeFileSync(`/tmp/c_${cases.indexOf(cases.find(c=>c[0]===name))}.png`, shot);
  console.log(`${name.padEnd(20)} -> 卡=${r.卡}`);
}
await b.close();
