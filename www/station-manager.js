/**
 * station-manager.js - 电台管理：加载、显示、播放
 * 从 index.html 提取，全局作用域
 */
// 注意：不使用 'use strict' —— 本文件在全局作用域与其它脚本共享变量，
// 且部分变量通过隐式赋值创建（如 _currentListenStation），严格模式会抛 ReferenceError。

// ============ 全局配置 ============
var API_BASE_URL = 'https://breezeradio.com.cn';  // API 基础 URL

// ============ 全局变量（与 index.html 共享）============
    let stations = [];
    let currentOffset = 0;           // 分页偏移量（每次 +200）
    let currentStationIndex = -1;
    let currentStationName = "";
    let playbackStartTime = 0;
    let _currentPlayingStation = null;
    let currentExoPlayerUrl = '';
    let hasShownError = false;
    let totalStations = 0;
    let isUsingExoPlayer = false;
    let showInvalid = false;
    let invalidStations = [];
    let currentLanguage = 'english';
    let currentSearchQuery = '';
    let searchOffset = 0;
    let _isAISearchMode = false;  // AI 语义搜索模式：跳过本地文字过滤
    let favorites = [];
    let savedVolume = 1.0;
    window.isStabilized = true;
    let longPressTimer = null;
    let longPressIndex = -1;
    const testedStationUrls = new Set();

    // 动态延迟分位数（每次 stations 更新后重新计算）
    let delayStats = { p33: 300, p66: 800, mean: 0, mode: 0, count: 0 };
    let playStationLock = false;  // 防止 playStation 并发执行
    let _currentDisplayList = []; // 当前筛选后显示的电台列表（用于上下首切换）
    // 收听历史：Session 模式 — 每次播放只记 1 条
    let _currentListenStation = null;  // { id, name } 当前收听会话
    let _currentListenStartTime = 0;  // Date.now() 会话开始时间
    let _autoReportTimer = null;  // 定时自动上报定时器（每 5 分钟）
    let _autoDelayTimer = null;  // 定时自动延迟检测定时器（每 5 分钟）
    const AUTO_REPORT_INTERVAL = 5 * 60 * 1000;  // 5 分钟（毫秒）

    /**
     * 自动上报收听时长（每 5 分钟触发一次）
     * 上报"从开始播放到现在的累计时长"，替换上一次上报的时长
     * 不重置起始时间，持续累加
     */
    function autoReportDuration() {
        if (!_currentListenStation || !_currentListenStartTime) return;
        if (!window.recordListeningHistory || !window.isLoggedIn()) return;
        
        var elapsed = Math.round((Date.now() - _currentListenStartTime) / 1000);
        if (elapsed >= 30) {
            // 上报从会话开始到当前的累计时长（不重置起始时间）
            window.recordListeningHistory(_currentListenStation.id, elapsed, 'auto');
            console.log('📡 自动上报收听时长: ' + Math.round(elapsed / 60) + ' 分钟（累计）');
        }
    }

    /**
     * 自动检测并上报当前播放电台的延迟（每 5 分钟触发一次）
     * 检测当前电台的流延迟，上报到服务器，并更新 UI 显示
     */
    function autoReportDelay() {
        if (!_currentPlayingStation) return;
        
        var station = _currentPlayingStation;
        var stationUrl = station.url_resolved || station.url;
        if (!stationUrl) return;
        
        console.log('🔄 开始检测延迟: ' + (station.name || stationUrl));
        
        var startTime = Date.now();
        var timeoutId = setTimeout(function() {
            console.log('⏰ 延迟检测超时');
        }, 10000);  // 10 秒超时
        
        // 创建一个短暂的音频连接来检测延迟
        var audioTest = new Audio();
        audioTest.preload = 'none';
        
        var handleResult = function(actualDelayMs, corsIssue) {
            clearTimeout(timeoutId);
            try { audioTest.pause(); } catch(e) {}
            try { audioTest.src = ''; } catch(e) {}
            
            // 上报延迟数据到服务器
            var sid = station.stationuuid || station.id;
            if (sid) {
                var body = JSON.stringify({
                    station_id: String(sid),
                    delay_ms: Math.round(actualDelayMs),
                    success: !corsIssue
                });
                
                fetch('https://breezeradio.com.cn/api/v1/checkin', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: body
                }).catch(function() {
                    console.log('⚠️ 延迟上报失败');
                });
                
                console.log('📡 自动上报延迟: ' + Math.round(actualDelayMs) + 'ms' + (corsIssue ? ' (CORS 限制)' : ''));
                
                // 更新当前电台对象的延迟数据，触发 UI 更新
                station.delay_ms = Math.round(actualDelayMs);
                station.lastcheckok = !corsIssue;
                station.lastchecktime = new Date().toISOString().slice(0, 19).replace('T', ' ');
                
                // 刷新 UI 显示
                if (typeof window.updateStationDelayDisplay === 'function') {
                    window.updateStationDelayDisplay(station);
                }
            }
        };
        
        // 尝试加载流头部来检测延迟
        audioTest.addEventListener('loadedmetadata', function() {
            var delayMs = Date.now() - startTime;
            handleResult(delayMs, false);
        }, { once: true });
        
        audioTest.addEventListener('error', function(e) {
            // 即使出错也尝试估算延迟（从发起请求到报错的时间）
            var elapsed = Date.now() - startTime;
            var isCors = e.target.error && e.target.error.code === e.target.error.ABORT_ERR;
            
            // 如果是 CORS 错误，用之前的延迟数据或标记为不可测
            if (elapsed < 2000) {
                // 连接很快失败，可能是 CORS 或网络问题
                handleResult(0, isCors);
            } else {
                // 有一定延迟，说明部分连通
                handleResult(elapsed, false);
            }
        }, { once: true });
        
        // 设置超时保护
        setTimeout(function() {
            if (!audioTest._done) {
                audioTest._done = true;
                handleResult(0, true);  // 超时，标记为 CORS 或网络问题
            }
        }, 10000);
        
        // 尝试播放（只加载头部，不真正播放）
        try {
            audioTest.src = stationUrl;
            audioTest.load();
        } catch(e) {
            handleResult(0, true);
        }
    }

    /**
     * 启动自动上报定时器
     */
    function startAutoReport() {
        if (_autoReportTimer) return;  // 已启动
        _autoReportTimer = setInterval(autoReportDuration, AUTO_REPORT_INTERVAL);
        console.log('⏰ 自动上报定时器已启动（每 5 分钟）');
    }
    
    /**
     * 启动自动延迟检测定时器（每 5 分钟）
     */
    function startAutoDelayCheck() {
        if (_autoDelayTimer) return;  // 已启动
        _autoDelayTimer = setInterval(autoReportDelay, AUTO_REPORT_INTERVAL);
        console.log('🔄 自动延迟检测定时器已启动（每 5 分钟）');
    }
    
    /**
     * 停止自动延迟检测定时器
     */
    function stopAutoDelayCheck() {
        if (_autoDelayTimer) {
            clearInterval(_autoDelayTimer);
            _autoDelayTimer = null;
            console.log('🔄 自动延迟检测定时器已停止');
        }
    }

    /**
     * 停止自动上报定时器
     */
    function stopAutoReport() {
        if (_autoReportTimer) {
            clearInterval(_autoReportTimer);
            _autoReportTimer = null;
            console.log('⏰ 自动上报定时器已停止');
        }
    }

    /**
     * 结束当前收听会话：计算总时长，>=30s 则上报 1 条记录，<30s 丢弃
     */
    function finalizeListenSession() {
        // 先停止自动上报和延迟检测
        stopAutoReport();
        stopAutoDelayCheck();
        
        if (_currentListenStation && _currentListenStartTime > 0) {
            // 当使用 Native 播放器时，检查 Native 层是否已代为上报（如通知栏停止）。
            // 若已上报则跳过，避免重复上报超长时长。
            var nativeDone = isUsingExoPlayer && window.RadioPlayer
                && typeof window.RadioPlayer.consumeNativeReported === 'function'
                && window.RadioPlayer.consumeNativeReported();
            if (!nativeDone) {
                var duration = Math.round((Date.now() - _currentListenStartTime) / 1000);
                if (duration >= 30 && window.recordListeningHistory && window.isLoggedIn()) {
                    window.recordListeningHistory(_currentListenStation.id, duration, 'play');
                }
            }
        }
        _currentListenStation = null;
        _currentListenStartTime = 0;
        _currentPlayingStation = null;  // 清空当前播放电台
    }

    /**
     * 开始新收听会话：保存电台和起始时间，启动自动上报
     */
    function startListenSession(station) {
        if (!station || !window.isLoggedIn()) return;
        var sid = station.id || station.station_uuid || station.name || '';
        if (!sid) return;
        _currentListenStation = { id: sid, name: station.name || '' };
        _currentListenStartTime = Date.now();
        // 启动自动上报定时器
        startAutoReport();
        // 立即检测一次延迟
        autoReportDelay();
        // 启动自动延迟检测定时器
        startAutoDelayCheck();
    }

    /**
     * 完全停止播放：停止历史上报 → 停止 HLS → 暂停 Audio → 停止 ExoPlayer → 重置 UI
     */
    function stopPlayback() {
        var audio = document.getElementById('audioPlayer');
        var playIcon = document.getElementById('playIcon');
        finalizeListenSession();  // 结束当前收听会话
        // 停止 stall 检测
        if (audio && audio._stallMonitor) {
            clearInterval(audio._stallMonitor);
            audio._stallMonitor = null;
        }
        // 销毁 HLS 实例
        if (audio && audio._hls) {
            try { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); } catch(e) {}
            audio._hls = null;
        }
        // 暂停 Web Audio
        if (audio) {
            if (!audio.paused) { try { audio.pause(); } catch(e) {} }
            try { audio.removeAttribute('src'); audio.load(); } catch(e) {}
        }
        // 暂停 ExoPlayer
        if (isUsingExoPlayer && window.RadioPlayer) {
            try { window.RadioPlayer.pause(); } catch(e) {}
        }
        // 停止可视化
        stopVisualization();
        // 重置播放图标状态
        if (playIcon) {
            playIcon.classList.remove('playing', 'paused', 'pulse-simulated');
        }
        // 重置当前电台索引
        currentStationIndex = -1;
        _currentPlayingStation = null;
        currentExoPlayerUrl = '';
        isUsingExoPlayer = false;
        window.isUsingExoPlayer = false;
        // 更新 UI
        updateStationHighlight();
        displayFavorites();
        // 清空播放显示信息（退出登录后跳过登录时，不能显示旧电台名）
        var mq = document.getElementById('stationMarquee');
        if (mq) {
            mq.classList.add('stopped');
            mq.textContent = '正在播放: 未选择电台';
            mq.style.animation = 'none';
        }
        window.currentStationName = '';
    }



    // ============ 模块函数 ============

    function loadStations() {
        const listEl = document.getElementById('stationList');
        if (!listEl) return;
        
        // 骨架屏：6 个 shimmer 卡片
        listEl.innerHTML = '<div class="skeleton-container">' +
            Array(6).fill('<div class="skeleton-item skeleton-shimmer"><div class="skeleton-icon"></div><div class="skeleton-lines"><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>').join('') +
            '</div>';
        
        currentLanguage = 'english';
        currentSearchQuery = '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';
        
        // 加载策略：优先使用 API 的 builtin_stations（240个），失败则降级到 BUILTIN_STATIONS（100个）
        try {
            var cached = _loadCachedBuiltinStations();
            if (cached && cached.length > 0) {
                stations = cached;
                displayStations(stations, false);
                updateHeaderPlaceholder();
                console.log('已显示缓存的备用电台（' + stations.length + '个），后台尝试连接 API...');
            } else if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
                stations = BUILTIN_STATIONS;
                displayStations(stations, false);
                updateHeaderPlaceholder();
                console.log('已显示内置电台（' + stations.length + '个），后台尝试连接 API...');
            } else {
                // 降级：使用备份的5个电台
                stations = getBackupStations();
                displayStations(stations, true, true);
                updateHeaderPlaceholder();
                console.log('已显示备用电台，后台尝试连接 API...');
            }
        } catch (e) {
            console.error('加载备用电台失败:', e);
        }
        
        // 立即拉取服务器 builtin_stations（240个），替换 top100
        _fetchAndCacheBuiltinStations(true);
        
        // 后台拉取服务器 top100，失败则保留当前列表
        fetchTop100().then(function() {
            // stations 加载完成后，补全旧收藏数据
            if (typeof enrichFavorites === 'function') enrichFavorites();
        });
        
        // 启动后第 8 分钟（480 秒）拉取新的备用电台列表并缓存到 localStorage
        _scheduleBuiltinStationsUpdate();
        
        // 检查 URL 参数（分享链接打开时自动播放）
        _checkShareUrlParams();
    }
    
    /**
     * 检查 URL 参数，如果是分享链接则自动播放
     */
    function _checkShareUrlParams() {
        try {
            var params = new URLSearchParams(location.search);
            var shareUuid = params.get('uuid');
            var shareUrl = params.get('url');
            var shareName = params.get('name');
            var shareFavicon = params.get('favicon');
            
            // ----- 新增：检测短链接 ?s={code} 或 /s/{code} 路径 -----
            var shortCode = params.get('s');
            if (!shortCode) {
                // 检查路径是否包含 /s/{code}
                var pathMatch = location.pathname.match(/^\/s\/([a-zA-Z0-9]+)/);
                if (pathMatch) shortCode = pathMatch[1];
            }
            
            if (shortCode) {
                console.log('[Share] 检测到短链接代码: ' + shortCode);
                // 通过 API 解析短代码
                var resolveUrl = API_BASE_URL + '/api/resolve/' + encodeURIComponent(shortCode);
                fetch(resolveUrl)
                    .then(function(r) {
                        if (!r.ok) throw new Error('HTTP ' + r.status);
                        return r.json();
                    })
                    .then(function(data) {
                        if (data.station_uuid) {
                            console.log('[Share] 解析成功，跳转到 /live/' + data.station_uuid);
                            window.location.href = '/live/' + data.station_uuid + '?uuid=' + encodeURIComponent(data.station_uuid) + '&url=' + encodeURIComponent(data.url) + '&name=' + encodeURIComponent(data.name) + '&favicon=' + encodeURIComponent(data.favicon || '') + '&lang=' + (data.lang || 'zh');
                        } else if (data.url) {
                            // 降级：直接跳转
                            window.location.href = data.url;
                        } else {
                            console.warn('[Share] 无法解析短代码: ' + shortCode + '，无可用数据');
                        }
                    })
                    .catch(function(err) {
                        console.warn('[Share] 解析短代码 ' + shortCode + ' 失败:', err.message || err);
                    });
                return;
            }
            
            if (!shareUuid && !shareUrl) return;
            
            console.log('[Share] 检测到分享链接参数:', { uuid: shareUuid, name: shareName });
            
            // 先尝试 ID 匹配
            if (shareUuid && stations && stations.length > 0) {
                for (var i = 0; i < stations.length; i++) {
                    var sUuid = stations[i].station_uuid || stations[i].stationuuid || stations[i].id || '';
                    if (sUuid === shareUuid) {
                        console.log('[Share] ID 匹配成功: ' + stations[i].name);
                        if (typeof playStation === 'function') playStation(i);
                        return;
                    }
                }
            }
            
            // 直接播放
            if (shareUrl && typeof window.playDirectUrl === 'function') {
                console.log('[Share] URL 直连播放: ' + (shareName || shareUrl));
                window.playDirectUrl(shareUrl, shareName || '电台', shareFavicon || '', shareUuid || '');
                return;
            }
            
            console.log('[Share] 无法播放：未找到匹配电台');
        } catch(e) {
            console.warn('[Share] 检查分享链接参数失败:', e);
        }
    }

    function getBackupStations() {
        // 从 Radio Browser API 获取的有效电台（2026-05-14 更新）
        return [
            {
                name: 'Classic Vinyl HD',
                url: 'https://icecast.walmradio.com:8443/classic',
                url_resolved: 'https://icecast.walmradio.com:8443/classic',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: '',
                clickcount: 100000,
                tags: 'classic rock'
            },
            {
                name: 'BBC World Service',
                url: 'http://stream.live.vc.bbcmedia.co.uk/bbc_world_service',
                url_resolved: 'http://stream.live.vc.bbcmedia.co.uk/bbc_world_service',
                country: 'UK',
                countrycode: 'GB',
                language: 'english',
                favicon: 'https://www.bbc.com/favicon.ico',
                clickcount: 95000,
                tags: 'news,world'
            },
            {
                name: 'SWR3',
                url: 'https://livestream.swr.de/sw282p3/swr3/play.mp3',
                url_resolved: 'https://livestream.swr.de/sw282p3/swr3/play.mp3',
                country: 'Germany',
                countrycode: 'DE',
                language: 'german',
                favicon: '',
                clickcount: 90000,
                tags: 'pop,entertainment'
            },
            {
                name: 'Radio Paradise',
                url: 'http://stream-uk1.radioparadise.com/aac-320',
                url_resolved: 'http://stream-uk1.radioparadise.com/aac-320',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: 'https://www.radioparadise.com/favicon.ico',
                clickcount: 85000,
                tags: 'eclectic'
            },
            {
                name: 'KEXP 90.3 FM',
                url: 'http://live-mp3-128.kexp.org/kexp128.mp3',
                url_resolved: 'http://live-mp3-128.kexp.org/kexp128.mp3',
                country: 'USA',
                countrycode: 'US',
                language: 'english',
                favicon: 'https://www.kexp.org/favicon.ico',
                clickcount: 80000,
                tags: 'indie,alternative'
            }
        ];
    }

    // 防并发：语言筛选和"更多"共享一个锁
    let _isLangLoading = false;

    async function loadStationsFromAPI(isLoadMore = false) {
        // 服务器失联时跳过 API 调用
        if (window._brServerStatus && !window._brServerStatus.isOnline()) {
            console.log('[loadStationsFromAPI] 服务器离线，跳过 API 调用');
            return;
        }
        try {
            if (!isLoadMore) currentOffset = 0;
            const apiBase = getApiUrl();
            
            // 语言筛选模式：循环拉取，直到凑够 20 个匹配的电台
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites' && currentLanguage !== 'new') {
                // 防并发：如果正在加载，跳过
                if (_isLangLoading) {
                    console.log('[loadStationsFromAPI] 语言加载中，跳过重复请求');
                    return;
                }
                _isLangLoading = true;

                const langLower = currentLanguage.toLowerCase();
                const collected = [];
                let apiOffset = currentOffset; // 从全局偏移继续，不写死 0
                const TARGET = 20;
                let attempts = 0;
                const MAX_ATTEMPTS = 10;
                
                while (collected.length < TARGET && attempts < MAX_ATTEMPTS && apiOffset < 2000) {
                    attempts++;
                    let url = apiBase + '/stations?limit=100&offset=' + apiOffset + '&rand=1&status=online&language=' + encodeURIComponent(currentLanguage);
                    console.log('[loadStationsFromAPI] 语言筛选拉取 #' + attempts + ' offset=' + apiOffset);
                    try {
                        const resp = await apiFetch(url, {}, 15000);
                        if (!resp.ok) break;
                        const j = await resp.json();
                        const batch = j.data || j;
                        if (!batch || batch.length === 0) break;
                        const matching = batch.filter(s =>
                            s && s.language && s.language.toLowerCase().includes(langLower)
                        );
                        matching.forEach(s => {
                            const key = s.url_resolved || s.url;
                            const exists = collected.some(c => (c.url_resolved || c.url) === key);
                            if (!exists) collected.push(s);
                        });
                        apiOffset += batch.length;
                    } catch(e) {
                        console.warn('[loadStationsFromAPI] 拉取失败 #' + attempts + ':', e.message);
                        break;
                    }
                }
                
                console.log('[loadStationsFromAPI] 语言=' + currentLanguage + ' 共收集到 ' + collected.length + ' 个匹配电台（' + attempts + ' 次请求）');
                
                if (collected.length > 0) {
                    if (isLoadMore) {
                        const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                        collected.forEach(s => {
                            const key = s.url_resolved || s.url;
                            if (!existingUrls.has(key)) {
                                stations.push(s);
                                existingUrls.add(key);
                            }
                        });
                    } else {
                        stations = collected;
                    }
                    currentOffset = apiOffset; // 正确更新偏移
                    displayStations(stations, true);
                }
                _isLangLoading = false;
                return;
            }
            
            // 非语言筛选：原有逻辑（默认只加载在线电台）
            let url;
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                url = apiBase + '/stations?limit=100&rand=1&status=online&language=' + encodeURIComponent(currentLanguage);
            } else {
                url = apiBase + '/stations?limit=100&offset=' + currentOffset + '&status=online&sort=clickcount&order=desc';
            }
            console.log('[loadStationsFromAPI] 请求 API:', url);
            const response = await apiFetch(url, {}, 15000);
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            
            const json = await response.json();
            const apiStations = json.data || json;
            let validStations = apiStations;

            // 客户端二次过滤：兜底检查（服务端已用 ILIKE 模糊匹配）
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                const langLower = currentLanguage.toLowerCase();
                const beforeCount = validStations.length;
                validStations = validStations.filter(s =>
                    s && s.language && s.language.toLowerCase().includes(langLower)
                );
                if (validStations.length < beforeCount) {
                    console.warn('[loadStationsFromAPI] 客户端语言过滤：' + beforeCount + ' → ' + validStations.length + '（移除了' + (beforeCount - validStations.length) + '个不匹配的电台）');
                }
            }
            
            if (validStations.length > 0) {
                if (isLoadMore) {
                    // 追加模式：合并去重
                    const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                    validStations.forEach(s => {
                        const urlKey = s.url_resolved || s.url;
                        if (!existingUrls.has(urlKey)) {
                            stations.push(s);
                            existingUrls.add(urlKey);
                        }
                    });
                } else {
                    stations = validStations;
                }
                currentOffset += validStations.length;
                displayStations(stations, true);
                console.log('✅ API 电台加载成功（' + validStations.length + '个，总计：' + stations.length + '个）');
                
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) {
                    statusEl.style.display = 'none';
                }
            }
        } catch (error) {
            _isLangLoading = false;  // 🔥 修复：错误时也释放锁，防止无限滚动卡死
            console.error('❌ API 加载失败:', error.message);
            const statusEl = document.getElementById('statusMessage');
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.style.background = '#fff3e0';
                statusEl.style.color = '#e65100';
                statusEl.innerHTML = window.t('networkErrorWithRetry', error.message) + '<button onclick="loadStationsFromAPI()" style="margin-left:8px;padding:4px 12px;border:none;border-radius:6px;background:#e65100;color:white;cursor:pointer;">' + window.t('retry') + '</button>';
            }
        }
    }


    // ============ 每日新台：拉取最新入库电台 ============
    async function loadNewStationsFromAPI() {
        // 服务器失联时跳过 API 调用
        if (window._brServerStatus && !window._brServerStatus.isOnline()) {
            console.log('[loadNewStationsFromAPI] 服务器离线，跳过');
            return;
        }
        try {
            const apiBase = getApiUrl();
            const url = apiBase + '/stations/new?limit=30';
            console.log('[loadNewStationsFromAPI] 请求:', url);
            const response = await apiFetch(url, {}, 15000);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const json = await response.json();
            const newStations = json.data || json;
            if (newStations.length > 0) {
                stations = newStations;
                currentOffset = 0;
                displayStations(stations, true);
                // 更新延迟统计为默认值（新台延迟未知）
                delayStats = { p33: 300, p66: 800, mean: 0, mode: 0, count: 0 };
                console.log('[loadNewStationsFromAPI] ✅ 加载了 ' + newStations.length + ' 个新电台');
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) statusEl.style.display = 'none';
            } else {
                console.log('[loadNewStationsFromAPI] 暂无新电台数据');
                showStatusMsg('暂无新增电台', 3000);
            }
        } catch (error) {
            console.error('[loadNewStationsFromAPI] 加载失败:', error.message);
            showStatusMsg('加载新台失败: ' + error.message, 4000);
        }
    }


    // ============ 拉取服务器 top100（启动时调用）============
    async function fetchTop100(retryCount) {
        if (retryCount === undefined) retryCount = 0;
        // 服务器失联时跳过 API 调用，保留内置列表
        if (window._brServerStatus && !window._brServerStatus.isOnline()) {
            console.log('[fetchTop100] 服务器离线，跳过 API 查询，保留内置列表');
            if (typeof enrichFavorites === 'function') enrichFavorites();
            return;
        }
        try {
            const apiBase = getApiUrl();
            const url = apiBase + '/stations/top100';
            console.log('[fetchTop100] 请求:', url);
            const response = await apiFetch(url, {}, 15000);
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const json = await response.json();
            // 从服务端获取延迟统计阈值
            if (json.delay_stats) {
                delayStats = json.delay_stats;
                console.log('[delayStats] 服务端阈值: p33=' + delayStats.p33 + 'ms, p66=' + delayStats.p66 + 'ms, 均值=' + delayStats.mean + 'ms, 众数=' + delayStats.mode + 'ms, 样本=' + delayStats.count);
            }
            const top100 = json.data || json;
            if (top100.length > 0) {
                stations = top100;
                currentOffset = stations.length;
                displayStations(stations, false);
                console.log('[fetchTop100] ✅ 已更新本地列表（' + top100.length + '个）');
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) statusEl.style.display = 'none';
            }
        } catch (e) {
            console.warn('[fetchTop100] 拉取失败 (重试' + retryCount + '):', e.message);
            if (retryCount < 1 && (e.message.includes('500') || e.message.includes('Failed to fetch'))) {
                console.log('[fetchTop100] 3秒后重试...');
                await new Promise(r => setTimeout(r, 3000));
                return fetchTop100(retryCount + 1);
            }
            console.warn('[fetchTop100] 使用内置列表');
        }
        if (typeof enrichFavorites === 'function') enrichFavorites();
    }

    // ============ 加载更多电台（分页）============
    window.loadMoreStations = async function() {
        // 收藏页面不触发"更多"
        if (currentLanguage === 'favorites') return;
        // 喜好排序模式：使用偏好 API 分页
        if (_isPreferenceMode) {
            console.log('[loadMoreStations] 推荐排序加载更多，offset=' + currentOffset);
            await _loadPreferenceSorted(true);
            return;
        }
        if (_isLangLoading) {
            // 等待锁释放，最多等 3 秒
            console.log('[loadMoreStations] 语言加载中，等待...');
            for (var w = 0; w < 30; w++) {
                await new Promise(function(r) { setTimeout(r, 100); });
                if (!_isLangLoading) break;
            }
            if (_isLangLoading) {
                console.log('[loadMoreStations] 等待超时，继续执行');
            }
        }
        if (currentSearchQuery) {
            // 搜索模式：从服务器搜索更多
            await bottomSearchStationsAPI(currentSearchQuery);
        } else {
            console.log('[loadMoreStations] 加载更多电台，offset=' + currentOffset);
            await loadStationsFromAPI(true);
        }
    };

    // ============ 渲染函数已移至 station-renderer.js ============
    //   updateStationHighlight, INVALID_FAVICON_PATTERNS, isValidFavicon,
    //   safeFaviconUrl, delayClass, displayStations, updateHeaderPlaceholder,
    //   startMarquee, markStationConnected, markStationInvalidIcon
    //   countryToFlag, heatLevel, formatClicks, renderStationItemHTML
    // ============ HLS 函数已移至 station-hls.js ============
    //   _CORS_BAD, _isCorsRestricted, _createHlsProxyLoader,
    //   _loadHlsViaProxy, _getFreshStationUrl, initHlsPlayback

    async function playStation(index) {
        if (playStationLock) {
            console.log('[playStation] 锁定中，跳过并发调用');
            return;
        }
        playStationLock = true;
        hasShownError = false;
        try {
            if (index < 0 || index >= stations.length) return;

        const station = stations[index];
        const audio = document.getElementById('audioPlayer');
        const playIcon = document.getElementById('playIcon');

        // 用 URL 判断是否是同一个电台（比 index 更可靠）
        const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length)
            ? stations[currentStationIndex] : null;
        const isSameStation = currentStation && station &&
            ((currentStation.url && station.url && currentStation.url === station.url) ||
             (currentStation.url_resolved && station.url_resolved && currentStation.url_resolved === station.url_resolved));

        // 核心逻辑：同一个电台，切换播放/暂停
        if (isSameStation) {
            const isPlaying = playIcon.classList.contains('playing');

            if (isPlaying) {
                // 当前正在播放 → 暂停
                finalizeListenSession();  // 记录本次收听会话
                playIcon.classList.remove('playing', 'pulse-simulated');
                playIcon.classList.add('paused');
                if (isUsingExoPlayer && window.RadioPlayer) {
                    window.RadioPlayer.pause();
                } else if (audio) {
                    audio.pause();
                }
                stopVisualization();

                updateStationHighlight();
                displayFavorites();
                return;
            } else {
                // 当前已暂停 → 恢复播放
                // 注意：Android ExoPlayer 的 resume() 可能在 pause() 后不可靠，
                // 改用 play(url) 重新开始播放（支持断点续播）
                if (isUsingExoPlayer && window.RadioPlayer && currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(currentExoPlayerUrl);
                    } catch (e) {
                        console.error('ExoPlayer resume 失败，尝试重新播放:', e);
                    }
                    startListenSession(station);
                    playIcon.classList.add('pulse-simulated');
                    playIcon.classList.remove('paused');
                    playIcon.classList.add('playing');
                    updateStationHighlight();
                    displayFavorites();
                } else if (audio) {
                    audio.play().then(() => {
                        startListenSession(station);
                        startVisualization();
                        playIcon.classList.remove('paused');
                        playIcon.classList.add('playing');
                        updateStationHighlight();
                    }).catch(err => console.error('恢复播放失败:', err));
                }
                return;
            }
        }

        // 切换电台前，先结束旧收听会话，再彻底停止上一个播放
        finalizeListenSession();  // 结束上一个电台的收听会话
        if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
        if (audio._hls) { try { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); } catch(e) {} audio._hls = null; }
        if (!audio.paused) {
            try { audio.pause(); } catch(e) {}
        }
        // 给浏览器一个微任务的时间释放资源
        await new Promise(r => setTimeout(r, 50));

        // 同步设置当前电台索引（避免UI高亮慢一拍）
        // 如果播放失败，会在 .catch() 里还原
        currentStationIndex = index;
        playbackStartTime = Date.now();  // 记录开始时间，用于计算延迟
        _currentPlayingStation = station;  // 捕获 station 避免索引过期
        // 立即同步高亮，不等 audio.play() 回调，让用户感觉响应迅速
        updateStationHighlight();

        stopVisualization();
        
        const isFavorited = favorites.some(f => 
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        
        // 已收藏电台播放时，移到收藏列表第一位
        // 注意：playFavorite() 已先处理了排序，此处检测避免重复 saveFavorites()
        if (isFavorited && favorites[0] &&
            station.url !== favorites[0].url &&
            station.url_resolved !== favorites[0].url_resolved) {
            const favIndex = favorites.findIndex(f =>
                f.url === station.url || f.url_resolved === station.url_resolved
            );
            if (favIndex > 0) {
                const favStation = favorites.splice(favIndex, 1)[0];
                favorites.unshift(favStation);
                saveFavorites();
            }
        }
        
        // 优先使用缓存版本
        const audioUrl = await getPlaybackUrl(station);
        if (!audioUrl) {
            console.warn('该电台没有有效的播放地址:', station.name);
            return;
        }
        
        // 切换电台，重置增益状态（让新电台从默认值或 loudness_db 重新计算）
        if (typeof window.resetVolumeGain === 'function') {
            window.resetVolumeGain();
        }

        if (audioUrl.startsWith('exoplayer://') && window.RadioPlayer) {
            isUsingExoPlayer = true;
            window.isUsingExoPlayer = true;
            currentExoPlayerUrl = audioUrl.replace('exoplayer://', '');
            // 清理 WebView <audio> 资源，避免音频会话冲突（两个音频输出导致无声）
            try {
                if (audio._hls) { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); audio._hls = null; }
                audio.removeAttribute('src');
                audio.load();
            } catch(e) { /* ignore */ }
            try {
                if (window.RadioPlayer.setStationId) window.RadioPlayer.setStationId(station.id);
                if (window.RadioPlayer.setAuthToken && window.getAuthToken) window.RadioPlayer.setAuthToken(window.getAuthToken());
                window.RadioPlayer.setStationName(station.name);
                window.RadioPlayer.play(currentExoPlayerUrl);
                startListenSession(station);  // 新收听会话
                startMarquee(station.name);
                // 使用服务器测量的响度预置增益：有 gain_db 走固定增益，否则用 loudness_db 降级
                if (station.gain_db != null && typeof setFixedGain === 'function') {
                    setFixedGain(station.gain_db);
                } else if (station.loudness_db != null && typeof initializeWithPresetGain === 'function') {
                    initializeWithPresetGain(Math.pow(10, station.loudness_db / 20));
                }
            } catch (e) {
                console.error('❌ ExoPlayer.play() 调用失败:', e);
                markStationInvalidIcon(index);
            }

            const playIcon = document.getElementById('playIcon');
            playIcon.classList.remove('paused', 'pulse-simulated');
            playIcon.classList.add('playing', 'pulse-simulated');
            updatePlayerFavoriteBtn();
            updateStationHighlight();
            displayFavorites();
            // "我的"页面：播放状态变化后刷新收藏列表高亮（与 Web 路径一致）
            if (currentLanguage === 'favorites') {
                displayFavoritesList();
            }
            markStationConnected(station);
            return;
        }
        
        isUsingExoPlayer = false;
        window.isUsingExoPlayer = false;
        const actualUrl = audioUrl.startsWith('exoplayer://') ? audioUrl.replace('exoplayer://', '') : audioUrl;
        initAudioContext();
        
        // HLS (.m3u8) 流：委托给 station-hls.js 处理
        const hlsResult = await window.initHlsPlayback(audio, actualUrl, station, index);
        if (hlsResult === 'aborted') {
            return;
        } else if (hlsResult !== 'hls') {
            audio.src = actualUrl;
            audio.load();
        }

        audio.play().then(() => {
            // currentStationIndex 已在前面同步设置
            startListenSession(station);  // 新收听会话
            startMarquee(station.name);

            const playIcon = document.getElementById('playIcon');
            playIcon.classList.remove('paused');
            playIcon.classList.add('playing');
            updatePlayerFavoriteBtn();
            markStationConnected(station);
            updateStationHighlight();
            startVisualization();
            // 使用服务器测量的响度预置增益：有 gain_db 走固定增益，否则用 loudness_db 降级
            if (station.gain_db != null && typeof setFixedGain === 'function') {
                setFixedGain(station.gain_db);
            } else if (station.loudness_db != null && typeof initializeWithPresetGain === 'function') {
                initializeWithPresetGain(Math.pow(10, station.loudness_db / 20));
            }
            // "我的"页面：播放状态变化后刷新收藏列表高亮
            if (currentLanguage === 'favorites') {
                displayFavoritesList();
            }
        }).catch(err => {
            console.error('播放失败:', err, '| url:', (actualUrl || '').substring(0, 120));

            // NotSupportedError + 当前走代理 → 降级直连重试一次
            if (err.name === 'NotSupportedError' && actualUrl && actualUrl.includes('breezeradio.com.cn/proxy')) {
                try {
                    const encoded = actualUrl.split('url=')[1] || '';
                    const directUrl = decodeURIComponent(encoded);
                    if (directUrl && directUrl.startsWith('https://')) {
                        console.warn('[降级] 代理播放失败，尝试直连:', directUrl.substring(0, 80));
                        if (/\.m3u8(\?|$)/i.test(directUrl)) {
                            // HLS 不走代理，直连用 HLS.js
                            const hls = new Hls();
                            hls.loadSource(directUrl);
                            hls.attachMedia(audio);
                            audio._hls = hls;
                            audio.play().then(() => {
                                markStationConnected(station);
                                updateStationHighlight();
                                startVisualization();
                            }).catch(e2 => {
                                console.error('[降级] HLS 直连也失败:', e2);
                                currentStationIndex = -1;
                                updateStationHighlight();
                                markStationInvalidIcon(index);
                            });
                            return;
                        }
                        audio.src = directUrl;
                        audio.load();
                        audio.play().then(() => {
                            markStationConnected(station);
                            updateStationHighlight();
                            startVisualization();
                        }).catch(e2 => {
                            console.error('[降级] 直连也失败:', e2);
                            currentStationIndex = -1;
                            updateStationHighlight();
                            markStationInvalidIcon(index);
                        });
                        return;
                    }
                } catch (eDecode) {
                    console.error('[降级] 解析直连 URL 失败:', eDecode);
                }
            }

            // 完全播放失败，给用户一个友好提示（不要显示技术细节）
            showStatusMsg(window.t('stationNotPlayable'));

            currentStationIndex = -1;
            updateStationHighlight();
            markStationInvalidIcon(index);
        });

        // (displayFavoritesList 已在 audio.play().then() 中处理，无需额外 setTimeout)
        // ----- stall 检测：缓存播完卡住时自动重连 -----
        // 每 5 秒检查 currentTime 是否在推进，15 秒不动则 reload
        if (audio._stallMonitor) clearInterval(audio._stallMonitor);
        let lastTime = audio.currentTime;
        let stallCount = 0;
        audio._stallMonitor = setInterval(() => {
            // 保护：还没拿到任何数据时（readyState<2），不判定为 stall，避免无限重置
            if (audio.readyState < 2) { stallCount = 0; return; }
            if (audio.paused || audio.ended || !audio.src) {
                stallCount = 0;
                return;
            }
            const ct = audio.currentTime;
            if (Math.abs(ct - lastTime) < 0.1) {
                stallCount++;
                if (stallCount >= 3) {  // 15+ 秒没变化
                    console.warn('⚠️ 音频 stall 检测: currentTime 卡在', ct, 's，重新加载');
                    stallCount = 0;
                    const curUrl = (stations[currentStationIndex] && getAudioUrl(stations[currentStationIndex])) || audio.src;
                    if (curUrl && !curUrl.startsWith('exoplayer://')) {
                        if (typeof Hls !== 'undefined' && Hls.isSupported() && audio._hls) {
                            // HLS 直播流：不设置 audio.src，通过 hls.js 恢复
                            console.warn('stall 检测: HLS 流卡顿，通过 hls.js 恢复');
                            stallCount = 0;
                            return;
                        }
                        audio.src = curUrl;
                        audio.load();
                        audio.play().catch(e => console.error('stall 重播失败:', e));
                    }
                }
            } else {
                stallCount = 0;
            }
            lastTime = ct;
        }, 5000);
        } finally {
            playStationLock = false;
        }
    }

    /**
     * 通过 URL 查找电台并播放（供收听历史/我的收听点击使用）
     */
    window.playStationByUrl = function(url, name, favicon, stationId) {
        if (!url) return;
        for (var i = 0; i < stations.length; i++) {
            var s = stations[i];
            if (s.url_resolved === url || s.url === url) {
                playStation(i);
                return;
            }
        }
        // 没找到 → 用 URL 直接播放
        console.warn('[playStationByUrl] 电台不在列表中，直接播放:', (url || '').substring(0, 80));
        window.playDirectUrl(url, name, favicon, stationId);
    };

    /**
     * 直接播放指定 URL（无需 station 已在列表中）
     * 创建一个最小化 station 对象添加到 stations 数组尾部再播放
     */
    window.playDirectUrl = function(url, name, favicon, stationId) {
        if (!url) return;
        name = name || '电台';
        favicon = favicon || '';
        stationId = stationId || 'direct-' + Date.now();
        var station = {
            url: url,
            url_resolved: url,
            name: name,
            favicon: favicon,
            id: stationId,
            station_uuid: String(stationId),
            language: '',
            country: '',
            tags: '',
            codec: '',
            bitrate: 0,
            hls: /\.m3u8(\?|$)/i.test(url),
        };
        var idx = stations.length;
        stations.push(station);
        playStation(idx).then(function() {
            // 播放完成后无需清理，stations 数组增一条不影响体验
        }).catch(function(err) {
            // 播放失败时回滚：从 stations 中移除临时 station
            console.warn('[playDirectUrl] 播放失败, 回滚:', err);
            stations.splice(idx, 1);
            if (currentStationIndex === idx) currentStationIndex = -1;
            updateStationHighlight();
        });
    };

    // ============ 通知栏 & 耳机控制：上一首 / 下一首 ============
    // 在当前筛选显示的列表中切换
    function _findCurrentInDisplayList() {
        if (!_currentDisplayList || _currentDisplayList.length === 0) return -1;
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return -1;
        const current = stations[currentStationIndex];
        if (!current) return -1;
        return _currentDisplayList.findIndex(s =>
            s && current && (
                (s.url && current.url && s.url === current.url) ||
                (s.url_resolved && current.url_resolved && s.url_resolved === current.url_resolved)
            )
        );
    }
    function _findInStationsByDisplayIdx(displayIdx) {
        if (!_currentDisplayList || displayIdx < 0 || displayIdx >= _currentDisplayList.length) return -1;
        const target = _currentDisplayList[displayIdx];
        if (!target) return -1;
        return stations.findIndex(s =>
            s && target && (
                (s.url && target.url && s.url === target.url) ||
                (s.url_resolved && target.url_resolved && s.url_resolved === target.url_resolved)
            )
        );
    }
    function playNextStation() {
        const displayIdx = _findCurrentInDisplayList();
        if (displayIdx < 0) {
            // 当前电台不在显示列表 → 从头播放
            if (_currentDisplayList.length > 0) {
                const si = _findInStationsByDisplayIdx(0);
                if (si >= 0) playStation(si);
            } else if (stations.length > 0) {
                playStation(0);
            }
            return;
        }
        const nextDisplayIdx = (displayIdx + 1) % _currentDisplayList.length;
        const si = _findInStationsByDisplayIdx(nextDisplayIdx);
        if (si >= 0) playStation(si);
    }
    function playPreviousStation() {
        const displayIdx = _findCurrentInDisplayList();
        if (displayIdx < 0) {
            // 当前电台不在显示列表 → 从末尾播放
            if (_currentDisplayList.length > 0) {
                const last = _currentDisplayList.length - 1;
                const si = _findInStationsByDisplayIdx(last);
                if (si >= 0) playStation(si);
            } else if (stations.length > 0) {
                playStation(stations.length - 1);
            }
            return;
        }
        const prevDisplayIdx = (displayIdx - 1 + _currentDisplayList.length) % _currentDisplayList.length;
        const si = _findInStationsByDisplayIdx(prevDisplayIdx);
        if (si >= 0) playStation(si);
    }

    function togglePlay() {
        const audio = document.getElementById('audioPlayer');
        const playIcon = document.getElementById('playIcon');

        if (isUsingExoPlayer) {
            if (playIcon.classList.contains('playing')) {
                // ExoPlayer 暂停 → 记录收听会话
                finalizeListenSession();
                playIcon.classList.remove('playing', 'pulse-simulated');
                playIcon.classList.add('paused');
                if (window.RadioPlayer) window.RadioPlayer.pause();
                stopVisualization();
                updateStationHighlight();
                displayFavorites();
            } else {
                // ExoPlayer 恢复播放 → 启动新会话
                if (window.RadioPlayer && currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(currentExoPlayerUrl);
                    } catch (e) {
                        console.error('togglePlay ExoPlayer 恢复失败:', e);
                    }
                }
                if (currentStationIndex >= 0 && currentStationIndex < stations.length) {
                    startListenSession(stations[currentStationIndex]);
                }
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing', 'pulse-simulated');
                updateStationHighlight();
                displayFavorites();
            }
            return;
        }

        if (!audio.src || audio.src === location.href) {
            if (stations.length > 0) playStation(0);
            return;
        }

        initAudioContext();

        if (audio.paused) {
            audio.play().then(() => {
                // Web Audio 恢复播放 → 启动新会话
                if (currentStationIndex >= 0 && currentStationIndex < stations.length) {
                    startListenSession(stations[currentStationIndex]);
                }
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing');
                startVisualization();
                updateStationHighlight();
            });
        } else {
            // Web Audio 暂停 → 记录收听会话
            finalizeListenSession();
            audio.pause();
            playIcon.classList.remove('playing');
            playIcon.classList.add('paused');
            stopVisualization();
            updateStationHighlight();
        }
    }





    // "我的"按钮：在主列表区域渲染完整收藏列表

    // 构建收藏电台的显示列表（仅保留在全局 stations 中能找到的收藏）

    // 在主列表区域渲染完整收藏列表（与 displayStations 渲染格式一致）





    function reportPlayback(station, delayMs) {
        const sid = station && (station.stationuuid || station.id);
        if (!sid) return;
        try {
            var body = JSON.stringify({station_id: String(sid), delay_ms: Math.round(delayMs), success: true});
            const checkinTimeout = new Promise((_, reject) => {
                setTimeout(() => reject(new Error('Timeout')), 5000);
            });
            Promise.race([
                fetch('https://breezeradio.com.cn/api/v1/checkin', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: body
                }),
                checkinTimeout
            ]).catch(function(){});
        } catch(e) {}
    }

    function initViewMode() {
        const saved = localStorage.getItem('viewMode') || 'list';
        setViewMode(saved, true);
    }

    function setViewMode(mode, silent) {
        const listEl = document.getElementById('stationList');
        const listBtn = document.getElementById('viewListBtn');
        const cardBtn = document.getElementById('viewCardBtn');
        const toggleBtn = document.getElementById('bottomViewToggleBtn');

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
            // 收藏页面必须渲染收藏列表，不能调 displayStations（stations 可能不完整）
            if (currentLanguage === 'favorites') {
                displayFavoritesList();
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
        window.isStabilized = typeof window.isVolumeStabilized === 'function'
            ? window.isVolumeStabilized() : true;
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

    function getAudioUrl(station) {
        const url = station.url_resolved || station.url || '';
        if (!url) return '';
        
        const isNative = !!(window.Capacitor && window.RadioPlayer);
        
        if (isNative) {
            // 四通道路由前缀：根据 station.proxy 字段和 URL 特征决定
            let proxy = station.proxy || 'auto';
            
            // HLS m3u8 流含相对路径索引，走代理会路径断裂，强制直连
            if (/\.m3u8(\?|$)/i.test(url)) {
                proxy = 'direct';
            }
            
            let prefix = 'exoplayer://';
            if (proxy === 'direct')   prefix += 'direct://';
            else if (proxy === 'tencent') prefix += 'tencent://';
            else if (proxy === 'render')  prefix += 'render://';
            return prefix + url;
        }
        
        // Web 端：统一走腾讯云代理
        // HLS m3u8 流含相对路径索引，走代理会路径断裂，直连
        if (/\.m3u8(\?|$)/i.test(url)) {
            return url.replace(/^http:\/\//, 'https://');
        }
        // 国内电台直连，境外走腾讯云代理
        if (/radio\.cn|china/i.test(url)) {
            return url;
        }
        // 走腾讯云代理
        const proxyUrl = 'https://breezeradio.com.cn/proxy/audio?url=';
        return proxyUrl + encodeURIComponent(url);
    }

    async function detectProxy() {
        // 兼容旧版 WebView：AbortSignal.timeout 可能不存在
        
        // 尝试连接云端代理
        try {
            const resp = await fetchWithTimeout('https://breezeradio.com.cn/proxy/health', 3000);
            if (resp.ok) {
                console.log('✅ 代理服务器连通');
                return;
            }
        } catch (e) {}
        
        // 尝试连接 Radio Browser API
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

    function _loadCachedBuiltinStations() {
        try {
            var raw = localStorage.getItem(BUILTIN_CACHE_KEY);
            if (!raw) return null;
            var data = JSON.parse(raw);
            if (!Array.isArray(data) || data.length === 0) return null;
            console.log('[BuiltinCache] 从 localStorage 加载 ' + data.length + ' 个备用电台');
            return data;
        } catch (e) {
            console.warn('[BuiltinCache] 读取缓存失败:', e);
            return null;
        }
    }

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
        // 启动后第 8 分钟（480 秒）拉取新列表
        var delayMs = 8 * 60 * 1000; // 480000ms
        console.log('[BuiltinCache] 计划 ' + (delayMs / 1000) + ' 秒后更新备用电台列表');
        setTimeout(function() {
            _fetchAndCacheBuiltinStations();
        }, delayMs);
    }

    async function _fetchAndCacheBuiltinStations(immediateReplace = false) {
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
                console.log('[BuiltinCache] ✅ 已更新备用电台缓存（' + list.length + '个）');
                
                // 如果立即替换，更新当前显示的列表
                if (immediateReplace && typeof displayStations === 'function') {
                    displayStations(list, false);
                    updateHeaderPlaceholder();
                    console.log('[BuiltinCache] 🔄 已替换为服务器备用电台（' + list.length + '个）');
                }
            } else {
                console.warn('[BuiltinCache] 返回数据为空');
            }
        } catch (e) {
            console.warn('[BuiltinCache] 拉取失败:', e.message);
        }
    }

    // updateHeaderPlaceholder 已移至 station-renderer.js

    // ============ 暴露到全局 ============
    // 注意：updateStationHighlight, isValidFavicon, safeFaviconUrl, displayStations,
    //       startMarquee, markStationConnected, markStationInvalidIcon, updateHeaderPlaceholder
    //       已在 station-renderer.js 中导出
    window.loadStations = loadStations;
    window.getBackupStations = getBackupStations;
    window.loadStationsFromAPI = loadStationsFromAPI;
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

    // 导出 stations 数组（使用 getter 保持引用同步）
    // 必须用 getter：stations 会被 reassign（如 = apiStations），
    // 如果直接 window.stations = stations，reassign 后 window.stations 还是旧引用。
    Object.defineProperty(window, 'stations', {
        get() { return stations; },
        configurable: true
    });

    // 导出 favorites 数组（使用 getter 保持引用同步）
    // 供 cache-system.js 中 showCachePicker 按正确索引取收藏电台
    Object.defineProperty(window, 'favorites', {
        get() { return favorites; },
        set(val) { favorites = val; },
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
            if (typeof displayFavorites === 'function') displayFavorites();
        } else {
            // 先本地过滤（即时显示，不等待 API）
            const langLower = lang.toLowerCase();
            const localMatches = stations.filter(s => {
                const stationLang = (s.language || '').toLowerCase();
                return stationLang.includes(langLower);
            });
            if (localMatches.length > 0) {
                console.log('[filterByLanguage] 本地匹配', localMatches.length, '个，先显示');
                displayStations(localMatches);
            }
            // 后台加载更多（追加模式，不覆盖本地结果）
            console.log('[filterByLanguage] 后台加载语言:', lang);
            loadStationsFromAPI(true).catch(err => {
                console.warn('[filterByLanguage] 后台加载失败:', err);
            });
        }

        // 语言提升（已无动态语言槽，保留兼容调用）
        if (lang !== 'all' && lang !== 'favorites' && typeof promoteLanguage === 'function') {
            promoteLanguage(lang);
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
        currentSearchQuery = '';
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
                    const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                    apiStations.forEach(s => {
                        const key = s.url_resolved || s.url;
                        if (!existingUrls.has(key)) {
                            stations.push(s);
                            existingUrls.add(key);
                        }
                    });
                } else {
                    stations = apiStations;
                }
                currentOffset += apiStations.length;
                displayStations(stations, true);
                console.log('[sortByPreference] 加载 ' + apiStations.length + ' 个（总计：' + stations.length + '）');
            } else if (stations.length === 0) {
                if (window.showToast) window.showToast('暂无匹配推荐电台，请多听一些电台后重试', 'info', 4000);
            }
        } catch (error) {
            console.error('[sortByPreference] 加载失败:', error.message);
            if (!isLoadMore) {
                if (window.showToast) window.showToast('推荐排序加载失败: ' + error.message, 'error', 4000);
            }
        }
    }

    // 在 loadStationsFromAPI 中重置喜好模式
    const _origLoadStationsFromAPI = loadStationsFromAPI;
    loadStationsFromAPI = function(isLoadMore) {
        _isPreferenceMode = false;
        return _origLoadStationsFromAPI(isLoadMore);
    };

    // ============ 信息栏空函数（保留兼容） ============
    window.updateStationInfoBar = function() {};
    window.hideStationInfoBar = function() {};
    window.openStationHomepage = function() {};
    window.closeHomepageViewer = function() {};

    // ============ 无限滚动：滑到底部自动加载更多 ============
    let _isLoadingMore = false;
    window.addEventListener('scroll', function() {
        if (_isLoadingMore) return;
        if (_isLangLoading) return;  // 语言加载中，不触发滚动加载
        // 收藏页面不触发（主列表显示的是收藏列表）
        if (currentLanguage === 'favorites') return;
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
                // 服务器恢复 → 重新拉取 top100
                console.log('[station-manager] 服务器已恢复，重新拉取电台数据');
                fetchTop100().then(function() {
                    // 恢复用户当前的筛选状态
                    if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                        console.log('[station-manager] 恢复筛选状态:', currentLanguage);
                        filterByLanguage(currentLanguage, null);
                    }
                }).catch(function(err) {
                    console.warn('[station-manager] 恢复后拉取失败:', err);
                });
            } else if (data.status === 'server-offline' && data.oldStatus === 'online') {
                // 服务器失联 → 保留当前列表
                console.log('[station-manager] 服务器失联，保留当前列表');
            }
        });
    }

    // ============ 电台分享 ============

    /**
     * 弹出分享弹窗，显示进度和结果
     */
    var _shareModal = null;
    var _shareModalContent = null;

    function _showShareModal(html) {
        // 移除已有的弹窗
        if (_shareModal) _closeShareModal();
        
        var overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;animation:fadeIn 0.2s ease';
        overlay.id = '_shareOverlay';
        
        var box = document.createElement('div');
        box.style.cssText = 'background:#fff;border-radius:16px;padding:28px 24px;max-width:340px;width:90%;text-align:center;box-shadow:0 8px 40px rgba(0,0,0,0.3);position:relative';
        
        box.innerHTML = html;
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        
        _shareModal = overlay;
        _shareModalContent = box;
        
        // 点击遮罩不关闭，只有点击按钮才能关闭
        return box;
    }

    function _closeShareModal() {
        if (_shareModal) {
            _shareModal.remove();
            _shareModal = null;
            _shareModalContent = null;
        }
    }

    /**
     * 分享当前正在播放的电台
     * 弹出弹窗 → 显示进度 → 完成后显示内容 → 用户确认关闭
     */
    window.shareCurrentStation = function() {
        // 1. 在点击瞬间锁定当前电台信息（避免异步回调时数据被覆盖）
        var station = _currentPlayingStation || (currentStationIndex >= 0 && stations[currentStationIndex] ? stations[currentStationIndex] : null);
        if (!station) {
            if (window.showToast) window.showToast(window.t ? window.t('shareNoStation') : '没有正在播放的电台', 'info', 2000);
            return;
        }
        
        // 逐一捕获当前值——不引用 station 对象，避免后续 station 被修改
        var uuid = String(station.station_uuid || station.stationuuid || station.id || '');
        var stationName = String(station.name || '电台');
        var streamUrl = String(station.url_resolved || station.url || '');
        var favicon = String(station.favicon || '');
        var lang = typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh';
        var sharePrefix = typeof window.t === 'function' ? window.t('shareText' + (lang === 'en' ? 'En' : 'Zh')) : '';
        
        // 2. 显示加载弹窗
        var loadingHtml;
        if (lang === 'en') {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">Generating Share Link...</div><div style="font-size:13px;color:#888">Creating share link and paste it to clipboard</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        } else {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">生成分享链接...</div><div style="font-size:13px;color:#888">正在创建分享链接并复制到剪贴板</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        }
        _showShareModal(loadingHtml);
        
        // 添加旋转动画（只加一次）
        if (!document.getElementById('_shareSpinStyle')) {
            var styleEl = document.createElement('style');
            styleEl.id = '_shareSpinStyle';
            styleEl.textContent = '@keyframes shareSpin{to{transform:rotate(360deg)}}';
            document.head.appendChild(styleEl);
        }
        
        // 3. 构建原始分享 URL
        var params = new URLSearchParams();
        if (uuid) params.set('uuid', uuid);
        if (streamUrl) params.set('url', streamUrl);
        if (stationName) params.set('name', stationName);
        if (favicon) params.set('favicon', favicon);
        params.set('lang', lang);
        
        var originalUrl = 'https://breezeradio.com.cn/live/' + (uuid || 'unknown');
        if (params.toString()) {
            originalUrl += '?' + params.toString();
        }
        
        // 4. 生成短链接 + 获取 AI 描述（并行执行）
        var shortUrlPromise = new Promise(function(resolve) {
            _getShortUrl(originalUrl, function(shortUrl) {
                resolve(shortUrl);
            });
        });
        
        var aiPromise;
        if (uuid) {
            var aiLang = lang || 'zh';
            aiPromise = fetch(API_BASE_URL + '/api/v1/ai/describe?station_uuid=' + uuid + '&lang=' + aiLang)
                .then(function(r) { return r.json(); })
                .then(function(data) { return data.description || ''; })
                .catch(function() { return ''; });
        } else {
            aiPromise = Promise.resolve('');
        }
        
        // 5. 所有并行任务完成后，更新弹窗内容
        Promise.all([shortUrlPromise, aiPromise]).then(function(results) {
            var shortUrl = results[0];
            var aiDesc = results[1];
            
            // 构建完整的分享文本
            var fullText;
            if (aiDesc) {
                fullText = sharePrefix + stationName + '】\n' + aiDesc + '\n' + shortUrl;
            } else {
                fullText = sharePrefix + stationName + '】\n' + shortUrl;
            }
            
            // 复制到剪贴板
            _copyToClipboard(fullText);
            
            // 更新弹窗为完成状态
            var doneHtml;
            if (lang === 'en') {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Link Copied!</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">You can now share this station with your friends:</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + _escapeHtml(fullText) + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + stationName + '</div>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>';
            } else {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">已复制到剪贴板!</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">可以分享给朋友啦，链接内容如下：</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + _escapeHtml(fullText) + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + stationName + '</div>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>';
            }
            
            if (_shareModalContent) {
                _shareModalContent.innerHTML = doneHtml;
            }
        });
    };
    
    function _escapeHtml(text) {
        var div = document.createElement('div');
        div.appendChild(document.createTextNode(text));
        return div.innerHTML;
    }

    /**
     * 获取短链接
     */
    function _getShortUrl(originalUrl, callback) {
        // 使用完整 API URL（兼容 App 内 WebView）
        var apiUrl = API_BASE_URL + '/api/shorten';
        
        // 优先使用后端 API
        fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: originalUrl })
        })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            callback(data.short_url);
        })
        .catch(function() {
            // 如果后端 API 失败，使用前端 Base62 编码缩短
            _encodeShortUrl(originalUrl).then(function(shortUrl) {
                callback(shortUrl);
            });
        });
    }

    /**
     * 前端 Base62 编码缩短 URL（降级方案）
     */
    function _encodeShortUrl(url) {
        // 使用 SHA256 生成短码
        var encoder = new TextEncoder();
        var data = encoder.encode(url);
        
        // 使用 Web Crypto API 计算 SHA256
        return crypto.subtle.digest('SHA-256', data).then(function(hashBuffer) {
            var hashArray = new Uint8Array(hashBuffer);
            // 取前 6 字节，转为 Base62
            var hashInt = parseInt(hashArray.slice(0, 6).toString(), ',');
            var base62 = _toBase62(hashInt);
            
            // 生成短链接（使用独立子域名，避免 X 缓存问题）
            return 'https://s.breezeradio.com.cn/' + base62;
        });
    }

    function _toBase62(num) {
        var BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        if (num === 0) return BASE62[0];
        var result = [];
        while (num > 0) {
            result.push(BASE62[num % 62]);
            num = Math.floor(num / 62);
        }
        return result.reverse().join('');
    }

    /**
     * 显示社交分享选择器
     */
    function _showShareDialog(shortUrl, stationName) {
        // 创建分享弹窗
        var overlay = document.createElement('div');
        overlay.className = 'share-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:10000;display:flex;align-items:flex-end;justify-content:center;';
        overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

        var dialog = document.createElement('div');
        dialog.style.cssText = 'background:#fff;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:480px;max-height:70vh;overflow-y:auto;';

        var title = document.createElement('h3');
        title.textContent = '分享 ' + (stationName || '电台');
        title.style.cssText = 'margin:0 0 16px 0;font-size:18px;color:#333;';
        dialog.appendChild(title);

        // 短链接展示
        var linkBox = document.createElement('div');
        linkBox.style.cssText = 'display:flex;gap:8px;margin-bottom:16px;';

        var linkInput = document.createElement('input');
        linkInput.value = shortUrl;
        linkInput.style.cssText = 'flex:1;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px;';
        linkInput.readOnly = true;
        linkBox.appendChild(linkInput);

        var copyBtn = document.createElement('button');
        copyBtn.textContent = '复制';
        copyBtn.style.cssText = 'padding:10px 16px;background:#007AFF;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;';
        copyBtn.onclick = function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                copyBtn.textContent = '✓ 已复制';
                setTimeout(function() { copyBtn.textContent = '复制'; }, 2000);
            });
        };
        linkBox.appendChild(copyBtn);
        dialog.appendChild(linkBox);

        // 社交分享按钮区域
        var sectionTitle = document.createElement('div');
        sectionTitle.textContent = '分享到';
        sectionTitle.style.cssText = 'font-size:14px;color:#666;margin-bottom:12px;';
        dialog.appendChild(sectionTitle);

        var shareButtons = document.createElement('div');
        shareButtons.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:12px;';

        // 微信
        var wechatBtn = _createShareBtn('💬', '微信', function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(wechatBtn);

        // 微信收藏
        var collectBtn = _createShareBtn('⭐', '收藏', function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(collectBtn);

        // QQ
        var qqBtn = _createShareBtn('🐧', 'QQ', function() {
            _shareToQQ(shortUrl);
        });
        shareButtons.appendChild(qqBtn);

        // 微博
        var weiboBtn = _createShareBtn('🔴', '微博', function() {
            _shareToWeibo(shortUrl, stationName);
        });
        shareButtons.appendChild(weiboBtn);

        // 浏览器分享（Web Share API）
        var browserBtn = _createShareBtn('🔗', '更多', function() {
            _nativeShare(shortUrl, stationName);
        });
        shareButtons.appendChild(browserBtn);

        // 复制链接
        var linkBtn = _createShareBtn('📋', '链接', function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                overlay.remove();
            });
        });
        shareButtons.appendChild(linkBtn);

        // 短信
        var smsBtn = _createShareBtn('📱', '短信', function() {
            window.open('sms:?body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(smsBtn);

        // 邮件
        var emailBtn = _createShareBtn('📧', '邮件', function() {
            window.open('mailto:?subject=' + encodeURIComponent('分享电台：' + (stationName || '')) + '&body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(emailBtn);

        dialog.appendChild(shareButtons);

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.textContent = '取消';
        closeBtn.style.cssText = 'width:100%;margin-top:16px;padding:12px;background:#f5f5f5;color:#666;border:none;border-radius:8px;font-size:16px;cursor:pointer;';
        closeBtn.onclick = function() { overlay.remove(); };
        dialog.appendChild(closeBtn);

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
    }

    function _createShareBtn(icon, label, onclick) {
        var btn = document.createElement('button');
        btn.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;padding:12px 8px;border:1px solid #eee;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;color:#666;';
        btn.innerHTML = '<span style="font-size:24px;">' + icon + '</span>' + label;
        btn.onclick = onclick;
        return btn;
    }

    /**
     * 分享到微信（复制链接提示扫码）
     */
    function _shareToWeChat(shortUrl) {
        // 尝试使用 Web Share API
        if (navigator.share) {
            navigator.share({ title: '分享电台', url: shortUrl }).catch(function() {});
        } else {
            // 复制链接，提示用户在微信中粘贴
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                document.querySelector('.share-overlay')?.remove();
            });
        }
    }

    /**
     * 分享到 QQ
     */
    function _shareToQQ(shortUrl) {
        var qqUrl = 'https://connect.qq.com/widget/shareqq/index.html?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent('分享电台');
        window.open(qqUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 分享到微博
     */
    function _shareToWeibo(shortUrl, stationName) {
        var weiboUrl = 'https://service.weibo.com/share/share.php?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent(stationName || '分享电台');
        window.open(weiboUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 使用原生分享（Web Share API）
     */
    function _nativeShare(shortUrl, stationName) {
        if (navigator.share) {
            navigator.share({
                title: stationName || '分享电台',
                url: shortUrl
            }).catch(function() {});
        } else {
            // 不支持 Web Share API，降级为复制链接
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            });
        }
    }

    function _copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _fallbackCopy(text);
            });
        } else {
            _fallbackCopy(text);
        }
    }

    function _fallbackCopy(text) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
        } catch (e) {
            if (window.showToast) window.showToast('复制失败，请手动复制链接', 'error', 2000);
        }
        document.body.removeChild(ta);
    }

    // 暴露给虚拟滚动等其他模块（使用 getter/setter 保持同步）
    Object.defineProperty(window, 'currentLanguage', {
        get() { return currentLanguage; },
        set(val) { currentLanguage = val; },
        configurable: true
    });
    Object.defineProperty(window, 'currentSearchQuery', {
        get() { return currentSearchQuery; },
        set(val) { currentSearchQuery = val; },
        configurable: true
    });
    Object.defineProperty(window, '_isAISearchMode', {
        get() { return _isAISearchMode; },
        set(val) { _isAISearchMode = val; },
        configurable: true
    });
    Object.defineProperty(window, '_currentDisplayList', {
        get() { return _currentDisplayList; },
        set(val) { _currentDisplayList = val; },
        configurable: true
    });

    window.filterByLanguage = filterByLanguage;
    console.log('[station-manager.js] filterByLanguage 已注册');

    // ============ MediaSession API: 锁屏/通知栏/耳机媒体控制 ============
    function initMediaSession() {
        if (!('mediaSession' in navigator)) {
            console.log('[MediaSession] 不支持 MediaSession API');
            return;
        }
        console.log('[MediaSession] 初始化媒体会话控制');

        // 获取当前播放电台信息
        function getStationInfo() {
            if (currentStationIndex < 0 || currentStationIndex >= stations.length) return null;
            return stations[currentStationIndex];
        }

        // 更新 MediaSession 元数据
        function updateMediaSessionMetadata() {
            const station = getStationInfo();
            if (!station) return;

            navigator.mediaSession.metadata = new MediaMetadata({
                title: station.name || '电台',
                artist: station.country || '',
                album: 'BreezeRadio',
                artwork: station.favicon ? [
                    { src: station.favicon, sizes: '96x96', type: 'image/png' }
                ] : undefined
            });
        }

        // 注册动作处理器
        navigator.mediaSession.setActionHandler('play', function() {
            console.log('[MediaSession] play 动作');
            togglePlay();
        });

        navigator.mediaSession.setActionHandler('pause', function() {
            console.log('[MediaSession] pause 动作');
            togglePlay();
        });

        navigator.mediaSession.setActionHandler('previoustrack', function() {
            console.log('[MediaSession] previoustrack 动作');
            try { playPreviousStation(); } catch(e) { console.error('[MediaSession] previoustrack error:', e); }
        });

        navigator.mediaSession.setActionHandler('nexttrack', function() {
            console.log('[MediaSession] nexttrack 动作');
            try { playNextStation(); } catch(e) { console.error('[MediaSession] nexttrack error:', e); }
        });

        // ============ 后台媒体命令轮询（熄屏耳机按键后备机制） ============
        // 熄屏时 WebView JS timers 可能被暂停，evaluateJavascript 不执行。
        // onResume 后 JS 恢复运行，setInterval 立即消费积压的命令。
        // 同时 MainActivity.onPause() 已通过 resumeTimers() 尽量保持 JS 存活。
        _pollPendingMediaCommand();
        function _pollPendingMediaCommand() {
            try {
                var rp = window.RadioPlayer;
                if (rp && typeof rp.getPendingMediaCommand === 'function') {
                    var cmd = rp.getPendingMediaCommand();
                    if (cmd === 'skip_next') {
                        console.log('[MediaCmd] 轮询到 skip_next');
                        try { playNextStation(); } catch(e) { console.error('[MediaCmd] skip_next error:', e); }
                    } else if (cmd === 'skip_prev') {
                        console.log('[MediaCmd] 轮询到 skip_prev');
                        try { playPreviousStation(); } catch(e) { console.error('[MediaCmd] skip_prev error:', e); }
                    }
                }
            } catch (e) {
                // 忽略轮询错误（RadioPlayer 未就绪时可能抛异常）
            }
            // 使用 setInterval 替代 setTimeout，更稳定
            setTimeout(_pollPendingMediaCommand, 100);
        }

        // 监听播放状态变化，更新元数据
        const origPlayStation = playStation;
        const origTogglePlay = togglePlay;

        // 包装 playStation 以更新元数据
        window.playStation = function(index) {
            const result = origPlayStation(index);
            setTimeout(updateMediaSessionMetadata, 100);
            return result;
        };

        // 包装 togglePlay 以更新元数据
        window.togglePlay = function() {
            const result = origTogglePlay();
            setTimeout(updateMediaSessionMetadata, 100);
            return result;
        };

        // 初始更新元数据
        updateMediaSessionMetadata();
    }

    // 页面加载后初始化 MediaSession
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initMediaSession);
    } else {
        initMediaSession();
    }
