/**
 * BR Stream Router — 模块化流媒体路由
 * 
 * 根据电台的 streamType 选择对应的 Handler，输出统一的 playableUrl
 * 替换原来散落在 PWA 里的 getAudioUrl() 硬编码逻辑
 * 
 * 用法:
 *   const router = new StreamRouter(config);
 *   const { url, platform } = router.resolve(station);
 *   player.play(url);
 */

// ============================================================
// Handler 接口: { name, canHandle(station), resolve(station, config) }
// 返回 { url, platform }   platform: 'web' | 'native'
// ============================================================

// ============================================================
// 原生 HLS 兼容层 (v5.31.13 / code761)
//
// 背景：ExoPlayer 只按 URL「末段路径」的扩展名推断媒体类型。HLS 电台走代理后地址是
//   https://breezeradio.com.cn/proxy/audio?url=<源地址>   ← 末段是 audio，没有 .m3u8
// 会被判为 ProgressiveMediaSource，把 playlist 文本当音频解码 → UnrecognizedInputFormat
// → 所有「走代理的 HLS 电台」全部播不出声（BBC 等国外 HLS、cctv13 等国内 HLS 都中）。
//
// 两条并列修法：
//   1) 老 APK（versionCode < 761）：服务端已提供 /proxy/audio.m3u8 别名路由，
//      JS 直接下发「带 .m3u8 后缀的代理地址」；AudioInterface.buildUrl() 对
//      「已是代理地址」的 URL 原样放行 → ExoPlayer 正确识别 HLS。
//      → 不用重装 APK，热更即可覆盖全部存量设备。
//   2) 新 APK（versionCode >= 761）：原生 setCodec('HLS') 显式声明
//      application/x-mpegURL，媒体类型与 URL 后缀无关，代理/直连两条出口
//      都能正确识别，容灾降级链恢复完整。
// 取不到桥（极老 APK）时按老 APK 处理：做后缀兜底更安全。
// ============================================================
const NATIVE_HLS_MIN_CODE = 761;
const HLS_PROXY_BASE = 'https://breezeradio.com.cn/proxy/audio.m3u8?url=';

function nativeHlsSupported() {
  try {
    if (window.RadioPlayer && typeof window.RadioPlayer.getAppVersionCode === 'function') {
      return (parseInt(window.RadioPlayer.getAppVersionCode(), 10) || 0) >= NATIVE_HLS_MIN_CODE;
    }
  } catch (e) { /* 桥异常 → 按老 APK 处理 */ }
  return false;
}

// 老 APK 的 HLS 可播地址：带 .m3u8 后缀的代理地址（ExoPlayer 依此后缀识别 HLS）
// 基址按 host 分流（2026-11-06）：国外/未知 → CF 边缘 proxy.breezeradio.com.cn，
// 国内 → 腾讯主代理（见 www/proxy-config.js 的 brHlsProxyBase）。取不到分流函数时回退腾讯。
function nativeHlsProxyUrl(url) {
  var base = HLS_PROXY_BASE;
  try {
    if (typeof window.brHlsProxyBase === 'function') base = window.brHlsProxyBase(url);
  } catch (e) { /* 回退腾讯基址 */ }
  return base + encodeURIComponent(url);
}

window.__brNativeHlsSupported = nativeHlsSupported;
window.__brNativeHlsProxyUrl = nativeHlsProxyUrl;


// ============================================================
// 直连不可达的 HLS 主机（2026-09-15 实测，与 www/station-manager.js 的 DEAD_HLS_HOSTS 同步）
// a.files.bbci.co.uk 从国内直连 10.4s 超时无响应，而同属 BBC 的
// as-hls-ww-live.akamaized.net 仅 0.4s 就返回 200 → 属「该主机不可达」而非「BBC 被墙」。
// 服务端 /proxy/audio 已支持 m3u8 重写（变体流/分片全部回指代理），故这些主机改走代理，
// 由 HLS.js 直接加载代理地址。⚠️ 不要再叠加 station-hls.js 的客户端重写，否则「代理套代理」。
// ============================================================
const DEAD_HLS_HOSTS = ['a.files.bbci.co.uk'];

// 国外 HLS 源站白名单（2026-09-25 实测，腾讯云出网三出口对比）
// 这些 host 从国内直连全部可用，且 TTFB 全部最快或接近最快（radiofrance 0.20s /
// BBC 0.29s / cloudfront 0.54s / streamtheworld 0.09s / nhk 0.36s；CF Worker 无一项最快，
// streamtheworld 经 CF 反而 5.38s），故命中此名单的 HLS 台【直连优先】，
// 失败后依次降级 CF Worker → 主代理（出口链 0 → 2 → 1 → 3，见 proxy-config.js
// BR_FAILOVER.next()；Web 端降级由 station-hls.js 的 HLS 出口容灾执行，
// 原生端降级由 RadioService.getNextFallbackUrl() 执行）。
const FOREIGN_HLS_HOSTS = [
  'radiofrance.fr',
  'as-hls-ww-live.akamaized.net',
  'voa-ingest.akamaized.net',
  'stream.pbs.org',
  'euronews.com',
  'liveaudio.net',
  'streamtheworld.com',
  'cloudfront.net',
  'master.nhkworld.jp',
  'euroradio.com',
  'sky.fm',
  // BBC World Service 原生源站：语义上不是 HLS（是 MP3 流），但本白名单的作用就是
  // 「该 host 国内直连最快，走直连优先链」，故一并纳入（与 Android 端
  // AudioInterface/RadioService 的 FOREIGN_HLS_HOSTS 同步）。
  'stream.live.vc.bbcmedia.co.uk',
];

// ============================================================
// 国内可直连域名白名单（2026-09-27 收敛为 JS 侧单一真源）
// ⚠️ 必须与 Android 端 AudioInterface.DOMESTIC_DIRECT_HOSTS 逐项一致（条目相同即可，顺序无关）。
//    历史教训：这份清单曾在 AudioInterface / RadioService / station-manager.js(两处) /
//    proxy-config.js 里各写一份，改一处漏一处即造成「两端策略相反」——一端直连一端代理，
//    症状是「同一电台网页端可播、APP 无声」，v5.37.2(814) → v5.37.4(816) → v5.37.7(819)
//    连续三次同一根因，故收敛。
//    判定用 url.indexOf(substring)（与 Java 端 url.contains 语义完全一致），不解析 hostname，
//    避免两侧判定出现细微差异。
//    ⚠️ 勿再加 qingting.fm：蜻蜓 FM 不可直连，原因见 AudioInterface.DOMESTIC_DIRECT_HOSTS 注释。
// ============================================================
const DOMESTIC_DIRECT_HOSTS = [
  'neusoft.com',
  'radio.cn',
  'cri.cn',
  'rthk.hk',
  'ifeng.com',
  'breezeradio.com.cn',
  'qtfm.cn',
  'goldfm.cn',
  'cnr.cn',
  'ximalaya.com',
  'myalicdn.com',
];

function isDomesticDirectUrl(url) {
  if (!url) return false;
  return DOMESTIC_DIRECT_HOSTS.some(h => url.indexOf(h) >= 0);
}

function isDeadHlsHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return DEAD_HLS_HOSTS.some(h => host === h || host.endsWith('.' + h));
  } catch (e) {
    return false;
  }
}

function isForeignHlsHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return FOREIGN_HLS_HOSTS.some(h => host === h || host.endsWith('.' + h));
  } catch (e) {
    return false;
  }
}

// 唯一真源：station-manager.js 等其它全局脚本只通过 window.isDeadHlsHost 调用，
// 不得重复声明 DEAD_HLS_HOSTS（两个全局脚本重复声明会让后者整份文件不执行）
window.isDeadHlsHost = isDeadHlsHost;
window.isForeignHlsHost = isForeignHlsHost;
window.isDomesticDirectUrl = isDomesticDirectUrl;
window.BR_DOMESTIC_DIRECT_HOSTS = DOMESTIC_DIRECT_HOSTS;

const HlsHandler = {
  name: 'hls',
  canHandle(station) {
    const type = station.stream_type || '';
    const url = (station.url || '') + '|' + (station.url_resolved || '');
    return type === 'hls' || /\.m3u8(\?|$)/i.test(url);
  },
  resolve(station, config) {
    const url = resolveStreamUrl(station);
    if (!url) {
      return { url, platform: config.isNative ? 'native' : 'web', prefix: 'direct://' };
    }
    // Native: ExoPlayer 原生支持 HLS，但老 APK 只认 URL 后缀（见文件顶部兼容层说明）
    if (config.isNative) {
      if (!nativeHlsSupported()) {
        // 老 APK：必须下发「带 .m3u8 后缀的代理地址」，否则代理地址无后缀 → 渐进流解析必挂
        return { url: nativeHlsProxyUrl(url), platform: 'native', prefix: 'direct://', hls: true, proxy: true };
      }
      // 新 APK：原生显式声明 HLS，交给 AudioInterface.buildUrl() 统一决定代理/直连
      return { url, platform: 'native', prefix: 'direct://', hls: true };
    }
    // Web: HLS.js 直连 + HTTP→HTTPS 自动升级
    // 注：代理会把 .ts 分段的相对路径解析到代理域名下，所以默认必须直连；
    //     服务端 /proxy/audio 现已支持 m3u8 重写（把变体流/分片全部改回代理地址），
    //     因此对「主机直连不可达」的源（DEAD_HLS_HOSTS）改走代理是安全且唯一可播的路径。
    if (isDeadHlsHost(url) && config.proxyUrl) {
      var deadBase = config.proxyUrl;
      try {
        if (typeof window.brHlsProxyBase === 'function') deadBase = window.brHlsProxyBase(url);
      } catch (e) { /* 回退 config.proxyUrl */ }
      return {
        url: deadBase + encodeURIComponent(url),
        platform: 'web',
        proxy: true,
        hls: true,
      };
    }
    return {
      url: url.replace(/^http:\/\//, 'https://'),
      platform: 'web',
      proxy: false,
      hls: true,
    };
  },
};

const DirectHandler = {
  name: 'direct',
  canHandle(station) {
    const type = station.stream_type || '';
    const codec = (station.codec || '').toUpperCase();
    const url = (station.url || '') + '|' + (station.url_resolved || '');
    if (['mp3_direct', 'aac_direct', 'ogg'].includes(type)) return true;
    // codec 明确且 URL 无 HLS/Icecast 特征 → 当作 direct
    if (/AAC/.test(codec) && !/\.m3u8/i.test(url) && !/:\d{4,5}\//.test(url)) return true;
    if (/MP3/.test(codec) && !/\.m3u8/i.test(url) && !/:\d{4,5}\//.test(url)) return true;
    if (/OGG/.test(codec) && !/\.m3u8/i.test(url) && !/:\d{4,5}\//.test(url)) return true;
    return /\.(mp3|aac|ogg)(\?|$)/i.test(url);
  },
  resolve(station, config) {
    const url = resolveStreamUrl(station);
    const isHttps = url.startsWith('https://');

    // 强制走代理的域名（频率限制严重，直连会被拒）
    const forceProxyDomains = ['lhttp.qtfm.cn', 'qtfm.cn', 'live.ximalaya.com', 'sexsoundradio.com', 'live.amperwave.net'];
    const shouldForceProxy = forceProxyDomains.some(d => url.includes(d));

    // 尝试 HTTPS 升级：将 http:// 改为 https://，使更多的流可以直连
    let httpsUrl = url;
    if (!isHttps) {
      httpsUrl = 'https://' + url.substring(7);
    }

    // Native: 优先 HTTPS 直连（包括升级后的），失败再走代理
    if (config.isNative) {
      if (isHttps && !shouldForceProxy) {
        return { url, platform: 'native', prefix: 'direct://' };
      }
      // HTTP → 先尝试 HTTPS 升级直连，再走代理
      if (!isHttps && !shouldForceProxy) {
        // 返回 HTTPS 升级版 URL，标记为 direct-with-https
        return { url: httpsUrl, platform: 'native', prefix: 'direct://', httpsUpgraded: true };
      }
      // Native 模式：不在这里嵌入代理 URL，交给 Java AudioInterface.buildUrl()
      // 统一处理代理/直连/容灾，避免 JS 和 Java 双重代理导致异常
      return { url, platform: 'native', prefix: 'direct://' };
    }

    // Web: 强制代理域名 or HTTP → 优先 HTTPS 升级再走代理
    if (shouldForceProxy) {
        if (config.proxyUrl) {
            return {
                url: config.proxyUrl + encodeURIComponent(url),
                platform: 'web',
                proxy: true,
            };
        }
    }
    // Web HTTP → 尝试 HTTPS 升级直连
    if (!isHttps) {
      // 【2026-11-05 P0-2】该 host 近期有「https 升级直连失败」记录 → 直接走主代理，
      // 避免每次点播都先白失败一次升级地址（表由 player-core.js 播放 catch 记入，
      // 7 天 TTL；与 station-data.js getAudioUrl 的查表行为保持一致）。
      if (config.proxyUrl && typeof window.brShouldProxyDirect === 'function') {
        var _fbHostName = '';
        try { _fbHostName = new URL(url, location.href).hostname.toLowerCase(); } catch (eH) {}
        if (_fbHostName && window.brShouldProxyDirect(_fbHostName)) {
          return { url: config.proxyUrl + encodeURIComponent(url), platform: 'web', proxy: true };
        }
      }
      return { url: httpsUrl, platform: 'web', proxy: false, httpsUpgraded: true };
    }
    // HTTPS 且非强制代理 → 直连
    return { url, platform: 'web', proxy: false };
  },
};

const IcecastHandler = {
  name: 'icecast',
  canHandle(station) {
    const type = station.stream_type || '';
    if (type === 'icecast') return true;
    const url = station.url || '';
    return /:\d{4,5}\//.test(url) && !/\.m3u8(\?|$)/i.test(url);
  },
  resolve(station, config) {
    const url = resolveStreamUrl(station);
    const isHttps = url.startsWith('https://');

    // HTTPS 升级：将 http:// 改为 https://
    let httpsUrl = url;
    if (!isHttps) {
      httpsUrl = 'https://' + url.substring(7);
    }

    // ICEcast 通常用非标准端口(8000+), 且常为 HTTP
    // Native 模式：不嵌入代理 URL，交给 Java AudioInterface.buildUrl() 统一处理
    if (config.isNative) {
      // HTTP → 尝试 HTTPS 升级，让 Java 决定是否代理
      return { url: isHttps ? url : httpsUrl, platform: 'native', prefix: 'direct://' };
    }
    // Web 模式：HTTP → 走代理，HTTPS → 直连
    if (!isHttps && config.proxyUrl) {
      return {
        url: config.proxyUrl + encodeURIComponent(url),
        platform: 'web',
        proxy: true,
      };
    }
    if (isHttps) {
      return { url, platform: 'web', proxy: false };
    }
    if (config.proxyUrl) {
      return {
        url: config.proxyUrl + encodeURIComponent(url),
        platform: 'web',
        proxy: true,
      };
    }
    return { url, platform: 'web', proxy: false };
  },
};

const ProxyHandler = {
  name: 'proxy',
  canHandle() {
    return true; // 兜底
  },
  resolve(station, config) {
    const url = resolveStreamUrl(station);
    // Native 模式：不嵌入代理 URL，交给 Java AudioInterface.buildUrl() 统一处理
    if (config.isNative) {
      return { url, platform: 'native', prefix: 'direct://' };
    }
    // Web 模式
    if (config.proxyUrl) {
      return {
        url: config.proxyUrl + encodeURIComponent(url),
        platform: 'web',
        proxy: true,
      };
    }
    return { url, platform: 'web', proxy: false };
  },
};

// ============================================================
// StreamRouter
// ============================================================

// 云端代理配置（与备份版 getAudioUrl() 行为一致）
// 放在文件顶部，确保 createRouter 执行前已定义
window.RadioConfig = window.RadioConfig || {
  cloudProxyUrl: 'https://breezeradio.com.cn/proxy/audio?url=',
};

const handlers = [HlsHandler, DirectHandler, IcecastHandler, ProxyHandler];

function createRouter(config) {
  const cfg = {
    isNative: !!(window.Capacitor && window.RadioPlayer),
    // Web 和 Native 统一使用云端代理（避免本地服务器无法访问境外流）
    proxyUrl: (window.Capacitor && window.RadioPlayer)
      ? (window.RadioConfig.cloudProxyUrl || '')
      : (window.RadioConfig.cloudProxyUrl || 'https://breezeradio.com.cn/proxy/audio?url='),
    ...config,
  };

  function resolve(station) {
    for (const handler of handlers) {
      if (handler.canHandle(station)) {
        const result = handler.resolve(station, cfg);

        // ExoPlayer URL 编码 — 始终添加 exoplayer:// 前缀（即使 prefix 为空）
        // 确保所有 native 模式播放都经过 ExoPlayer 而非 WebView <audio>
        if (cfg.isNative) {
          result.url = 'exoplayer://' + (result.prefix || '') + result.url;
        }

        if (cfg.debug) {
          console.log(
            `[Router] ${station.name} → ${handler.name} → ${result.url.substring(0, 80)}...`
          );
        }

        return result;
      }
    }
    // 不应该到这里，但兜底
    const url = resolveStreamUrl(station) || '';
    return { url, platform: 'web', proxy: false };
  }

  function detectType(url) {
    if (!url) return 'generic';
    if (url.includes('.m3u8')) return 'hls';
    if (url.includes('.mp3') && !url.includes('.m3u8')) return 'mp3_direct';
    if (url.includes('.aac')) return 'aac_direct';
    if (/:\d{4,5}\//.test(url)) return 'icecast';
    if (url.includes('.ogg') || url.includes('.opus')) return 'ogg';
    return 'generic';
  }

  return { resolve, detectType, handlers, config: cfg };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createRouter, HlsHandler, DirectHandler, IcecastHandler, ProxyHandler };
}

// 暴露到全局，供 index.html 的 getAudioUrl() 使用
window.createRouter = createRouter;
window.StreamRouter = { createRouter, HlsHandler, DirectHandler, IcecastHandler, ProxyHandler };

// 【1285 播放修复】getPlaybackUrl 原在 cache-system.js（离线缓存功能，已随 5.2.3 审核合规删除），
// 但它是播放链路（modules/player-core.js playStation）唯一的 URL 解析器——误删后首次点击电台
// 只填 mini 播放栏、无法起播。现随 StreamRouter 移至本文件。
// 返回：实时流 URL 字符串（原生容器为 exoplayer:// 前缀，由调用方判断）；无有效地址返回 ''。
async function getPlaybackUrl(station) {
  var resolved = createRouter().resolve(station);
  return (resolved && resolved.url) || '';
}
window.getPlaybackUrl = getPlaybackUrl;
