/**
 * 2026-12-12 防回归：
 * 1) 库外内置台（凤凰卫视资讯台）相似推荐请求必须带可回退的元数据；
 * 2) 「我的 → 关于与支持」不再出现「电台来源」子栏目。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const root = process.cwd();
const pureSrc = readFileSync(path.join(root, 'www/pure-listen.js'), 'utf8');
const sppSrc = readFileSync(path.join(root, 'www/station-player-page.js'), 'utf8');
const indexSrc = readFileSync(path.join(root, 'www/index.html'), 'utf8');
const i18nSrc = readFileSync(path.join(root, 'www/i18n-manager.js'), 'utf8');

function sliceFunction(src, marker) {
    const start = src.indexOf(marker);
    expect(start, marker).toBeGreaterThan(-1);
    const end = src.indexOf('\n    }', start);
    expect(end).toBeGreaterThan(start);
    return src.slice(start, end);
}

describe('库外内置台的相似电台请求', () => {
    it('极简页不再用 direct- 前缀过滤元数据', () => {
        const fn = sliceFunction(pureSrc, 'function directApiParams');
        expect(fn).not.toContain("indexOf('direct-')");
        expect(fn).toContain('&name=');
        expect(fn).toContain('&tags=');
        expect(fn).toContain('&language=');
        expect(fn).toContain('&country=');
    });

    it('播放详情页同样带上名称/标签/语言/国家/URL 回退特征', () => {
        const fn = sliceFunction(sppSrc, 'function _fetchDbRecommendations');
        expect(fn).toContain('/stations/similar?station_uuid=');
        expect(fn).toContain('&name=');
        expect(fn).toContain('&tags=');
        expect(fn).toContain('&language=');
        expect(fn).toContain('&country=');
        expect(fn).toContain('&station_url=');
    });
});

describe('我的页「关于与支持」', () => {
    it('不再渲染「电台来源」入口', () => {
        expect(indexSrc).not.toContain('id="mineSourcesCard"');
        expect(indexSrc).not.toContain('id="mineSourcesTitle"');
    });

    it('i18n 不再绑定入口文案', () => {
        expect(i18nSrc).not.toContain("getElementById('mineSourcesTitle')");
    });
});
