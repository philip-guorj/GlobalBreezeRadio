/**
 * user-location 模块测试
 *
 * 重点覆盖本次修复的回归点：App 内 GPS 是否真的能用。
 *   - 网页端未授权 → 不得弹窗打扰，直接走 IP 兜底
 *   - APK 原生容器（定位权限由 Capacitor BridgeWebChromeClient 申请）→ 允许自动唤起一次系统授权弹窗
 *   - 用户拒绝授权后 → 进入退避，不再反复请求
 *   - 用户在地区选择器里手动点"使用我的当前位置" → 无视退避，仍然生效
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';

const CODE = fs.readFileSync('www/user-location.js', 'utf8');
const API = 'https://test.local/api/v1';

const GPS_FIX = { coords: { latitude: 31.82, longitude: 117.22 } };
const REVERSE_ANHUI = {
  language: 'chinese', language_code: 'zh',
  country: 'CN', country_name: 'China',
  state: 'AH', state_name: 'Anhui',
};

/** 以 eval 加载 IIFE 模块；每次都重建闭包状态，等价于重新加载脚本 */
function loadUserLocation() {
  delete window.UserLocation;
  eval(CODE);
  return window.UserLocation;
}

/** mock navigator.permissions：permState 取 'granted' | 'prompt' | 'denied' */
function mockPermission(permState) {
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: vi.fn(() => Promise.resolve({ state: permState })) },
  });
}

/**
 * mock navigator.geolocation。
 * @param {'ok'|'deny'|'timeout'|'unavailable'} outcome
 */
function mockGeolocation(outcome) {
  const fn = vi.fn((ok, err) => {
    if (outcome === 'ok') return ok(GPS_FIX);
    const code = outcome === 'deny' ? 1 : (outcome === 'timeout' ? 3 : 2);
    return err({ code });
  });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: fn },
  });
  return fn;
}

/** mock fetch：/geo/reverse 返回 GPS 反查结果，/geo/language 返回 IP 兜底结果 */
function mockFetch({ reverse = REVERSE_ANHUI, language = null } = {}) {
  const fn = vi.fn((url) => {
    const u = String(url);
    let data = null;
    if (u.includes('/geo/reverse')) data = reverse;
    else if (u.includes('/geo/language')) data = language;
    return Promise.resolve({ ok: !!data, json: () => Promise.resolve(data) });
  });
  global.fetch = fn;
  return fn;
}

/** 模拟 APK 原生容器：Capacitor 桥就绪（jsdom 的 location.origin 不是 https://localhost，故用桥判定） */
function markNative() {
  window.Capacitor = { isNativePlatform: () => true };
}

beforeEach(() => {
  localStorage.clear();
  delete window.UserLocation;
  delete window.Capacitor;
  delete window.RadioPlayer;
  window.getApiUrl = () => API;
});

describe('网页端：不主动打扰', () => {
  it('未授权时不触发定位，直接走 IP 兜底', async () => {
    const geo = mockGeolocation('ok');
    const fetchMock = mockFetch({ language: { country: 'CN', country_name: 'China', state: 'GD', state_name: 'Guangdong' } });
    mockPermission('prompt');

    const loc = await loadUserLocation().resolve();

    expect(geo).not.toHaveBeenCalled();
    expect(loc.origin).toBe('ip');
    expect(loc.state_name).toBe('Guangdong');
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('/geo/language'))).toBe(true);
  });

  it('权限已授予时静默使用 GPS', async () => {
    const geo = mockGeolocation('ok');
    mockFetch();
    mockPermission('granted');

    const loc = await loadUserLocation().resolve();

    expect(geo).toHaveBeenCalledTimes(1);
    expect(loc.origin).toBe('gps');
    expect(loc.state_name).toBe('Anhui');
  });
});

describe('APK 原生容器：GPS 真正可用', () => {
  it('未授权也会自动定位（由原生层弹出系统授权）', async () => {
    markNative();
    const geo = mockGeolocation('ok');
    const fetchMock = mockFetch();
    mockPermission('prompt');

    const loc = await loadUserLocation().resolve();

    expect(geo).toHaveBeenCalledTimes(1);
    expect(loc.origin).toBe('gps');
    expect(loc.state_name).toBe('Anhui');
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('/geo/reverse'))).toBe(true);
  });

  it('Capacitor 桥未就绪时，window.RadioPlayer 也能识别原生容器', async () => {
    window.RadioPlayer = {};
    const geo = mockGeolocation('ok');
    mockFetch();
    mockPermission('prompt');

    const loc = await loadUserLocation().resolve();

    expect(geo).toHaveBeenCalledTimes(1);
    expect(loc.origin).toBe('gps');
  });

  it('用户拒绝授权后进入退避，不再反复请求', async () => {
    markNative();
    const geo = mockGeolocation('deny');
    mockFetch({ language: { country: 'CN', country_name: 'China', state: 'GD', state_name: 'Guangdong' } });
    mockPermission('prompt');

    const ul = loadUserLocation();
    const first = await ul.resolve();
    expect(geo).toHaveBeenCalledTimes(1);
    expect(first.origin).toBe('ip');   // 拒绝后回落到 IP

    const second = await ul.resolve();
    expect(geo).toHaveBeenCalledTimes(1);   // 退避生效，不再请求
    expect(second.origin).toBe('ip');
    // 退避记录需带失败码，页面刷新后仍能识别"拒绝授权"（24h）而非普通失败（30min）
    expect(JSON.parse(localStorage.getItem('radioRegionGpsFailTs')).code).toBe(1);
  });

  it('退避期内用户手动点"使用我的当前位置"仍然生效', async () => {
    markNative();
    const geo = mockGeolocation('deny');
    mockFetch();
    mockPermission('prompt');

    const ul = loadUserLocation();
    await ul.resolve();
    expect(geo).toHaveBeenCalledTimes(1);

    geo.mockImplementation((ok) => ok(GPS_FIX));   // 用户改为允许
    const loc = await ul.requestGps();

    expect(geo).toHaveBeenCalledTimes(2);
    expect(loc.origin).toBe('gps');
    expect(JSON.parse(localStorage.getItem('radioRegionGpsFailTs') || 'null')).toBe(null);   // 成功后清除退避
  });

  it('反查接口失败时回落 IP，且不写入 GPS 缓存', async () => {
    markNative();
    mockGeolocation('ok');
    mockFetch({ reverse: null, language: { country: 'CN', country_name: 'China', state: 'GD', state_name: 'Guangdong' } });
    mockPermission('prompt');

    const loc = await loadUserLocation().resolve();

    expect(loc.origin).toBe('ip');
    expect(localStorage.getItem('radioRegionGps')).toBe(null);
  });
});

describe('缓存与优先级', () => {
  it('GPS 结果 6 小时内命中缓存，不重复定位', async () => {
    const geo = mockGeolocation('ok');
    mockFetch();
    mockPermission('granted');
    localStorage.setItem('radioRegionGps', JSON.stringify(REVERSE_ANHUI));
    localStorage.setItem('radioRegionGpsTs', JSON.stringify(Date.now()));

    const loc = await loadUserLocation().resolve();

    expect(geo).not.toHaveBeenCalled();
    expect(loc.origin).toBe('gps');
    expect(loc.state_name).toBe('Anhui');
  });

  it('手动选择的地区优先级最高，不触发任何定位', async () => {
    const geo = mockGeolocation('ok');
    const fetchMock = mockFetch();
    mockPermission('granted');
    localStorage.setItem('radioRegionManual', JSON.stringify({
      country: 'CN', country_name: 'China', state: 'AH', state_name: 'Anhui', from: 'picker',
    }));

    const loc = await loadUserLocation().resolve();

    expect(geo).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(loc.origin).toBe('manual');
    expect(loc.state_name).toBe('Anhui');
  });
});
