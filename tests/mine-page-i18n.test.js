/**
 * 「我的」页语言切换完整性回归测试（2026-12-08）
 *
 * 背景：切界面语言后，「我的」页出现中英混排——卡片标题已随语言刷新，卡片体却是旧语言。
 * 根因分两类：
 *   1) 运行状态卡（连接状态 + 电台统计）文案由 station-data.js 的
 *      _renderMineConnStatus() / _buildStatsHTML() 生成，只在 60s 轮询里被调用，
 *      applyTranslations 不覆盖运行时状态 → 切语言后最长 60s 才自愈；
 *   2) 同页「更多主题」按钮 / 字号说明 / 车机模式说明 的文案被烘焙进 innerHTML
 *      或静态 HTML，语言切换时没有触发重渲染。
 *
 * 这些英文键在 i18n-manager.js 的 en 段本就齐全，缺的是「切换语言后立即重渲染」这一步。
 * 本测试以源码断言的方式锁定：语言切换后相关渲染函数必须被重新调用，
 * 防止后续重构把这条链路悄悄改回去。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');

const stationDataSrc = read('www/station-data.js');
const categories3Src = read('www/station-categories-3.js');
const minePageSrc = read('www/mine-page.js');
const i18nSrc = read('www/i18n-manager.js');

describe('「我的」页语言切换完整性', () => {
  it('运行状态卡：语言变更时重渲染连接状态与电台统计', () => {
    // station-data.js 必须在 language-changed 时重渲染 #mineConnText 与 #pageFooterStats
    expect(stationDataSrc).toContain("_rerenderMineStatusOnLangChange");
    expect(stationDataSrc).toMatch(/eventBus\.on\(\s*'language-changed',\s*_rerenderMineStatusOnLangChange\s*\)/);
    // 重渲染函数内部确实调用了两个渲染器
    const fn = stationDataSrc.slice(
      stationDataSrc.indexOf('function _rerenderMineStatusOnLangChange'),
      stationDataSrc.indexOf('function _rerenderMineStatusOnLangChange') + 600
    );
    expect(fn).toContain('_renderMineConnStatus()');
    expect(fn).toContain('_buildStatsHTML()');
    expect(fn).toContain("getElementById('pageFooterStats')");
  });

  it('运行状态卡文案键在 en 段齐全（无需新增翻译）', () => {
    const enStart = i18nSrc.indexOf('\n    en: {');
    const enSeg = i18nSrc.slice(enStart);
    for (const key of ['connPrefix', 'connChecking', 'connOk', 'connSlow', 'connOffline',
                       'footerStatsAvailable', 'footerStatsChecks', 'mineRunningStatus']) {
      expect(enSeg).toMatch(new RegExp(`\\n        ${key}\\s*:`));
    }
  });

  it('外观区：语言变更时重渲染「更多主题」按钮与字号说明', () => {
    // 定位到本次新增的那处回调（含两个重渲染调用），而不是文件里其它 language-changed 监听
    const marker = "window.eventBus.on('language-changed', function () {\n            _syncThemeVisibility();\n            _renderFontSizeCard();";
    expect(categories3Src).toContain(marker);
  });

  it('外观区文案键在 en 段齐全', () => {
    const enSeg = i18nSrc.slice(i18nSrc.indexOf('\n    en: {'));
    for (const key of ['moreThemes', 'lessThemes', 'mineFontSizeDesc', 'mineCarMode', 'mineCarModeDesc']) {
      expect(enSeg).toMatch(new RegExp(`\\n        ${key}\\s*:`));
    }
  });

  it('车机模式：说明文字按语言写入，按钮分隔符随语言切换', () => {
    // 说明文字不再是静态中文，改为按语言写入
    expect(minePageSrc).toContain("setText('mineCarModeDesc'");
    expect(minePageSrc).toContain("t('mineCarModeDesc'");
    // 按钮分隔符：中文全角「：」，英文半角「: 」，避免英文下出现「Car mode：Off」混排
    expect(minePageSrc).toMatch(/getLanguage\(\)\s*===\s*'en'\s*\)\s*\?\s*': '\s*:\s*'：'/);
  });
});
