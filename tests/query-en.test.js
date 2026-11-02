/**
 * query-en.js 模块测试（搜索词 zh→en 本地翻译）
 *
 * 设计护栏（与产品约定一致）：
 *   1. 只用本地词典，搜索词绝不出网
 *   2. 仅中文界面 + 含 CJK 的查询词才触发；其他一律返回 null（不补搜）
 *   3. fail-safe：任一中文词查不到词典 → 返回 null，行为退回原样
 *   4. 翻译映射缓存 localStorage（br_qe_cache）；br_qe_off='1' 总开关关闭
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

function loadQueryEn(getLanguage) {
  window.localStorage.clear();
  delete window.queryToEn;
  delete window._queryEnTranslate;
  window.getLanguage = getLanguage;
  const code = fs.readFileSync('www/query-en.js', 'utf8');
  eval(code);
}

describe('query-en 纯翻译逻辑（_queryEnTranslate）', () => {
  beforeEach(() => loadQueryEn(() => 'zh'));
  const t = () => window._queryEnTranslate;

  it('音乐类型词：爵士 → jazz', () => {
    expect(t()('爵士')).toBe('jazz');
    expect(t()('美国爵士')).toBe('usa jazz');
  });

  it('语言词：华语流行 → mandarin pop', () => {
    expect(t()('华语流行')).toBe('mandarin pop');
  });

  it('字母数字块整块保留：BBC新闻 → BBC news', () => {
    expect(t()('BBC新闻')).toBe('BBC news');
  });

  it('未知中文 → null（fail-safe，整词放弃翻译）', () => {
    expect(t()('中央人民')).toBe(null);
    expect(t()('猫')).toBe(null);
  });

  it('重复词去重（忽略大小写，保序）', () => {
    expect(t()('爵士爵士')).toBe('jazz');
    expect(t()('爵士 jazz')).toBe('jazz');
  });

  it('空串 → null', () => {
    expect(t()('')).toBe(null);
    expect(t()('   ')).toBe(null);
    expect(t()()).toBe(null);
  });
});

describe('query-en 对外入口（window.queryToEn）', () => {
  it('英文界面：返回 null（不补搜）', () => {
    loadQueryEn(() => 'en');
    expect(window.queryToEn('爵士')).toBe(null);
  });

  it('纯英文查询：返回 null（无需翻译）', () => {
    loadQueryEn(() => 'zh');
    expect(window.queryToEn('jazz')).toBe(null);
  });

  it('中文界面 + CJK + 词典全命中：返回英文', () => {
    loadQueryEn(() => 'zh');
    expect(window.queryToEn('爵士')).toBe('jazz');
    expect(window.queryToEn('美国爵士')).toBe('usa jazz');
  });

  it('结果缓存到 localStorage（br_qe_cache）', () => {
    loadQueryEn(() => 'zh');
    expect(window.queryToEn('爵士')).toBe('jazz');
    const cached = JSON.parse(window.localStorage.getItem('br_qe_cache'));
    expect(cached['爵士']).toBe('jazz');
    // 命中缓存路径：清掉词典外的干扰后仍能返回
    expect(window.queryToEn('爵士')).toBe('jazz');
  });

  it('总开关 br_qe_off=1：一律返回 null', () => {
    loadQueryEn(() => 'zh');
    window.localStorage.setItem('br_qe_off', '1');
    expect(window.queryToEn('爵士')).toBe(null);
  });

  it('未知中文：入口同样 fail-safe 返回 null', () => {
    loadQueryEn(() => 'zh');
    expect(window.queryToEn('中央人民')).toBe(null);
  });
});
