/**
 * language-prefs 模块测试
 *
 * 重点验证：
 *   1. 每个语种（含中文、英语）都能独立乒乓选择，互不影响
 *   2. chip 只显示原语种名称，不显示中文翻译副标
 *   3. 偏好落库格式正确（radioAudibleLangs 数组）
 */

import { describe, it, expect, beforeEach } from 'vitest';

function loadLangPrefs() {
  delete window.LanguagePrefs;
  const fs = require('fs');
  const code = fs.readFileSync('www/language-prefs.js', 'utf8');
  // IIFE 模块，直接 eval 模拟 <script> 加载
  eval(code);
}

function readPrefs() {
  return JSON.parse(localStorage.getItem('radioAudibleLangs') || 'null');
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  // 跳过首启引导（否则会 setTimeout 弹层）
  localStorage.setItem('radioAudibleOnboarded', 'done');
  document.body.innerHTML = '<div class="lp-mine" id="mineAudibleLangOptions"></div>';
});

describe('新闻类语言 chips', () => {
  it('每个语种可独立乒乓选择：中文/英语/法语互不影响', () => {
    loadLangPrefs();
    const el = document.getElementById('mineAudibleLangOptions');
    const zh = el.querySelector('[data-lp-code="chinese"]');
    const en = el.querySelector('[data-lp-code="english"]');
    const fr = el.querySelector('[data-lp-code="french"]');
    expect(zh).toBeTruthy();
    expect(en).toBeTruthy();
    expect(fr).toBeTruthy();

    zh.click();
    expect(zh.classList.contains('lp-chip-on')).toBe(true);
    expect(readPrefs()).toEqual(['chinese']);

    en.click();
    expect(en.classList.contains('lp-chip-on')).toBe(true);
    expect(zh.classList.contains('lp-chip-on')).toBe(true);
    expect(readPrefs()).toEqual(['chinese', 'english']);

    fr.click();
    expect(readPrefs()).toEqual(['chinese', 'english', 'french']);

    // 取消中文，不应影响英语/法语
    zh.click();
    expect(zh.classList.contains('lp-chip-on')).toBe(false);
    expect(en.classList.contains('lp-chip-on')).toBe(true);
    expect(fr.classList.contains('lp-chip-on')).toBe(true);
    expect(readPrefs()).toEqual(['english', 'french']);

    // 再点一次英语取消
    en.click();
    expect(readPrefs()).toEqual(['french']);
  });

  it('chip 只显示原语种名称，不显示中文翻译', () => {
    loadLangPrefs();
    const el = document.getElementById('mineAudibleLangOptions');
    const text = el.textContent;
    expect(text).toContain('English');
    expect(text).toContain('Français');
    expect(text).toContain('中文');
    expect(text).not.toContain('英语');
    expect(text).not.toContain('法语');
  });

  it('播报类（mixed）按 tags 打分：news+music 算播报，music+news 提要算音乐', () => {
    loadLangPrefs();
    const lp = window.LanguagePrefs;
    // 真实案例：NPO Radio 1（新闻台，tags 里有 music）应判为播报
    expect(lp.isSpeech({ name: 'NPO Radio 1', audio_type: 'mixed', tags: 'international news,interviews,music,national news' })).toBe(true);
    // 真实案例：SWR3（流行音乐台，news 只是提要）应判为音乐
    expect(lp.isSpeech({ name: 'SWR3', audio_type: 'mixed', tags: 'news,pop,rock' })).toBe(false);
    // 真实案例：NPO Radio 2（音乐台，tags 有 talk）边界 => 不判播报
    expect(lp.isSpeech({ name: 'NPO Radio 2', audio_type: 'mixed', tags: 'evergreens,talk' })).toBe(false);
    // audio_type 优先
    expect(lp.isSpeech({ audio_type: 'speech', tags: 'music' })).toBe(true);
    expect(lp.isSpeech({ audio_type: 'music', tags: 'news' })).toBe(false);
  });

  it('filterListStrict 只过滤新闻/语言类，音乐台永远保留', () => {
    loadLangPrefs();
    window.LanguagePrefs.set(['english']);
    const list = [
      { name: 'CN News', language: 'Chinese', tags: 'news', audio_type: 'speech' },
      { name: 'EN News', language: 'English', tags: 'news', audio_type: 'speech' },
      { name: 'CN Music', language: 'Chinese', tags: 'pop', audio_type: 'music' },
    ];
    const out = window.LanguagePrefs.filterListStrict(list);
    expect(out.map((s) => s.name)).toEqual(['EN News', 'CN Music']);
  });

  it('全部语种都可独立开关（30 个全选后逐个关闭）', () => {
    loadLangPrefs();
    const el = document.getElementById('mineAudibleLangOptions');
    const chips = Array.from(el.querySelectorAll('.lp-chip[data-lp-code]'));
    expect(chips.length).toBe(30);

    chips.forEach((c) => c.click());
    expect(readPrefs().length).toBe(30);
    expect(chips.every((c) => c.classList.contains('lp-chip-on'))).toBe(true);

    chips.forEach((c) => c.click());
    expect(readPrefs()).toEqual([]);
    expect(chips.every((c) => !c.classList.contains('lp-chip-on'))).toBe(true);
  });
});
