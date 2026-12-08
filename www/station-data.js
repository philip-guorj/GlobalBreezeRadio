



    window.reportPlayback = reportPlayback;  // A1：暴露给 station-renderer.js 的成功/失败汇聚点调用

    function initViewMode() {
        const saved = localStorage.getItem('viewMode') || 'list';
        setViewMode(saved, true);
    }

    function setViewMode(mode, silent) {
        const listEl = document.getElementById('stationList');
        const listBtn = document.getElementById('viewListBtn');
        const cardBtn = document.getElementById('viewCardBtn');

        if (!listEl) return;

        if (mode === 'card') {
            listEl.classList.add('card-view');
            if (listBtn) listBtn.classList.remove('active');
            if (cardBtn) cardBtn.classList.add('active');
        } else {
            listEl.classList.remove('card-view');
            if (listBtn) listBtn.classList.add('active');
            if (cardBtn) cardBtn.classList.remove('active');
        }

        if (!silent) {
            localStorage.setItem('viewMode', mode);
            // 收藏/排行页面必须用专用渲染，不能调 displayStations（stations 可能不完整）
            if (_currentPage === 'favorites') {
                displayFavoritesList();
            } else if (currentLanguage === 'ranking') {
                if (typeof window.showListeningRanking === 'function') window.showListeningRanking();
            } else {
                displayStations(stations, false);
            }
        }
    }

    function toggleViewMode() {
        const current = localStorage.getItem('viewMode') || 'list';
        setViewMode(current === 'list' ? 'card' : 'list');
    }

    // startMarquee, markStationConnected, markStationInvalidIcon 已移至 station-renderer.js





    // 用 stations 数组的完整数据补全收藏（每次 stations 加载后都执行）

    function saveVolumeSettings() {
        const settings = {
            volume: savedVolume
        };
        localStorage.setItem('radioVolumeSettings', JSON.stringify(settings));
    }

    function loadVolumeSettings() {
        const saved = localStorage.getItem('radioVolumeSettings');
        if (saved) {
            try {
                const settings = JSON.parse(saved);
                
                if (settings.volume !== undefined) {
                    savedVolume = settings.volume;
                }
            } catch (e) {
                console.error('加载音量设置失败:', e);
            }
        }
        // 导出到 window，供 volume-stabilizer.js 和 settings.js 读取
        window.savedVolume = savedVolume;
        // 音量稳定从设置中读取，默认开启
        window.isStabilized = (typeof window.canUseVolumeStabilization === 'function')
            ? window.canUseVolumeStabilization() : true;
    }

    function loadInvalidStations() {
        try {
            const saved = localStorage.getItem('invalidStations');
            if (saved) {
                invalidStations = JSON.parse(saved);
            }
        } catch (e) {
            console.error('加载无效电台数据失败:', e);
            try { localStorage.removeItem('invalidStations'); } catch(ex) {}
        }
    }

    function saveInvalidStations() {
        localStorage.setItem('invalidStations', JSON.stringify(invalidStations));
    }

    // ===== 已知失效源站地址修正表 =====
    // 依据：2026-09-14 备用电台播放实测。以下源站地址已失效（上游 404/403/502），
    // 替换地址取自 Radio Browser 权威库，且逐个经「直连 + 代理」双通道实测通过。
    // 2026-09-26 起：上述 4 台已在数据库 + builtin_stations.json 中正式换源，本表保留作为
    // 老客户端（缓存了旧清单的 PWA / 未升级 APK）的兜底，避免钉住节点号的地址再次失效。
    var URL_FIXES = {
        // RTL2（法国）: 上游 404，改用 icecast 直连域名
        'http://streamer-02.rtl.fr/rtl2-1-44-128': 'https://icecast.rtl2.fr/rtl2-1-44-128',
        // RTL France: 上游 404，改用 icecast 直连域名
        'http://streaming.radio.rtl.fr/rtl-1-44-128': 'https://icecast.rtl.fr/rtl-1-44-128',
        // 100% NL: 上游 403（源站封锁固定主机名），改用 streamtheworld 官方重定向（自动指向当前可用节点）
        'http://27903.live.streamtheworld.com/100PNL_MP3_SC': 'https://playerservices.streamtheworld.com/api/livestream-redirect/100PNL_MP3_SC.mp3',
        // talkSPORT: 明文 http 端口已不可用，https 正常
        'http://radio.talksport.com/stream': 'https://radio.talksport.com/stream',
        // Amor CDMX: 钉住节点号的地址已失效，改用官方重定向（自动指向当前可用节点）
        'https://27143.live.streamtheworld.com:443/XHSHFMAAC.aac': 'https://playerservices.streamtheworld.com/api/livestream-redirect/XHSHFMAAC.aac'
    };

    function applyUrlFix(url) {
        if (!url) return url;
        var hit = URL_FIXES[url];
        if (!hit) {
            // 忽略协议差异（http/https）再匹配一次
            var alt = url.replace(/^https:\/\//, 'http://');
            hit = URL_FIXES[alt];
        }
        if (hit) {
            console.log('[getAudioUrl] 已修正失效源站地址:', url, '->', hit);
            return hit;
        }
        return url;
    }

    // 「直连不可达的 HLS 主机表」和判定函数定义在 www/stream-router.js（本文件只调用
    // window.isDeadHlsHost），那里是唯一真源。
    // ⚠️ 切勿在本文件重复声明同名标识符：两个文件都是全局脚本，重复声明会让整份文件抛
    //    "Identifier 'xxx' has already been declared" 而完全不执行（曾导致首页电台列表为空）。

    // 主代理 URL 统一构造（唯一真源在 proxy-config.js 的 _proxyAudioUrl）：
    // 负责带防盗链签名 sig。取不到签名/文件未加载时回退到裸 URL（服务端走来源白名单），
    // 保证「签名链路异常 ≠ 播不了」。
    function _brProxyAudio(url) {
        try {
            if (typeof window._brProxyAudioUrl === 'function') return window._brProxyAudioUrl(url);
        } catch (e) { /* 忽略 */ }
        return 'https://breezeradio.com.cn/proxy/audio?url=' + encodeURIComponent(url);
    }

    function getAudioUrl(station) {
        // 先剥净历史脏数据可能残留的路由前缀（曾出现 playDirectUrl 把 tencent://https://...
        // 原样存成 station.url，并经 localStorage / 云收藏扩散）。不剥净的话下面会再叠一层 →
        // exoplayer://tencent://tencent://https://... → 原生 AudioInterface.buildUrl 的
        // tencent:// 分支会把 "tencent://https://..." 当成真实地址拼进代理 → 必然失败 → 无声。
        // 这是「推荐栏目里没点播过的电台，耳机/蓝牙换台切过去没声音」的兜底治愈点
        // （全链路唯一入口，点播/换台/播放列表三条路径同时受益）。
        const url = applyUrlFix(_stripRoutePrefix(resolveStreamUrl(station) || ''));
        if (!url) return '';

        // 补环·seed：把服务端按 host 聚合出的「最快出口」（stations.fastest_exit，3 天内有效）
        // 写进本地 br_exit_pref，让 Web 出口链 / 原生 needProxy 冷启动就跳过重新学习，直接走最快。
        // 只 seed 本地无新鲜学习的 host；绝不覆盖实测；会话内 memo（每 host:exit 只一次）；try/catch 静默。
        try {
            if (station.fastest_exit != null && station.fastest_exit >= 0 && station.fastest_exit <= 3
                && typeof window.brSeedExitFromServer === 'function') {
                var _seHost = null;
                try { _seHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
                var _seFresh = !station.fastest_exit_at
                    ? true
                    : (Date.now() - new Date(station.fastest_exit_at).getTime()) < 3 * 24 * 3600 * 1000;
                var _seMemoKey = _seHost + ':' + station.fastest_exit;
                if (_seHost && _seFresh && !(window._brFastestSeeded && window._brFastestSeeded[_seMemoKey])) {
                    window.brSeedExitFromServer(_seHost, station.fastest_exit, station.fastest_exit_samples);
                    window._brFastestSeeded = window._brFastestSeeded || {};
                    window._brFastestSeeded[_seMemoKey] = 1;
                }
            }
        } catch (e) {}

        const isNative = !!(window.Capacitor && window.RadioPlayer);
        
        if (isNative) {
            // 四通道路由前缀：根据 station.proxy 字段和 URL 特征决定
            // 注意：proxy 可能为 "auto"（字符串），需要兜底到 "tencent"
            const _proxyExplicit = (station.proxy === 'direct' || station.proxy === 'tencent');
            let proxy = _proxyExplicit ? station.proxy : 'tencent';

            // HLS 判定（v5.31.13/code761）：ExoPlayer 只按 URL 后缀识别媒体类型。
            // 只认「URL 含 .m3u8」与「stream_type=hls」；不用 hls 字段（库里有 58 个
            // hls=1 但实为 .pls/.aac 的假阳性，误判成 HLS 反而会让它们播不出）
            const _isHls = /\.m3u8(\?|$)/i.test(url)
                || String(station.stream_type || '').toLowerCase() === 'hls';
            if (_isHls && typeof window.__brNativeHlsProxyUrl === 'function'
                && typeof window.__brNativeHlsSupported === 'function'
                && !window.__brNativeHlsSupported()) {
                // 老 APK：必须下发「带 .m3u8 后缀的代理地址」，否则代理地址无后缀会被当渐进流解析必挂
                // （见 stream-router.js 顶部「原生 HLS 兼容层」说明）
                return 'exoplayer://direct://' + window.__brNativeHlsProxyUrl(url);
            }
            // HLS m3u8 流：不再强制直连——新 APK 由原生显式声明 HLS，代理/直连都能正确识别；
            // 走 direct:// 让 AudioInterface.buildUrl() 按 needProxy 白名单统一决定是否代理
            if (_isHls) {
                proxy = 'direct';
            }
            // 【修复 v5.37.7/code819】非 HLS 的国内可直连源，不能默认走主代理。
            //   上面的默认值 'tencent' 会生成 exoplayer://tencent://，而 AudioInterface.buildUrl()
            //   的 tencent:// 分支根本不调用 needProxy()，会绕开 Java 侧 qtfm.cn 等直连白名单，
            //   把本可直连的源强推给主代理。2026-09-26 实测该链路对 lhttp.qtfm.cn 头延迟
            //   4.7~6.5s、仅转发约 64KB 即断流，而 tencent:// 入口又没有任何兜底 → APP 静默无声；
            //   同一地址网页端命中白名单走直连（0.39s、持续稳定）故正常。
            //   此处让「https + 国内白名单」的非 HLS 源走 direct://，最终仍由 needProxy() 二次裁决，
            //   与网页端策略对齐；直连失败时由 RadioService 降级主代理（该入口才有兜底链）。
            //   仅限 https：http 国内源（如 goldfm.cn:8000）保持原样，避免引入 http→https 升级风险。
            //   白名单单一真源：stream-router.js 的 DOMESTIC_DIRECT_HOSTS（window.isDomesticDirectUrl），
            //   该真源必须与 AudioInterface.DOMESTIC_DIRECT_HOSTS 逐项一致（2026-09-27 收敛，
            //   此前本文件内联了一份正则，是「改一处漏一处」的事故来源）。
            if (!_proxyExplicit && !_isHls && url.indexOf('https://') === 0
                && typeof window.isDomesticDirectUrl === 'function' && window.isDomesticDirectUrl(url)) {
                proxy = 'direct';
            }
            
            let prefix = 'exoplayer://';
            if (proxy === 'direct')   prefix += 'direct://';
            else if (proxy === 'tencent') prefix += 'tencent://';
            return prefix + url;
        }
        
        // 检测服务器是否离线（代理不可用）
        var _isServerOffline = window._brServerStatus && !window._brServerStatus.isOnline();
        
        // Web 端：默认走腾讯云代理，服务器离线时降级直连
        // HLS m3u8 流含相对路径索引，默认直连（直连可用时无需绕代理，也省服务器流量）；
        // 例外 1：主机本身「直连不可达」（DEAD_HLS_HOSTS）→ 改走主代理——
        //   服务端会把 playlist 里的变体流/分片全部重写回指代理，相对路径不再断裂。
        // 例外 2：主机命中 FOREIGN_HLS_HOSTS 白名单（国外 HLS 源站，2026-09-25 实测）
        //   → 直连优先（这批 host 国内直连 TTFB 全部最快或接近最快：
        //     radiofrance 0.20s / BBC 0.29s / cloudfront 0.54s / streamtheworld 0.09s / nhk 0.36s），
        //     失败后由 station-hls.js 的 HLS 出口容灾依次降级主代理 → 明文 http → CF Worker
        //     （出口链 0 → 1 → 3 → 2，见 proxy-config.js BR_FAILOVER.next()）。
        //   若该 host 直连已被记入失败表（br_direct_fail_hosts，7 天 TTL），直接走主代理兜底。
        //   2026-09-26 修正：此处原本「直接走 CF Worker」，但 CF Worker 在中国大陆被 SNI 阻断
        //   （100% 不可达，见 reports/backup_playback_scan_812_20260925.md），会导致白名单台
        //   每次点播都先白等 8s 才降级；现改为直接走主代理。
        if (/\.m3u8(\?|$)/i.test(url)) {
            if (!_isServerOffline && typeof window.isDeadHlsHost === 'function'
                && window.isDeadHlsHost(url)) {
                var hlsProxyBase = 'https://breezeradio.com.cn/proxy/audio?url=';
                console.log('[getAudioUrl] HLS 主机直连不可达，改走服务端代理:', url.substring(0, 60));
                return hlsProxyBase + encodeURIComponent(url);
            }
            if (!_isServerOffline && typeof window.isForeignHlsHost === 'function'
                && window.isForeignHlsHost(url)) {
                var _fhHost = '';
                try { _fhHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
                if (typeof window.brShouldProxyDirect === 'function' && window.brShouldProxyDirect(_fhHost)) {
                    console.log('[getAudioUrl] FOREIGN_HLS 直连已记失败，改用主代理:',
                        url.substring(0, 60));
                    return _brProxyAudio(url);
                }
                console.log('[getAudioUrl] FOREIGN_HLS_HOSTS 命中，直连优先（主代理兜底）:',
                    url.substring(0, 60));
                return url.replace(/^http:\/\//, 'https://');
            }
            return url.replace(/^http:\/\//, 'https://');
        }
        // ============ Mixed Content 防护（仅影响「非 HLS、明文 http」的音频）============
        // https 页面里放 http 音频会被浏览器 Mixed Content 直接拦，无声音。
        // 备份扫描（Python aiohttp）不受此约束，故「测出可播」≠「真机能播」。
        // 分两档：
        //   ① 命中下方国内白名单的 http 音频 → 走主代理（代理 https 可达、带 ACAO，实测 200）；
        //   ② 非白名单 http 音频 → 升级 https 直连（多数源站 https 也可用，避免 mixed content）。
        // 注意：URL_FIXES 修正表命中的 URL 跳过本段（防止二次变换破坏修正结果）；
        //       m3u8（上方 2308 行已处理）不受影响，仍走 HLS 直连/升级。
        var _isHttpAudio = url.indexOf('http://') === 0 && !URL_FIXES[url];
        if (_isHttpAudio) {
            // 白名单单一真源：stream-router.js 的 DOMESTIC_DIRECT_HOSTS（window.isDomesticDirectUrl）。
            // 【2026-09-27 收敛】此处原为内联正则，且额外含 qingting.fm / china / 中国 三项：
            //   ① qingting.fm 真源早已移除（蜻蜓不可直连，见 AudioInterface.DOMESTIC_DIRECT_HOSTS）；
            //   ② china / 中国 会误伤国外台（如 securenetsystems.net/CHINAM、
            //      hotmixradio.com/hotmix-china-en-mp3），与 Java 端判定相反。
            //   故改为与 AudioInterface.DOMESTIC_DIRECT_HOSTS 逐项一致的唯一真源。
            var _isCnWhitelist = typeof window.isDomesticDirectUrl === 'function'
                && window.isDomesticDirectUrl(url);
            if (_isCnWhitelist && !_isServerOffline) {
                console.log('[getAudioUrl] 国内白名单 http 音频 → 走主代理(Mixed Content 防护):', url.substring(0, 60));
                return _brProxyAudio(url);
            }
            // 【2026-11-05 P0-2】该 host 近期有「https 升级直连失败」记录 → 直接走主代理：
            // 首次升级失败的即时降级在 player-core.js 播放 catch 里记表（brMarkDirectFailed），
            // 第二次起命中本表直达代理，不必再失败一次升级地址白等（7 天 TTL，与 FOREIGN_HLS
            // 直连失败学习表同一张表同一套规则）。
            var _brHttpHost = '';
            try { _brHttpHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
            if (!_isServerOffline && typeof window.brShouldProxyDirect === 'function'
                && window.brShouldProxyDirect(_brHttpHost)) {
                console.log('[getAudioUrl] 直连失败记录命中，改走主代理:', url.substring(0, 60));
                return _brProxyAudio(url);
            }
            console.log('[getAudioUrl] http 音频 → 升级 https 直连(Mixed Content 防护):', url.substring(0, 60));
            return url.replace('http://', 'https://');
        }
        // 国内电台直连（与 Native AudioInterface.needProxy 白名单同步）
        // 覆盖常见国内电台域名，避免经 Cloudflare 代理增加延迟或触发源站限制
        if (/neusoft\.com|radio\.cn|cri\.cn|rthk\.hk|ifeng\.com|qtfm\.cn|goldfm\.cn|cnr\.cn|ximalaya\.com|qingting\.fm|china|中国|myalicdn\.com/i.test(url)) {
            return url;
        }
        // 服务器离线 → 跳过代理，尝试直连（CORS 可能失败，但值得一试）
        if (_isServerOffline) {
            console.log('[getAudioUrl] 服务器离线，直连电台:', url.substring(0, 60));
            return url.replace(/^http:\/\//, 'https://');
        }
        // 海外台：出口偏好学习表优先（br_exit_pref）
        // 表里有记录 → 直接用上次验证最快的出口，跳过看门狗等待；
        // 无记录或记录已失效 → 走默认逻辑（直连优先 + 看门狗兜底并回填表）。
        var _brHost = '';
        try { _brHost = new URL(url, location.href).hostname.toLowerCase(); } catch (e) {}
        if (typeof window.brBestExit === 'function') {
            var _brBest = window.brBestExit(_brHost);
            if (_brBest >= 0 && typeof window.brGetExitUrl === 'function') {
                var _brBestUrl = window.brGetExitUrl(_brHost, url, _brBest);
                if (_brBestUrl) {
                    console.log('[BR路由] 学习表命中: ' + _brHost + ' → e' + _brBest);
                    return _brBestUrl;
                }
            }
        }
        // 无学习表记录：直连优先，看门狗 6s 无数据切主代理并记入直连失败表
        if (typeof window.brShouldProxyDirect === 'function' && window.brShouldProxyDirect(_brHost)) {
            return _brProxyAudio(url);
        }
        return url.replace(/^http:\/\//, 'https://');
    }

    async function detectProxy() {
        // 复用 proxy-config.js 的统一代理探测（含云端/本地健康检查）
        try {
            const proxy = await window.autoDetectProxy();
            if (proxy) {
                console.log('✅ 代理服务器连通');
                return;
            }
        } catch (e) {}

        // 回退：探测 Radio Browser API 是否可达（验证基础网络）
        try {
            const resp = await fetchWithTimeout('https://all.api.radio-browser.info/json/servers', 3000);
            if (resp.ok) {
                console.log('✅ Radio Browser API 连通');
                return;
            }
        } catch (e) {}

        // 都失败
        showStatusMsg(window.t('cannotConnectRadio'));
    }





    // ============ 备用电台缓存管理 ============

    var BUILTIN_CACHE_KEY = 'br_builtin_stations';
    var BUILTIN_CACHE_TIME_KEY = 'br_builtin_stations_updated';


    function _saveBuiltinStationsCache(stations) {
        try {
            localStorage.setItem(BUILTIN_CACHE_KEY, JSON.stringify(stations));
            localStorage.setItem(BUILTIN_CACHE_TIME_KEY, new Date().toISOString());
            console.log('[BuiltinCache] 已缓存 ' + stations.length + ' 个备用电台到 localStorage');
        } catch (e) {
            console.warn('[BuiltinCache] 缓存写入失败:', e);
        }
    }

    function _scheduleBuiltinStationsUpdate() {
        // 启动后第 1 分钟（60 秒）从服务器拉取最新内置电台列表
        var delayMs = 60 * 1000; // 60000ms
        console.log('[BuiltinCache] 计划 ' + (delayMs / 1000) + ' 秒后从服务器更新内置电台列表');
        setTimeout(function() {
            _fetchAndCacheBuiltinStations(true);
        }, delayMs);
    }

    async function _fetchAndCacheBuiltinStations(replaceDisplay = false) {
        try {
            var apiBase = getApiUrl();
            var url = apiBase + '/stations/builtin';
            console.log('[BuiltinCache] 请求:', url);
            var response = await apiFetch(url, {}, 15000);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            var json = await response.json();
            var list = json.data || json;
            if (Array.isArray(list) && list.length > 0) {
                _saveBuiltinStationsCache(list);
                console.log('[BuiltinCache] ✅ 已从服务器更新内置电台（' + list.length + '个）');

                // 替换当前显示的列表
                if (replaceDisplay && typeof displayStations === 'function') {
                    // 语言数据已按语言筛选（_dataIsLangFiltered=true）时绝不覆盖；
                    // 用户已切换到指定语言且已有 API 数据时也跳过（防止冲掉语言筛选结果）
                    if (window._dataIsLangFiltered) {
                        console.log('[BuiltinCache] ⏭️ 已按语言筛选（_dataIsLangFiltered），跳过内置替换');
                    } else if (currentLanguage && currentLanguage !== 'english' && currentLanguage !== 'all' && currentLanguage !== 'favorites' && stations.length > 200) {
                        console.log('[BuiltinCache] ⏭️ 用户已选择语言(' + currentLanguage + ')，跳过内置替换');
                    } else {
                        // 新闻类语言偏好：留存过滤前镜像（供偏好变更时重滤恢复），再过滤
                        try { window._lpBasicRaw = list.slice(); } catch (e) {}
                        if (typeof window.LanguagePrefs !== 'undefined') list = window.LanguagePrefs.filterList(list);
                        displayStations(list, false);
                        BRState.setStations(list);  // 同步更新 stations
                        updateHeaderPlaceholder();
                        console.log('[BuiltinCache] 🔄 已替换为服务器内置电台（' + list.length + '个）');
                        _refreshCategoryPages();
                    }
                }
            } else {
                console.warn('[BuiltinCache] 服务器返回数据为空，保持当前内置电台不变');
            }
        } catch (e) {
            console.warn('[BuiltinCache] 从服务器更新失败，保持当前内置电台不变:', e.message);
        }
    }

    // updateHeaderPlaceholder 已移至 station-renderer.js

    // ============ 相似电台推荐（客户端匹配，所有用户可用）============
    /**
     * 基于当前播放电台的属性（标签、语言、国家、编码），从已加载的 stations 中
     * 找出最相似的电台列表。完全客户端计算，无需 API 调用，无需登录。
     * @param {Object} sourceStation - 源电台对象
     * @param {number} count - 返回数量上限
     * @returns {Array} 相似电台数组（按相似度降序）
     */
    function getSimilarStations(sourceStation, count) {
        count = count || 30;
        if (!sourceStation) return [];

        var srcUrl = resolveStreamUrl(sourceStation) || '';
        if (!srcUrl) return [];

        var srcTags = (sourceStation.tags || '').toLowerCase().split(',').map(function(t) { return t.trim(); }).filter(Boolean);
        var srcLangs = (sourceStation.language || '').toLowerCase().split(',').map(function(l) { return l.trim(); }).filter(Boolean);
        var srcCountry = (sourceStation.country || '').toLowerCase().trim();
        var srcCodec = (sourceStation.codec || '').toLowerCase().trim();

        var scored = [];
        var seenUrls = new Set();
        seenUrls.add(srcUrl);

        for (var _i = 0; _i < stations.length; _i++) {
            var _s = stations[_i];
            var _sUrl = resolveStreamUrl(_s) || '';
            if (!_sUrl || seenUrls.has(_sUrl)) continue;
            seenUrls.add(_sUrl);

            var score = 0;

            // 标签匹配（最高权重）
            var _sTags = (_s.tags || '').toLowerCase().split(',').map(function(t) { return t.trim(); }).filter(Boolean);
            var _sharedTags = 0;
            for (var _t = 0; _t < _sTags.length; _t++) {
                for (var _st = 0; _st < srcTags.length; _st++) {
                    if (_sTags[_t] === srcTags[_st]) { _sharedTags++; break; }
                }
            }
            score += _sharedTags * 3;

            // 语言匹配（高权重）
            var _sLangs = (_s.language || '').toLowerCase().split(',').map(function(l) { return l.trim(); }).filter(Boolean);
            var _sharedLangs = 0;
            for (var _l = 0; _l < _sLangs.length; _l++) {
                for (var _sl = 0; _sl < srcLangs.length; _sl++) {
                    if (_sLangs[_l] === srcLangs[_sl]) { _sharedLangs++; break; }
                }
            }
            score += _sharedLangs * 2;

            // 国家匹配
            var _sCountry = (_s.country || '').toLowerCase().trim();
            if (srcCountry && _sCountry) {
                if (_sCountry.indexOf(srcCountry) >= 0 || srcCountry.indexOf(_sCountry) >= 0) {
                    score += 1;
                }
            }

            // 编码格式匹配
            var _sCodec = (_s.codec || '').toLowerCase().trim();
            if (srcCodec && _sCodec && _sCodec === srcCodec) {
                score += 1;
            }

            // 热度加成（相似电台中优先显示更受欢迎的）
            score += Math.min((_s.clickcount || 0) / 10000, 2);

            if (score > 0) {
                scored.push({ station: _s, score: score });
            }
        }

        // 按得分降序排列
        scored.sort(function(a, b) { return b.score - a.score; });
        var results = scored.slice(0, count).map(function(item) { return item.station; });
        console.log('[getSimilarStations] 源电台:', (sourceStation.name || '').substring(0, 30),
            '| 找到', results.length, '个相似电台（共评估', scored.length, '个）');
        return results;
    }

    window.getSimilarStations = getSimilarStations;

    // ============ 暴露到全局 ============
    // 注意：updateStationHighlight, isValidFavicon, safeFaviconUrl, displayStations,
    //       startMarquee, markStationConnected, markStationInvalidIcon, updateHeaderPlaceholder
    //       已在 station-renderer.js 中导出
    window.loadStations = loadStations;
    window.getBackupStations = getBackupStations;
    window.loadStationsFromAPI = loadStationsFromAPI;

    /** 缓存当前语言电台数据到 localStorage */
    function _cacheLanguageStations() {
        if (!stations || stations.length === 0) return;
        var lang = currentLanguage || 'chinese';
        try {
            // 只缓存关键字段，减小存储体积
            var slim = stations.map(function(s) {
                return {
                    n: s.name,
                    u: s.url || s.url_resolved || '',
                    c: s.countrycode || '',
                    t: s.tags || '',
                    l: s.language || '',
                    f: s.favicon || '',
                    st: s.state || '',
                    cl: s.clickcount || 0,
                    d: s.delay_ms || 0,
                    lc: s.lastcheckok === true || s.lastcheckok === 1 ? 1 : 0,
                    id: s.station_id || s.id || '',
                    su: s.station_uuid || '',
                    // 语速(SPM)/内容类型：缓存格式 v2 新增。旧格式漏存会导致冷启动恢复后
                    // 全站卡片（含收藏页）语速徽标消失，必须持久化。
                    sr: (typeof s.audio_speech_rate === 'number' && s.audio_speech_rate > 0) ? s.audio_speech_rate : null,
                    at: s.audio_type || ''
                };
            });
            localStorage.setItem('br_' + lang + '_stations', JSON.stringify(slim));
            console.log('[StationCache] ✅ 已缓存 ' + slim.length + ' 个 ' + lang + ' 电台');
        } catch(e) {
            console.warn('[StationCache] 缓存失败:', e.message);
        }
    }

    /** 从 localStorage 恢复语言电台数据 */
    function _loadCachedLanguageStations(lang) {
        try {
            var raw = localStorage.getItem('br_' + lang + '_stations');
            if (!raw) return false;
            var slim = JSON.parse(raw);
            if (!Array.isArray(slim) || slim.length === 0) return false;
            // 缓存格式 v1 未持久化 audio_speech_rate，恢复后全站卡片语速徽标都会消失，
            // 且该缓存会一直命中导致问题长期不愈。检测到旧格式直接废弃清除，
            // 交由后续 API 拉取 / 内置数据（已含语速）补全。
            if (!('sr' in slim[0])) {
                localStorage.removeItem('br_' + lang + '_stations');
                console.warn('[StationCache] 检测到旧版缓存（无语速字段），已废弃清除，改为重新拉取');
                return false;
            }
            // 还原为完整 station 对象
            BRState.setStations(slim.map(function(s) {
                return {
                    name: s.n,
                    url: s.u,
                    url_resolved: s.u,
                    countrycode: s.c,
                    tags: s.t,
                    language: s.l,
                    favicon: s.f,
                    state: s.st,
                    clickcount: s.cl,
                    delay_ms: s.d,
                    lastcheckok: s.lc === 1,
                    audio_speech_rate: (typeof s.sr === 'number' && s.sr > 0) ? s.sr : null,
                    audio_type: s.at || null,
                    station_id: s.id,
                    id: s.id,
                    station_uuid: s.su || (typeof s.id === 'string' && /^[0-9a-f]{8}-/i.test(s.id) ? s.id : '') || '',
                    is_active: true
                };
            }));
            console.log('[StationCache] ✅ 从缓存恢复 ' + stations.length + ' 个 ' + lang + ' 电台');
            // 标记数据已按语言过滤，新闻/音乐页不再重复过滤
            window._dataIsLangFiltered = true;
            return true;
        } catch(e) {
            console.warn('[StationCache] 缓存恢复失败:', e.message);
            return false;
        }
    }

    /**
     * 刷新分类页面：数据更新（stations 被替换）后重新渲染当前分类
     */
    function _refreshCategoryPages() {
        // 仅在主页时重建分类视图，避免在历史/搜索/下载/我的页时把主页内容顶出来
        if (typeof window.getCurrentPage === 'function' && window.getCurrentPage() !== 'home') return;
        if (typeof window.getCurrentCategory === 'function') {
            var curCat = window.getCurrentCategory();
            // 排除 explore/category：搜索页与分类磁贴页都是用户主动交互的页面，后台数据刷新不应重建（否则会清空筛选状态/收起展开的面板）
            if (curCat && curCat !== 'explore' && curCat !== 'category') {
                var tab = document.querySelector('.category-tab[data-category="' + curCat + '"]');
                if (typeof window.switchCategory === 'function') {
                    window.switchCategory(curCat, tab || null);
                }
            }
        }
    }

    window.playStation = playStation;
    window.togglePlay = togglePlay;
    window.playNextStation = playNextStation;
    window.playPreviousStation = playPreviousStation;
    window.reportPlayback = reportPlayback;
    window.initViewMode = initViewMode;
    window.setViewMode = setViewMode;
    window.toggleViewMode = toggleViewMode;
    window.saveVolumeSettings = saveVolumeSettings;
    window.loadVolumeSettings = loadVolumeSettings;
    window.loadInvalidStations = loadInvalidStations;
    window.saveInvalidStations = saveInvalidStations;
    window.getAudioUrl = getAudioUrl;
    window.detectProxy = detectProxy;
    window.stopPlayback = stopPlayback;
    window._findCurrentInDisplayList = _findCurrentInDisplayList;
    window._findInStationsByDisplayIdx = _findInStationsByDisplayIdx;
    window._currentDisplayList = _currentDisplayList;

    // 导出 stations 数组（只读镜像：getter 反映全局词法源 stations）。
    // P4：移除 setter —— 所有写操作已收口到 BRState.setStations（其直接写全局词法 stations，
    // 不经 window.stations=），故 window.stations 不再可被直接写绕过，与 favorites/_currentDisplayList 一致。
    Object.defineProperty(window, 'stations', {
        get() { return stations; },
        configurable: true
    });

    // 导出 favorites 数组（只读镜像，getter 保持引用同步）
    // 供收藏列表渲染按正确索引取收藏电台（原 cache-system.js 已随离线功能移除）
    // P4：移除 setter —— 所有写操作已收口到 BRState.setFavorites（原地调和，P2），不再可被直接写绕过。
    Object.defineProperty(window, 'favorites', {
        get() { return favorites; },
        configurable: true
    });

    // 导出当前电台索引和名称（使用 getter 保持引用同步）
    Object.defineProperty(window, 'currentStationIndex', {
        get() { return currentStationIndex; },
        set(val) { currentStationIndex = val; },
        configurable: true
    });

    Object.defineProperty(window, 'currentStationName', {
        get() { return currentStationName; },
        set(val) { currentStationName = val; },
        configurable: true
    });



    // ============ 语言筛选 ============
    async function filterByLanguage(lang, btn) {
        console.log('[filterByLanguage] 被调用, lang:', lang, '| stations.length:', stations.length);
        _isPreferenceMode = false;  // 退出推荐排序模式
        currentLanguage = lang;
        _currentPage = lang;
        currentOffset = 0;
        // 更新所有筛选按钮的 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');

        if (lang === 'new') {
            // 每日新台：调用专用 API
            await loadNewStationsFromAPI();
        } else if (lang === 'all') {
            // 显示所有电台
            if (stations.length === 0) {
                await loadStationsFromAPI(false);
            } else {
                displayStations(stations);
            }
        } else if (lang === 'favorites') {
            // 显示收藏（纯本地，应即时响应）
            if (typeof displayFavoritesList === 'function') displayFavoritesList();
        } else {
            // 先本地过滤（即时显示，不等待 API）
            const langLower = lang.toLowerCase();
            const localMatches = stations.filter(s => {
                const stationLang = (s.language || '').toLowerCase();
                return stationLang.indexOf(langLower) !== -1;
            });
            if (localMatches.length > 0) {
                console.log('[filterByLanguage] 本地匹配', localMatches.length, '个，先显示');
                // 本地数据按 clickcount 降序排列
                localMatches.sort(function(a, b) {
                    return (b.clickcount || 0) - (a.clickcount || 0);
                });
                displayStations(localMatches);
            }
            // 后台加载语言电台（初次用替换模式，后续滚动触发的 loadMore 会用追加）
            console.log('[filterByLanguage] 后台加载语言:', lang);
            loadStationsFromAPI(false).catch(err => {
                console.warn('[filterByLanguage] 后台加载失败:', err);
            });
        }

    }

    // ============ 推荐排序 ============
    let _isPreferenceMode = false;

    window.sortByPreference = function(btn) {
        console.log('[sortByPreference] 推荐排序');
        if (!window.isLoggedIn || !window.isLoggedIn()) {
            if (window.showToast) window.showToast('请先登录，登录后才能使用推荐排序功能', 'info', 3000);
            return;
        }
        // 更新所有筛选按钮 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');

        _isPreferenceMode = true;
        currentLanguage = 'all';
        currentOffset = 0;
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';

        // 调用 API 获取推荐排序的电台
        _loadPreferenceSorted();
    };

    async function _loadPreferenceSorted(isLoadMore) {
        const apiBase = getApiUrl();
        const token = window.getAuthToken ? window.getAuthToken() : null;
        if (!token) {
            _isPreferenceMode = false;
            if (window.showToast) window.showToast('请先登录', 'info', 3000);
            return;
        }

        try {
            const url = apiBase + '/stations?limit=100&offset=' + currentOffset + '&status=online&sort=preference_match&order=desc';
            console.log('[sortByPreference] 请求:', url);
            const response = await apiFetch(url, {
                headers: { 'Authorization': 'Bearer ' + token }
            }, 20000);
            if (!response.ok) throw new Error('HTTP ' + response.status);

            const json = await response.json();
            const apiStations = json.data || json;

            if (apiStations && apiStations.length > 0) {
                if (isLoadMore) {
                    const existingUrls = new Set(stations.map(s => resolveStreamUrl(s)));
                    apiStations.forEach(s => {
                        const key = resolveStreamUrl(s);
                        if (!existingUrls.has(key)) {
                            stations.push(s);
                            existingUrls.add(key);
                        }
                    });
                } else {
                    // 首载同样按归一化流地址去重：radio-browser 源常见同一电台双记录
                    // （stationuuid 不同、url_resolved 相同），不去重会导致推荐 grid
                    // 出现两张同流卡片，播放时按 data-url 精确匹配会同时高亮两张。
                    // key 与「加载更多」翻页分支保持一致（resolveStreamUrl）。
                    const seen = new Set();
                    const deduped = [];
                    apiStations.forEach(s => {
                        const key = resolveStreamUrl(s);
                        if (key && seen.has(key)) return;
                        if (key) seen.add(key);
                        deduped.push(s);
                    });
                    BRState.setStations(deduped);
                }
                currentOffset += apiStations.length;
                displayStations(stations, true);
                _recalcDelayStats();
                console.log('[sortByPreference] 加载 ' + apiStations.length + ' 个（总计：' + stations.length + '）');
            } else if (stations.length === 0) {
                if (window.showToast) window.showToast('暂无匹配推荐电台，请多听一些电台后重试', 'info', 4000);
            }
        } catch (error) {
            console.error('[sortByPreference] 加载失败:', error.message);
            if (!isLoadMore) {
                if (window.showToast) window.showToast((window.brT ? window.brT('recommendSortFailed', '推荐排序加载失败: ') : '推荐排序加载失败: ') + error.message, 'error', 4000);
            }
        }
    }

    // ===== 本地电台库优先（本地库为主方案，#8）=====
    // 主列表（all / 语言筛选）在「本地库已下载」时，用本地全量数据渲染，
    // 离线可听、不受 VIP 门控；专用页（收藏/新台/排行/推荐）与加载更多仍走原 API。
    // 未下载（meta 非 ready）或本地读取异常 → 完整回退原 API，零行为变化。
    // 手动回滚开关：localStorage.br_localdb_readoff === '1' 即强制走 API。

    function _localDbReadOff() {
        try { return localStorage.getItem('br_localdb_readoff') === '1'; } catch (e) { return false; }
    }

    // 本地库是否「已下载且有条目」（异步）
    function _localDbReady() {
        if (_localDbReadOff()) return Promise.resolve(false);
        var L = window.LocalDB;
        if (!L || typeof L.isAvailable !== 'function' || !L.isAvailable()) return Promise.resolve(false);
        return L.getMeta().then(function (m) {
            return !!(m && m.state === 'ready' && (m.count || 0) > 0);
        }).catch(function () { return false; });
    }

    // 从本地库取全量（可选按 currentLanguage 过滤），渲染主列表。
    // 成功返回 true；本地为空/异常返回 false（调用方据此回退 API）。
    async function _loadMainListFromLocal() {
        var L = window.LocalDB;
        if (!L) return false;
        var all = await L.getAll();
        if (!all || all.length === 0) return false;

        var list = all;
        var cw = (typeof currentLanguage === 'string') ? currentLanguage : '';
        if (cw && cw !== 'all') {
            var kw = cw.toLowerCase();
            list = all.filter(function (s) {
                return s && s.language && String(s.language).toLowerCase().indexOf(kw) !== -1;
            });
        }
        // 安全源模式（iOS 包过滤商业源），与 API 路径口径一致
        if (window.SafeSources && typeof window.SafeSources.filterList === 'function') {
            list = window.SafeSources.filterList(list);
        }
        // 去重（同流地址）
        var seen = {};
        list = list.filter(function (s) {
            var k = '';
            try { k = (s && (resolveStreamUrl(s) || s.station_uuid)) || ''; } catch (e) { k = (s && s.station_uuid) || ''; }
            if (!k || seen[k]) return false;
            seen[k] = 1;
            return true;
        });

        if (list.length === 0) return false; // 本地空 → 交 API 兜底

        BRState.setStations(list);
        try { currentOffset = 0; } catch (e) {}
        window._dataIsLangFiltered = !!cw;
        if (_currentPage !== 'favorites') {
            try { displayStations(list, true); } catch (e) { console.warn('[LocalDB] displayStations 失败:', e); }
        }
        if (window._refreshCategoryPages) { try { window._refreshCategoryPages(); } catch (e) {} }
        console.log('[LocalDB] 主列表本地渲染', list.length, '台 (lang=' + (cw || 'all') + ')');
        return true;
    }

    // 在 loadStationsFromAPI 中重置喜好模式 + 本地库优先
    const _origLoadStationsFromAPI = loadStationsFromAPI;
    loadStationsFromAPI = async function(isLoadMore) {
        _isPreferenceMode = false;

        // 仅「首次加载 + 主列表场景」尝试本地库；专用页/加载更多恒走原 API（向后兼容）
        var _cw = (typeof currentLanguage === 'string') ? currentLanguage : '';
        var _special = ['favorites', 'new', 'ranking', 'recommend'];
        var _mainScene = !isLoadMore && _special.indexOf(_cw) === -1;
        if (_mainScene) {
            try {
                if (await _localDbReady()) {
                    var _okLocal = await _loadMainListFromLocal();
                    if (_okLocal) return; // 本地成功 → 短路，不再回 API
                }
            } catch (e) {
                console.warn('[LocalDB] 本地读失败，回退 API:', e);
            }
        }
        return _origLoadStationsFromAPI(isLoadMore);
    };


    // ============ 无限滚动：滑到底部自动加载更多 ============
    let _isLoadingMore = false;
    window.addEventListener('scroll', function() {
        if (_isLoadingMore) return;
        if (_isLangLoading) return;  // 语言加载中，不触发滚动加载
        // 收藏/排行/推荐页面不触发（主列表显示的是专用列表）
        if (_currentPage === 'favorites' || _currentPage === 'ranking' || _currentPage === 'recommend') return;
        // 分类页面（分类/新闻/音乐/探索/收藏）不触发——这些页面有自己的分组渲染和分页逻辑
        var _activeCat = '';
        try { var _act = document.querySelector('.category-tab.active'); if (_act) _activeCat = _act.getAttribute('data-category') || ''; } catch(e) {}
        if (_activeCat === 'category' || _activeCat === 'explore' || _activeCat === 'history' || _activeCat === 'news' || _activeCat === 'music' || _activeCat === 'favorites' || _activeCat === 'recommend') return;
        const threshold = 400;
        const scrollH = Math.max(
            document.body.scrollHeight || 0,
            document.documentElement.scrollHeight || 0
        );
        const scrolled = window.innerHeight + window.pageYOffset;
        if (scrolled >= scrollH - threshold) {
            _isLoadingMore = true;
            console.log('[infinite-scroll] 触底，自动加载更多...');
            window.loadMoreStations()
                .then(function() { _isLoadingMore = false; })
                .catch(function() { _isLoadingMore = false; });
        }
    });

    // ============ 服务器状态变化监听 ============
    if (window.eventBus) {
        window.eventBus.on('server-status-change', function(data) {
            console.log('[station-manager] 服务器状态变化:', data.status);
            if (data.status === 'online' && data.oldStatus !== 'online') {
                // 服务器/网络恢复 → 恢复用户当前的筛选状态
                console.log('[station-manager] 服务器已恢复');
                // 恢复用户当前的筛选状态
                if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites' && currentLanguage !== 'ranking' && currentLanguage !== 'recommend') {
                    console.log('[station-manager] 恢复筛选状态:', currentLanguage);
                    filterByLanguage(currentLanguage, null);
                }
                // 网络恢复→自动续播（如果有断网前正在播放的电台）
                _tryAutoResume();
            } else if (data.status === 'server-offline' && data.oldStatus === 'online') {
                // 服务器失联 → 保留当前列表，提示用户启用备用方案
                console.log('[station-manager] 服务器失联，保留当前列表');
                if (typeof window.showToast === 'function') {
                    window.showToast(
                        window.t ? window.t('connRestrictedBackup') : '⚠️ 连接受限，已启用备用播放方案',
                        'warning', 4000
                    );
                }
            } else if (data.status === 'no-internet') {
                // 本机断网→标记有电台正在播放，准备恢复后自动续播
                if (_currentPlayingStation && currentStationIndex >= 0) {
                    console.log('[station-manager] 断网标记，恢复后续播:', _currentPlayingStation.name);
                    _wasPlayingBeforeOffline = true;
                    _wasPlayingStationUrl = _currentPlayingStation.url || _currentPlayingStation.url_resolved || '';
                }
                if (typeof window.showToast === 'function') {
                    window.showToast(
                        window.t ? window.t('connRestrictedBackup') : '⚠️ 连接受限，已启用备用播放方案',
                        'warning', 4000
                    );
                }
            }
        });
    }

    // ============ 语言切换监听 ============
    // 【已解绑】界面语言与电台筛选语言不再互相同步：
    // 以前切界面语言会改写 window.currentLanguage 并重渲染分类（听单被悄悄换掉），
    // 反过来选外语台也会把界面切成英文。现在界面语言只影响文案，
    // 电台筛选语言只由「语言筛选」与 radioFilterLang 决定。
    if (window.eventBus) {
        window.eventBus.on('language-changed', function(lang) {
            console.log('[station-manager] 界面语言切换为', lang, '（电台筛选保持不变）');
        });
    }

    // ============ 场景歌单数据后台静默刷新 ============
    // 与备用电台同样的策略：启动时立即用 APK 内嵌数据（秒开+离线兜底），
    // 后台静默从 API 拉最新数据更新
    function _refreshPlaylistsData() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        // 用 fetch（而非 XHR），15 秒超时（playlists 响应较大，弱网下 5s 不够曾被误杀）
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 15000);
        fetch(apiBase + '/playlists', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.playlists && data.playlists.length) {
                    window.PLAYLISTS_DATA = data;
                    // 当前处于场景歌单相关页面时，局部刷新对应区域
                    _rerenderSceneSection();
                }
            })
            .catch(function() { clearTimeout(timer); /* 无网络/超时/API 未就绪，静默跳过，继续用内嵌数据 */ });
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshPlaylistsData, 3000);

    // ============ 节假日作息方案（决定 工作日/周末 场景时间表） ============
    // 服务器 /api/v1/date-status 返回：法定放假日→weekend 时间表；调休补班的周六日→weekday 时间表。
    // 未就绪/离线时，slot 判定退回本地“按星期”判断。
    function _refreshDateStatus(retries) {
        retries = retries || 0;
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 15000);
        fetch(apiBase + '/date-status', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.scheme) {
                    window.DATE_STATUS = data;
                    console.log('[SceneSlot] 作息方案:', data.date, data.scheme,
                        data.is_holiday ? '(法定假日)' : (data.is_makeup_workday ? '(调休补班)' : ''));
                    _rerenderSceneSection();
                }
            })
            .catch(function() {
                clearTimeout(timer); /* 离线/超时：先退回本地星期判断，稍后自动重试 */
                if (retries < 4) {
                    setTimeout(function() { _refreshDateStatus(retries + 1); }, (retries + 1) * 10000);
                }
            });
    }
    function _rerenderSceneSection() {
        if (window._currentCategory === 'recommend' || window._currentCategory === 'discover') {
            var sceneContainer = document.getElementById('pageHome');
            if (!sceneContainer) return;
            if (window._currentCategory === 'discover') _renderDiscoveryPage(sceneContainer);
            else _renderRecommendPage(sceneContainer);
        }
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshDateStatus, 3000);

    // ============ 全球热播 TOP 数据后台刷新 ============
    // 原静态文件 stations_top.js 改为 API 动态拉取：启动后先以内置/兜底数据秒开，
    // 后台静默从 /api/v1/stations/top 拉最新数据更新 window.TOP_DURATION_STATIONS
    function _refreshTopStations() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        // 用 fetch（而非 XHR），8 秒超时
        var controller = new AbortController();
        var timer = setTimeout(function() { controller.abort(); }, 8000);
        fetch(apiBase + '/stations/top?limit=50', { signal: controller.signal, mode: 'cors' })
            .then(function(r) { return r.ok ? r.json() : Promise.reject(r.status); })
            .then(function(data) {
                clearTimeout(timer);
                if (data && data.data && data.data.length) {
                    window.TOP_DURATION_STATIONS = data.data;
                    // 如果当前在热播相关页面，局部刷新对应区域
                    if (window._currentCategory === 'recommend') {
                        var container = document.getElementById('pageHome');
                        if (container) _renderRecommendPage(container);
                    }
                    // 热播类栏目以 showCategoryAll 覆盖层展示：若覆盖层正打开，用最新 TOP 数据重渲染
                    var _hotOverlay = document.querySelector('.category-all-overlay[data-category-key="hot"], .category-all-overlay[data-category-key="localHot"]');
                    if (_hotOverlay) {
                        window.showCategoryAll(_hotOverlay.getAttribute('data-category-key'));
                    }
                }
            })
            .catch(function() { clearTimeout(timer); /* 无网络/超时/API 未就绪，静默跳过，继续用内置数据 */ });
    }
    // 启动后稍后执行（不阻塞首页渲染）
    setTimeout(_refreshTopStations, 3000);
    // 服务器连通检测（启动后立即测一次，后续每 60 秒自动轮询）
    setTimeout(_startConnectivityCheck, 100);

    // ============ 用户位置感知（每 60 秒更新，变化时重新拉取电台）============
    // 定位优先级：手动选择 > 浏览器定位 > IP 兜底，解析链由 user-location.js 负责，
    // 此处只消费结果并刷新 UI。window.USER_LOCATION 结构：
    //   { country, country_name, language, language_code, state, state_name, source, origin }
    window.USER_LOCATION = null;
    window.NEARBY_STATIONS = [];   // 附近电台缓存（按定位的国家/省份查询，由 _fetchNearbyStations 填充）
    // 附近电台的 localStorage 缓存：冷启动先用上次成功的结果铺首屏，避免推荐页那一栏
    // 先空着、过一会儿才蹦出来（线上查询要走网络，几百毫秒起步）。
    // meta 用来判断缓存是否还属于当前地区（用户跨省/跨国时不能拿旧结果充数）。
    var NEARBY_CACHE_KEY = 'brNearbyCache';
    window._nearbyCacheMeta = null;
    function _readNearbyCache() {
        try {
            var c = JSON.parse(localStorage.getItem(NEARBY_CACHE_KEY) || 'null');
            if (!c || !c.stations || !c.stations.length) return null;
            return c;
        } catch (e) { return null; }
    }
    function _writeNearbyCache(cc, state, stateName, stations) {
        try {
            localStorage.setItem(NEARBY_CACHE_KEY, JSON.stringify({
                cc: cc, state: state || '', state_name: stateName || '',
                ts: Date.now(), stations: stations
            }));
        } catch (e) { /* 隐私模式 / 配额满：忽略，只是下次冷启动要等网络 */ }
    }
    // USER_LOCATION 结构：
    //   { country, country_name, language, language_code, state, state_name, source, origin, geo_lat, geo_long }
    //   geo_lat/geo_long: GPS 定位时写入，用于计算距离排序；IP/手动时无此字段
    var _userLocationTimer = null;

    function _applyUserLocation(data) {
        if (!data || !data.country) return;
        var prev = window.USER_LOCATION;
        window.USER_LOCATION = data;
        var _ccUp = (data.country || '').toUpperCase();
        var _stateNow = data.state || '';
        // 冷启动：同名地区的缓存结果先顶上，推荐页「附近电台」不必等网络
        if (!window.NEARBY_STATIONS.length) {
            var _cached = _readNearbyCache();
            if (_cached && (_cached.cc || '').toUpperCase() === _ccUp && (_cached.state || '') === _stateNow) {
                window.NEARBY_STATIONS = _cached.stations;
                window._nearbyCacheMeta = { cc: _ccUp, state: _stateNow };
            }
        }
        // 国家或州/省变化：清空旧的附近电台缓存，避免串地区
        //（缓存刚铺上的首屏属于当前地区时不清，否则等于白铺）
        if (!prev || prev.country !== data.country || (prev.state || '') !== _stateNow) {
            var _meta = window._nearbyCacheMeta;
            if (!_meta || _meta.cc !== _ccUp || (_meta.state || '') !== _stateNow) {
                window.NEARBY_STATIONS = [];
            }
        }
        // 按国家+省份拉取附近电台（异步，完成后自动局部刷新推荐页）
        _fetchNearbyStations(data);
        // 位置变化或首次加载：刷新电台列表
        if (!prev || prev.country !== data.country) {
            console.log('[geo] location ready:', data.country + '/' + (data.state || '-')
                + ' via ' + (data.origin || data.source || '?')
                + (prev ? ' (' + prev.country + '→' + data.country + ')' : ' (first load)'));
            _refreshTopStations();
            // 若当前在 recommend / localHot 页面，立即局部刷新
            var cat = window._currentCategory;
            if (cat === 'recommend') {
                var c = document.getElementById('pageHome');
                if (c) _renderRecommendPage(c);
            }
            // 热播类栏目以 showCategoryAll 覆盖层展示：若覆盖层正打开，用最新 TOP 数据重渲染
            var _hotOverlay2 = document.querySelector('.category-all-overlay[data-category-key="hot"], .category-all-overlay[data-category-key="localHot"]');
            if (_hotOverlay2) {
                window.showCategoryAll(_hotOverlay2.getAttribute('data-category-key'));
            }
        }
        // 无论位置是否变化，若当前在 recommend 页且 stations 已就绪，也刷新一次（应对推荐页先于位置加载完成的时序问题）
        if (window._currentCategory === 'recommend' && window.stations && window.stations.length > 0) {
            var gc = document.getElementById('pageHome');
            if (gc) _renderRecommendPage(gc);
        }
    }

    function _fetchUserLocation() {
        if (!window.UserLocation) return;   // 定位模块未加载时保持现状，不影响主流程
        // 位置没变时 UserLocation 不会广播（_notify 内部按国家/省份去重），
        // 但"附近电台"仍需按每分钟节奏重新拉取（电台会上线/下线、排序会变），
        // 所以这里显式消费解析结果；引用相同说明 _notify 刚处理过同一份位置，跳过以免重复请求。
        window.UserLocation.refresh().then(function (loc) {
            if (!loc || !loc.country) return;
            if (window.USER_LOCATION === loc) return;
            _applyUserLocation(loc);
        });
    }

    // 附近电台：按定位的国家/省份查询线上电台
    // 匹配键顺序：state_name('Shandong'/'California'，命中率最高) → state 代码('CA') → 国家级兜底
    // 结果写入 window.NEARBY_STATIONS，完成后若在推荐页则局部刷新
    var _nearbyReqSeq = 0;
    function _fetchNearbyStations(loc) {
        if (!loc || !loc.country) return;
        var cc = (loc.country || '').toUpperCase();
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var keys = [];
        if (loc.state_name) keys.push(loc.state_name);
        if (loc.state && loc.state !== loc.state_name) keys.push(loc.state);

        var seq = ++_nearbyReqSeq;   // 请求序号：防止旧位置响应覆盖新位置结果
        var collected = [];
        var seen = {};

        // 1477：走 /stations/nearby（不受会员搜索深度门控，不按在线状态裁剪），
        // 一次拿满整个省/州，首屏 12 个 +「显示更多」分段放出
        var NEARBY_LIMIT = 200;
        function _pull(stateKey) {
            var url = apiBase + '/stations/nearby?country=' + encodeURIComponent(cc)
                + '&limit=' + NEARBY_LIMIT;
            if (stateKey) url += '&state=' + encodeURIComponent(stateKey);
            return fetch(url, { mode: 'cors' })
                .then(function(r) { return r.ok ? r.json() : null; })
                .then(function(j) {
                    var batch = (j && (j.data || j)) || [];
                    if (Array.isArray(batch)) {
                        batch.forEach(function(s) {
                            if (!s) return;
                            var k = s.station_uuid || resolveStreamUrl(s) || s.id;
                            if (k && !seen[k]) { seen[k] = 1; collected.push(s); }
                        });
                    }
                })
                .catch(function() {});
        }

        var steps = keys.slice();
        var needFallback = keys.length > 0;
        if (!steps.length) steps.push('');   // 无州省信息：直接国家级

        var p = Promise.resolve();
        steps.forEach(function(k) {
            p = p.then(function() {
                if (collected.length >= NEARBY_LIMIT) return;   // 已够上限条数，无需继续
                return _pull(k);
            });
        });
        p.then(function() {
            if (collected.length === 0 && needFallback) return _pull('');   // 州省均无结果 → 国家级兜底
        }).then(function() {
            if (seq !== _nearbyReqSeq) return;   // 已被更新的请求取代，丢弃
            if (collected.length === 0) {
                // 线上没结果（含请求失败/超时）：退回本地兜底的同地区电台，
                // 否则推荐页那一栏会一直停在「加载中」占位
                if (typeof _nearbyLocalFallback === 'function' && cc) {
                    var _fb = _nearbyLocalFallback(cc, loc.state, window.currentLanguage || 'english');
                    if (_fb.length) {
                        window.NEARBY_STATIONS = _fb;
                        _paintNearbySection();
                    }
                }
                return;
            }
            // 按距离排序：用户有 GPS 经纬度且电台有 geo_lat/geo_long 时启用
            var userLat = loc.geo_lat;
            var userLon = loc.geo_long;
            if (typeof userLat === 'number' && typeof userLon === 'number') {
                collected.sort(function(a, b) {
                    var aLat = a.geo_lat, aLon = a.geo_long;
                    var bLat = b.geo_lat, bLon = b.geo_long;
                    if (aLat == null || aLon == null) return 1;
                    if (bLat == null || bLon == null) return -1;
                    return _haversineDist(userLat, userLon, aLat, aLon)
                         - _haversineDist(userLat, userLon, bLat, bLon);
                });
            }
            window.NEARBY_STATIONS = collected.slice(0, NEARBY_LIMIT);
            window._nearbyCacheMeta = { cc: cc, state: loc.state || '' };
            _writeNearbyCache(cc, loc.state, loc.state_name, window.NEARBY_STATIONS);
            console.log('[nearby] ' + cc + (loc.state_name ? '/' + loc.state_name : '') + ' → ' + window.NEARBY_STATIONS.length + ' 个附近电台');
            _paintNearbySection();
        });
    }
    /** 附近电台结果就绪后刷新推荐页那一栏：优先就地补齐（不整页重渲染） */
    function _paintNearbySection() {
        if (typeof window._refreshNearbySection === 'function') {
            window._refreshNearbySection(window.NEARBY_STATIONS);   // 该入口自己会按需退回整页重渲染
            return;
        }
        if (window._currentCategory === 'recommend') {
            var c = document.getElementById('pageHome');
            if (c) _renderRecommendPage(c);
        }
    }

    // 启动后先解析一次，之后每 60 秒轮询；手动切换地区时由 UserLocation 主动广播
    if (window.UserLocation) {
        window.UserLocation.subscribe(_applyUserLocation);
        _fetchUserLocation();
        _userLocationTimer = setInterval(_fetchUserLocation, 60 * 1000);
    }

    // ============ 服务器连通检测（固定阈值 + 连续失败确认）============
    var _connectivityTimer = null;
    var _failStreak = 0;     // 连续失败次数，>=3 次才判定"断开"
    var CONNECT_OK_MS = 1000;    // <1s → 畅通
    var CONNECT_SLOW_MS = 3000;  // 1s~3s+ → 缓慢（慢≠断开，最多标"缓慢"）
    // 缓存最新检测结果，供所有页面渲染时使用
    window._connectivityStatus = { time: '', label: 'checking', dotColor: '#aaa' };
    function _checkConnectivity() {
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        var t0 = Date.now();
        fetch(apiBase + '/ping', { mode: 'cors' })
            .then(function(r) {
                if (!r.ok) throw new Error(r.status);
                return r.json();
            })
            .then(function() {
                var ms = Date.now() - t0;
                _failStreak = 0;  // 恢复成功，清零失败计数
                var label = ms < CONNECT_OK_MS ? 'ok' : 'slow';
                var dotColor = ms < CONNECT_OK_MS ? '#4caf50' : '#ff9800';
                var timeStr = ('0' + new Date().getHours()).slice(-2) + ':' + ('0' + new Date().getMinutes()).slice(-2);
                window._connectivityStatus = { time: timeStr, label: label, dotColor: dotColor };
                _renderMineConnStatus();
            })
            .catch(function() {
                // 单次失败不立即标"断开"，连续 3 次才确认（避免网络抖动误报）
                _failStreak++;
                var timeStr = ('0' + new Date().getHours()).slice(-2) + ':' + ('0' + new Date().getMinutes()).slice(-2);
                if (_failStreak >= 3) {
                    window._connectivityStatus = { time: timeStr, label: 'offline', dotColor: '#f44336' };
                } else {
                    window._connectivityStatus = { time: timeStr, label: 'slow', dotColor: '#ff9800' };
                }
                _renderMineConnStatus();
            });
    }
    // 每 60 秒轮询
    function _startConnectivityCheck() {
        _checkConnectivity();
        _fetchStationStats();
        _renderMineConnStatus();
        if (_connectivityTimer) clearInterval(_connectivityTimer);
        _connectivityTimer = setInterval(function() {
            _checkConnectivity();
            _fetchStationStats();
        }, 60000);
    }

    // ============ 电台统计（底部显示：可用/今日新增/检测进度）============
    // 缓存最新统计结果，供所有页面渲染时使用
    window._stationStats = null;
    var _statsSubBound = false;
    // 统一的应用入口：无论数据来自本模块 60s 轮询还是 server-status 探针触发的拉取，
    // 都从这里落到 window._stationStats + 页脚 + 收藏页语速阈值（订阅收口，P2-③）
    function _applyStationStats(d) {
        if (!d) return;
        window._stationStats = d;
        // 若当前页面已渲染完成，立即刷新底部统计行
        var footer = document.getElementById('pageFooterStats');
        if (footer) footer.innerHTML = _buildStatsHTML();
        // 语速动态阈值（P40/P70）已就绪：若正在收藏页且阈值较上次有变化，重渲染刷新徽标分档
        if (window._currentCategory === 'favorites' && d
            && typeof d.speech_rate_p40 === 'number' && typeof d.speech_rate_p70 === 'number') {
            var prev = _speechRateThresholds;
            var changed = prev.p40 !== d.speech_rate_p40 || prev.p70 !== d.speech_rate_p70;
            if (changed) {
                _speechRateThresholds = { p40: d.speech_rate_p40, p70: d.speech_rate_p70 };
                _renderCategoryContent('favorites');
            }
        }
    }
    function _ensureStatsSub() {
        if (_statsSubBound || !(typeof window._BRStats === 'object' && window._BRStats)) return;
        _statsSubBound = true;
        window._BRStats.subscribe(_applyStationStats);
    }
    function _fetchStationStats() {
        if (typeof window._BRStats === 'object' && window._BRStats) {
            // P2-③ stats 单一真源：Promise 去重 + 60s TTL 缓存（与 server-status 探针共享同一请求）
            _ensureStatsSub();
            window._BRStats.get().then(_applyStationStats).catch(function() {
                // 统计拉取失败不影响主流程，保留上次缓存
            });
            return;
        }
        // 兜底：stats-source.js 缺失时保留原直连 fetch 行为
        var apiBase = (typeof window.getApiUrl === 'function' ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1');
        fetch(apiBase + '/stats', { mode: 'cors' })
            .then(function(r) {
                if (!r.ok) throw new Error(r.status);
                return r.json();
            })
            .then(_applyStationStats)
            .catch(function() {
                // 统计拉取失败不影响主流程，保留上次缓存
            });
    }
    /** 生成连贯单段的统计信息（可用/今日新增 + 三项检测进度） */
    function _buildStatsHTML() {
        var _t = window.t || function(k) { return k; };
        var d = window._stationStats;
        if (!d) return '';
        var n = function(v) { return (typeof v === 'number') ? v.toLocaleString() : (v || 0); };
        var available = _t('footerStatsAvailable', n(d.active_stations), n(d.new_today));
        var checks = _t('footerStatsChecks', n(d.connectivity_tested), n(d.loudness_tested), n(d.content_analyzed));
        var sep = (window.getLanguage && window.getLanguage() === 'en') ? '; ' : '；';
        return '<div class="page-footer-stats">' + available + sep + checks + '</div>';
    }
    /** P2（2026-11-07）：列表页不再挂运营文案（连接状态/电台统计），页脚迁「我的」页固定槽位
        （#mineServerStatus）；本函数保留签名供老调用点，恒返回空串。 */
    function _buildConnectivityHTML() {
        return '';
    }
    /** P2（2026-11-07）：60s 轮询把服务器状态刷新到「我的」页固定槽位 */
    function _renderMineConnStatus() {
        var s = window._connectivityStatus || { time: '', label: 'checking', dotColor: '#aaa' };
        var _t = window.t || function(k) { return k; };
        var labelMap = { checking: _t('connChecking'), ok: _t('connOk'), slow: _t('connSlow'), offline: _t('connOffline') };
        var label = labelMap[s.label] || s.label;
        var text = document.getElementById('mineConnText');
        var dot = document.querySelector('#mineConnStatus .cstatus-dot');
        if (text) text.textContent = (s.time ? (s.time + ' · ') : '') + _t('connPrefix') + label;
        if (dot) dot.style.color = s.dotColor || '#aaa';
    }
    window._renderMineConnStatus = _renderMineConnStatus;
    // 暴露给分类磁贴页（category-tiles.js 独立模块，无法访问本闭包内部函数）
    window._buildConnectivityHTML = _buildConnectivityHTML;
    window._speechRateTier = _speechRateTier;

    // ============ 语言切换 → 立即重渲染运行状态卡片体（2026-12-08）============
    // 「我的」页运行状态卡（#mineServerStatus）的两段文案——连接状态与电台统计——
    // 都由本闭包的 _renderMineConnStatus() / _buildStatsHTML() 生成，语言键在 en 段齐全
    // （connPrefix / connChecking / footerStatsAvailable / footerStatsChecks 等）。
    // 但这两个函数原先只在 60s 轮询里被调用，applyTranslations 又不碰它们（它们是运行时
    // 状态，不是静态 DOM），于是切语言后卡片标题已是英文、卡片体仍是中文，直到下一次
    // 轮询才自愈 —— 表现为「英文翻译不完整」。这里在语言变更时立即重渲染一次。
    function _rerenderMineStatusOnLangChange() {
        _renderMineConnStatus();
        var footer = document.getElementById('pageFooterStats');
        if (footer) footer.innerHTML = _buildStatsHTML();
    }
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        window.eventBus.on('language-changed', _rerenderMineStatusOnLangChange);
    }

    // ============ 统一热度取数（2026-12-07）============
    // 背景：同一个电台在不同栏目的 clickcount 来自不同时期的快照——
    //   「我的收藏」用 localStorage.radioFavorites 里的旧 clickcount（如 434 / 1286），
    //   「猜你喜欢」用当日 API 缓存（服务端已 heat AS clickcount，如 611 / 1798），
    //   列表页与详情抽屉又各读一次旧值。渲染层只读 clickcount，故同台数字不一致。
    // 口径：当日推荐缓存 heat > 对象自带 heat > 旧 clickcount。
    // 调用方在推荐缓存刷新后把 _brHeatMap 置空即可失效。
    window._brHeatMap = null;
    window.brHeat = function (st) {
        if (!st) return 0;
        var id = String(st.id || st.station_id || '');
        try {
            var today = new Date().toISOString().slice(0, 10);
            var map = window._brHeatMap;
            if (!map || map.date !== today) {
                var c = JSON.parse(localStorage.getItem('br_recommend_cache') || 'null');
                var m = {};
                if (c && c.date === today && Array.isArray(c.stations)) {
                    c.stations.forEach(function (s) {
                        var k = String(s.station_id || s.id || '');
                        if (k && typeof s.clickcount === 'number') m[k] = s.clickcount;
                    });
                }
                map = { date: today, map: m };
                window._brHeatMap = map;
            }
            if (id && map.map[id] != null) return map.map[id];
        } catch (e) {}
        var h = parseInt(st.heat, 10) || 0;
        if (h > 0) return h;
        return parseInt(st.clickcount, 10) || 0;
    };

    // ============ 电台分享 ============

    /**
     * 弹出分享弹窗，显示进度和结果
     */
    var _shareModal = null;
    var _shareModalContent = null;

