/**
 * BR Service Worker v2 — APP 壳离线缓存 + 弱网秒开
 * 
 * 策略：
 *   安装时预缓存 APP 外壳（HTML / JS / CSS / manifest）→ 二次打开秒开
 *   静态资源（JS/CSS）→ stale-while-revalidate：先用缓存立即返回，后台更新
 *   HTML → network-first：优先网络，失败时返回缓存（SPA 支持）
 *   离线时自动从缓存中提供 APP 外壳
 * 
 * 缓存名称格式：br-cache-v{version}
 * 更新方式：版本号 + activate 时清理旧缓存
 */

const CACHE_VERSION = 404;
const CACHE_NAME = 'br-app-v' + CACHE_VERSION;
// 台标/封面图片独立缓存（cache-first，弱网/重复浏览秒出）
const IMAGE_CACHE_NAME = 'br-images-v' + CACHE_VERSION;

// APP 外壳 — 预缓存核心资源：首次安装后二次打开即秒开/可离线启动
// 注意：页面脚本引用带 ?v= 版本参数，预缓存用不带参数的同名文件，
//       运行时通过"去 query 变体匹配"命中（见 fetch 处理）
const PRECACHE_URLS = [
    '/',
    '/index.html',
    '/sandbox-media-fix.js',
    '/manifest.json',
    '/styles.css',
    '/stations_data.js',
    '/proxy-config.js',
    '/stream-router.js',
    '/event-bus.js',
    '/server-status.js',
    '/i18n-manager.js',
    '/api-manager.js',
    '/user-location.js',
    '/language-prefs.js',
    '/audio-context.js',
    '/visualization.js',
    '/volume-stabilizer.js',
    '/station-hls.js',
    '/modules/player-core.js',
    '/station-renderer.js',
    '/station-drawer.js',
    '/station-favorites.js',
    '/cache-system.js',
    '/settings.js',
    '/mine-page.js',
    '/region-picker.js',
    '/data-saver.js',
    '/user-auth.js',
    '/gesture-handler.js',
    '/page-router.js',
    '/station-history.js',
    '/recording-manager.js',
    '/epg-now.js',
    '/export-data.js',
    '/playlists_data.js'
];

// ============ 沙箱 token 注入（仅沙箱域名下生效）============
// 沙箱 nginx 用 token 三档放行（?sb=<token> 或 X-BR-Sandbox 头），静态子资源
// （styles.css / *.js / manifest.json / app-icon.png）若不带 sb= 会被 401。
// sandbox-bridge.js 在页面侧给 fetch / XHR / <img> 等补了 sb=，但 <link rel=stylesheet>
// 与 <script> 由浏览器原生发起、SW 拦截后再 fetch 时不带 sb=，导致 401。
// 这里 SW 在 fetch 拦截与 precache 时自动补 sb=，token 来自 localStorage（bridge 写入）。
// 生产域名下 __sbToken() 返回 null，以下逻辑全部 no-op，对生产零影响。
function __sbToken() {
    try {
        var m = /(?:[?&])sb=([0-9a-fA-F]{16,64})/.exec(location.search);
        if (m) return m[1];
        var s = localStorage.getItem('br_sb_token');
        if (s) return s;
        return null;
    } catch (e) { return null; }
}
function __sbAppend(urlStr) {
    var t = __sbToken();
    if (!t) return urlStr;
    if (/(?:[?&])sb=/.test(urlStr)) return urlStr;
    var sep = urlStr.indexOf('?') >= 0 ? '&' : '?';
    return urlStr + sep + 'sb=' + t;
}
function __sbRewrite(u) {
    // 仅沙箱域名（dev.breezeradio.com.cn）注入；生产/其他域名原样返回
    if (typeof u === 'string' && u.indexOf('dev.breezeradio.com.cn') >= 0) return __sbAppend(u);
    if (u && typeof u === 'object' && u.url) {
        var m = u.url.match(/^https?:\/\/dev\.breezeradio\.com\.cn/);
        if (m) {
            var nu = __sbAppend(u.url);
            if (nu !== u.url) return new Request(nu, u);
        }
    }
    return u;
}

// ============ 安装 ============
self.addEventListener('install', function(event) {
    console.log('[SW] 安装 v' + CACHE_VERSION);
    // 通知原生壳当前 Web 层版本号（iOS 热更检查用）
    self.clients && self.clients.forEach(function (c) {
        try {
            c.postMessage({ type: 'sw-version', version: CACHE_VERSION });
        } catch (e) { /* 原生侧未监听时无害 */ }
    });
    event.waitUntil(
        caches.open(CACHE_NAME).then(function(cache) {
            // 强制绕过 HTTP 强缓存（JS/CSS 响应头为 max-age=86400），
            // 否则预缓存会把浏览器 HTTP 缓存里的旧内容写进 SW 缓存，导致更新永远不生效
            // 沙箱域名下给 precache URL 补 sb= token，避免 nginx 401
            var precacheReqs = PRECACHE_URLS.map(function(u) {
                return new Request(__sbRewrite(u), { cache: 'reload' });
            });
            return cache.addAll(precacheReqs).then(function() {
                console.log('[SW] 预缓存完成');
            }).catch(function(err) {
                // 部分文件预缓存失败不影响 service worker 激活
                console.warn('[SW] 预缓存部分失败:', err.message);
            });
        }).then(function() {
            return self.skipWaiting();
        })
    );
});

// ============ 激活 ============
self.addEventListener('activate', function(event) {
    console.log('[SW] 激活 v' + CACHE_VERSION);
    var currentCache = CACHE_NAME;
    var currentImageCache = IMAGE_CACHE_NAME;
    event.waitUntil(
        caches.keys().then(function(cacheNames) {
            return Promise.all(
                cacheNames.map(function(cacheName) {
                    if (cacheName !== currentCache && cacheName !== currentImageCache) {
                        console.log('[SW] 删除旧缓存:', cacheName);
                        return caches.delete(cacheName);
                    }
                })
            );
        }).then(function() {
            // 立刻接管所有打开的页面
            return self.clients.claim();
        }).then(function() {
            // 激活后预取热门台标（不阻塞激活，失败静默）
            precacheHotFavicons();
        })
    );
});

// ============ 热门台标预取 ============
// 从热门榜取前 24 个电台台标，预缓存到图片缓存（利用空闲带宽）
function precacheHotFavicons() {
    fetch(__sbRewrite('/api/v1/stations/top?limit=24'))
        .then(function(resp) { return resp.ok ? resp.json() : null; })
        .then(function(data) {
            if (!data || !Array.isArray(data.data)) return;
            var favs = data.data
                .map(function(s) { return s.favicon; })
                .filter(function(f) { return f && /^https?:\/\//.test(f); });
            if (!favs.length) return;
            caches.open(IMAGE_CACHE_NAME).then(function(cache) {
                favs.forEach(function(u) {
                    // no-cors：跨域台标多数无 CORS 头，opaque 响应同样可缓存复用
                    fetch(__sbRewrite(u), { mode: 'no-cors' }).then(function(r) {
                        if (r) cache.put(u, r);
                    }).catch(function() {});
                });
            });
        })
        .catch(function() {});
}

// ============ 请求拦截 ============
self.addEventListener('fetch', function(event) {
    // 仅拦截 GET 请求
    if (event.request.method !== 'GET') return;

    var url = new URL(event.request.url);

    // 沙箱域名下，给子资源请求补 sb= token（生产 no-op）
    var reqForNet = __sbRewrite(event.request);

    // 台标/封面图片 → cache-first：先查图片缓存，未命中走网络并回写缓存
    // 跨域台标也处理（cache.put 支持 opaque 响应），重复浏览/弱网时秒出
    if (/\.(png|jpe?g|gif|webp|avif|ico)(\?|$)/i.test(url.pathname)) {
        event.respondWith(
            caches.open(IMAGE_CACHE_NAME).then(function(cache) {
                return cache.match(event.request).then(function(hit) {
                    if (hit) return hit;
                    return fetch(reqForNet).then(function(response) {
                        if (response) {
                            cache.put(event.request, response.clone());
                        }
                        return response;
                    }).catch(function() {
                        return new Response('', { status: 503 });
                    });
                });
            })
        );
        return;
    }

    // 仅拦截同源请求（不代理 CDN、API 等跨域请求）
    if (url.origin !== location.origin) return;

    // API、proxy、vendor 静态资源不拦截（让它们直接走网络）
    if (url.pathname.startsWith('/api/') || 
        url.pathname.startsWith('/auth/') ||
        url.pathname.startsWith('/proxy/') ||
        url.pathname.startsWith('/js/vendor/') ||
        url.pathname === '/favicon.ico' ||
        url.pathname === '/favicon.svg' ||
        url.pathname.endsWith('.ico') ||
        url.pathname.endsWith('.svg')) {
        return;
    }

    // 静态资源（JS/CSS/manifest）→ stale-while-revalidate
    // 同版本命中缓存立即返回（弱网/二次打开秒开），同时后台更新缓存
    if (/\.(js|css)(\?|$)/i.test(url.pathname) || url.pathname === '/manifest.json') {
        event.respondWith(
            caches.match(event.request).then(function(cached) {
                var bareUrl = new URL(url.pathname, url.origin).href;
                // no-cache：允许命中但强制向服务器校验（304 省流/200 取新），
                // 避免 24h HTTP 强缓存把旧内容写回 SW 缓存导致更新失效
                // 沙箱域名下补 sb= token（reqForNet 已在前面计算，生产为原请求）
                var netPromise = fetch(reqForNet, { cache: 'no-cache' }).then(function(response) {
                    if (response && response.ok) {
                        var responseClone = response.clone();
                        var bareClone = response.clone();
                        caches.open(CACHE_NAME).then(function(cache) {
                            cache.put(event.request, responseClone);
                            // 同步刷新"不带版本号"的预缓存条目，供离线兜底使用
                            cache.put(bareUrl, bareClone);
                        });
                    }
                    return response;
                }).catch(function() {
                    // 网络失败（离线）：精确缓存 → 去版本号兜底 → 503
                    return caches.match(event.request).then(function(r) {
                        return r || caches.match(bareUrl);
                    }).then(function(r) {
                        return r || new Response('', { status: 503 });
                    });
                });
                // 命中同版本缓存：立即返回，网络请求在后台更新缓存
                if (cached) {
                    netPromise;
                    return cached;
                }
                // 未命中（通常是 ?v= 版本号已升级）→ 必须等网络新内容。
                // 【修复 v5.31.25/code773】原来直接回退"不带版本号的裸缓存条目"，该条目只在
                // SW 安装时刷新、且该路径不等待网络，于是页面升级后仍会执行上一个版本的旧 JS
                // （老用户表现为"国内电台又播不出来"）。现在裸条目仅作为离线兜底。
                return netPromise;
            })
        );
        return;
    }

    // HTML / 其他 → network-first（优先网络，失败回退缓存）
    event.respondWith(
        fetch(reqForNet).then(function(response) {
            // 网络成功 → 更新缓存（仅缓存 HTML / JS / CSS / manifest）
            if (response && response.ok) {
                var contentType = response.headers.get('content-type') || '';
                if (contentType.includes('text/html') || 
                    contentType.includes('text/javascript') ||
                    contentType.includes('application/javascript') ||
                    contentType.includes('text/css') ||
                    url.pathname === '/manifest.json') {
                    var responseClone = response.clone();
                    caches.open(CACHE_NAME).then(function(cache) {
                        cache.put(event.request, responseClone);
                    });
                }
            }
            return response;
        }).catch(function() {
            // 网络失败 → 返回缓存
            return caches.match(event.request).then(function(cachedResponse) {
                if (cachedResponse) {
                    return cachedResponse;
                }
                // 特别：任何页面请求降级到 index.html（SPA 支持）
                if (url.pathname !== '/' && event.request.headers.get('Accept').includes('text/html')) {
                    return caches.match('/index.html');
                }
                // 兜底：返回离线占位
                return new Response('网络不可用，请稍后再试。', {
                    status: 503,
                    statusText: 'Service Unavailable',
                    headers: new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })
                });
            });
        })
    );
});

// ============ 推送通知 ============
self.addEventListener('push', function(event) {
    var data = {};
    if (event.data) {
        try { data = event.data.json(); } catch(e) {
            try { data = { title: event.data.text(), body: '', icon: '/icon-192.png' }; } catch(e2) {}
        }
    }
    var title = data.title || '寰宇听风';
    var options = {
        body: data.body || '正在播放电台...',
        icon: data.icon || '/icon-192.png',
        badge: '/icon-96.png',
        tag: 'breezeradio-' + (data.stationId || 'default'),
        renotify: true,
        actions: [
            { action: 'play', title: '▶ 播放' },
            { action: 'pause', title: '⏸ 暂停' },
            { action: 'close', title: '✕ 关闭' }
        ]
    };
    event.waitUntil(
        self.registration.showNotification(title, options)
    );
});

// ============ 通知点击 ============
self.addEventListener('notificationclick', function(event) {
    event.notification.close();
    var action = event.action || 'close';
    var stationId = event.notification.tag ? event.notification.tag.replace('breezeradio-', '') : '';

    // 聚焦已打开的窗口或打开新窗口
    event.waitUntil(
        self.clients.matchAll({ type: 'window' }).then(function(clients) {
            // 找到 breezeradio 页面
            for (var i = 0; i < clients.length; i++) {
                if (clients[i].url.includes('dev.breezeradio.com.cn') || clients[i].url.includes('localhost')) {
                    return clients[i].focus();
                }
            }
            // 没有打开的窗口就创建新的
            return self.clients.openWindow('/');
        }).then(function(client) {
            // 发送操作指令给页面
            if (client && client.postMessage) {
                client.postMessage({
                    type: 'notification_action',
                    action: action,
                    stationId: stationId
                });
            }
        })
    );
});

// ============ 通知关闭 ============
self.addEventListener('notificationclose', function(event) {
    // 可选：记录关闭事件用于分析
    console.log('[SW] 通知已关闭:', event.notification.tag);
});

// 1784903893.452603
