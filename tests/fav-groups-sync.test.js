/**
 * fav-groups-sync 纯函数测试
 *
 * 覆盖跨设备合并里最容易出错的四点：
 *   1) 变更集归并（同一实体多次操作 → 只留最后一条，加入/移出互相抵消）
 *   2) 服务端快照解析（墓碑组/墓碑成员跳过、station_id → 本地 url key、按 sortOrder 排序）
 *   3) 服务端解析不了的成员「接回本地」而不是丢失
 *   4) canonicalKey 的优先级（url_resolved > url > uuid > id）
 */
import { describe, it, expect, beforeEach } from 'vitest';

function loadModule() {
  const fs = require('fs');
  const code = fs.readFileSync('www/fav-groups-sync.js', 'utf8');
  eval(code);
  return window.FavGroupsSync._pure;
}

describe('canonicalKey', () => {
  let pure;
  beforeEach(() => { window.localStorage.clear(); pure = loadModule(); });

  it('url_resolved 优先于其它标识', () => {
    expect(pure.canonicalKey({
      url_resolved: 'https://a/stream', url: 'https://a/',
      station_uuid: 'u-1', id: 42,
    })).toBe('https://a/stream');
  });

  it('没有 url 时回退到 uuid / 数字 id', () => {
    expect(pure.canonicalKey({ station_uuid: 'u-1', id: 42 })).toBe('u-1');
    expect(pure.canonicalKey({ id: 42 })).toBe('42');
  });

  it('空值返回空串（不上传，也不删除）', () => {
    expect(pure.canonicalKey(null)).toBe('');
    expect(pure.canonicalKey({})).toBe('');
  });
});

describe('payloadFromOps', () => {
  let pure;
  beforeEach(() => { window.localStorage.clear(); pure = loadModule(); });

  it('同一分组多次改名只保留最后一次', () => {
    const p = pure.payloadFromOps([
      { type: 'group', id: 'g1', name: '通勤', sortOrder: 10 },
      { type: 'group', id: 'g1', name: '地铁', sortOrder: 10 },
    ]);
    expect(p.groups).toHaveLength(1);
    expect(p.groups[0].name).toBe('地铁');
  });

  it('加入后又移出 → 归并成一条 deleted', () => {
    const p = pure.payloadFromOps([
      { type: 'item_add', gid: 'g1', key: 'https://a/stream' },
      { type: 'item_del', gid: 'g1', key: 'https://a/stream' },
    ]);
    expect(p.items).toHaveLength(1);
    expect(p.items[0].deleted).toBe(true);
  });

  it('移出后又加回 → 归并成一条未删除', () => {
    const p = pure.payloadFromOps([
      { type: 'item_del', gid: 'g1', key: 'k' },
      { type: 'item_add', gid: 'g1', key: 'k' },
    ]);
    expect(p.items).toHaveLength(1);
    expect(p.items[0].deleted).toBe(false);
  });

  it('解散分组保留 deleted 标记（墓碑）', () => {
    const p = pure.payloadFromOps([{ type: 'group_delete', id: 'g9' }]);
    expect(p.groups[0]).toMatchObject({ group_id: 'g9', deleted: true });
  });

  it('排序拖多次只取最后一次', () => {
    const p = pure.payloadFromOps([
      { type: 'reorder', ids: ['g1', 'g2'] },
      { type: 'reorder', ids: ['g2', 'g1'] },
    ]);
    expect(p.reorder).toEqual(['g2', 'g1']);
  });

  it('两个分组的成员互不干扰', () => {
    const p = pure.payloadFromOps([
      { type: 'item_add', gid: 'g1', key: 'a' },
      { type: 'item_add', gid: 'g2', key: 'a' },
    ]);
    expect(p.items).toHaveLength(2);
  });
});

describe('groupsFromSnapshot', () => {
  let pure;
  beforeEach(() => { window.localStorage.clear(); pure = loadModule(); });

  const snap = {
    groups: [
      { group_id: 'g2', name: '新闻', sort_order: 20, deleted_at: null },
      { group_id: 'g1', name: '通勤', sort_order: 10, deleted_at: null },
      { group_id: 'g3', name: '已解散', sort_order: 30, deleted_at: '2026-10-01T00:00:00' },
    ],
    items: [
      { group_id: 'g1', station_id: 7, added_at: 'x', deleted_at: null },
      { group_id: 'g1', station_id: 8, added_at: 'x', deleted_at: '2026-10-02T00:00:00' },
      { group_id: 'g2', station_id: 9, added_at: 'x', deleted_at: null },
    ],
    stations: {
      7: { id: 7, name: 'A', url: 'https://a/', url_resolved: 'https://a/stream' },
      8: { id: 8, name: 'B', url: 'https://b/' },
      9: { id: 9, name: 'C', url: 'https://c/' },
    },
  };

  it('墓碑组不出现在本地', () => {
    const gs = pure.groupsFromSnapshot(snap);
    expect(gs.map(g => g.id)).toEqual(['g1', 'g2']);   // 按 sortOrder 排好
  });

  it('墓碑成员被跳过，正常成员还原成 url key', () => {
    const gs = pure.groupsFromSnapshot(snap);
    const g1 = gs.find(g => g.id === 'g1');
    expect(g1.members).toEqual(['https://a/stream']);
  });

  it('没有 stations 行时退化为 station_id 字符串（不丢成员）', () => {
    const gs = pure.groupsFromSnapshot({
      groups: [{ group_id: 'g1', name: 'x', sort_order: 0 }],
      items: [{ group_id: 'g1', station_id: 123, deleted_at: null }],
      stations: {},
    });
    expect(gs[0].members).toEqual(['123']);
  });

  it('空快照不炸', () => {
    expect(pure.groupsFromSnapshot(null)).toEqual([]);
    expect(pure.groupsFromSnapshot({})).toEqual([]);
  });
});

describe('attachUnresolved', () => {
  let pure;
  beforeEach(() => { window.localStorage.clear(); pure = loadModule(); });

  it('把服务端解析不了的成员接回对应分组', () => {
    const gs = [{ id: 'g1', name: 'x', members: ['a'] }];
    pure.attachUnresolved(gs, { 'g1|b': 1, 'gone|c': 1 });
    expect(gs[0].members).toEqual(['a', 'b']);   // gone 组不存在 → 丢弃
  });

  it('成员 key 里带 | 时也能正确切分（url 不含 |，但保守处理）', () => {
    const gs = [{ id: 'g1', members: [] }];
    pure.attachUnresolved(gs, { 'g1|https://x/y?a=1': 1 });
    expect(gs[0].members).toEqual(['https://x/y?a=1']);
  });

  it('不会重复添加已在成员里的 key', () => {
    const gs = [{ id: 'g1', members: ['k'] }];
    pure.attachUnresolved(gs, { 'g1|k': 1 });
    expect(gs[0].members).toEqual(['k']);
  });
});
