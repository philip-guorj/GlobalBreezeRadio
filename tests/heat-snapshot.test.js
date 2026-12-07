/**
 * 快照类栏目的热度口径防回归
 *
 * 背景：2026-12-07 发现同一电台在「猜你喜欢 / 全球热播」与「本地热播 / 场景歌单」
 * 显示不同数字。根因是内置列表与场景歌单的生成器仍写旧 clickcount 列，
 * 而线上接口已统一用 heat（= clickcount 外部基线 + local_clicks 本站会话）。
 *
 * 本测试锁定两个生成器的 SQL 口径，避免后续改动再次写回旧字段。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const root = process.cwd();
const builtin = readFileSync(
    path.join(root, 'server/generate_builtin_stations.py'), 'utf8'
);
const playlists = readFileSync(
    path.join(root, 'server/generate_playlists.py'), 'utf8'
);

describe('内置电台快照热度口径', () => {
    it('输出 heat 并别名成 clickcount', () => {
        expect(builtin).toContain('heat AS clickcount');
    });

    it('过滤与排序不再使用旧 clickcount 列', () => {
        expect(builtin).not.toMatch(/WHERE\s+clickcount\s*>/);
        expect(builtin).not.toMatch(/ORDER BY\s+clickcount\b/);
    });

    it('已下线的历史台不再被 is_active 过滤掉', () => {
        expect(builtin).not.toMatch(/WHERE\s+is_active\s*=\s*true/);
    });
});

describe('场景歌单快照热度口径', () => {
    it('输出 heat 并别名成 clickcount', () => {
        expect(playlists).toContain('s.heat AS clickcount');
    });

    it('过滤与排序不再使用旧 clickcount 列', () => {
        expect(playlists).not.toContain('s.is_active = true');
        expect(playlists).not.toContain('ORDER BY s.clickcount');
    });
});
