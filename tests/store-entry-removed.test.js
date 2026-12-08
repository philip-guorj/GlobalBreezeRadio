/**
 * 商店入口下线防回归（2026-12-08）
 *
 * 背景：`🛒 电台库商店` 面板走「网站个人收款码 + 上传凭证」下单，文件头注释亦写明
 * 「不走 IAP」。这类站外支付引导在 App Store 3.1.1 与 Google Play Payments 政策下
 * 属直接违规，且该卡片原本在 iOS / Play 构建中同样可见（无任何平台判断）。
 *
 * 用户决定：全端移除该入口。本测试锁定「不再回加」，避免后续误合并把入口带回来。
 * 注意：radiolist-store.js 本身保留——它提供 LIBRARY_PRICING 的已购状态判断，
 * settings.js 的本地库 tier 选择仍依赖它。
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const read = (p) => readFileSync(new URL('../www/' + p, import.meta.url), 'utf8');
const html = read('index.html');
const settings = read('settings.js');
const i18n = read('i18n-manager.js');

describe('电台库商店入口已全端下线', () => {
    it('index.html 不再包含 mineStoreCard 卡片', () => {
        expect(html).not.toContain('id="mineStoreCard"');
        expect(html).not.toContain('mineStoreTitle');
    });

    it('index.html 不再有 showStorePanel 的点击入口', () => {
        expect(html).not.toContain('showStorePanel');
    });

    it('本地库面板不再有「解锁全量」跳转按钮', () => {
        expect(settings).not.toContain('data-lb="upgrade"');
        expect(settings).not.toContain('showStorePanel');
    });

    it('i18n 不再为商店标题元素赋值', () => {
        expect(i18n).not.toContain('mineStoreTitle');
    });

    it('radiolist-store.js 仍存在（LIBRARY_PRICING 供本地库 tier 判断）', () => {
        const store = read('radiolist-store.js');
        expect(store).toContain('window.LIBRARY_PRICING');
        expect(store).toContain('isPurchased');
    });
});
