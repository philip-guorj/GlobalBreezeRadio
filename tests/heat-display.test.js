/**
 * 首页热度显示口径防回归
 *
 * 背景：2026-12-07 真机复现「我的收藏」凤凰 1.3k / CNR 434，而「猜你喜欢」
 * 同台 1.8k / 611。根因是渲染层只读 station.clickcount，而收藏缓存
 * localStorage.radioFavorites 里的 clickcount 是旧 radio-browser 基线且从不刷新，
 * 推荐缓存用的才是服务端 heat（heat AS clickcount）。
 *
 * 本测试锁定统一取数函数 brHeat 的优先级：
 *   当日推荐缓存 heat > 对象自带 heat > 旧 clickcount
 * 并锁定所有首页/列表/抽屉渲染点都走该函数。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const root = process.cwd();
const dataSrc = readFileSync(path.join(root, 'www/station-data.js'), 'utf8');
const gridSrc = readFileSync(path.join(root, 'www/station-categories.js'), 'utf8');
const listSrc = readFileSync(path.join(root, 'www/station-renderer.js'), 'utf8');
const drawerSrc = readFileSync(path.join(root, 'www/station-drawer.js'), 'utf8');
const exploreSrc = readFileSync(path.join(root, 'www/station-categories-2.js'), 'utf8');
const pureSrc = readFileSync(path.join(root, 'www/pure-listen.js'), 'utf8');
const sppSrc = readFileSync(path.join(root, 'www/station-player-page.js'), 'utf8');
const cssSrc = readFileSync(path.join(root, 'www/styles.css'), 'utf8');

function makeBrHeat(cache) {
    const marker = 'window.brHeat = function (st) {';
    const start = dataSrc.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const end = dataSrc.indexOf('\n    };', start);
    expect(end).toBeGreaterThan(start);
    const expr = dataSrc.slice(start + 'window.brHeat = '.length, end + '\n    }'.length);
    const w = { _brHeatMap: null };
    const ls = {
        getItem: (k) => k === 'br_recommend_cache' ? JSON.stringify(cache) : null
    };
    // eslint-disable-next-line no-new-func
    const factory = new Function('window', 'localStorage', 'Date', 'return ' + expr + ';');
    return factory(w, ls, Date);
}

const today = new Date().toISOString().slice(0, 10);
const cached = {
    date: today,
    stations: [
        { station_id: '1', clickcount: 1798 },
        { station_id: '220880', clickcount: 611 }
    ]
};

describe('首页热度统一取数', () => {
    it('所有渲染点都调用 brHeat', () => {
        expect(gridSrc).toContain('window.brHeat(station)');
        expect(listSrc).toContain('window.brHeat(station)');
        expect(drawerSrc).toContain('window.brHeat(st)');
    });

    it('推荐缓存命中时返回当日 heat，忽略旧 clickcount', () => {
        const heat = makeBrHeat(cached);
        expect(heat({ id: 1, clickcount: 1286, heat: 1780 })).toBe(1798);
        expect(heat({ id: 220880, clickcount: 434, heat: 603 })).toBe(611);
    });

    it('缓存未命中时回退对象自带的 heat', () => {
        const heat = makeBrHeat(cached);
        expect(heat({ id: 999, clickcount: 100, heat: 250 })).toBe(250);
    });

    it('无 heat 字段时回退旧 clickcount', () => {
        const heat = makeBrHeat(cached);
        expect(heat({ id: 999, clickcount: 100 })).toBe(100);
    });

    it('推荐缓存刷新后热度映射失效', () => {
        expect(gridSrc).toContain('window._brHeatMap = null');
    });
});

describe('探索页与相似电台卡片热度', () => {
    it('三处卡片都调用 brHeat 并输出热度节点', () => {
        expect(exploreSrc).toContain('window.brHeat(st)');
        expect(exploreSrc).toContain('category-card-heat');
        expect(pureSrc).toContain('window.brHeat(s)');
        expect(pureSrc).toContain('pl-sim-heat');
        expect(sppSrc).toContain('window.brHeat(st)');
        expect(sppSrc).toContain('spp-rec-heat');
    });

    it('探索卡热度被 meta 白名单放行，且三处都有样式', () => {
        expect(cssSrc).toContain(':not(.category-card-heat)');
        expect(cssSrc).toContain('.category-card .category-card-heat');
        expect(cssSrc).toContain('.pl-sim-card .pl-sim-heat');
        expect(cssSrc).toContain('.spp-rec-meta .spp-rec-heat');
    });
});
