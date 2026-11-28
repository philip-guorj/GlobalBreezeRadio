/**
 * iOS 端侧字幕 JS shim 协议防回归测试。
 *
 * shim 源码唯一真源是 LocalSubtitleBridge.swift 里的 jsShim（Swift 多行字符串），
 * 测试直接抽取它执行，避免复制一份导致漂移。
 * 重点守住两个真实踩过的坑：
 *   1) shim 不能覆盖 www/subtitle-client.js 定义的 _onBRLocalSubtitleState；
 *   2) getState() 必须由原生经 __brNativeLocalState 回填，而不是永远 idle。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const swift = readFileSync(
  resolve(__dirname, '../ios/App/app/LocalSubtitleBridge.swift'), 'utf8');

const match = swift.match(/private static var jsShim: String \{\s*"""\r?\n([\s\S]*?)\r?\n\s*"""\s*\}/);
if (!match) throw new Error('未能在 LocalSubtitleBridge.swift 中定位 jsShim');
const shim = match[1].replaceAll('\\(handlerName)', 'brLocalSubtitle');

function makeWindow() {
  const posted = [];
  const win = {
    webkit: {
      messageHandlers: {
        brLocalSubtitle: { postMessage: (s) => posted.push(JSON.parse(s)) },
      },
    },
    _onBRLocalSubtitleState: () => {}, // 前端 subtitle-client.js 会定义它
  };
  const ctx = { window: win, JSON };
  vm.createContext(ctx);
  vm.runInContext(shim, ctx);
  return { win, posted };
}

describe('iOS BRLocalSubtitle shim', () => {
  it('暴露前端所需的 5 个方法且 isSupported=true', () => {
    const { win } = makeWindow();
    const b = win.BRLocalSubtitle;
    expect(b.__brNativeLocal).toBe(true);
    expect(b.isSupported()).toBe(true);
    for (const m of ['start', 'begin', 'stop', 'getState']) {
      expect(typeof b[m]).toBe('function');
    }
  });

  it('不覆盖前端定义的 _onBRLocalSubtitleState', () => {
    const before = makeWindow();
    const spy = () => {};
    before.win._onBRLocalSubtitleState = spy;
    // 再次注入（整页刷新 / 补注入）也必须保留前端回调
    const ctx = { window: before.win, JSON };
    vm.createContext(ctx);
    vm.runInContext(shim, ctx);
    expect(before.win._onBRLocalSubtitleState).toBe(spy);
  });

  it('start/begin/stop 经 messageHandler 发正确 cmd 与参数', () => {
    const { win, posted } = makeWindow();
    win.BRLocalSubtitle.start('en-US', 'zh-CN');
    win.BRLocalSubtitle.begin();
    win.BRLocalSubtitle.stop();
    expect(posted).toEqual([
      { cmd: 'start', src: 'en-US', dst: 'zh-CN' },
      { cmd: 'begin' },
      { cmd: 'stop' },
    ]);
  });

  it('getState 由 __brNativeLocalState 回填', () => {
    const { win } = makeWindow();
    expect(win.BRLocalSubtitle.getState()).toBe('idle');
    win.__brNativeLocalState({ state: 'active', detail: '' });
    expect(win.BRLocalSubtitle.getState()).toBe('active');
    win.__brNativeLocalState({ state: 'ready', detail: 'en-US' });
    expect(win.BRLocalSubtitle.getState()).toBe('ready');
  });
});

describe('端侧字幕 unsupported 提示的平台适配', () => {
  const i18n = readFileSync(resolve(__dirname, '../www/i18n-manager.js'), 'utf8');
  const client = readFileSync(resolve(__dirname, '../www/subtitle-client.js'), 'utf8');

  it('unsupported 文案不再写死 Android 平台要求', () => {
    const zh = i18n.match(/subtitleLocalUnsupported:\s*'([^']*)'/g) || [];
    expect(zh.length).toBeGreaterThan(0);
    for (const line of zh) {
      expect(line).not.toMatch(/Android/i);
    }
  });

  it('新增 iOS 语音识别未授权提示（中英）', () => {
    expect(i18n).toMatch(/subtitleLocalAuthDenied:\s*'[^']*语音识别[^']*'/);
    expect(i18n).toMatch(/subtitleLocalAuthDenied:\s*'[^']*Speech Recognition[^']*'/);
  });

  it('前端按 detail=auth denied/未授权 走授权提示分支', () => {
    expect(client).toMatch(/authDenied\s*=\s*\/auth denied\|未授权/);
    expect(client).toMatch(/t\('subtitleLocalAuthDenied'/);
  });

  it('新增「端侧引擎暂时不可用」文案（中英）', () => {
    expect(i18n).toMatch(/subtitleLocalEngineBusy:\s*'[^']*端侧字幕引擎暂时不可用[^']*'/);
    expect(i18n).toMatch(/subtitleLocalEngineBusy:\s*'[^']*engine temporarily unavailable[^']*'/);
  });

  it('session error / recognizer 初始化失败不再误报设备不支持', () => {
    expect(client).toMatch(/engineBusy\s*=\s*\/session error\|recognizer\|识别会话\|引擎/);
    expect(client).toMatch(/t\('subtitleLocalEngineBusy'/);
  });
});

describe('云端字幕失败不再无限转圈', () => {
  const i18n = readFileSync(resolve(__dirname, '../www/i18n-manager.js'), 'utf8');
  const client = readFileSync(resolve(__dirname, '../www/subtitle-client.js'), 'utf8');

  it('新增「字幕服务暂时不可用」文案（中英）', () => {
    expect(i18n).toMatch(/subtitleServiceBusy:\s*'[^']*字幕服务暂时不可用[^']*'/);
    expect(i18n).toMatch(/subtitleServiceBusy:\s*'[^']*temporarily unavailable[^']*'/);
  });

  it('supported:false 按 reason 区分永久/临时失败', () => {
    expect(client).toMatch(/origin_not_allowed\|missing_url\|url_not_allowed\|no_segments/);
    expect(client).toMatch(/playlist_failed\|internal/);
    expect(client).toMatch(/transient\s*\?\s*12\s*:\s*3/);
  });

  it('有云端字幕首字超时 watchdog 并在首句上屏时清除', () => {
    expect(client).toMatch(/_firstCaptionTimer/);
    expect(client).toMatch(/_firstCaptionTimer\s*=\s*setTimeout/);
    expect(client).toMatch(/if \(_firstCaptionTimer\) \{ clearTimeout\(_firstCaptionTimer\); _firstCaptionTimer = 0; \}/);
  });
});

describe('iOS 原生播放器字幕对齐', () => {
  const client = readFileSync(resolve(__dirname, '../www/subtitle-client.js'), 'utf8');
  const rp = readFileSync(resolve(__dirname, '../ios/App/app/RadioPlayerBridge.swift'), 'utf8');

  it('iOS 桥暴露与 Android 同名的播放位置/时长接口', () => {
    expect(rp).toMatch(/RP\.getPlaybackPositionMs\s*=/);
    expect(rp).toMatch(/RP\.getPlaybackDurationMs\s*=/);
    expect(rp).toMatch(/addPeriodicTimeObserver/);
    expect(rp).toMatch(/seekableTimeRanges/);
    expect(rp).toMatch(/loadedTimeRanges/);
    expect(rp).toMatch(/loaded:\\\(loadedMs\)/);
    expect(rp).toMatch(/__nativeTimeEndLagsOneSegment\s*=\s*true/);
  });

  it('优先用 loadedEnd 反推 sn，只有退回 seekableEnd 才补一段', () => {
    expect(client).toMatch(/usingLoaded\s*=\s*\(typeof nativeTime\.loaded === 'number' && nativeTime\.loaded > pos\)/);
    expect(client).toMatch(/edgeMs\s*=\s*usingLoaded \? nativeTime\.loaded : dur/);
    expect(client).toMatch(/edgeCorrection\s*=\s*\(!usingLoaded && np\.__nativeTimeEndLagsOneSegment\)\s*\?\s*1\s*:\s*0/);
    expect(client).toMatch(/Math\.round\(latSec \/ \(st\.avgDur \|\| 6\.4\)\) \+ edgeCorrection/);
    expect(client).toMatch(/st\.snOffset = hops;/);
    expect(client).toMatch(/nativeTime\.loaded === \(st\.nativeEdgeMs \|\| 0\)/);
    expect(client).toMatch(/st\.nativeEdgeMs = nativeTime\.loaded/);
    expect(client).toMatch(/Math\.max\(3, hops\)/);
  });

  it('原生播放器模式丢弃远落后的字幕，避免闪回旧句', () => {
    expect(client).toMatch(/if \(!f && c\.sn < sn - 1\) continue;/);
  });
});
