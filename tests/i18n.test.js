/**
 * i18n-manager 模块测试
 *
 * 模块依赖 window/document 全局变量，测试前需要 mock。
 * i18n-manager.js 在加载时会：
 *   1. 将 translations 对象定义在闭包内
 *   2. 暴露 window.t / window.setLanguage / window.getLanguage
 *   3. 自动调用 setLanguage(getLanguage()) 初始化
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── 每个测试前重建干净的 DOM 和 i18n 环境 ──
beforeEach(() => {
  // 清理旧状态
  delete window.t;
  delete window.setLanguage;
  delete window.getLanguage;
  delete window.applyTranslations;
  delete window.toggleLanguage;
  delete window._i18n;
  window.localStorage.clear();

  // 重置 DOM
  document.body.innerHTML = '';
  document.documentElement.lang = '';
  document.title = '';
});

// 加载模块前的 mock setup
function loadI18n() {
  // 确保模块需要的 DOM 元素存在
  if (!document.querySelector('.header-title')) {
    const h1 = document.createElement('h1');
    h1.className = 'header-title';
    document.body.appendChild(h1);
  }
  // 用 eval 模拟 script 标签加载（IIFE 风格模块）
  const fs = require('fs');
  const code = fs.readFileSync('www/i18n-manager.js', 'utf8');
  // 去掉最后的自动初始化（否则 localStorage 为空时走浏览器语言检测）
  const trimmed = code.replace(
    /\/\/ ============ 自动初始化语言 ============[\s\S]*/,
    ''
  );
  eval(trimmed);
  // 手动初始化
  window.setLanguage('zh');
}

// ── 测试 ──

describe('i18n 基础功能', () => {
  it('t() 返回中文翻译', () => {
    loadI18n();
    expect(window.t('appTitle')).toBe('寰宇听风');
    expect(window.t('appDesc')).toBe('倾听世界的声音');
  });

  it('t() 对不存在的 key 返回 key 本身', () => {
    loadI18n();
    expect(window.t('nonexistent_key_12345')).toBe('nonexistent_key_12345');
  });

  it('setLanguage 切换英文后 t() 返回英文', () => {
    loadI18n();
    window.setLanguage('en');
    expect(window.t('appTitle')).toBe('GlobalBreezeRadio');
    expect(window.t('appDesc')).toBe('Hear the World');
  });

  it('setLanguage 传入无效语言回退到 zh', () => {
    loadI18n();
    window.setLanguage('fr');
    expect(window.t('appTitle')).toBe('寰宇听风');
  });

  it('getLanguage 返回当前语言', () => {
    loadI18n();
    // 手动设为 zh 后
    expect(window.getLanguage()).toBe('zh');
    window.setLanguage('en');
    expect(window.getLanguage()).toBe('en');
  });

  it('语言持久化到 localStorage', () => {
    loadI18n();
    window.setLanguage('en');
    expect(window.localStorage.getItem('radioLanguage')).toBe('en');
    window.setLanguage('zh');
    expect(window.localStorage.getItem('radioLanguage')).toBe('zh');
  });

  it('toggleLanguage 在 zh/en 之间切换', () => {
    loadI18n();
    window.setLanguage('zh');
    window.toggleLanguage();
    expect(window.getLanguage()).toBe('en');
    window.toggleLanguage();
    expect(window.getLanguage()).toBe('zh');
  });
});

describe('新增 UI 翻译键', () => {
  it('分类标签翻译', () => {
    loadI18n();
    const tabs = ['tabRecommend', 'tabFavorites', 'tabNews', 'tabMusic'];
    const zh = ['推荐', '收藏', '新闻', '音乐'];
    const en = ['Recomm', 'Favor', 'News', 'Music'];
    tabs.forEach((k, i) => expect(window.t(k)).toBe(zh[i]));
    window.setLanguage('en');
    tabs.forEach((k, i) => expect(window.t(k)).toBe(en[i]));
  });

  it('分类行标题翻译', () => {
    loadI18n();
    expect(window.t('catHot')).toBe('全球热播');
    expect(window.t('catPop')).toBe('流行音乐');
    window.setLanguage('en');
    expect(window.t('catHot')).toBe('Global Hot');
    expect(window.t('catClassical')).toBe('Classical');
  });

  it('音乐流派翻译', () => {
    loadI18n();
    expect(window.t('genreJazz')).toBe('爵士');
    expect(window.t('genreLatin')).toBe('拉丁');
    window.setLanguage('en');
    expect(window.t('genreJazz')).toBe('Jazz');
    expect(window.t('genreHiphop')).toBe('Hip Hop');
  });

  it('空状态翻译', () => {
    loadI18n();
    expect(window.t('noFavStation')).toBe('暂无收藏电台');
    expect(window.t('noNewsStation')).toBe('暂无新闻电台');
    window.setLanguage('en');
    expect(window.t('noFavStation')).toBe('No favorite stations yet');
  });

  it('搜索相关翻译', () => {
    loadI18n();
    expect(window.t('noSearchResults')).toBe('没有搜索到匹配电台，请试试其它词组');
    expect(window.t('searchResults')).toBe('搜索结果');
    window.setLanguage('en');
    expect(window.t('noSearchResults')).toBe('No matching stations found, try different keywords');
    expect(window.t('searchResults')).toBe('Search Results');
  });
});

describe('applyTranslations DOM 更新', () => {
  it('更新标题和 nav 标签', () => {
    loadI18n();
    window.setLanguage('zh');
    window.applyTranslations('zh');

    expect(document.querySelector('.header-title')?.textContent).toBe('寰宇听风');
    expect(document.title).toBe('寰宇听风');
  });

  it('英文切换后标题变更', () => {
    loadI18n();
    window.setLanguage('en');
    window.applyTranslations('en');

    expect(document.querySelector('.header-title')?.textContent).toBe('GlobalBreezeRadio');
    expect(document.title).toBe('GlobalBreezeRadio');
    expect(document.documentElement.lang).toBe('en');
  });

  it('分类标签 tab translate', () => {
    loadI18n();
    // 模拟分类标签 DOM
    const tabs = ['recommend', 'favorites', 'news', 'music', 'local'];
    tabs.forEach(cat => {
      const btn = document.createElement('button');
      btn.className = 'category-tab';
      btn.dataset.category = cat;
      document.body.appendChild(btn);
    });

    window.setLanguage('zh');
    window.applyTranslations('zh');
    expect(document.querySelector('[data-category="recommend"]')?.textContent).toBe('推荐');
    expect(document.querySelector('[data-category="favorites"]')?.textContent).toBe('收藏');

    window.setLanguage('en');
    window.applyTranslations('en');
    expect(document.querySelector('[data-category="recommend"]')?.textContent).toBe('Recomm');
    expect(document.querySelector('[data-category="favorites"]')?.textContent).toBe('Favor');
  });
});

// ── 地区译名表（countryNames / stateNames）──
describe('地区译名表（Top 200 覆盖，无兜底桶）', () => {
  it('zh countryNames：Top 国家命中、无 XX 兜底', () => {
    loadI18n();
    const m = window.t('countryNames');
    expect(m.US).toBe('美国');
    expect(m.DE).toBe('德国');
    expect(m.GR).toBe('希腊');
    expect(m.BA).toBe('波黑');
    expect(m.CD).toBe('刚果(金)');
    expect(m.XX).toBeUndefined();
    // 旧表没有、Top 200 必须命中的代码抽查
    ['UG', 'DO', 'ME', 'MK', 'CV', 'CW', 'XK', 'BQ', 'VA', 'IO', 'AS', 'GI'].forEach(cc => {
      expect(m[cc], cc).toBeTruthy();
    });
  });

  it('zh stateNames：Top 省州命中、无「其他」兜底', () => {
    loadI18n();
    const m = window.t('stateNames');
    expect(m['California']).toBe('加利福尼亚');
    expect(m['Sydney NSW']).toBe('悉尼（新州）');
    expect(m['Ciudad de México']).toBe('墨西哥城');
    expect(m['Москва']).toBe('莫斯科');
    expect(m["Provence-Alpes-Côte d'Azur"]).toBe('普罗旺斯-阿尔卑斯-蔚蓝海岸');
    expect(m['Others']).toBeUndefined();
  });

  it('en countryNames：XX 兜底已移除（查不到回退 API 原名）', () => {
    loadI18n();
    window.setLanguage('en');
    expect(window.t('countryNames').XX).toBeUndefined();
  });
});
