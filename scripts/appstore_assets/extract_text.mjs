#!/usr/bin/env node
/**
 * 从渲染模板导出每张图上的实际文字，按「图片」分组输出，供人工审核。
 * 文字与最终 PNG 完全一致（直接剥离 HTML 标签，来自同一份模板）。
 */
import { SLIDES, buildSlidePage, storePageHero, storeSearchCard } from './render.mjs';

function textOf(html) {
  html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<\/(li|ul|ol|div|p|h[1-6]|span|td|tr|table|body|html|head)>/gi, '\n');
  html = html.replace(/<[^>]+>/g, ' ');
  html = html.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
  html = html.replace(/[ \t]+/g, ' ');
  return html.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

const LANGS = { zh: '简体中文', en: '英文(English)' };
const out = [];
const P = (s = '') => out.push(s);

P('========================================================');
P('寰宇听风 · App Store 素材 —— 图片文字汇总（供审核）');
P('========================================================');
P('说明：同一张「屏」在不同尺寸（1179x2556 / 1320x2868 / 2064x2752 …）上');
P('      文字内容完全相同，故按「屏 + 语言」合并列出，不再按尺寸重复。');
P('      每张 = 左侧文案区（标题/副标题/卖点）+ 右侧手机卡片内的界面文字。');
P('');

for (const lang of ['zh', 'en']) {
  P('');
  P('########################################################');
  P(`##  一、App 截屏  ·  ${LANGS[lang]}   （共 9 屏 × 8 个尺寸 = ${9 * 8} 张）`);
  P('########################################################');
  for (const s of SLIDES) {
    const txt = textOf(buildSlidePage(s, lang, 'portrait'));
    P('');
    P(`────────────────────────────────────────────────────────`);
    P(`【截屏 ${s.id} · ${s.slug}】文件名：${lang}-${s.id}-${s.slug}_<尺寸>.png`);
    P(`────────────────────────────────────────────────────────`);
    P(txt);
  }
}

P('');
P('');
P('########################################################');
P('##  二、App 预览封面帧 / 标题大图(产品页) / 搜索结果大图');
P('########################################################');
P('涉及文件：preview-<lang>_1920x886 / 886x1920（App 预览封面帧，单屏画面）；');
P('          storepage-<lang>_5244x2950（标题大图 = App Store 产品页主页）；');
P('          searchresult-<lang>_3840x1646（搜索结果大图 = 搜索结果里的产品页缩略卡）');
P('标题大图/搜索结果大图内展示的是真实的截屏文件（无 alt 文字，下方不列其界面文字）。');
for (const lang of ['zh', 'en']) {
  P('');
  P(`────────────────────────────────────────────────────────`);
  P(`【标题大图 · 产品页 · ${LANGS[lang]}】文件名：storepage-${lang}_5244x2950.png`);
  P(`────────────────────────────────────────────────────────`);
  P(textOf(storePageHero(lang)));
  P('');
  P(`────────────────────────────────────────────────────────`);
  P(`【搜索结果大图 · ${LANGS[lang]}】文件名：searchresult-${lang}_3840x1646.png`);
  P(`────────────────────────────────────────────────────────`);
  P(textOf(storeSearchCard(lang)));
}

const fs = await import('node:fs');
const path = await import('node:path');
const dest = path.resolve(process.cwd(), 'docs/appstore-assets/图片文字汇总.txt');
fs.writeFileSync(dest, out.join('\n') + '\n');
console.log(out.join('\n'));
console.log(`\n已写入：${dest}`);
