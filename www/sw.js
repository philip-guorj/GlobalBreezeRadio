/**
 * BR Service Worker v1 — APP 壳离线缓存
 * 
 * 策略：
 *   安装时预缓存 APP 外壳（HTML / JS / CSS / manifest）
 *   运行时 network-first：优先网络，失败时返回缓存
 *   离线时自动从缓存中提供 APP 外壳
 * 
 * 缓存名称格式：br-cache-v{version}
 * 更新方式：版本号 + activate 时清理旧缓存
 */

const CACHE_VERSION = 23;
const CACHE_NAME = 'br-app-v' + CACHE_VERSION;

// APP 外壳 — 预缓存这些文件：启动时即可离线打开
const PRECACHE_URLS = [
    '/',
    '/index.html',
    '/manifest.json'
];

// ============ 安装 ============
self.addEventListener('install', function(event) {
    console.log('[SW] 安装 v' + CACHE_VERSION);
    event.waitUntil(
        caches.open(CACHE_NAME).then(function(cache) {
            return cache.addAll(PRECACHE_URLS).then(function() {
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
    event.waitUntil(
        caches.keys().then(function(cacheNames) {
            return Promise.all(
                cacheNames.map(function(cacheName) {
                    if (cacheName !== currentCache) {
                        console.log('[SW] 删除旧缓存:', cacheName);
                        return caches.delete(cacheName);
                    }
                })
            );
        }).then(function() {
            // 立刻接管所有打开的页面
            return self.clients.claim();
        })
    );
});

// ============ 请求拦截 ============
self.addEventListener('fetch', function(event) {
    // 仅拦截 GET 请求
    if (event.request.method !== 'GET') return;

    // 仅拦截同源请求（不代理 CDN、API 等跨域请求）
    var url = new URL(event.request.url);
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

    // 预缓存列表中有这些 URL 的前缀情况
    // 策略：network-first（优先网络，失败回退缓存）
    event.respondWith(
        fetch(event.request).then(function(response) {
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
                if (clients[i].url.includes('breezeradio.com.cn') || clients[i].url.includes('localhost')) {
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
