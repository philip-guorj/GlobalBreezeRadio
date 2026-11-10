#!/usr/bin/env node
/**
 * 1483 回归护栏：探索页语种磁贴必须保持 24 枚，并保留六个业务必含项。
 * 用法: node scripts/check_explore_lang_tiles.mjs
 */
import fs from 'node:fs';

const file = new URL('../www/station-categories-1.js', import.meta.url);
const src = fs.readFileSync(file, 'utf8');
const required = ['japanese', 'korean', 'russian', 'arabic', 'akan', 'chichewa'];
const errors = [];

if (!/\bLANG_TILE_TOTAL\s*=\s*24\b/.test(src)) errors.push('LANG_TILE_TOTAL 必须为 24');
if (!/\/languages\?limit=40/.test(src)) errors.push('语种接口必须取 Top 40 作为候选池');
for (const name of required) {
  if (!new RegExp(`server:\\s*'${name}'`).test(src)) errors.push(`缺少必含语种: ${name}`);
}
if (/\/languages\?limit=12/.test(src)) errors.push('仍存在旧的 Top 12 请求');

if (errors.length) {
  console.error('❌ 探索页语种磁贴回归检查失败：');
  for (const e of errors) console.error('   - ' + e);
  process.exit(1);
}
console.log('✅ 探索页语种磁贴检查通过：24 枚，六个必含项齐全');
