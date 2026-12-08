#!/usr/bin/env node
/**
 * export_help_txt.mjs — 从线上帮助的唯一真源导出纯文本版
 *
 * 数据源：
 *   - www/i18n-manager.js     zh / en 文案（helpSec* / helpQ* / helpA* / helpUpdated）
 *   - www/station-categories-3.js  HELP_SECTIONS（章节顺序与问题编号）
 *
 * 用法：node scripts/export_help_txt.mjs
 * 产出：docs/help-zh.txt / docs/help-en.txt
 *
 * 说明：直接复用前端 vm 加载 i18n 数据，避免手工抄写导致文本版与线上帮助漂移。
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const I18N = path.join(ROOT, 'www', 'i18n-manager.js');
const SC3 = path.join(ROOT, 'www', 'station-categories-3.js');
const OUT_DIR = path.join(ROOT, 'docs');

const noop = () => {};
const el = new Proxy({}, {
    get(o, k) {
        if (k === 'style') return {};
        if (k === 'classList') return { add: noop, remove: noop, toggle: noop, contains: () => false };
        if (k === 'dataset') return {};
        if (k === 'getAttribute') return () => null;
        if (['querySelector', 'querySelectorAll'].includes(k)) return () => null;
        if (['addEventListener', 'removeEventListener', 'setAttribute', 'removeAttribute',
             'appendChild', 'remove', 'focus', 'click'].includes(k)) return noop;
        return o[k];
    },
    set(o, k, v) { o[k] = v; return true; }
});

const sandbox = {
    window: {
        addEventListener: noop,
        location: { protocol: 'https:' },
        matchMedia: () => ({ matches: false, addEventListener: noop })
    },
    document: {
        documentElement: el, body: el, head: el,
        getElementById: () => null, querySelector: () => null,
        querySelectorAll: () => [], addEventListener: noop, createElement: () => el
    },
    localStorage: { getItem: () => null, setItem: noop },
    navigator: { language: 'zh-CN' },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    matchMedia: () => ({ matches: false, addEventListener: noop })
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(
    fs.readFileSync(I18N, 'utf8') + '\n;globalThis.__HELP_T = translations;',
    sandbox
);
const T = sandbox.__HELP_T;

// HELP_SECTIONS 是 station-categories-3.js 里的数组字面量，直接取出求值
const sc3 = fs.readFileSync(SC3, 'utf8');
const m = sc3.match(/var\s+HELP_SECTIONS\s*=\s*(\[[\s\S]*?\]);/);
if (!m) throw new Error('未找到 HELP_SECTIONS 数组');
const sections = vm.runInNewContext('(' + m[1] + ')');

// 与前端 _HELP_ANS_KEY 对应：39 在不同平台走不同答案键。
// 文本版主体取默认（网页 / Android 非 Play 渠道），另在答案后列出 iOS 与 Play 变体，
// 避免这份文本被直接当作商店提交材料时，混入站外支付路径（App Store 3.1.1 / Play Payments）。
const ANS_OVERRIDE = { 39: 'helpA39Default' };
const PLATFORM_VARIANTS = {
    39: [
        [{ zh: 'iOS（App Store 版）', en: 'iOS (App Store build)' }, 'helpA39Ios'],
        [{ zh: 'Google Play 版', en: 'Google Play build' }, 'helpA39Play']
    ]
};
// 主体 A39 用的是 helpA39Default，仅适用于网页版与安卓官网（非 Play）渠道
const DEFAULT_LABEL = {
    zh: '（以上为网页 / 安卓官网渠道；商店版见下）',
    en: '(The above applies to web / Android direct-download builds; store builds below)'
};

function render(lang, title) {
    const dict = T[lang];
    const lines = [
        title,
        dict.helpGuideSubtitle || '',
        ''
    ];
    for (const sec of sections) {
        const secTitle = dict[sec.sec];
        if (!secTitle) continue;
        lines.push(secTitle, '');
        for (const n of sec.qs) {
            const q = dict['helpQ' + n];
            const a = dict[ANS_OVERRIDE[n] || ('helpA' + n)];
            if (!q || !a) {
                console.error(`⚠️ 缺少 i18n 键：${lang} helpQ${n} / helpA${n}`);
                continue;
            }
            lines.push('Q' + n + '. ' + q);
            lines.push('A' + n + '. ' + a, '');
            const variants = PLATFORM_VARIANTS[n];
            if (variants) {
                if (DEFAULT_LABEL[lang]) lines.push('  ' + DEFAULT_LABEL[lang]);
                for (const [label, key] of variants) {
                    if (dict[key]) lines.push('  [' + label[lang] + '] ' + dict[key]);
                }
                lines.push('');
            }
        }
    }
    lines.push(dict.helpUpdated || '');
    return lines.join('\n') + '\n';
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const [lang, title, file] of [
    ['zh', '寰宇听风 · 使用指南（中文）', 'help-zh.txt'],
    ['en', 'GlobalBreezeRadio · User Guide (English)', 'help-en.txt']
]) {
    const out = path.join(OUT_DIR, file);
    fs.writeFileSync(out, render(lang, title), 'utf8');
    console.log(`✅ ${path.relative(ROOT, out)}`);
}
process.exit(0);
