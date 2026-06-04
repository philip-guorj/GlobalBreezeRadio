import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('https://breezeradio.com.cn', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  const result = await page.evaluate(() => {
    const checks = {};
    
    // 虚拟滚动
    checks.virtualScroll = !!document.getElementById('virtualScrollWrapper');
    
    // 骨架屏 CSS
    checks.skeletonCSS = Array.from(document.styleSheets).some(s => {
      try { return Array.from(s.cssRules).some(r => r.selectorText && r.selectorText.includes('skeleton')); }
      catch(e) { return false; }
    });
    
    // 暗色模式 CSS
    checks.darkModeCSS = Array.from(document.styleSheets).some(s => {
      try { return Array.from(s.cssRules).some(r => r.media && r.conditionText && r.conditionText.includes('dark')); }
      catch(e) { return false; }
    });
    
    // focus-visible
    checks.focusVisible = Array.from(document.styleSheets).some(s => {
      try { return Array.from(s.cssRules).some(r => r.selectorText && r.selectorText.includes('focus-visible')); }
      catch(e) { return false; }
    });
    
    // 检查 headerGlow 是否移除
    checks.headerGlowRemoved = !Array.from(document.styleSheets).some(s => {
      try { return Array.from(s.cssRules).some(r => r.name === 'headerGlow' || (r.selectorText && r.cssText && r.cssText.includes('headerGlow'))); }
      catch(e) { return false; }
    });
    
    // 检查 buttonPress 动画是否移除
    checks.buttonPressRemoved = !Array.from(document.styleSheets).some(s => {
      try { return Array.from(s.cssRules).some(r => r.name === 'buttonPress' || (r.cssText && r.cssText.includes('buttonPress'))); }
      catch(e) { return false; }
    });

    // Toast 默认时间
    checks.toastDuration = typeof window.showToast === 'function';
    
    // station-item transition
    const item = document.querySelector('.station-item');
    checks.itemTransition = item ? getComputedStyle(item).transitionDuration : 'none';
    
    // 暗色模式背景
    const app = document.querySelector('.app-container');
    checks.lightBg = app ? getComputedStyle(app).backgroundColor : 'none';
    
    return checks;
  });

  console.log('部署检查结果:');
  Object.entries(result).forEach(([k, v]) => console.log(`  ${k}: ${v}`));
  
  await browser.close();
})();