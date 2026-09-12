// 配置文件：自动切换本地/云端代理
(function() {
    'use strict';
    
    // 配置项
    const CONFIG = {
        // 是否使用云端代理（部署APK时改为 true）
        useCloudProxy: true,
        
        // 云端代理服务器地址（部署后填写）
        cloudProxyUrl: 'https://breezeradio.com.cn/proxy/audio?url=',
        
        // 本地代理服务器地址
        localProxyUrl: 'http://localhost:3000/proxy/audio?url=',
        
        // 云端页面代理地址
        cloudPageProxyUrl: 'https://breezeradio.com.cn/proxy/page?url=',
        
        // 本地页面代理地址
        localPageProxyUrl: 'http://localhost:3000/proxy/page?url=',
        
        // 是否自动检测代理
        autoDetect: true
    };
    
    // 获取当前代理URL（音频流）
    function getProxyUrl() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudProxyUrl;
        }
        return CONFIG.localProxyUrl;
    }
    
    // 获取当前页面代理URL
    function getPageProxyUrl() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudPageProxyUrl;
        }
        return CONFIG.localPageProxyUrl;
    }
    
    // 自动检测代理服务器
    async function autoDetectProxy() {
        if (!CONFIG.autoDetect) {
            return CONFIG.useCloudProxy ? CONFIG.cloudProxyUrl : CONFIG.localProxyUrl;
        }
        
        try {
            // 检测本地代理
            const localHealthTimeout = new Promise((_, reject) => {
                setTimeout(() => reject(new Error('LocalProxyTimeout')), 2000);
            });
            const localResponse = await Promise.race([
                fetch('http://localhost:3000/health', { mode: 'cors' }),
                localHealthTimeout
            ]);
            if (localResponse.ok) {
                console.log('检测到本地代理服务器');
                return CONFIG.localProxyUrl;
            }
        } catch (e) {
            console.log('本地代理未启动');
        }
        
        // 检测云端代理
        if (CONFIG.cloudProxyUrl && CONFIG.cloudProxyUrl !== 'https://your-proxy-server.onrender.com/proxy/audio?url=') {
            try {
                const cloudHealthTimeout = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('CloudProxyTimeout')), 3000);
                });
                const cloudResponse = await Promise.race([
                    fetch(CONFIG.cloudProxyUrl.replace('/proxy/audio?url=', '/health'), {}),
                    cloudHealthTimeout
                ]);
                if (cloudResponse.ok) {
                    console.log('使用云端代理服务器');
                    return CONFIG.cloudProxyUrl;
                }
            } catch (e) {
                console.log('云端代理不可用');
            }
        }
        
        // 默认返回本地代理（会失败并显示错误提示）
        console.log('未检测到可用代理');
        return null;
    }
    
    // 重写 getAudioUrl 函数
    window.getAudioUrlWithProxy = async function(station) {
        const url = station.url_resolved || station.url || '';
        if (!url) return '';
        
        // 国内电台直连：识别所有中国电台，跳过新加坡代理
        // 与 station-manager.js getAudioUrl() 和 Native AudioInterface.needProxy 白名单同步
        var _isCN = station.countrycode === 'CN' || station.country === 'China';
        var _urlHasCn = /neusoft\.com|radio\.cn|cri\.cn|rthk\.hk|ifeng\.com|qtfm\.cn|goldfm\.cn|cnr\.cn|ximalaya\.com|qingting\.fm|china|中国|myalicdn\.com/i.test(url);
        if (_isCN || _urlHasCn) {
            return url;
        }
        
        // 获取代理URL
        const proxyUrl = await autoDetectProxy();
        
        if (!proxyUrl) {
            console.error('没有可用的代理服务器');
            return url; // 尝试直连
        }
        
        return proxyUrl + encodeURIComponent(url);
    };
    
    // 获取页面代理 URL（用于 iframe 内嵌浏览）
    window.getPageProxyUrl = function() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudPageProxyUrl;
        }
        return CONFIG.localPageProxyUrl;
    };
    
    // ============ Web 播放多出口容灾（与 Android Native 容灾链同策略）============
    // 出口顺序：主 = 腾讯云代理(breezeradio.com.cn) → 备 = Render(radio-proxy-oozf) → 兜底 = 源站直连(http 降级)
    // 当主代理 502/TLS 失败(nginx 日志中 99% 的 502 来源)时，Web <audio> 依次切换备用出口，
    // 每次切换后若仍失败会再次触发 audio.onerror，直至找到可用出口或全部失败。
    CONFIG.renderProxyUrl = 'https://radio-proxy-oozf.onrender.com/proxy/audio?url=';

    function _unwrapProxyUrl(cur) {
        var marker = '/proxy/audio?url=';
        var i = cur.indexOf(marker);
        if (i < 0) return cur;   // 非代理 URL → 本身就是源站直连
        try { return decodeURIComponent(cur.substring(i + marker.length)); }
        catch (e) { return cur; }
    }

    var BR_FAILOVER = {
        key: null,        // 当前播放会话的源站 URL（源站变化时自动重置已尝试集合）
        tried: null,      // 本次会话已尝试过的完整播放 URL（防出口循环切换）

        _origUrl: function() {
            var st = null;
            try {
                if (window._currentPlayingStation) st = window._currentPlayingStation;
                else if (typeof window.currentStationIndex === 'number' &&
                         window.currentStationIndex >= 0 && window.stations) {
                    st = window.stations[window.currentStationIndex];
                }
            } catch (e) {}
            return st ? (st.url_resolved || st.url || '') : '';
        },

        resetIfNew: function() {
            var orig = this._origUrl();
            if (orig && orig !== this.key) { this.key = orig; this.tried = null; }
            if (!this.tried) this.tried = {};
        },

        // 计算下一个出口 URL；无可用出口返回 null
        // 对称出口链：从任一代理失败 → 试另一个代理（仅本会话未试过）→ 源站直连 → https 降级 http
        // 无论从 cloud 还是 render 启动，都保证最终收敛到源站直连而非中途放弃
        next: function(cur) {
            var orig = _unwrapProxyUrl(cur);
            var isProxy = (orig !== cur);
            var nextUrl = null;
            var cloudBase = CONFIG.cloudProxyUrl || 'https://breezeradio.com.cn/proxy/audio?url=';
            if (isProxy) {
                var cloudUrl = cloudBase + encodeURIComponent(orig);
                var renderUrl = CONFIG.renderProxyUrl + encodeURIComponent(orig);
                if (cur.indexOf('breezeradio.com.cn') >= 0) {
                    // 主出口(腾讯)失败 → 本会话未试过 Render 则切 Render，否则落源站直连
                    nextUrl = (this.tried && this.tried[renderUrl]) ? orig : renderUrl;
                } else {
                    // 备用(Render)失败 → 本会话未试过主出口则回主出口，否则落源站直连
                    nextUrl = (this.tried && this.tried[cloudUrl]) ? orig : cloudUrl;
                }
            } else if (cur.indexOf('https://') === 0) {
                // 直连 https 握手失败（源站仅支持明文 http）→ http 降级
                nextUrl = 'http://' + cur.substring(8);
            }
            if (!nextUrl || nextUrl === cur) return null;
            if (this.tried && this.tried[nextUrl]) return null;  // 本会话已试过，防循环
            return nextUrl;
        },

        // ===== 源站出口记忆（方案2 分流依据，20 分钟 TTL）=====
        // 每次真实播放成功(audio.onplaying)时记录「该源站主机走哪个出口可行」，
        // 下次播放同一源站时直接复用验证过的出口，避免反复撞失败的出口。
        _MEM_KEY: 'br_route_mem_v1',
        _MEM_TTL: 20 * 60 * 1000,   // 20 分钟

        _hostOf: function(u) {
            try {
                var m = /^[a-z]+:\/\/([^\/?#:]+)/i.exec(u || '');
                return m ? m[1].toLowerCase() : '';
            } catch (e) { return ''; }
        },

        _memLoad: function() {
            try { return JSON.parse(localStorage.getItem(this._MEM_KEY) || '{}'); }
            catch (e) { return {}; }
        },
        _memSave: function(mem) {
            try { localStorage.setItem(this._MEM_KEY, JSON.stringify(mem)); } catch (e) {}
        },

        // 播放成功时记录：src=当前正在播放的远端 URL（忽略 blob/缓存等非远端直连）
        recordFromSrc: function(src) {
            if (!src || !/^https?:\/\//i.test(src)) return;   // 非真实远端流不记录路由结论
            var orig = this._origUrl();
            var host = this._hostOf(orig);
            if (!host) return;
            var mode = null;
            if (src.indexOf('radio-proxy-oozf.onrender.com') >= 0) mode = 'render';
            else if (src.indexOf('breezeradio.com.cn/proxy') >= 0) mode = 'cloud';
            if (!mode) return;   // 纯直连成功的无需写入代理记忆
            var mem = this._memLoad();
            var now = Date.now();
            // 清理过期
            for (var k in mem) { if (mem.hasOwnProperty(k) && (now - (mem[k].ts || 0)) > this._MEM_TTL) delete mem[k]; }
            mem[host] = { mode: mode, ts: now };
            this._memSave(mem);
        },

        // 查询某源站应优先使用的代理出口（render 才返回非空；cloud/无记忆返回 null → 用默认主出口）
        bestProxyFor: function(origUrl) {
            var host = this._hostOf(origUrl);
            if (!host) return null;
            var mem = this._memLoad();
            var e = mem[host];
            if (!e || !e.mode) return null;
            if ((Date.now() - (e.ts || 0)) > this._MEM_TTL) { delete mem[host]; this._memSave(mem); return null; }
            return e.mode === 'render' ? CONFIG.renderProxyUrl : null;
        },

        // 尝试切换到下一个出口；已切换返回 true，无出口可切返回 false
        trySwitch: function(audio) {
            if (!audio || !audio.src) return false;
            this.resetIfNew();
            var cur = audio.src;
            if (this.tried) this.tried[cur] = true;
            var next = this.next(cur);
            if (!next) return false;
            if (this.tried) this.tried[next] = true;
            console.warn('[BR容灾] 当前出口失败，切换备用出口: ' + next.substring(0, 110));
            try {
                if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
                audio.src = next;
                audio.load();
                var p = audio.play();
                if (p && typeof p.catch === 'function') {
                    p.catch(function(e) {
                        console.error('[BR容灾] 备用出口 play() 被拒(等待 onerror 继续降级): ' +
                            ((e && e.message) || e));
                    });
                }
            } catch (e) {
                console.error('[BR容灾] 切换备用出口异常:', e);
                return false;
            }
            return true;
        },

        // 播放成功恢复（audio.onplaying）时调用：清空已尝试集合，允许下次从主出口重试
        onRecovered: function() {
            this.tried = null;
        }
    };

    // 暴露配置与代理检测（供 station-manager 等复用，避免重复探测）
    window.RadioConfig = CONFIG;
    window.autoDetectProxy = autoDetectProxy;
    window.BR_FAILOVER = BR_FAILOVER;
    // stream-router 分流用：返回某源站应优先的代理 base（无则 null → 走默认主出口）
    window.__brBestProxy = function(origUrl) { return BR_FAILOVER.bestProxyFor(origUrl); };
    // 开始新电台播放前重置容灾状态（防止上一台的出口切换串扰到新台）
    window.__brResetFailover = function() {
        BR_FAILOVER.key = null;
        BR_FAILOVER.tried = null;
        var a = document.getElementById('audioPlayer');
        if (a) { a._failoverUsed = false; a._networkRetryCount = 0; }
    };
})();
