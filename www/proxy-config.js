// 配置文件：自动切换本地/云端代理
(function() {
    'use strict';
    
    // 配置项
    const CONFIG = {
        // 是否使用云端代理（部署APK时改为 true）
        useCloudProxy: true,
        
        // 云端代理服务器地址（部署后填写）
        cloudProxyUrl: 'https://breezeradio.com.cn/proxy/audio?url=',

        // 边缘解析基地址（家服关机也能播云收藏）：CF Worker /resolve/{uuid} 读 KV
        cfResolveBase: 'https://globalbreezeradio.com/resolve/',
        
        // 本地代理服务器地址
        localProxyUrl: 'http://localhost:3000/proxy/audio?url=',
        
        // 云端页面代理地址
        cloudPageProxyUrl: 'https://breezeradio.com.cn/proxy/page?url=',
        
        // 本地页面代理地址
        localPageProxyUrl: 'http://localhost:3000/proxy/page?url=',
        
        // 是否自动检测代理
        autoDetect: true
    };
    
    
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
        if (CONFIG.cloudProxyUrl) {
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
    
    
    // 获取页面代理 URL（用于 iframe 内嵌浏览）
    window.getPageProxyUrl = function() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudPageProxyUrl;
        }
        return CONFIG.localPageProxyUrl;
    };
    
    // ============ Web 播放多出口容灾（与 Android Native 容灾链同策略）============
    // 出口顺序（2026-09-27 改为 CF 优先）：CF Worker(2) → 主代理 腾讯云(1) → 直连(0) → 明文 http(3)
    //   起点为直连的入口（FOREIGN_HLS/明文升级）保留直连首跳：0 → 2 → 1 → 3。
    //   顺序由 BR_EXIT_PRIORITY 控制；置为 null 即恢复旧链（直连优先 0→1→3→2）。
    // 当主代理 502/TLS 失败(nginx 日志中 99% 的 502 来源)时，Web <audio> 逐级降级，
    // 每次切换后若仍失败会再次触发 audio.onerror，直至找到可用出口或全部失败。
    // 【2026-09】Render 备用出口被官方挂起(suspended)，曾用 CF Worker 替代；
    // 【2026-09-26】实测 CF Worker 在中国大陆被 SNI 阻断（100% 不可达，详见
    //   reports/backup_playback_scan_812_20260925.md）；【2026-09-27】按需求将其提升为
    //   代理首选（同时切换到自定义域名 proxy.breezeradio.com.cn 试图绕过 SNI 阻断）。

    // CF Worker 备用代理地址（链尾兜底；2026-09-27 切换到自定义域名 proxy.breezeradio.com.cn
    //   以绕过 workers.dev 的 SNI 阻断，提升国内可达性；原 workers.dev 地址仅作兜底）
    var BR_CF_WORKER_PROXY_URL = 'https://proxy.breezeradio.com.cn/proxy/audio?url=';

    // ============ HLS 代理基址分流（2026-11-06）============
    // 国外/未知 host 的 HLS 走 CF 边缘（proxy.breezeradio.com.cn，同 worker 已在跑），
    // 国内 host 的 HLS 继续走腾讯主代理。
    // 依据（2026-11-06 晚实测，同一批国外 HLS 台各取 4 个分片下载总耗时）：
    //   腾讯机 16.9s(AlJazeera) / 9.6s(RadioItalia) / playlist 6.8s(RFE)
    //   CF 边缘 6.0s / 4.7s / 1.4s，且分片 TTFB 抖动 0.85–1.15s（腾讯 1.0–6.1s）。
    //   根因：国外源站从腾讯机出网要走「国内→海外」段，晚高峰拥塞；CF 边缘→海外源站是海外到海外。
    //   国内源站反过来（腾讯机国内→国内快，绕 CF 反而慢），故按 host 分流而不是一刀切。
    var BR_HLS_PROXY_TENCENT = 'https://breezeradio.com.cn/proxy/audio.m3u8?url=';
    var BR_HLS_PROXY_CF = 'https://proxy.breezeradio.com.cn/proxy/audio.m3u8?url=';
    window.BR_HLS_PROXY_TENCENT = BR_HLS_PROXY_TENCENT;
    window.BR_HLS_PROXY_CF = BR_HLS_PROXY_CF;

    // force: undefined=按 host 判定 | 'tencent' | 'cf'
    window.brHlsProxyBase = function(url, force) {
        if (force === 'tencent') return BR_HLS_PROXY_TENCENT;
        if (force === 'cf') return BR_HLS_PROXY_CF;
        var domestic = false;
        try {
            domestic = !!(window.isDomesticDirectUrl && window.isDomesticDirectUrl(url));
        } catch (e) { /* 判定失败按国外处理（CF 更安全） */ }
        return domestic ? BR_HLS_PROXY_TENCENT : BR_HLS_PROXY_CF;
    };

    // 首选基址致命失败时换另一侧重试一次（CF 侧超限/节点异常 → 回腾讯；反之亦然）
    window.brHlsProxyBaseAlt = function(url, cur) {
        var cf = BR_HLS_PROXY_CF, tx = BR_HLS_PROXY_TENCENT;
        return (cur === cf) ? tx : cf;
    };

    // ============ 出口优先级（2026-09-27 按需求改为「CF 优先」）============
    // 需求：把出口链起点从 直连/主代理 改为【CF Worker 优先】。
    //   目标链：CF Worker(2) → 主代理腾讯(1) → 源站直连(0) → 明文 http(3)
    // ⚠️ 风险（务必知悉，出问题按下面方式回滚）：
    //   CF Worker 在中国大陆曾被 SNI 阻断（workers.dev 100% 不可达，见
    //   reports/backup_playback_scan_812_20260925.md）；2026-09-27 已切到自定义域名
    //   proxy.breezeradio.com.cn 试图绕过，但若该域名在部分网络下仍不可达，
    //   置顶会让「每次点播先白等一个超时出口」（启动看门狗 6s）才降级到主代理。
    // 回滚：把 BR_EXIT_PRIORITY 置为 null 即恢复仓库实测最优的双入口链
    //   （直连优先入口 [0,1,3,2] / 代理优先入口 [1,0,3,2]），无需改动其它代码。
    var BR_EXIT_PRIORITY = [2, 1, 0, 3];
    window.BR_EXIT_PRIORITY = BR_EXIT_PRIORITY;

    // ============ 海外台「直连优先」学习表 ============
    // 实测（2026-09-25）：BBC/Akamai 系源站国内直连 0.83s 且带 ACAO，而经主代理
    // (Cloudflare 回源腾讯) TTFB 达 20s+；但多数美国源站(cdnstream1 / radioparadise 等)
    // 国内直连被墙（TCP 挂起、readyState 长期 <2）。
    // 故海外非 HLS 台先直连，由 player-core.js 的启动看门狗 6s 无数据即切主代理，
    // 并把该 host 记入本表 → 之后同一 host 直接走代理，不再白等一次直连。
    var BR_DIRECT_FAIL_KEY = 'br_direct_fail_hosts';
    var BR_DIRECT_FAIL_TTL = 7 * 24 * 3600 * 1000;   // 7 天后重试直连（用户网络可能变化）
    var BR_DIRECT_FAIL_MAX = 200;                    // 表体积上限

    function _loadDirectFailHosts() {
        try {
            var obj = JSON.parse(localStorage.getItem(BR_DIRECT_FAIL_KEY) || '{}');
            return (obj && typeof obj === 'object') ? obj : {};
        } catch (e) { return {}; }
    }

    // 该 host 近期直连失败过 → 应直接走代理
    function brShouldProxyDirect(host) {
        if (!host) return false;
        var ts = _loadDirectFailHosts()[host];
        return !!ts && (Date.now() - ts) <= BR_DIRECT_FAIL_TTL;
    }

    // 记录该 host 直连失败（启动看门狗超时 / 直连 onerror）
    function brMarkDirectFailed(host) {
        if (!host) return;
        try {
            var m = _loadDirectFailHosts();
            if (m[host]) return;
            m[host] = Date.now();
            var keys = Object.keys(m);
            if (keys.length > BR_DIRECT_FAIL_MAX) {
                keys.sort(function(a, b) { return m[a] - m[b]; });
                for (var i = 0; i < keys.length - BR_DIRECT_FAIL_MAX; i++) delete m[keys[i]];
            }
            localStorage.setItem(BR_DIRECT_FAIL_KEY, JSON.stringify(m));
            console.log('[BR路由] 直连失败已记录: ' + host + '（该 host 后续直接走代理）');
        } catch (e) {}
    }

    // 直连正常播放 → 清除记录（用户网络恢复即可重新享受直连）
    function brClearDirectFailed(host) {
        if (!host) return;
        try {
            var m = _loadDirectFailHosts();
            if (!m[host]) return;
            delete m[host];
            localStorage.setItem(BR_DIRECT_FAIL_KEY, JSON.stringify(m));
        } catch (e) {}
    }

    // ============ 出口偏好学习表 ============
    // 目标：让「首次加载最慢出口」的经历沉淀为下次播放的起点选择，减少等待。
    // 表结构（localStorage key: br_exit_pref）：
    //   { "cdnstream1.com": { e: 1, t: 820, ts: 1695600000000, w: 3 }, ... }
    //     e = 最优出口索引  0=源站直连(https)  1=主代理(腾讯)  2=CF Worker
    //     t = 该次成功的首帧耗时(ms)，记录时取 load()→playing 的时间差
    //     ts = 记录时间戳（毫秒）
    //     w = 连续胜出次数（置信度），每次同一出口再成功则 +1，其他出口成功则清为 0
    // TTL = 3 天（网络环境变化比直连失败表更频繁）；连续 2 次同一出口失败自动作废。
    //
    // 决策流程（station-manager.js getAudioUrl）：
    //   1. brBestExit(host) 命中 → 直接返回对应出口 URL，跳过看门狗等待
    //   2. 未命中 → 走现有默认逻辑（直连优先 + 看门狗兜底），期间看门狗会记入本表
    //
    // 记录时机（player-core.js _armStreamWatchdog）：
    //   - 首帧到达（readyState>=2 且 audio.onplaying）→ brRecordExit(host, exit, ttfb_ms)
    //   - 容灾切换触发（_switchExit 成功）→ brInvalidateExit(host, failedExitIdx)
    var BR_EXIT_PREF_KEY = 'br_exit_pref';
    var BR_EXIT_PREF_TTL = 3 * 24 * 3600 * 1000;   // 3 天
    var BR_EXIT_PREF_MAX = 200;                    // 表体积上限
    var BR_EXIT_FAIL_THRESHOLD = 2;                // 同一出口连续失败 N 次后作废

    function _loadExitPref() {
        try {
            var obj = JSON.parse(localStorage.getItem(BR_EXIT_PREF_KEY) || '{}');
            return (obj && typeof obj === 'object') ? obj : {};
        } catch (e) { return {}; }
    }

    function _saveExitPref(m) {
        try {
            var keys = Object.keys(m);
            if (keys.length > BR_EXIT_PREF_MAX) {
                keys.sort(function(a, b) { return (m[a].ts || 0) - (m[b].ts || 0); });
                for (var i = 0; i < keys.length - BR_EXIT_PREF_MAX; i++) delete m[keys[i]];
            }
            localStorage.setItem(BR_EXIT_PREF_KEY, JSON.stringify(m));
        } catch (e) {}
    }

    // 返回最优出口索引 (0/1/2)，无有效记录返回 -1
    // 同时过滤掉近 N 次连续失败的出口（防脏数据卡死）
    function brBestExit(host) {
        if (!host) return -1;
        var m = _loadExitPref();
        var rec = m[host];
        if (!rec || !rec.ts || (Date.now() - rec.ts) > BR_EXIT_PREF_TTL) return -1;
        if (rec.failCount >= BR_EXIT_FAIL_THRESHOLD) return -1;  // 刚失败 N 次，等冷却
        return rec.e;
    }

    // 记录一次出口成功（首帧到达）
    // host: 源站 hostname；exit: 0/1/2；ms: 首帧耗时（毫秒）
    function brRecordExit(host, exit, ms) {
        if (!host || exit == null) return;
        try {
            var m = _loadExitPref();
            var now = Date.now();
            if (!m[host]) {
                m[host] = { e: exit, t: ms, ts: now, w: 1, failCount: 0 };
            } else {
                if (exit === m[host].e) {
                    m[host].w++;
                    m[host].t = Math.round((m[host].t * 0.7 + ms * 0.3));  // 指数加权平均
                } else {
                    // 之前记录的出口不是这次成功的 → 用这次数据覆盖
                    m[host].w = 1;
                    m[host].t = ms;
                }
                m[host].ts = now;
                m[host].failCount = 0;
            }
            _saveExitPref(m);
            console.log('[BR路由] 出口记录: ' + host + ' → e' + exit + ' ' + ms + 'ms (w=' + m[host].w + ')');
        } catch (e) {}
    }

    // 读取主链路已记录的该 host TTFB（指数加权 ms，3 天 TTL）；无有效记录返回 null
    // 用途：播放中的延迟心跳 checkin 复用主链路实测值，避免再开第二条源站连接（2026-11-04 停顿修复）
    function brGetExitTtfb(host) {
        if (!host) return null;
        try {
            var m = _loadExitPref();
            var rec = m[host];
            if (!rec || !rec.t || (Date.now() - rec.ts) > BR_EXIT_PREF_TTL) return null;
            return rec.t;
        } catch (e) { return null; }
    }
    // 记录一次出口失败（容灾切换触发），累计到阈值后作废该 host 记录
    // host: 源站 hostname；failedExit: 失败的出口索引
    function brInvalidateExit(host, failedExit) {
        if (!host || failedExit == null) return;
        try {
            var m = _loadExitPref();
            if (!m[host]) return;
            if (failedExit === m[host].e) {
                m[host].failCount = (m[host].failCount || 0) + 1;
                if (m[host].failCount >= BR_EXIT_FAIL_THRESHOLD) {
                    delete m[host];
                    console.log('[BR路由] 出口 ' + host + ' 连续失败 ' + m[host].failCount + ' 次，已作废');
                } else {
                    console.log('[BR路由] 出口 ' + host + ' 失败 (1/' + BR_EXIT_FAIL_THRESHOLD + ')');
                }
            }
            _saveExitPref(m);
        } catch (e) {}
    }

    // 补环·seed：把服务端聚合出的「某 host 的最快出口」写进本地 br_exit_pref。
    // 效果：让 brBestExit(host) 直接返回服务端算好的最优出口，跳过冷启动重新学习。
    // 只 seed 本地无记录 / 已过期 / 已作废的 host，绝不覆盖已有新鲜实测学习。
    function brSeedExitFromServer(host, exit, samples) {
        if (!host || exit == null || !(exit >= 0 && exit <= 3)) return;
        try {
            var m = _loadExitPref();
            var rec = m[host];
            var stale = rec && (!rec.ts || (Date.now() - rec.ts) > BR_EXIT_PREF_TTL || rec.failCount >= BR_EXIT_FAIL_THRESHOLD);
            if (rec && !stale) return;   // 本地已有新鲜学习 → 不覆盖
            m[host] = { e: exit, t: 0, ts: Date.now(), w: (parseInt(samples, 10) || 1), failCount: 0, seed: 1 };
            _saveExitPref(m);
            console.log('[BR路由] 服务端 seed 出口: ' + host + ' → e' + exit + ' (samples=' + (samples || 0) + ')');
        } catch (e) {}
    }

    function _unwrapProxyUrl(cur) {
        var marker = '/proxy/audio?url=';
        var i = cur.indexOf(marker);
        if (i < 0) return cur;   // 非代理 URL → 本身就是源站直连
        var rest = cur.substring(i + marker.length);
        // 去掉尾部 &sig=<签名>（或 &sig 在其它参数之前）：签名不属于源站 URL，
        // 否则解码后会把 "&sig=xxx" 当成源站地址的一部分，出口降级链全废。
        var cut = rest.indexOf('&sig=');
        if (cut >= 0) rest = rest.substring(0, cut);
        try { return decodeURIComponent(rest); }
        catch (e) { return cur; }
    }

    // 统一出口链：0=源站直连(https 升级) 1=主代理(腾讯) 2=CF Worker 3=源站明文(http)
    // 2026-09-26 修正（依据实测报告 reports/backup_playback_scan_812_20260925.md）：
    //   CF Worker(workers.dev) 对中国大陆客户端 100% 不可达——本机 DNS 被污染到
    //   31.13.67.41，绕过 DNS 直连真实 CF IP 并保持 workers.dev SNI 仍 281~359ms 即失败
    //   （同段 dev.breezeradio.com.cn 可达 → 排除整段 IP 封锁）→ 判定为 SNI 阻断。
    //   故把出口 2 从「兜底主力」降为**链尾最后兜底**，避免"每次点播先白等一个必然
    //   超时的出口"。CF 独立故障域的价值仅在海外/特殊网络下保留。
    // 2026-09-27 跟进：CF Worker 已切换到自定义域名 proxy.breezeradio.com.cn，
    //   有望绕过 workers.dev 的 SNI 阻断，提升国内客户端可达性。
    // 两个入口仅起点不同，CF Worker 一律排最后：
    //   · 代理优先入口（HLS 死主机等）：1 → 0 → 3 → 2
    //   · 直连优先入口（普通台 / 海外台 / FOREIGN_HLS 台）：0 → 1 → 3 → 2
    function _exitIndexOf(cur) {
        if (cur.indexOf('/proxy/audio?url=') >= 0) {
            // 2026-09-27：识别 CF Worker 自定义域名（proxy.breezeradio.com.cn）
            // 旧 workers.dev 地址也仍识别为出口 2，保持向后兼容
            if (cur.indexOf('workers.dev') >= 0 || cur.indexOf('proxy.breezeradio.com.cn') >= 0) return 2;
            return 1;                                   // 主代理 / 其他历史代理地址
        }
        return cur.indexOf('https://') === 0 ? 0 : 3;
    }

    // 主代理 URL 统一构造：需要带防盗链签名（proxy-sign.js 缓存命中时）。
    // 所有「出口 1」都必须走这里，否则会出现同一台两种 URL 导致容灾链误判。
    function _proxyAudioUrl(orig) {
        var u = (CONFIG.cloudProxyUrl || 'https://breezeradio.com.cn/proxy/audio?url=')
            + encodeURIComponent(orig);
        try {
            var _sig = (window._BRProxySig && typeof window._BRProxySig.get === 'function')
                ? window._BRProxySig.get(orig) : '';
            if (_sig) u += '&sig=' + _sig;
        } catch (e) { /* 忽略：无签名仍可走来源白名单 */ }
        return u;
    }

    function _exitUrlOf(idx, orig) {
        if (idx === 0) return orig.replace(/^http:\/\//, 'https://');
        if (idx === 1) return _proxyAudioUrl(orig);
        if (idx === 2) return BR_CF_WORKER_PROXY_URL + encodeURIComponent(orig);
        return orig.replace(/^https:\/\//, 'http://');  // 3：明文兜底
    }

    var BR_FAILOVER = {
        key: null,        // 当前播放会话的源站 URL（源站变化时自动重置已尝试集合）
        tried: null,      // 本次会话已尝试过的完整播放 URL（防出口循环切换）
        orig: null,       // 会话级「原始源站 URL」：所有出口 URL 都由它派生，避免代理 URL
                          // 因 http/https 版本差异被当成两个出口（会把出口链膨胀到 6 步）

        _origUrl: function() {
            var st = null;
            try {
                if (window._currentPlayingStation) st = window._currentPlayingStation;
                else if (typeof window.currentStationIndex === 'number' &&
                         window.currentStationIndex >= 0 && window.stations) {
                    st = window.stations[window.currentStationIndex];
                }
            } catch (e) {}
            return st ? (resolveStreamUrl(st) || '') : '';
        },

        resetIfNew: function() {
            var orig = this._origUrl();
            if (orig && orig !== this.key) { this.key = orig; this.tried = null; this.orig = orig; }
            if (!this.tried) this.tried = {};
        },

        // 计算下一个出口 URL；无可用出口返回 null
        // 出口定义见上方 _exitUrlOf（0 直连 / 1 主代理 / 2 CF Worker / 3 明文 http）：
        //   · 代理优先入口：2 → 1 → 0 → 3（CF 优先，2026-09-27 改）
        //   · 直连优先入口（含 FOREIGN_HLS 台）：0 → 2 → 1 → 3（起点仍为直连，其后 CF 优先于主代理）
        // 2026-09-27 变更：CF Worker 由「链尾兜底」提升为「代理首选」（见 BR_EXIT_PRIORITY）。
        //   置 BR_EXIT_PRIORITY=null 即恢复原双入口链（1→0→3→2 / 0→1→3→2）。
        // 出口 URL 一律由 this.orig（会话级原始源站 URL）派生，保证同一出口只有一个 URL。
        next: function(cur) {
            var orig = this.orig || _unwrapProxyUrl(cur);
            var order;
            var _isProxyOrigin = cur.indexOf('/proxy/audio?url=') >= 0;
            if (BR_EXIT_PRIORITY) {
                // CF 优先：起点为代理时以 CF 为首跳；起点为直连时保留直连首跳，
                // 其后严格按 CF → 主代理 → 明文 降级（CF 排在主代理之前）。
                order = _isProxyOrigin ? [2, 1, 0, 3] : [0, 2, 1, 3];
            } else if (_isProxyOrigin) {
                order = [1, 0, 3, 2];
            } else {
                order = [0, 1, 3, 2];
            }
            var curIdx = _exitIndexOf(cur);
            var startAt = order.indexOf(curIdx);
            if (startAt < 0) startAt = order.length - 1;   // 未知出口（如 blob/MSE）→ 无出口可切
            // 明文直连（http，即 exit 3）若源站存在未试过的 https 升级版本，应视作「直连出口的另一种形态」：
            // 把起点回退到链首，否则 _exitIndexOf(http)=3 会让遍历一开始就结束，
            // 整条降级链对 http 源站完全失效（不会去试 https 直连，也不会去试 CF Worker）
            if (curIdx === 3 && _exitUrlOf(0, orig) !== cur) startAt = -1;
            for (var k = startAt + 1; k < order.length; k++) {
                var cand = _exitUrlOf(order[k], orig);
                if (!cand || cand === cur) continue;
                if (this.tried && this.tried[cand]) continue;   // 本会话已试过，防出口循环
                return cand;
            }
            return null;
        },

        // HLS（MSE）专用出口切换：hls.js 播放时 audio.src 是 blob URL，trySwitch 无法工作，
        // 需由 station-hls.js 拿到「下一个出口 URL」后自行 hls.loadSource(next)。
        // 与 trySwitch 共用同一套会话状态（key/tried/orig）与出口链，保证不重复尝试。
        nextExitForHls: function(origUrl, curUrl) {
            var raw = origUrl || this._origUrl();
            if (!raw) return null;
            var orig = _unwrapProxyUrl(raw);   // 传进来的可能是代理 URL（HLS 死主机入口）
            if (orig !== this.key) { this.key = orig; this.tried = null; this.orig = orig; }
            if (!this.tried) this.tried = {};
            if (curUrl) this.tried[curUrl] = true;
            var next = this.next(curUrl || orig);
            if (!next) return null;
            this.tried[next] = true;
            return next;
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
                // 重挂流看门狗以盯住新出口（player-core.js 提供；不可用时退回清理旧监控）
                if (typeof window.__brArmStreamWatchdog === 'function') {
                    window.__brArmStreamWatchdog(audio);
                } else if (audio._stallMonitor) {
                    clearInterval(audio._stallMonitor); audio._stallMonitor = null;
                }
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
    // CF Worker 代理地址（供 station-manager 判定 FOREIGN_HLS_HOSTS 后直拼首选出口用）
    window.BR_CF_WORKER_PROXY_URL = BR_CF_WORKER_PROXY_URL;
    // 海外台直连优先：直连失败学习表（供 station-manager.getAudioUrl 与播放看门狗调用）
    window.brShouldProxyDirect = brShouldProxyDirect;
    window.brMarkDirectFailed = brMarkDirectFailed;
    window.brClearDirectFailed = brClearDirectFailed;
    // 根据出口索引返回播放 URL；未命中学习表时返回 -1
    // 与 BR_FAILOVER._exitUrlOf 逻辑对称，供 station-manager.getAudioUrl 查表优先用
    function brGetExitUrl(host, origUrl, exitIdx) {
        if (exitIdx === 0) return origUrl.replace(/^http:\/\//, 'https://');
        if (exitIdx === 1) return _proxyAudioUrl(origUrl);
        if (exitIdx === 2) return BR_CF_WORKER_PROXY_URL + encodeURIComponent(origUrl);
        return null;
    }

    // 出口偏好学习表（供 station-manager.getAudioUrl 查表优先 + 播放看门狗记成功/失败）
    window.brBestExit = brBestExit;
    window.brRecordExit = brRecordExit;
    window.brGetExitTtfb = brGetExitTtfb;
    window.brInvalidateExit = brInvalidateExit;
    window.brGetExitUrl = brGetExitUrl;
    window.brSeedExitFromServer = brSeedExitFromServer;   // 补环：seed 服务端聚合的最快出口
    window._brProxyAudioUrl = _proxyAudioUrl;             // 带防盗链签名的主代理 URL（统一构造）
    window._exitIndexOf = _exitIndexOf;
    // HLS（MSE）专用：取「当前出口的下一个备用出口 URL」，供 station-hls.js 做 hls.loadSource 降级
    window.brNextExitUrlForHls = function(origUrl, curUrl) {
        return BR_FAILOVER.nextExitForHls(origUrl, curUrl);
    };

    // 开始新电台播放前重置容灾状态（防止上一台的出口切换串扰到新台）
    window.__brResetFailover = function() {
        BR_FAILOVER.key = null;
        BR_FAILOVER.tried = null;
        BR_FAILOVER.orig = null;
        var a = document.getElementById('audioPlayer');
        if (a) { a._failoverUsed = false; a._networkRetryCount = 0; }
    };
})();
