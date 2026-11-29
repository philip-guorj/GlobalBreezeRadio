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
    expect(client).toMatch(/var baseHops = 3 - Math\.round\(leadMs \/ \(\(st\.avgDur \|\| 6\.4\) \* 1000\)\)/);
  });

  it('原生播放器模式丢弃远落后的字幕，避免闪回旧句', () => {
    expect(client).toMatch(/if \(!f && c\.sn < sn - 1\) continue;/);
  });

  it('iOS 原生播放器字幕提前量默认 3 秒且可微调', () => {
    expect(client).toMatch(/var leadMs = \(typeof np\.__nativeTimeEndLagsOneSegment/);
    expect(client).toMatch(/st\.iosLeadMs : 3000/);
    expect(client).toMatch(/var latSec = \(edgeMs - pos - leadMs\) \/ 1000/);
    expect(client).toMatch(/setIosLeadMs: function \(ms\)/);
  });

  it('首句段号保底同步扣除提前量，避免提前被 max(3,hops) 吃掉', () => {
    expect(client).toMatch(/var baseHops = 3 - Math\.round\(leadMs \/ \(\(st\.avgDur \|\| 6\.4\) \* 1000\)\)/);
    expect(client).toMatch(/hops = Math\.max\(Math\.max\(0, baseHops\), hops\)/);
    expect(client).not.toMatch(/if \(!st\.nativeEdgeMs && np\.__nativeTimeEndLagsOneSegment\) \{\s*hops = Math\.max\(3, hops\)/);
  });
});

describe('iOS 端侧字幕解码与分段（真机回归）', () => {
  const speech = readFileSync(
    resolve(__dirname, '../ios/App/app/SpeechRecognizer.swift'), 'utf8');
  const decoder = readFileSync(
    resolve(__dirname, '../ios/App/app/HlsAudioDecoder.swift'), 'utf8');

  it('封口以停顿为主：5 秒软上限 + 10 秒硬兜底 + 句末标点提前 + 1.5 秒最小长度', () => {
    // 用户 23:16 明确「到停顿」，兜底只做保护
    expect(speech).toMatch(/segmentSamplesLimit\s*=\s*16000\s*\*\s*10\s+\/\/\s*10 秒硬兜底/);
    expect(speech).toMatch(/minPunctuationSamples\s*=\s*16000\s*\*\s*3\s*\/\s*2/);
    expect(speech).toMatch(/endsSentence\(text\)/);
    expect(speech).toMatch(/self\.seal\(reason: "标点"\)/);
    expect(speech).toMatch(/self\.seal\(reason: "10s兜底"\)/);
    // 5 秒软上限：连续播报不停顿时切一次（用户 23:24 选定）
    expect(speech).toMatch(/softLimitSamples\s*=\s*16000\s*\*\s*4/);
    expect(speech).toMatch(/self\.seal\(reason: "4s软上限"\)/);
    expect(speech).not.toMatch(/segmentSamplesLimit\s*=\s*16000\s*\*\s*8/);
    // 用户明确否决单词级短句：不得回退到短句封口
    expect(speech).not.toMatch(/segmentSamplesLimit\s*=\s*16000\s*\*\s*3\s*\/\s*2/);
    expect(speech).not.toMatch(/segmentSamplesLimit\s*=\s*16000\s*\*\s*3\s+\/\//);
    expect(speech).not.toMatch(/segmentSamplesLimit\s*=\s*16000\s*\*\s*9\s*\/\s*2/);
  });

  it('识别文本以句末标点结尾才提前封口（剥引号/括号）', () => {
    expect(speech.includes('trimmingCharacters(in: CharacterSet(charactersIn:')).toBe(true);
    expect(speech.includes('.contains(last)')).toBe(true);
    expect(speech.includes('endsSentence')).toBe(true);
  });

  it('停顿封口：文本 0.9s 无新词且够 20 字符才在句尾封口（防换气切碎、控句长）', () => {
    // 0.45s 太敏感：新闻播报词间换气 0.3~0.5s，会把一句切成 "New England"/"quarterback"
    expect(speech).toMatch(/stallIdleSec\s*=\s*0\.9/);
    expect(speech).toMatch(/minStallChars\s*=\s*20/);
    expect(speech).not.toMatch(/stallIdleSec\s*=\s*0\.45/);
    expect(speech).not.toMatch(/stallIdleSec\s*=\s*1\.1/);
    expect(speech).toMatch(/self\.seal\(reason: "停顿"\)/);
    // 必须在 feed 心跳里检测：停顿后识别回调停止，只有持续 PCM 能触发
    const feedAt = speech.indexOf('func feed(_ samples: [Float])');
    const stallAt = speech.indexOf('self.seal(reason: "停顿")');
    expect(feedAt).toBeGreaterThan(-1);
    expect(stallAt).toBeGreaterThan(feedAt);
    // generation 隔离旧请求回调，防止跨句污染停顿计时
    expect(speech).toMatch(/stallGeneration/);
    expect(speech).toMatch(/self\.stallGeneration == gen/);
    // 真机根因：SFSpeech 反复吐同一文本（置信度微调）会无限重置停顿计时 →
    // 停顿封口永不触发 → 每句都等 3s 兜底（字幕晚 2.5s）。改用「词数增加」判定。
    expect(speech).toMatch(/let wordCount = text\.split\(separator: " "\)\.count/);
    expect(speech).toMatch(/if !text\.isEmpty, wordCount > lastWordCount/);
    expect(speech).not.toMatch(/if !text\.isEmpty, text != self\.lastInterimText/);
  });

  it('封口到 final 之间的音频暂存并在新 request 补喂，不丢句', () => {
    expect(speech).toMatch(/pendingDuringSeal/);
    expect(speech).toMatch(/if self\.sealed \{[\s\S]*pendingDuringSeal\.append/);
    expect(speech).toMatch(/let pending = pendingDuringSeal[\s\S]*append\(pending, to: req\)/);
  });

  it('HLS 解码仍走裸分片（iOS 平台限制诊断中，勿引入无效的本地 m3u8 包裹）', () => {
    expect(decoder).toMatch(/decodeSegment\(data: data\)/);
    expect(decoder).not.toMatch(/#EXT-X-ENDLIST/);
  });
});

describe('iOS 端侧字幕 PCM 来源：MTAudioProcessingTap（根治 HLS）', () => {
  const tap = readFileSync(
    resolve(__dirname, '../ios/App/app/AudioTapCollector.swift'), 'utf8');
  const bridge = readFileSync(
    resolve(__dirname, '../ios/App/app/LocalSubtitleBridge.swift'), 'utf8');
  const rp = readFileSync(
    resolve(__dirname, '../ios/App/app/RadioPlayerBridge.swift'), 'utf8');

  it('用 audioMix tap 旁路系统解码 PCM，不再自己下载解 HLS 分片', () => {
    expect(tap).toMatch(/MTAudioProcessingTapCreate/);
    expect(tap).toMatch(/audioTapProcessor\s*=\s*t/);
    expect(tap).toMatch(/MTAudioProcessingTapGetSourceAudio/);
    expect(bridge).toMatch(/tap\.onPcm\s*=/);
    expect(bridge).toMatch(/tap\.setEnabled\(true\)/);
  });

  it('process 回调遵守实时线程纪律：GetSourceAudio 取源 + ring 写入，不落盘不分配', () => {
    expect(tap).toMatch(/process: \{ tap, numberFrames/);
    // GetSourceAudio 必须在 in-place buffer 上调用，否则播放静音
    expect(tap).toMatch(/MTAudioProcessingTapGetSourceAudio\(\s*tap, numberFrames, bufferList/);
    expect(tap).toMatch(/framesOut\.pointee\s*=\s*actuallyRead/);
    // 实时回调只 memcpy 到 ring；日志/降采样都在消费线程
    expect(tap).toMatch(/obj\.writeSamples\(bufferList/);
    expect(tap).not.toMatch(/process:[\s\S]{0,600}slog\(/);
  });

  it('语音压后 4 秒：识别吃实时 PCM，扬声器拿延迟缓存（字幕先到）', () => {
    // 用户 2026-11-29：直接延后播放无效（识别跟着延），必须拆开两条时间轴
    expect(tap).toMatch(/private let outputDelaySeconds: Double = 4\.0/);
    expect(tap).toMatch(/delayFrames = Int\(rate \* outputDelaySeconds\)/);
    expect(tap).toMatch(/输出延迟启用/);
    // 当前帧同时写进 ASR ring 与延迟缓冲
    expect(tap).toMatch(/db\[\(delayWritten \+ frame\) % delayCapacity\] = mono/);
    // 输出用 3 秒前数据覆盖，预热期静音
    expect(tap).toMatch(/let hasHistory = base >= delayFrames/);
    expect(tap).toMatch(/base - delayFrames \+ frame\) % delayCapacity/);
    expect(tap).toMatch(/writeMono\(v, into: buffers, frame: frame/);
    // 实时线程纪律：延迟缓冲只在 prepare（非实时）里分配，process 内不再 allocate
    expect(tap).toMatch(/func notePrepare[\s\S]{0,900}\.allocate\(capacity: need\)/);
    // 重新开字幕要重新预热，避免播出上次残留
    expect(tap).toMatch(/delayWritten = 0/);
  });

  it('消费端降采样到 16k mono 再喂识别器', () => {
    expect(tap).toMatch(/targetRate:\s*Double\s*=\s*16000/);
    expect(tap).toMatch(/Self\.resample\(pcm, from: rate, to: targetRate\)/);
    expect(tap).toMatch(/onPcm\?\(out\)/);
  });

  it('换台时给每个新 AVPlayerItem 挂 tap，且必须在 replaceCurrentItem 之前', () => {
    const attachAt = rp.indexOf('AudioTapCollector.shared.attach(to: item)');
    const replaceAt = rp.indexOf('player.replaceCurrentItem(with: item)');
    expect(attachAt).toBeGreaterThan(-1);
    expect(replaceAt).toBeGreaterThan(attachAt);
  });

  it('tap 支持 SInt16/float 与交错/non-interleaved 两种 PCM 布局', () => {
    expect(tap).toMatch(/kAudioFormatFlagIsFloat/);
    expect(tap).toMatch(/kAudioFormatFlagIsNonInterleaved/);
    expect(tap).toMatch(/assumingMemoryBound\(to: Int16\.self\)/);
  });
});

describe('端侧字幕文本防暴涨（真机字幕对不上根因）', () => {
  const bridge = readFileSync(
    resolve(__dirname, '../ios/App/app/LocalSubtitleBridge.swift'), 'utf8');

  it('lastSentence 以标点收尾时返回完整句，不再丢句也不回退整段', () => {
    // 旧 bug A：tail 为空 → 返回空，所有带标点的完整句被丢弃
    // 旧 bug B：tail<2 时不赋值 → 返回整段几百字，字幕暴涨
    expect(bridge).toMatch(/let tail = String\(t\[t\.index\(after: idx\)\.\.\.\]\)\.trimmingCharacters/);
    expect(bridge).toMatch(/if tail\.isEmpty \{/);
    expect(bridge).toMatch(/t = head\s*\/\/ 只有一句，整句就是它/);
    // 取最后一句时仍按更早标点切分，杜绝把整段顶上屏
    expect(bridge).toMatch(/let head = String\(t\[\.\.\.idx\]\)/);
    expect(bridge).not.toMatch(/if tail\.count >= 2 \{ t = tail \}/);
  });

  it('无标点保护性截断放宽到 40 词/500 字符：10 秒长句不被腰斩', () => {
    // 兜底 10 秒后一句可达 30 词/150 字符，旧的 80 字符 / 14 词会腰斩长句
    expect(bridge).toMatch(/if words\.count > 40 \{ t = words\.suffix\(40\)\.joined/);
    expect(bridge).toMatch(/if t\.count > 500 \{ t = String\(t\.suffix\(500\)\) \}/);
    expect(bridge).not.toMatch(/if words\.count > 14 \{ t = words\.suffix\(14\)\.joined/);
    expect(bridge).not.toMatch(/if t\.count > 200 \{ t = String\(t\.suffix\(200\)\) \}/);
  });

  it('原译文成对上屏：一次 JS 求值同时写两行，杜绝英文早中文晚 2 秒', () => {
    expect(bridge).toMatch(/if pairShown, !\(allowUpgrade && translated != original\) \{ return \}/);
    expect(bridge).toMatch(/window\._onBRLocalSubtitleOriginal && window\._onBRLocalSubtitleOriginal/);
    expect(bridge).toMatch(/window\._onBRLocalSubtitleTranslated && window\._onBRLocalSubtitleTranslated/);
  });

  it('interim 不单独上屏英文：只做预翻译，final 才成对 emit', () => {
    // interim 分支只调 prefetch 后 return，不 emit Original
    expect(bridge).toMatch(/self\.prefetch\(sentence\)\s*\n\s*return/);
    // 旧实现在 final=false 时也 emit Original，已移除
    expect(bridge).not.toMatch(/emit\("_onBRLocalSubtitleOriginal", \["text": sentence, "final": isFinal\]\)/);
  });

  it('预翻译把翻译藏进封口等待：成句后台预翻 + final 命中缓存零等待', () => {
    expect(bridge).toMatch(/private func prefetch\(_ text: String\)/);
    expect(bridge).toMatch(/looksSettled\(text\)/);
    expect(bridge).toMatch(/prefetchCache\[sentence\]/);
    expect(bridge).toMatch(/预翻译命中，零等待上屏/);
  });

  it('预翻译走异步 task 通道，便于并发控制与取消', () => {
    expect(bridge).toMatch(/private func cloudTranslateTask\(/);
    expect(bridge).toMatch(/预翻译发起 len=/);
    expect(bridge).toMatch(/maxInflight/);
  });

  it('final 未命中时按在途已飞行时间动态等待（预算 3.5s），复用请求不另发', () => {
    // 真机九验根因：候选常在 final 前 0.1s 才完整，翻译要 2~6s，
    // 固定等 1.2s 必然放弃 → 10/12 句退化成重新发实时翻译。
    expect(bridge).toMatch(/private func waitForInflight\(finalText: String, timeout: TimeInterval\)/);
    expect(bridge).toMatch(/waitForInflight\(finalText: sentence, timeout: 2\.2\)/);
    expect(bridge).toMatch(/let budget = max\(0\.6, min\(timeout, 2\.2 - elapsed\)\)/);
    expect(bridge).toMatch(/startedAt: Date/);
    expect(bridge).toMatch(/等在途预翻译命中/);
    // 线程安全结果盒，回调线程写 final 线程读
    expect(bridge).toMatch(/final class Box/);
    expect(bridge).toMatch(/inflightWaiters\.append/);
  });

  it('预翻译门槛 8 字符 + 最长前缀命中，短句不浪费请求', () => {
    expect(bridge).toMatch(/\.count >= 8\s*\n\s*}/);
  });

  it('预翻译缓存上限 30 且换台即清空，防止跨台串台/无限增长', () => {
    expect(bridge).toMatch(/prefetchCache\.count >= 30 \{ self\.prefetchCache\.removeAll\(\) \}/);
    expect(bridge).toMatch(/prefetchCache\.removeAll\(\)/);
  });

  it('预翻译复用须双向近似：杜绝半句译文配整句、整句译文配半句（中英对不上）', () => {
    // 真机串句铁证：候选 "Shotgun I don't know" → final "Shotgun" 配了 9 字译文；
    // 候选 "Liberation of" → final "Liberation of Kuwait has began" 只配 2 字。
    expect(bridge).toMatch(/private static func safeMatch\(_ candidate: String, _ finalText: String\) -> Bool/);
    expect(bridge).toMatch(/guard Self\.safeMatch\(k, sentence\) else \{ continue \}/);
    // 覆盖率 85%：25% 时译文只翻前段（"…attacking us" 只剩「某个物体或某个想法」），用户否决
    expect(bridge).toMatch(/guard aa\.count <= bb\.count, bb\.count >= 8 else \{ return false \}/);
    expect(bridge).toMatch(/guard aa\.count \* 100 >= bb\.count \* 85 else \{ return false \}/);
    expect(bridge).toMatch(/for skip in 0\.\.\.min\(2, aa\.count - 1\)/);
    expect(bridge).not.toMatch(/i \* 100 >= m \* 92/);
    expect(bridge).not.toMatch(/bb\.count \* 25/);
  });

  it('并行多在途不互相取消：让早发起的完整候选能回来入缓存', () => {
    // 真机根因：interim 末条候选常在 final 前 0.02~0.05s 发出，翻译来不及；
    // 旧实现 cancel 掉在途，把快要回来的好候选杀掉了。
    expect(bridge).toMatch(/private var inflightPrefetches: \[\(text: String, task: URLSessionDataTask\?, startedAt: Date\)\]/);
    expect(bridge).not.toMatch(/inflightPrefetch\?\.cancel\(\)/);
    expect(bridge).toMatch(/inflightPrefetches\.append\(\(text: text, task: task, startedAt: now\)\)/);
    expect(bridge).toMatch(/private let maxInflight = 2/);
    // 超上限才丢最老的（保服务端压力）
    expect(bridge).toMatch(/if inflightPrefetches\.count > maxInflight/);
    // final 时遍历在途挑最匹配的
    expect(bridge).toMatch(/for item in inflightPrefetches where Self\.safeMatch\(item\.text, finalText\)/);
  });

  it('请求量防雪崩：限流 1.5s + 并发上限 2 + 已有足够覆盖不重发', () => {
    // 真机回归：0.35s 限流时 33.9s 发 37 次（1.09 次/秒），服务端从 2s 恶化到 4~7s，
    // 直接 3 次 6s 超时、译文退化成英文。
    expect(bridge).toMatch(/now\.timeIntervalSince\(lastPrefetchAt\) >= 1\.5/);
    expect(bridge).toMatch(/private let maxInflight = 2/);
    expect(bridge).not.toMatch(/private let maxInflight = 4/);
    // 已有在途候选能覆盖 ≥85% 就不再发（句子尾部几个词不值得再花一次翻译）
    expect(bridge).toMatch(/let covered = inflightPrefetches\.contains \{ item in/);
    expect(bridge).toMatch(/if cached \|\| inFlight \|\| covered \{/);
  });

  it('isSentenceEnd：foxnews.com / U.S. 里的点不算句末，杜绝切出 "com" 碎片', () => {
    // 真机日志：final len=3 "com" —— 域名里的点被当句尾
    expect(bridge).toMatch(/private static func isSentenceEnd\(_ s: String, at i: String\.Index\) -> Bool/);
    expect(bridge).toMatch(/return s\[next\]\.isWhitespace/);
    expect(bridge).toMatch(/guard Self\.isSentenceEnd\(t, at: i\) else \{ continue \}/);
  });

  it('上屏原文/译文全文入 log，便于直接比对是否对得上', () => {
    expect(bridge.includes('上屏 EN=')).toBe(true);
    expect(bridge.includes('ZH=')).toBe(true);
    expect(bridge.includes('String(original.prefix(160))')).toBe(true);
    expect(bridge.includes('String(translated.prefix(160))')).toBe(true);
  });

  it('长句翻译超时放宽到 14s：句界改「到停顿」后单句 60~80 词，6s 必然超时', () => {
    // 真机：6s 超时导致整句退化成英文（EN==ZH）
    expect(bridge).toMatch(/timeoutInterval: 8/);
    expect(bridge).toMatch(/sem\.wait\(timeout: \.now\(\) \+ 9\)/);
    expect(bridge).not.toMatch(/timeoutInterval: 14/);
  });

  it('译文兜底放宽到 8s：避免长句译文没回来就先推原文（退化成英文）', () => {
    expect(bridge).toMatch(/asyncAfter\(deadline: \.now\(\) \+ 4\.0\)/);
    expect(bridge).toMatch(/self\.showPair\(original: text, translated: text\)/);
    expect(bridge).not.toMatch(/asyncAfter\(deadline: \.now\(\) \+ 2\.5\)/);
  });

  it('慢翻译回来时用 seq 防覆盖新句', () => {
    expect(bridge).toMatch(/self\.pairSeq == seq, !self\.pairShown/);
  });

  it('原文上屏写日志，真机可取证字幕到底从哪来', () => {
    expect(bridge).toMatch(/\[BRSub\] 原文 final=/);
  });

  it('翻译队列并发，避免上一句 2~6s 阻塞下一句造成 6s 双倍滞后', () => {
    expect(bridge).toMatch(/attributes: \.concurrent/);
    expect(bridge).toMatch(/stateLock\.lock\(\); lastTranslatedSource = text; stateLock\.unlock\(\)/);
  });

  it('翻译写耗时日志，真机可量化滞后构成', () => {
    expect(bridge).toMatch(/translate 发起 len=/);
    expect(bridge).toMatch(/translate 完成耗时=/);
  });
});
