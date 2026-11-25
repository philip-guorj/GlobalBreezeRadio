/**
 * 更新判定防回归测试：resolveAppUpdate() 的 needHot / needApk 分流。
 *
 * 背景（2026-11-25 事故）：含原生改动的清单同时带了 minApkCode 与 zipUrl，
 * 客户端 needHot 只看「meta 落后 + 有 zipUrl」，于是与 needApk 并行触发自动热更，
 * 热更完 native 仍落后 → 「热更完仍提示有更新」半残态。
 * 本测试同时覆盖服务端侧漏配（zipUrl 未清）时客户端必须能兜住。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(__dirname, '../www/settings.js'), 'utf8');

// 只抽取 window.resolveAppUpdate 的函数定义，避免加载 settings.js 里大量 DOM/定时器副作用
const start = src.indexOf('window.resolveAppUpdate = function(data)');
const end = src.indexOf('\n    };', start);
if (start < 0 || end < 0) throw new Error('未能在 www/settings.js 中定位 resolveAppUpdate');
const fnSrc = src.slice(start, end + '\n    };'.length);

/** 构造一个受控运行环境，返回 resolveAppUpdate 函数 */
function resolver({ meta, native, apkCode }) {
  const ctx = {
    window: {
      getNativeAppVersionCode: () => native,
      getApkCode: () => apkCode,
    },
    document: {
      querySelector: () => ({ getAttribute: () => String(meta) }),
    },
    parseInt,
    String,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSrc, ctx);
  return ctx.window.resolveAppUpdate;
}

describe('resolveAppUpdate：强制装包版不得自动热更', () => {
  it('事故场景：minApkCode>native 且清单误带 zipUrl → needApk=true, needHot=false', () => {
    const r = resolver({ meta: 1760, native: 1760, apkCode: 1337 });
    const res = r({
      versionCode: 1762, versionName: '7.16.1', minApkCode: 1762,
      apkUrl: '/breezeradio-sandbox.apk?v=1762', apkCode: 1337,
      zipUrl: '/web-updates/web-1762-sandbox.zip',
    });
    expect(res.needApk).toBe(true);
    expect(res.needHot).toBe(false);
    expect(res.hasUpdate).toBe(true);
    expect(res.minApkCode).toBe(1762);
  });

  it('修复后线上：minApkCode>native 且 zipUrl=null → 只引导装 APK', () => {
    const r = resolver({ meta: 1762, native: 1760, apkCode: 1337 });
    const res = r({
      versionCode: 1762, minApkCode: 1762, apkCode: 1337, zipUrl: null,
    });
    expect(res.needApk).toBe(true);
    expect(res.needHot).toBe(false);
  });

  it('设备已装够新 APK（native>=minApkCode）→ 放行为纯前端热更', () => {
    const r = resolver({ meta: 1762, native: 1762, apkCode: 1762 });
    const res = r({
      versionCode: 1763, minApkCode: 1762, apkCode: 1762,
      zipUrl: '/web-updates/web-1763.zip',
    });
    expect(res.needApk).toBe(false);
    expect(res.needHot).toBe(true);
  });

  it('装完新版 APK 后（meta=native=server=minApkCode）→ 已是最新，无任何更新', () => {
    const r = resolver({ meta: 1763, native: 1763, apkCode: 1763 });
    const res = r({
      versionCode: 1763, minApkCode: 1763, apkCode: 1763, zipUrl: null,
    });
    expect(res.needApk).toBe(false);
    expect(res.needHot).toBe(false);
    expect(res.hasUpdate).toBe(false);
  });
});

describe('resolveAppUpdate：常规纯前端热更不受影响', () => {
  it('生产纯热更（minApkCode=0, apkCode=native）→ needHot=true', () => {
    const r = resolver({ meta: 1707, native: 1686, apkCode: 1686 });
    const res = r({
      versionCode: 1761, minApkCode: 0, apkCode: 1686,
      zipUrl: '/web-updates/web-1761.zip',
    });
    expect(res.needApk).toBe(false);
    expect(res.needHot).toBe(true);
  });

  it('meta 已是最新 → 不重下同版 zip（防循环弹重启）', () => {
    const r = resolver({ meta: 1761, native: 1686, apkCode: 1686 });
    const res = r({
      versionCode: 1761, minApkCode: 0, apkCode: 1686,
      zipUrl: '/web-updates/web-1761.zip',
    });
    expect(res.needHot).toBe(false);
  });

  it('常规新版 APK（apkCode>native）仍可与热更并行', () => {
    const r = resolver({ meta: 1700, native: 1600, apkCode: 1686 });
    const res = r({
      versionCode: 1761, minApkCode: 0, apkCode: 1686,
      zipUrl: '/web-updates/web-1761.zip',
    });
    expect(res.needApk).toBe(true);
    expect(res.needHot).toBe(true);
  });
});
