#!/usr/bin/env node
/**
 * 导出「中文」素材上的全部文字，整理成可直接编辑的格式。
 * 产出：docs/appstore-assets/中文文案_待润色.txt
 * 用法：改完该文件后交给脚本 apply_zh_copy.mjs 套回模板并重新渲染。
 */
import fs from 'node:fs';
import path from 'node:path';
import { SLIDES, STORE_SUBTITLE, buildSlidePage, heroPage } from './render.mjs';

const OUT = path.resolve(process.cwd(), 'docs/appstore-assets/中文文案_待润色.txt');

function textOf(html) {
  html = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<\/(li|ul|ol|div|p|h[1-6]|span|td|tr|table|body|html|head)>/gi, '\n');
  html = html.replace(/<[^>]+>/g, ' ');
  html = html.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
  html = html.replace(/[ \t]+/g, ' ');
  return html.split('\n').map((l) => l.trim()).filter(Boolean);
}

const L = [];
const p = (s = '') => L.push(s);

p('# 寰宇听风 · App Store 素材【中文】文案（待润色）');
p('# ---------------------------------------------------------------');
p('# 说明：');
p('#   1) 直接改等号右边的内容即可，不要改左边的 key 和编号；');
p('#   2) 标题里的换行用「/」分隔（渲染时会自动折行）；');
p('#   3) 「界面文字」是手机界面卡内的字，一般不建议动（需与实际 App 一致）；');
p('#   4) 改完保存后告诉我，我会套回模板重新渲染；');
p('#   5) 注意：[合成图] 与 [02 Home] 共用同一份文案，改 02 会同步生效；');
p('#      若想让合成图用不同文案，请在 [合成图] 段落单独写，我会拆成独立字段。');
p('');

for (const s of SLIDES) {
  const c = s.zh;
  const lines = textOf(buildSlidePage(s, 'zh', 'portrait'));
  const ui = lines.slice(1 + c.title.split('\n').length + 1 + c.bullets.length);
  p(`[${s.id} ${s.slug}]`);
  p(`标题 = ${c.title.replace(/\n/g, ' / ')}`);
  p(`副标题 = ${c.sub}`);
  c.bullets.forEach((b, i) => p(`卖点${i + 1} = ${b}`));
  p(`界面文字 = ${ui.join(' ／ ')}`);
  p('');
}

// 预览封面帧（App 预览视频封面）：02 首页文案 + 3 张迷你卡，横竖版文字相同
const prevLines = textOf(heroPage('zh', 'landscape'));
const prevCopy = SLIDES[1].zh;
const prevUi = prevLines.slice(1 + prevCopy.title.split('\n').length + 1 + prevCopy.bullets.length);
p('[预览封面帧 1920x886 / 886x1920]');
p('# 与 [02 Home] 共用同一份文案，改 02 会同步生效；若要独立文案请说明。');
p(`标题 = ${prevCopy.title.replace(/\n/g, ' / ')}`);
p(`副标题 = ${prevCopy.sub}`);
prevCopy.bullets.forEach((b, i) => p(`卖点${i + 1} = ${b}`));
p(`界面文字 = ${prevUi.join(' ／ ')}`);
p('');

// 标题大图 / 搜索结果大图（App Store 产品页 & 搜索结果卡，内部为真实截屏）
p('[标题大图·产品页 5244x2950]');
p(`副标题 = ${STORE_SUBTITLE.zh}`);
p('界面文字 = 寰宇听风 ／ 获取 ／ App 内购买');
p('');
p('[搜索结果大图 3840x1646]');
p(`副标题 = ${STORE_SUBTITLE.zh}`);
p('界面文字 = 寰宇听风');
p('');

fs.writeFileSync(OUT, L.join('\n') + '\n');
console.log(L.join('\n'));
console.log(`\n已写入：${OUT}`);
