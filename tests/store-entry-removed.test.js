/**
 * 商店相关代码全端下线防回归（2026-12-08）
 *
 * 背景：`电台库商店` 是**独立网站**的业务，不属于寰宇听风前端。原前端却内嵌了
 * 一张入口卡（#mineStoreCard）+ 一个 380 行的 radiolist-store.js 模块，走
 * 「个人收款码 + 上传凭证」下单：
 *   · 业务上——这段对接本不该存在于客户端；
 *   · 合规上——站外支付引导在 App Store 3.1.1 与 Google Play Payments 下属直接违规，
 *     且原卡片在 iOS / Play 构建中同样可见（无平台判断）。
 *
 * 处理：入口卡片、模块脚本、i18n 文案、本地库「解锁全量」跳转全部移除；
 * settings.js 改为读 localStorage 的 br_lib_purchased 标记，使历史购买者换版后
 * 仍能下载全库，不依赖已删除的模块。
 *
 * 本测试锁定「不得回加」。
 */
import { readFileSync, existsSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const read = (p) => readFileSync(new URL('../www/' + p, import.meta.url), 'utf8');
const html = read('index.html');
const settings = read('settings.js');
const i18n = read('i18n-manager.js');

describe('电台库商店已从客户端彻底移除', () => {
    it('radiolist-store.js 文件不再存在', () => {
        expect(existsSync(new URL('../www/radiolist-store.js', import.meta.url))).toBe(false);
    });

    it('index.html 不再加载 radiolist-store.js', () => {
        expect(html).not.toContain('radiolist-store.js?v=');
    });

    it('index.html 不再包含商店入口卡片与调用', () => {
        expect(html).not.toContain('id="mineStoreCard"');
        expect(html).not.toContain('mineStoreTitle');
        expect(html).not.toContain('showStorePanel');
    });

    it('settings.js 不依赖 LIBRARY_PRICING，且无商店跳转', () => {
        expect(settings).not.toContain('LIBRARY_PRICING');
        expect(settings).not.toContain('showStorePanel');
        expect(settings).not.toContain('data-lb="upgrade"');
        expect(settings).not.toContain('onLibraryPurchased');
    });

    it('本地库仍能识别历史购买标记（br_lib_purchased）', () => {
        expect(settings).toContain('br_lib_purchased');
        expect(settings).toContain('LIB_FREE_TIER_COUNT');
    });

    it('i18n 不再残留任何 libstore 文案', () => {
        expect(i18n).not.toContain('libstore');
    });
});
