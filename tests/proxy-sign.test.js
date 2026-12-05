/**
 * 代理签名（防盗链）前端回归测试。
 *
 * 覆盖两处最容易静默出错的契约：
 *  1. proxy-sign：未命中返回空串（调用方拼裸 URL，服务端走来源白名单）；
 *     fetch 成功后有缓存才能同步拼出签名。
 *  2. _unwrapProxyUrl 不能把 &sig= 混进源站 URL（否则出口降级链全废）。
 *
 * 注：原 live-listeners（台卡在听人数）用例已随该功能下线一并移除。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

function makeCtx(extra) {
  const store = {};
  const ctx = {
    document: {
      visibilityState: 'visible',
      getElementById: () => null,
      querySelectorAll: () => [],
    },
    navigator: { userAgent: 'vitest' },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    fetch: () => Promise.reject(new Error('no network in test')),
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    encodeURIComponent,
    decodeURIComponent,
    // 生产形态：完整 base（相对路径会被 replace 成空串而早退）
    getApiUrl: () => 'https://breezeradio.com.cn/api/v1',
    Date,
    JSON,
    Math,
    Object,
  };
  ctx.window = ctx;
  Object.assign(ctx, extra || {});
  ctx.window = ctx;
  return ctx;
}

function loadSig(extra) {
  const ctx = makeCtx(extra);
  vm.createContext(ctx);
  vm.runInContext(read('www/proxy-sign.js'), ctx);
  return { S: ctx.window._BRProxySig, ctx };
}

const flush = () => new Promise((r) => setTimeout(r, 30));

describe('proxy-sign', () => {
  it('未命中返回空串，调用方据此拼裸 URL', () => {
    const { S } = loadSig();
    expect(S.get('https://example.com/a.mp3')).toBe('');
  });

  it('fetch 成功后有缓存，能同步拼出签名', async () => {
    const url = 'https://ice2.somafm.com/groovesalad-128-mp3';
    const { S } = loadSig({
      resolveStreamUrl: () => url,
      fetch: () => Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: { [url]: 'abc123' } }),
      }),
    });
    S.prefetch([{ url }], 5);
    await flush();
    expect(S.get(url)).toBe('abc123');
  });
});

describe('_unwrapProxyUrl 不能把 &sig 混进源站 URL', () => {
  it('剥掉尾部签名后还原出干净的源站地址', () => {
    const src = read('www/proxy-config.js');
    const start = src.indexOf('function _unwrapProxyUrl(cur)');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('\n    }', start);
    const fnSrc = src.slice(start, end + 6);

    const ctx = makeCtx();
    vm.createContext(ctx);
    vm.runInContext(fnSrc + '\nwindow.__u = _unwrapProxyUrl;', ctx);

    const orig = 'https://ice2.somafm.com/groovesalad-128-mp3';
    const withSig = 'https://breezeradio.com.cn/proxy/audio?url='
      + encodeURIComponent(orig) + '&sig=deadbeef';
    expect(ctx.window.__u(withSig)).toBe(orig);
    expect(ctx.window.__u(orig)).toBe(orig);
  });
});
