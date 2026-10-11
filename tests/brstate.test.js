// tests/brstate.test.js
// BRState 最小单测：锁死「引用不断裂」不变量（对应记忆 37265186 / 49952152 / 74676084）。
// 用最小 window / 全局词法桥模拟浏览器跨脚本环境，无需浏览器、无需 jsdom。
import { describe, it, expect, beforeAll } from 'vitest';

let BR;

beforeAll(async () => {
  // 模拟浏览器跨脚本共享的顶层 let 词法源 + window 只读镜像
  globalThis.window = {};
  globalThis.stations = [];             // 模拟 station-media.js 顶层 let stations
  globalThis.favorites = [];            // 模拟全局词法 favorites
  globalThis._currentDisplayList = [];  // 模拟 station-media.js 顶层 let _currentDisplayList
  Object.defineProperty(globalThis.window, 'stations', {
    get() { return globalThis.stations; }, configurable: true
  });
  Object.defineProperty(globalThis.window, 'favorites', {
    get() { return globalThis.favorites; }, configurable: true
  });
  Object.defineProperty(globalThis.window, '_currentDisplayList', {
    get() { return globalThis._currentDisplayList; }, configurable: true
  });
  // 动态加载被测模块（须在全局设置之后，避免 TDZ / 未初始化 window）
  await import('../www/station-state.js');
  BR = globalThis.window.BRState;
  expect(BR).toBeTruthy();
});

describe('BRState 引用不断裂不变量', () => {
  it('window.stations 是只读镜像（无 setter）—— P4 验收', () => {
    const d = Object.getOwnPropertyDescriptor(globalThis.window, 'stations');
    expect(d.set).toBeUndefined();
  });

  it('getX 返回真实源数组', () => {
    expect(BR.getStations()).toBe(globalThis.stations);
    expect(BR.getFavorites()).toBe(globalThis.favorites);
    expect(BR.getDisplayList()).toBe(globalThis._currentDisplayList);
  });

  it('setFavorites 原地调和（引用不变、内容更新）', () => {
    const ref = globalThis.favorites;
    BR.setFavorites([{ id: 'a' }, { id: 'b' }]);
    expect(globalThis.favorites).toBe(ref);
    expect(globalThis.favorites).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  it('setFavorites 自引用守卫（v===cur 不清空）', () => {
    const ref = globalThis.favorites;
    BR.setFavorites(ref); // 传入的就是当前数组
    expect(globalThis.favorites).toBe(ref);
    expect(globalThis.favorites.length).toBe(2);
  });

  it('setDisplayList 原地调和（引用不变、内容更新）', () => {
    const ref = globalThis._currentDisplayList;
    BR.setDisplayList([{ id: 'x' }]);
    expect(globalThis._currentDisplayList).toBe(ref);
    expect(globalThis._currentDisplayList).toEqual([{ id: 'x' }]);
  });

  it('setStations 整体替换（引用变更 + 内容更新）', () => {
    const oldRef = globalThis.stations;
    BR.setStations([{ id: 1 }, { id: 2 }]);
    expect(globalThis.stations).not.toBe(oldRef);
    expect(globalThis.stations).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('subscribe 收到通知，unsubscribe 后停止', () => {
    let fired = 0;
    const unsub = BR.subscribe('displaylist', () => fired++);
    BR.setDisplayList([{ id: 'y' }]);
    expect(fired).toBe(1);
    unsub();
    BR.setDisplayList([{ id: 'z' }]);
    expect(fired).toBe(1);
  });

  it('setStations 触发 stations 事件', () => {
    let fired = 0;
    const unsub = BR.subscribe('stations', () => fired++);
    BR.setStations([{ id: 9 }]);
    expect(fired).toBe(1);
    unsub();
  });

  it('某订阅者抛错不阻断其余订阅者', () => {
    let a = 0, b = 0;
    BR.subscribe('favorites', () => a++);
    BR.subscribe('favorites', () => { throw new Error('boom'); });
    BR.subscribe('favorites', () => b++);
    // _emit 内部已 try/catch，单个订阅者错误不阻断
    BR.setFavorites([{ id: 'c' }]);
    expect(a).toBe(1);
    expect(b).toBe(1);
  });
});
