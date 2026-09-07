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

const HlsHandler = {
  name: 'hls',
  canHandle(station) {
    const type = station.stream_type || '';
    const url = (station.url || '') + '|' + (station.url_resolved || '');
    return type === 'hls' || /\.m3u8(\?|$)/i.test(url);
  },
  resolve(station, config) {
    const url = station.url_resolved || station.url;
    // Native: ExoPlayer 原生支持 HLS，直连即可
    if (config.isNative) {
      return { url, platform: 'native', prefix: 'direct://' };
    }
    // Web: HLS.js 直连 + HTTP→HTTPS 自动升级
    // ⚠️ 绝对不能走代理！代理会把 .ts 分段的相对路径搞坏，
    //   导致 HLS.js 请求 http://proxy-domain/xxx.ts 而不是源站。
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
    const url = station.url_resolved || station.url;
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
    const url = station.url_resolved || station.url;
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
    const url = station.url_resolved || station.url;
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

        // —— 方案2 分流：Web 代理类结果，若该源站近期经 Render 备用出口播放成功（20min 记忆），
        //    直接改用 Render 出口，避免反复撞已知失败的主出口 ——
        if (!cfg.isNative && result && result.proxy && result.url && window.__brBestProxy) {
          const origUrl = station.url_resolved || station.url || '';
          const betterBase = window.__brBestProxy(origUrl);
          if (betterBase && betterBase !== cfg.proxyUrl) {
            result.url = betterBase + encodeURIComponent(origUrl);
          }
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
    const url = station.url_resolved || station.url || '';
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
