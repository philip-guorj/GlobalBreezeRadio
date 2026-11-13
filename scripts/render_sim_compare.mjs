// 复现截图场景并输出对比：极简页相似卡区域（亮/暗）
import { chromium } from 'playwright';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname } from 'node:path';
const WWW = resolve(process.cwd(), 'www');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml', '.jpg':'image/jpeg' };
const b = await chromium.launch();
for (const scheme of ['light','dark']) {
  const ctx = await b.newContext({ viewport:{width:380,height:872}, deviceScaleFactor:3, hasTouch:true, locale:'zh-CN', colorScheme:scheme });
  const p = await ctx.newPage();
  await p.route('**/*', async r => { const u=new URL(r.request().url());
    if(u.hostname==='dev.breezeradio.com.cn'){ if(u.pathname==='/sw.js'){await r.abort();return;}
      const rel=decodeURIComponent(u.pathname).replace(/^\/+/,'')||'index.html'; const fp=resolve(WWW,rel);
      if(!fp.startsWith(WWW)||!existsSync(fp)||!statSync(fp).isFile()){await r.abort();return;}
      await r.fulfill({status:200,body:readFileSync(fp),contentType:MIME[extname(fp).toLowerCase()]||'application/octet-stream'});
    } else if(u.protocol==='data:'||u.protocol==='blob:'){ await r.continue(); } else { await r.abort(); } });
  await p.goto('http://dev.breezeradio.com.cn/index.html',{waitUntil:'domcontentloaded',timeout:30000});
  await p.waitForTimeout(2300);
  await p.evaluate((s)=>{
    document.body.classList.add('br-authenticated');
    document.documentElement.classList.toggle('br-dark-mode', s==='dark');
    document.documentElement.classList.toggle('br-light-mode', s!=='dark');
    const ov=document.getElementById('brAuthOverlay'); if(ov) ov.style.display='none';
    try{ window.Entitlement=Object.assign(window.Entitlement||{},{isVip:()=>true,showVipPrompt:()=>{}});
         window.PureListen.setMode('pure'); window.PureListen.open();
         const v=document.querySelector('.pl-view'); if(v&&!v.classList.contains('pl-active')) v.classList.add('pl-active'); }catch(e){}
  }, scheme);
  await p.waitForTimeout(2200);
  await p.evaluate(()=>{
    const panel=document.querySelector('.pl-panel-similar');
    if(panel) panel.classList.add('pl-pane-on');
    const sl=document.getElementById('plSimList');
    if(sl && !sl.querySelector('.pl-sim-card')){
      sl.innerHTML=Array.from({length:8},(_,i)=>
        '<div class="pl-sim-card"><span class="pl-sim-box"><img class="pl-sim-art" src="app-icon.png"></span>'+
        '<span class="pl-sim-name">中央人民广播电台'+(i+1)+'</span>'+
        '<span class="pl-sim-meta"><span class="pl-sim-dot delay-good">●</span></span></div>').join('');
    }
  });
  await p.waitForTimeout(600);

  const info = await p.evaluate(()=>{
    const cs=e=>getComputedStyle(e);
    const sc=document.querySelector('.pl-sim-card');
    const view=document.querySelector('.pl-view');
    const panel=document.querySelector('.pl-panel-similar');
    const grid=document.querySelector('.pl-sim-grid');
    return {
      卡底色: sc?cs(sc).backgroundColor:null,
      卡阴影: sc?cs(sc).boxShadow:null,
      卡边框: sc?cs(sc).borderColor:null,
      view底: view?cs(view).backgroundColor:null,
      panel底: panel?cs(panel).backgroundColor:null,
      grid底: grid?cs(grid).backgroundColor:null,
      grid间隙: grid?cs(grid).gap:null,
      grid列: grid?cs(grid).gridTemplateColumns:null,
    };
  });
  console.log(`\n【${scheme}】`, JSON.stringify(info, null, 1));
  await p.screenshot({ path:`/tmp/sim_${scheme}.png`, fullPage:false });
  await ctx.close();
}
await b.close();
console.log('\n截图: /tmp/sim_light.png  /tmp/sim_dark.png');
