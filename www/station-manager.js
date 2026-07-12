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
    let _wasPlayingBeforeOffline = false;   // 断网/卡顿前正在播放，待恢复
    let _wasPlayingStationUrl = null;        // 断网前正在播放的电台 URL（供查找用）
    let _autoResumeRetries = 0;             // 自动续播重试计数
    const _MAX_AUTO_RESUME_RETRIES = 2;     // 自动续播最多重试 2 次
    const _NETWORK_STABLE_DELAY = 1500;     // 网络稳定等待窗口 1.5s
    let currentExoPlayerUrl = '';
    let _exoPlayingGen = 0;          // ExoPlayer 播放代数计数器
    let _exoPlaybackTimer = null;    // ExoPlayer 播放状态轮询定时器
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
        if (!window.recordListeningHistory) return;
        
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
        
        // 保留旧的延迟数据，检测失败时恢复
        var oldDelayMs = station.delay_ms || 0;
        var oldLastcheckok = station.lastcheckok;
        var oldLastchecktime = station.lastchecktime;
        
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
            var sid = station.station_uuid || station.stationuuid || station.id;
            // 防御：station_uuid 列是 uuid 类型，非 UUID 字符串会 500，故仅合法 UUID 才上报
            var _uuidRe = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            if (sid && _uuidRe.test(String(sid))) {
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
                // 如果检测失败（delay_ms=0 或 corsIssue=true），保留旧数据不变
                if (actualDelayMs > 0 && !corsIssue) {
                    station.delay_ms = Math.round(actualDelayMs);
                    station.lastcheckok = true;
                    station.lastchecktime = new Date().toISOString().slice(0, 19).replace('T', ' ');
                } else {
                    // 检测失败，恢复旧数据
                    station.delay_ms = oldDelayMs;
                    station.lastcheckok = oldLastcheckok;
                    station.lastchecktime = oldLastchecktime;
                    console.log('⚠️ 延迟检测失败，保留旧数据: ' + (oldDelayMs > 0 ? oldDelayMs + 'ms' : '--'));
                }
                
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
                if (duration >= 30 && window.recordListeningHistory) {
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
        if (!station) return;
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
        _wasPlayingBeforeOffline = false;
    _wasPlayingStationUrl = null;
    _autoResumeRetries = 0;
    // 重置当前电台索引
        currentStationIndex = -1;
        _currentPlayingStation = null;
        currentExoPlayerUrl = '';
        isUsingExoPlayer = false;
        window.isUsingExoPlayer = false;
        // 更新 UI
        updateStationHighlight();
        // 清空播放显示信息（退出登录后跳过登录时，不能显示旧电台名）
        var mq = document.getElementById('stationMarquee');
        if (mq) {
            mq.classList.add('stopped');
            mq.textContent = '正在播放: 未选择电台';
            mq.style.animation = 'none';
        }
        window.currentStationName = '';
    }


    /**
     * 网络恢复后自动续播之前正在播放的电台
     * 包含指数退避重试机制，最多重试 _MAX_AUTO_RESUME_RETRIES 次
     *
     * 关键：URL 查找放在 setTimeout 回调内执行，确保 stations[] 是最新状态。
     */
    function _tryAutoResume() {
        if (!_wasPlayingBeforeOffline || !_wasPlayingStationUrl) {
            return;
        }
        // 清除 audio.onerror 的重试状态（避免定时器冲突）
        var a = document.getElementById('audioPlayer');
        if (a) {
            a._networkRetryCount = 0;
            // 取消所有正在 pending 的 onerror 重试定时器
            if (a._retryTimers && a._retryTimers.length) {
                var cancelCount = a._retryTimers.length;
                a._retryTimers.forEach(function(id) { clearTimeout(id); });
                a._retryTimers = [];
                console.log('[auto-resume] 已取消', cancelCount, '个 onerror 重试定时器');
            }
        }
        console.log('[auto-resume] 网络已恢复，尝试续播');
        _autoResumeRetries++;
        setTimeout(function() {
            // 在 playStation 调用前实时查找 URL，因为 stations[] 可能已被替换
            var idx = -1;
            for (var j = 0; j < stations.length; j++) {
                if (stations[j].url === _wasPlayingStationUrl || stations[j].url_resolved === _wasPlayingStationUrl) {
                    idx = j;
                    break;
                }
            }
            if (idx < 0) {
                console.warn('[auto-resume] 电台不在当前列表中（url:', _wasPlayingStationUrl, '）');
                if (_autoResumeRetries < _MAX_AUTO_RESUME_RETRIES) {
                    setTimeout(function() { _tryAutoResume(); }, 3000);
                } else {
                    _wasPlayingBeforeOffline = false;
                    _wasPlayingStationUrl = null;
                    _autoResumeRetries = 0;
                }
                return;
            }
            // 传入 true 表示"强制续播模式"——绕过 isPlaying 切暂停逻辑，直接恢复播放
            playStation(idx, true).then(function() {
                console.log('[auto-resume] 续播成功');
                _wasPlayingBeforeOffline = false;
                _wasPlayingStationUrl = null;
                _autoResumeRetries = 0;
                if (window.showStatusMsg) {
                    window.showStatusMsg(window.t ? window.t('resumePlay') : '已恢复播放', 2000);
                }
            }).catch(function(err) {
                console.warn('[auto-resume] 续播失败（第' + _autoResumeRetries + '次）:', err);
                if (_autoResumeRetries < _MAX_AUTO_RESUME_RETRIES) {
                    setTimeout(function() { _tryAutoResume(); }, 3000);
                } else {
                    console.warn('[auto-resume] 续播重试耗尽，放弃');
                    _wasPlayingBeforeOffline = false;
                    _wasPlayingStationUrl = null;
                    _autoResumeRetries = 0;
                }
            });
        }, _NETWORK_STABLE_DELAY);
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
        
        // 加载策略：启动时直接显示内置电台（BUILTIN_STATIONS，200个），8分钟后尝试从服务器更新
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
                // 将压缩字段展开为全名（stations_data.js 用 n/c/l/t 等，但描述/相似推荐需要全名）
                stations = BUILTIN_STATIONS;
                displayStations(stations, false);
                updateHeaderPlaceholder();
                console.log('已显示内置电台（' + stations.length + '个），8分钟后尝试从服务器更新...');
            } else {
                // 降级：使用备份的5个电台
                stations = getBackupStations();
                displayStations(stations, true, true);
                updateHeaderPlaceholder();
                console.log('内置电台数据缺失，已显示备用电台，8分钟后尝试从服务器更新...');
            }
        } catch (e) {
            console.error('加载内置电台失败:', e);
        }

        // 启动后第 8 分钟（480 秒）尝试从服务器更新内置电台列表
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
        // 注：不再依赖 _brServerStatus 的健康检测（它用 proxy/health，与 API 端点不同），
        // 直接发起 API 调用，由 try/catch 处理超时/错误；成功则手动修正 serverStatus 状态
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
                    let url = apiBase + '/stations?limit=100&offset=' + apiOffset + '&status=online&sort=clickcount&order=desc&language=' + encodeURIComponent(currentLanguage);
                    console.log('[loadStationsFromAPI] 语言筛选拉取 #' + attempts + ' offset=' + apiOffset);
                    try {
                        const resp = await apiFetch(url, {}, 15000);
                        if (!resp.ok) break;
                        const j = await resp.json();
                        const batch = j.data || j;
                        if (!batch || batch.length === 0) break;
                        const matching = batch.filter(s =>
                            s && s.language && s.language.toLowerCase() === langLower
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
                        // 首次加载：合并本地和 API 数据，按 clickcount 降序排列
                        // 本地数据（BUILTIN_STATIONS）可能包含 API 因 status=online 过滤掉的电台
                        const langLower = currentLanguage.toLowerCase();
                        const localMatches = stations.filter(s => {
                            const sl = (s.language || '').toLowerCase();
                            return sl === langLower;
                        });
                        // 合并：以 API 数据为主，补充本地有但 API 没有的
                        const apiUrls = new Set(collected.map(s => s.url_resolved || s.url));
                        const localOnly = localMatches.filter(s => {
                            const key = s.url_resolved || s.url;
                            return !apiUrls.has(key);
                        });
                        const merged = collected.concat(localOnly);
                        merged.sort(function(a, b) {
                            return (b.clickcount || 0) - (a.clickcount || 0);
                        });
                        stations = merged;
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
                    s && s.language && s.language.toLowerCase() === langLower
                );
                if (validStations.length < beforeCount) {
                    console.warn('[loadStationsFromAPI] 客户端语言过滤：' + beforeCount + ' → ' + validStations.length + '（移除了' + (beforeCount - validStations.length) + '个不匹配的电台）');
                }
                // 过滤后按点击量降序排序
                validStations.sort(function(a, b) {
                    return (b.clickcount || 0) - (a.clickcount || 0);
                });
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
        // 注：不再依赖 _brServerStatus 的健康检测，直接 API 调用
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


    // ============ 加载更多电台（分页）============
    window.loadMoreStations = async function() {
        // 收藏/排行/推荐页面不触发"更多"
        if (currentLanguage === 'favorites' || currentLanguage === 'ranking' || currentLanguage === 'recommend') return;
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

    async function playStation(index, isResume) {
        if (playStationLock) {
            console.log('[playStation] 锁定中，跳过并发调用');
            return;
        }
        playStationLock = true;
        hasShownError = false;
        window._sppUserInitiated = false;  // D1：默认非用户主动（页面恢复播放不弹详情页）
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

            if (isPlaying && !isResume) {
                // 当前正在播放 → 暂停（用户手动暂停，清除自动续播标志）
                // isResume=true 时跳过暂停：断网续播时 audio.onerror 的重试可能已恢复播放，
                // 此时 isPlaying=true 但实际应该继续播放，不能切到暂停
                _wasPlayingBeforeOffline = false;
                _wasPlayingStationUrl = null;
                _autoResumeRetries = 0;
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
                return;
            } else {
                // 当前已暂停 → 恢复播放（或续播模式强制恢复）
                // 注意：Android ExoPlayer 的 resume() 可能在 pause() 后不可靠，
                // 改用 play(url) 重新开始播放（支持断点续播）
                if (isUsingExoPlayer && window.RadioPlayer && currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(currentExoPlayerUrl);
                    } catch (e) {
                        console.error('ExoPlayer resume 失败，尝试重新播放:', e);
                    }
                    startListenSession(station);
                    // 等待 ExoPlayer 真正开始播放后再更新 UI
                    window._startExoPlaybackCheck(station, currentStationIndex);
                } else if (audio) {
                    // 断网恢复后 audio 可能处于错误状态，直接 play() 会失败
                    // 检查 audio.error 或 networkState 为 NETWORK_NO_SOURCE(3)
                    if (audio.error || audio.networkState === 3) {
                        console.log('[playStation] audio 处于错误状态，重新加载 src');
                        const url = getAudioUrl ? getAudioUrl(station) : (station.url_resolved || station.url || '');
                        if (url) {
                            audio.src = url;
                            audio.load();
                        }
                    }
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

        // 切换电台→清除自动续播标志
        _wasPlayingBeforeOffline = false;
        _wasPlayingStationUrl = null;
        _autoResumeRetries = 0;
        window._sppUserInitiated = true;  // D1：用户主动切换电台，播放成功后弹详情页
        // 保存当前电台供迷你条显示
        _sppState.station = station;
        _sppState.index = index;
        // 切换电台前，先结束旧收听会话，再彻底停止上一个播放
        finalizeListenSession();  // 结束上一个电台的收听会话
        if (audio._stallMonitor) { clearInterval(audio._stallMonitor); audio._stallMonitor = null; }
        if (audio._hls) { try { audio._hls.stopLoad(); audio._hls.detachMedia(); audio._hls.destroy(); } catch(e) {} audio._hls = null; }

        // 先同步高亮到新电台（在 pause 之前），避免 audio.onpause 擦除后出现无高亮窗口
        currentStationIndex = index;
        playbackStartTime = Date.now();
        _currentPlayingStation = station;
        updateStationHighlight();

        if (!audio.paused) {
            try { audio.pause(); } catch(e) {}
        }
        // 给浏览器一个微任务的时间释放资源
        await new Promise(r => setTimeout(r, 50));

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
                // 不立即设置播放视觉效果——等待 ExoPlayer 真正开始播放后再更新
                // 防止电台链接无法播放时仍错误显示太阳旋转+滚动字幕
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

            // 延迟确认：等 ExoPlayer 开始播放后更新 UI
            window._startExoPlaybackCheck(station, index);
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
                            // HLS 直播流卡顿：执行真实 recoverMediaError
                            console.warn('stall 检测: HLS 流卡顿，执行 recoverMediaError 恢复');
                            _wasPlayingBeforeOffline = true;
                            var _playingSt = (stations[currentStationIndex]) || null;
                            if (_playingSt) _wasPlayingStationUrl = _playingSt.url || _playingSt.url_resolved || '';
                            try {
                                audio._hls.recoverMediaError();
                                setTimeout(function() {
                                    try { audio._hls.startLoad(); } catch(e) { /* ignore */ }
                                }, 100);
                            } catch(e) {
                                try {
                                    audio._hls.loadSource(curUrl);
                                    audio._hls.startLoad();
                                } catch(e2) { /* ignore */ }
                            }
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

    // ============ D1 浮动播放详情页 ============
    const _sppState = { station: null, index: -1, opened: false, descCache: {}, recordTimer: null, observer: null };

    function _computeRecommendations(station, limit) {
        limit = limit || 9;
        if (!window.stations || !station) return [];
        const myTags = String(station.tags || '').split(',').map(function(t){return t.trim().toLowerCase();}).filter(Boolean);
        const myLang = (station.language || '').toLowerCase();
        const myCountry = (station.country || '').toLowerCase();
        const scored = [];
        for (let i = 0; i < window.stations.length; i++) {
            const s = window.stations[i];
            if (!s || s === station) continue;
            if (s.is_active === false) continue;
            let score = 0;
            const sTags = String(s.tags || '').split(',').map(function(t){return t.trim().toLowerCase();}).filter(Boolean);
            let inter = 0;
            for (let k = 0; k < myTags.length; k++) { if (sTags.indexOf(myTags[k]) >= 0) inter++; }
            score += inter * 3;
            if (myLang && (s.language || '').toLowerCase() === myLang) score += 2;
            if (myCountry && (s.country || '').toLowerCase() === myCountry) score += 1;
            if (score > 0) scored.push({ s: s, i: i, score: score });
        }
        scored.sort(function(a, b){ return (b.score - a.score) || ((b.s.clickcount || 0) - (a.s.clickcount || 0)); });
        return scored.slice(0, limit).map(function(o){ return { station: o.s, index: o.i }; });
    }

    function _renderRecommendations(container, station) {
        if (!container) return;
        const recs = _computeRecommendations(station, 9);
        if (!recs.length) { container.innerHTML = '<div class="spp-rec-empty">' + (window.t ? window.t('sppNoSimilar') : '暂无相似电台') + '</div>'; return; }
        let html = '';
        recs.forEach(function(r) {
            const st = r.station || {};
            const name = String(st.name || (window.t ? window.t('sppUnknown') : '电台')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            // 延迟分类颜色小球（右上角）
            const delayMs = st.delay_ms || 0;
            const lastcheck = st.lastchecktime || '';
            const now = Date.now();
            const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
            const isFresh = checkAge < 36 * 3600 * 1000;
            const isOnline = isFresh && (st.lastcheckok === true || st.lastcheckok === 1);
            let dotCls = 'dot-gray';
            if (isOnline) {
                if (delayMs > 0 && delayMs < delayStats.p33) dotCls = 'dot-green';
                else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotCls = 'dot-orange';
                else dotCls = 'dot-red';
            } else if (isFresh && (st.lastcheckok === false || st.lastcheckok === 0)) {
                dotCls = 'dot-red';
            }
            const dotTitle = (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--');
            html += '<button type="button" class="spp-rec-item" data-idx="' + r.index + '">'
                + '<span class="spp-rec-dot ' + dotCls + '" title="' + dotTitle + '"></span>'
                + '<img class="spp-rec-logo" src="' + (fav || 'app-icon.png') + '" alt="" onerror="this.onerror=null;this.src=\'app-icon.png\';">'
                + '<span class="spp-rec-name-wrap"><span class="spp-rec-name">' + name + '</span></span>'
                + '</button>';
        });
        container.innerHTML = html;
        Array.prototype.forEach.call(container.querySelectorAll('.spp-rec-item'), function(btn) {
            btn.addEventListener('click', function() {
                const idx = parseInt(btn.getAttribute('data-idx'), 10);
                if (isNaN(idx) || idx < 0) return;
                if (typeof window.playStation === 'function') {
                    window.playStation(idx);
                    // 播放后刷新浮动页为所选电台
                    setTimeout(function() {
                        if (window.stations && window.stations[idx]) window.openStationPlayerPage(window.stations[idx], idx);
                    }, 350);
                }
            });
        });
    }

    // 基础简介：前端用已知字段自然拼接，AI 不可用时即显示，AI 成功后替换
    function _buildFallbackDesc(station, lang) {
        // 优先复用预生成的 AI 简介（但要确保不是服务端字段拼接文本）
        if (station && station.ai_description) {
            var _ai = station.ai_description;
            if (!/，来自.+电台，标签:/.test(_ai) && !/, a .* radio station from .*\. Tags:/i.test(_ai)) {
                return _ai;
            }
        }
        if (!station) return lang === 'en' ? 'No description' : '暂无简介';
        const name = station.name || station.station_name || '';
        const country = station.country || '';
        const language = station.language || '';
        const tags = station.tags || '';
        if (lang === 'en') {
            var enParts = [];
            if (name && country) {
                enParts.push('Tune in to ' + name + ', broadcasting live from ' + country + '.');
            } else if (name) {
                enParts.push('Tune in to ' + name + '.');
            } else if (country) {
                enParts.push('A live broadcast from ' + country + '.');
            }
            if (language) {
                var langArr = language.split(/[,，\s]+/).filter(Boolean);
                if (langArr.length === 1) {
                    enParts.push('Programming in ' + langArr[0] + '.');
                } else if (langArr.length > 1) {
                    enParts.push('Multilingual programming in ' + langArr.join(', ') + '.');
                }
            }
            if (tags) {
                var tagArr = tags.split(/[,，\s]+/).filter(Boolean);
                if (tagArr.length <= 3) {
                    enParts.push('Featuring ' + tagArr.join(', ') + '.');
                } else {
                    enParts.push('Featuring ' + tagArr.slice(0, 3).join(', ') + ' and more.');
                }
            }
            return enParts.length ? enParts.join(' ') : 'No description.';
        }
        var zh = [];
        if (name) {
            if (country) zh.push('您现在收听的《' + name + '》来自' + country);
            else zh.push('您现在收听的是' + name);
        } else if (country) {
            zh.push('来自' + country + '的电台');
        }
        if (language) {
            if (zh.length) zh.push('，使用' + language + '等语言');
            else zh.push('使用' + language + '等语言');
        }
        if (tags) {
            if (zh.length) zh.push('，主要播放' + tags + '等内容');
        }
        if (zh.length) zh.push('。');
        else zh.push('暂无简介。');
        return zh.join('');
    }

    function _setDescText(text) {
        const descEl = document.getElementById('sppDesc');
        if (!descEl) return;
        descEl.textContent = text;
    }

    function _loadDescription(station) {
        const descEl = document.getElementById('sppDesc');
        if (!descEl) return;
        const lang = (typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh') || 'zh';
        const uuid = station.station_uuid || station.stationuuid || station.id;
        const cacheKey = uuid ? (uuid + '_' + lang) : null;

        // 1) 有缓存直接返回
        if (cacheKey && _sppState.descCache[cacheKey]) { _setDescText(_sppState.descCache[cacheKey]); return; }

        // 2) 先显示基础简介（纯字段展示，AI 不可用时兜底）
        const fallbackText = _buildFallbackDesc(station, lang);
        _setDescText(fallbackText);

        // 3) 无 uuid 无法请求 AI，到此为止
        if (!uuid) return;

        // 4) 后台请求 AI 简介（只接受 source=ai 的响应，跳过服务端字段拼接的 fallback）
        var _reqUuid = uuid;
        var _fetchFn = (typeof window.fetchWithTimeout === 'function') ? window.fetchWithTimeout : window.fetch;
        var _apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
        _fetchFn(_apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + lang, 35000)
            .then(function(resp){ if(!resp.ok) throw new Error('http '+resp.status); return resp.json(); })
            .then(function(data){
                var curStation = _sppState.station;
                var curUuid = curStation ? String(curStation.station_uuid || curStation.stationuuid || curStation.id) : '';
                if (curUuid !== String(_reqUuid)) return;
                // 只接受真正的 AI 简介，忽略服务端字段拼接的 fallback
                if (data.source === 'fallback') return;
                const text = data.description || data.ai_description || data.text || '';
                // 二次兜底：检测文本是否仍是服务端字段拼接的模式（服务端可能未返回 source=fallback）
                if (/，来自.+电台，标签:/.test(text) || /, a .* radio station from .*\. Tags:/i.test(text)) return;
                if (text && text !== fallbackText) {
                    _setDescText(text);
                    if (cacheKey) _sppState.descCache[cacheKey] = text;
                    // 同步到 station 对象，供分享链接复用
                    if (curStation) curStation.ai_description = text;
                }
            })
            .catch(function(){});
    }

    // 浮动页电台信息表已移除（用户需求），保留签名以免改动调用点
    function _fillMeta(station) {
        return;
    }

    function _updateSppFavBtn() {
        const btn = document.getElementById('sppFavBtn');
        if (!btn) return;
        const st = _sppState.station;
        if (!st) return;
        const isFav = favorites && favorites.some(function(f){ return f.url === st.url || f.url_resolved === st.url_resolved; });
        const icon = btn.querySelector('.spp-fav-icon');
        if (icon) icon.textContent = isFav ? '★' : '☆';
        const label = document.getElementById('sppFavLabel');
        if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppFav') : '收藏');
        btn.classList.toggle('is-favorite', isFav);
    }

    function _updateSppPlayBtn() {
        const page = document.getElementById('stationPlayerPage');
        const btn = document.getElementById('sppPlayBtn');
        if (!btn) return;
        const playIcon = document.getElementById('playIcon');
        const playing = !!(playIcon && playIcon.classList.contains('playing'));
        const icon = btn.querySelector('.spp-action-icon');
        const label = btn.querySelector('.spp-action-label');
        if (playing) { icon.textContent = '⏸'; label.textContent = (typeof window.t === 'function' ? window.t('sppPause') : '暂停'); if (page) page.classList.add('playing'); }
        else { icon.textContent = '▶'; label.textContent = (typeof window.t === 'function' ? window.t('sppPlay') : '播放'); if (page) page.classList.remove('playing'); }
    }

    function _updateSppRecordBtn(station) {
        const btn = document.getElementById('sppRecordBtn');
        if (!btn || !station) return;
        const label = document.getElementById('sppRecordLabel');
        let isCached = false, isCaching = false;
        if (typeof window.getCacheInfo === 'function') isCached = !!window.getCacheInfo(station);
        if (window._brCachingStations) {
            const id = station.stationuuid || station.id || station.url_resolved || station.url || station.name;
            isCaching = !!window._brCachingStations[id];
        }
        if (isCaching) { btn.classList.add('recording'); if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppRecording') : '录音中'); }
        else if (isCached) { btn.classList.remove('recording'); if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppRecorded') : '已录'); }
        else { btn.classList.remove('recording'); if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppRecord') : '录音'); }
    }

    function _bindSppEvents() {
        const page = document.getElementById('stationPlayerPage');
        if (!page || page._sppBound) return;
        page._sppBound = true;

        document.getElementById('sppClose').addEventListener('click', function(){ window.closeStationPlayerPage(); });
        document.getElementById('sppFavBtn').addEventListener('click', function(){
            if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
                window._toggleStationFavorite(_sppState.station, null);
                _updateSppFavBtn();
            }
        });
        document.getElementById('sppPlayBtn').addEventListener('click', function(){
            if (typeof window.togglePlay === 'function') window.togglePlay();
            setTimeout(_updateSppPlayBtn, 250);
        });
        document.getElementById('sppShareBtn').addEventListener('click', function(){
            if (typeof window.shareCurrentStation === 'function') window.shareCurrentStation();
        });
        document.getElementById('sppRecordBtn').addEventListener('click', function(e){
            if (typeof window.showCachePicker === 'function' && _sppState.index >= 0) {
                window.showCachePicker(e, _sppState.index);
                setTimeout(function(){ _updateSppRecordBtn(_sppState.station); }, 600);
            } else if (typeof window.showStatusMsg === 'function') {
                window.showStatusMsg(window.t('cannotDownload'));
            }
        });

        // 同步播放图标状态 → 更新浮动页播放按钮 / 均衡器
        const playIcon = document.getElementById('playIcon');
        if (playIcon && !_sppState.observer) {
            _sppState.observer = new MutationObserver(function(){ _updateSppPlayBtn(); });
            _sppState.observer.observe(playIcon, { attributes: true, attributeFilter: ['class'] });
        }

        // 下滑手势收起（grabber 区域）
        const grabber = document.getElementById('sppGrabber');
        let startY = 0, dy = 0, dragging = false;
        grabber.addEventListener('touchstart', function(e){ startY = e.touches[0].clientY; dy = 0; dragging = true; page.style.transition = 'none'; }, { passive: true });
        grabber.addEventListener('touchmove', function(e){ if (!dragging) return; dy = e.touches[0].clientY - startY; if (dy < 0) dy = 0; page.style.transform = 'translateY(' + dy + 'px)'; }, { passive: true });
        grabber.addEventListener('touchend', function(){ if (!dragging) return; dragging = false; page.style.transition = ''; page.style.transform = ''; if (dy > 120) { window.closeStationPlayerPage(); } else { page.classList.add('open'); } });

        // body 区域下滑手势收起（滚动条到顶时触发）
        const sppBody = document.getElementById('sppBody');
        let bStartY = 0, bDy = 0, bDragging = false;
        sppBody.addEventListener('touchstart', function(e){
            if (sppBody.scrollTop <= 0) { bStartY = e.touches[0].clientY; bDy = 0; bDragging = true; page.style.transition = 'none'; }
        }, { passive: true });
        sppBody.addEventListener('touchmove', function(e){
            if (!bDragging) return;
            bDy = e.touches[0].clientY - bStartY;
            if (bDy < 0) { bDragging = false; return; }
            e.preventDefault();
            page.style.transform = 'translateY(' + bDy + 'px)';
        }, { passive: false });
        sppBody.addEventListener('touchend', function(){
            if (!bDragging) return;
            bDragging = false;
            page.style.transition = '';
            page.style.transform = '';
            if (bDy > 120) { window.closeStationPlayerPage(); } else { page.classList.add('open'); }
        });

        // 屏幕边缘向内滑动收起（左边缘→右滑 / 右边缘→左滑）
        const EDGE = 30; // 边缘检测宽度 px
        let eStartX = 0, eStartY = 0, eDx = 0, eEdge = null, eDragging = false;
        page.addEventListener('touchstart', function(e){
            if (e.touches.length !== 1) return;
            const x = e.touches[0].clientX;
            const sw = window.innerWidth;
            if (x < EDGE) { eEdge = 'left'; }
            else if (x > sw - EDGE) { eEdge = 'right'; }
            else { eEdge = null; return; }
            eStartX = x; eStartY = e.touches[0].clientY; eDx = 0; eDragging = true;
            page.style.transition = 'none';
        }, { passive: true });
        page.addEventListener('touchmove', function(e){
            if (!eDragging || !eEdge) return;
            const dx = e.touches[0].clientX - eStartX;
            const dy = e.touches[0].clientY - eStartY;
            // 如果垂直滑动大于水平，说明用户在滚动页面，不拦截
            if (Math.abs(dy) > Math.abs(dx) * 1.2) { eDragging = false; return; }
            // 左边缘必须向右滑，右边缘必须向左滑
            if ((eEdge === 'left' && dx < 0) || (eEdge === 'right' && dx > 0)) { eDragging = false; return; }
            eDx = dx;
            e.preventDefault();
            const shift = Math.abs(dx);
            page.style.transform = 'translateX(' + dx + 'px)';
            page.style.opacity = String(1 - shift / 300);
        }, { passive: false });
        page.addEventListener('touchend', function(){
            if (!eDragging) return;
            eDragging = false;
            page.style.transition = '';
            page.style.transform = '';
            page.style.opacity = '';
            if (Math.abs(eDx) > 100) { window.closeStationPlayerPage(); } else { page.classList.add('open'); }
        });

        // 迷你条事件已移至 _showSppMini 中绑定
    }

    function _showSppMini() {
        const mini = document.getElementById('sppMini');
        if (!mini || !_sppState.station) return;
        const st = _sppState.station;
        const logo = document.getElementById('sppMiniLogo');
        if (logo) {
            const fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            logo.src = fav || 'app-icon.png';
            logo.onerror = function(){ logo.onerror = null; logo.src = 'app-icon.png'; };
        }
        const txt = document.getElementById('sppMiniText');
        if (txt) txt.textContent = st.name || (window.t ? window.t('unknownStation') : '电台');
        // 事件绑定：首次显示迷你条时绑定
        // 展开箭头 → 单击打开浮动页
        // 迷你条主体 → 双击打开浮动页，单击切换播放/暂停
        if (!mini._sppBound) {
            mini._sppBound = true;
            var _miniClickTimer = null;
            mini.addEventListener('click', function(e){
                // 展开箭头单击直接打开
                if (e.target.classList.contains('spp-mini-expand')) {
                    if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
                    return;
                }
                // 双击检测（300ms 内两次单击视为双击，打开浮动页）
                if (_miniClickTimer) {
                    clearTimeout(_miniClickTimer);
                    _miniClickTimer = null;
                    if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
                } else {
                    _miniClickTimer = setTimeout(function(){
                        _miniClickTimer = null;
                        // 超时未双击 → 切换播放/暂停
                        var idx = _sppState.index;
                        if (typeof idx === 'number' && idx >= 0) {
                            playStation(idx);
                        }
                    }, 300);
                }
            });
            // 监听 playIcon 的 playing 状态，同步到迷你条
            var _playIcon = document.getElementById('playIcon');
            if (_playIcon) {
                var _miniObserver = new MutationObserver(function(){
                    var playing = _playIcon.classList.contains('playing');
                    mini.classList.toggle('playing', playing);
                });
                _miniObserver.observe(_playIcon, { attributes: true, attributeFilter: ['class'] });
                // 初始同步
                mini.classList.toggle('playing', _playIcon.classList.contains('playing'));
            }
        }
        mini.classList.remove('hidden');
        mini.setAttribute('aria-hidden', 'false');
        void mini.offsetWidth;  // 强制 reflow，确保展开动画
        mini.classList.add('show');
    }

    // 对外暴露 showSppMini，供 station-renderer.js 的 markStationConnected 调用
    window.showSppMini = _showSppMini;

    function _hideSppMini() {
        const mini = document.getElementById('sppMini');
        if (!mini) return;
        mini.classList.remove('show');
        mini.setAttribute('aria-hidden', 'true');
        setTimeout(function(){ mini.classList.add('hidden'); }, 300);
    }

    // 供 i18n 模块在语言切换时刷新浮动页动态按钮（播放/录音/收藏）文案
    window._refreshSppLabels = function() {
        _updateSppPlayBtn();
        _updateSppFavBtn();
        if (_sppState && _sppState.station) _updateSppRecordBtn(_sppState.station);
    };
    // 供 i18n 模块在语言切换时重新拉取对应语种的简介（descCache 按 lang 分键，不会命中旧语种）
    window._refreshSppDesc = function() {
        if (_sppState && _sppState.station) _loadDescription(_sppState.station);
    };


    window.openStationPlayerPage = function(station, index) {
        if (!station) return;
        _sppState.station = station;
        _sppState.index = (typeof index === 'number') ? index : -1;
        _hideSppMini();

        const page = document.getElementById('stationPlayerPage');
        if (!page) return;

        // 下移浮动页，露出主页面固定头部
        const header = document.querySelector('.sticky-header');
        // 强制重绘后获取header高度
        const headerH = header ? (header.offsetHeight || 0) : 0;
        page.style.top = Math.max(headerH, 0) + 'px';

        const logo = document.getElementById('sppLogo');
        if (logo) {
            logo.classList.remove('spinning');
            const fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : (station.favicon || 'app-icon.png');
            logo.src = fav || 'app-icon.png';
            logo.onerror = function(){ logo.onerror = null; logo.src = 'app-icon.png'; };
        }
        document.getElementById('sppName').textContent = station.name || (window.t ? window.t('unknownStation') : '电台');
        const flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(station.countrycode || '') : '';
        const locParts = [];
        if (flag) locParts.push(flag);
        if (station.country) locParts.push(station.country);
        if (station.language) locParts.push('🌐 ' + station.language);
        document.getElementById('sppLoc').textContent = locParts.join('  ') || '—';

        _fillMeta(station);
        _loadDescription(station);
        _renderRecommendations(document.getElementById('sppRecommend'), station);
        _updateSppRecordBtn(station);
        _updateSppPlayBtn();
        _updateSppFavBtn();

        page.classList.remove('hidden');
        page.setAttribute('aria-hidden', 'false');
        if (!_sppState.opened) { void page.offsetWidth; }  // 强制 reflow，确保滑入动画
        page.classList.add('open');
        _sppState.opened = true;

        // 回到顶端（点击相似推荐重开时，重置滚动位置）
        const body = document.getElementById('sppBody');
        if (body) body.scrollTop = 0;

        if (_sppState.recordTimer) clearInterval(_sppState.recordTimer);
        _sppState.recordTimer = setInterval(function(){ if (_sppState.station) _updateSppRecordBtn(_sppState.station); }, 2000);

        _bindSppEvents();
    };

    window.closeStationPlayerPage = function() {
        const page = document.getElementById('stationPlayerPage');
        if (!page || !_sppState.opened) return;
        page.classList.remove('open');
        _sppState.opened = false;
        if (_sppState.recordTimer) { clearInterval(_sppState.recordTimer); _sppState.recordTimer = null; }
        setTimeout(function(){ page.classList.add('hidden'); page.setAttribute('aria-hidden', 'true'); }, 340);
        // 收起后收缩为迷你滚动字幕
        _showSppMini();
    };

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
                // 不立即设置播放视觉效果——等待 ExoPlayer 真正开始播放后再更新
                if (currentStationIndex >= 0 && currentStationIndex < stations.length) {
                    window._startExoPlaybackCheck(stations[currentStationIndex], currentStationIndex);
                }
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





    function reportPlayback(station, delayMs, success) {
        if (!station) return;
        // A1：优先 station_uuid（API 返回字段带下划线），避免回退到数值型 id 触发后端 uuid 类型 500
        const sid = station.station_uuid || station.stationuuid || station.id;
        if (!sid) return;
        // 防御：station_uuid 列是 PostgreSQL uuid 类型，非 UUID 字符串会导致 500，且无法匹配行，故跳过
        const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
        if (!UUID_RE.test(String(sid))) return;
        // A1：success 默认 true（向后兼容），失败路径显式传 false
        const ok = (typeof success === 'boolean') ? success : true;
        try {
            var body = JSON.stringify({station_id: String(sid), delay_ms: Math.round(delayMs || 0), success: ok});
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
    window.reportPlayback = reportPlayback;  // A1：暴露给 station-renderer.js 的成功/失败汇聚点调用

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
            // 收藏/排行页面必须用专用渲染，不能调 displayStations（stations 可能不完整）
            if (currentLanguage === 'favorites') {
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
        
        // 检测服务器是否离线（代理不可用）
        var _isServerOffline = window._brServerStatus && !window._brServerStatus.isOnline();
        
        // Web 端：默认走腾讯云代理，服务器离线时降级直连
        // HLS m3u8 流含相对路径索引，走代理会路径断裂，直连
        if (/\.m3u8(\?|$)/i.test(url)) {
            return url.replace(/^http:\/\//, 'https://');
        }
        // 国内电台直连
        if (/radio\.cn|china/i.test(url)) {
            return url;
        }
        // 服务器离线 → 跳过代理，尝试直连（CORS 可能失败，但值得一试）
        if (_isServerOffline) {
            console.log('[getAudioUrl] 服务器离线，直连电台:', url.substring(0, 60));
            return url.replace(/^http:\/\//, 'https://');
        }
        // 走腾讯云代理
        const proxyUrl = 'https://breezeradio.com.cn/proxy/audio?url=';
        return proxyUrl + encodeURIComponent(url);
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
        // 启动后第 8 分钟（480 秒）从服务器拉取最新内置电台列表
        var delayMs = 8 * 60 * 1000; // 480000ms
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
                    displayStations(list, false);
                    updateHeaderPlaceholder();
                    console.log('[BuiltinCache] 🔄 已替换为服务器内置电台（' + list.length + '个）');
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

        var srcUrl = sourceStation.url_resolved || sourceStation.url || '';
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
            var _sUrl = _s.url_resolved || _s.url || '';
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
            if (typeof displayFavoritesList === 'function') displayFavoritesList();
        } else {
            // 先本地过滤（即时显示，不等待 API）
            const langLower = lang.toLowerCase();
            const localMatches = stations.filter(s => {
                const stationLang = (s.language || '').toLowerCase();
                return stationLang === langLower;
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
        // 收藏/排行/推荐页面不触发（主列表显示的是专用列表）
        if (currentLanguage === 'favorites' || currentLanguage === 'ranking' || currentLanguage === 'recommend') return;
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
                .then(function(data) {
                    // 后端 AI 不可用时返回的字段拼接也跳过，只用真正的 AI 简介
                    if (data.source === 'fallback') return '';
                    var d = data.description || data.ai_description || '';
                    // 二次兜底：服务端字段拼接文本特征
                    if (/，来自.+电台，标签:/.test(d) || /, a .* radio station from .*\. Tags:/i.test(d)) return '';
                    if (d === 'AI 生成失败' || d === 'AI generation failed') return '';
                    return d;
                })
                .catch(function() { return ''; });
        } else {
            aiPromise = Promise.resolve('');
        }
        
        // 5. 所有并行任务完成后，更新弹窗内容
        Promise.all([shortUrlPromise, aiPromise]).then(function(results) {
            var shortUrl = results[0];
            var aiDesc = results[1];

            // 6. 异步记录分享事件（不影响用户交互）
            var shortCode = '';
            if (shortUrl) {
                var parts = shortUrl.split('/');
                shortCode = parts[parts.length - 1] || '';
            }
            if (shortCode || uuid) {
                fetch((API_BASE_URL || 'https://breezeradio.com.cn') + '/api/v2/share/log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        station_id: uuid,
                        duration: 0,
                        source: shortCode
                    })
                }).catch(function() {});
            }

            // 构建完整的分享文本：优先使用浮动页已缓存的 AI 简介，无缓存时才调用 AI
            var finalDesc = '';
            var cacheKey = uuid ? (uuid + '_' + lang) : null;
            if (cacheKey && _sppState.descCache && _sppState.descCache[cacheKey]) {
                finalDesc = _sppState.descCache[cacheKey];
            } else {
                finalDesc = (station.ai_description || aiDesc || '').toString().trim();
            }
            if (!finalDesc || finalDesc === 'AI 生成失败' || finalDesc === 'AI generation failed') {
                var shareBits = [];
                if (station.country) shareBits.push(station.country);
                if (station.language) shareBits.push(station.language);
                if (station.tags) shareBits.push(station.tags);
                finalDesc = stationName + (shareBits.length ? ' | ' + shareBits.join(' | ') : '');
            }

            var fullText;
            if (finalDesc) {
                fullText = sharePrefix + stationName + '】\n' + finalDesc + '\n' + shortUrl;
            } else {
                fullText = sharePrefix + stationName + '】\n' + shortUrl;
            }
            
            // 异步尝试自动复制（可能在 App WebView 中失败，不影响弹窗展示）
            _copyToClipboard(fullText);
            
            var escapedText = window._escapeHtml(fullText);
            var escapedName = window._escapeHtml(stationName);
            var textForAttr = window._escapeHtml(fullText).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
            
            // 更新弹窗为完成状态（始终显示手动复制按钮作为保险）
            var doneHtml;
            if (lang === 'en') {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Share Link Ready!</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">Share this station with your friends:</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#007AFF;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 Copy Link</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>'
                    + '</div>';
            } else {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">分享链接已生成</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">可以分享给朋友啦，链接内容如下：</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#007AFF;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 复制到剪切板</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>'
                    + '</div>';
            }
            
            if (_shareModalContent) {
                _shareModalContent.innerHTML = doneHtml;
            }
        }).catch(function(err) {
            // 出错时恢复弹窗，让用户重试
            if (_shareModalContent) {
                var errHtml;
                if (lang === 'en') {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Failed to Generate Link</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">Please try again later</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>';
                } else {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">生成分享链接失败</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">请稍后重试</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>';
                }
                _shareModalContent.innerHTML = errHtml;
            }
        });
    };
    
    /**
     * 弹窗内手动复制按钮点击处理（按钮点击 = 用户手势，clipboard API 保证可用）
     */
    window._modalCopyClick = function(btn) {
        var text = btn.getAttribute('data-text');
        if (!text) return;
        // 将 HTML 实体还原为原文
        var ta = document.createElement('textarea');
        ta.innerHTML = text;
        var cleanText = ta.value;
        ta.remove();
        navigator.clipboard.writeText(cleanText).then(function() {
            btn.textContent = '✓ 已复制';
            btn.style.background = '#34C759';
            setTimeout(function() {
                btn.textContent = '📋 复制到剪切板';
                btn.style.background = '#007AFF';
            }, 2000);
        }).catch(function() {
            // 终极降级：弹出提示框让用户手动复制
            prompt('请手动复制:', cleanText);
        });
    };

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

    function _copyToClipboard(text, onSuccess, onFail) {
        // 1. 优先使用 Capacitor Clipboard 插件（Android WebView）
        var capClipboard = null;
        try { capClipboard = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Clipboard; } catch(e) {}
        if (capClipboard && capClipboard.write) {
            capClipboard.write({
                string: text
            }).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _webClipboardCopy(text, onSuccess, onFail);
            });
            return;
        }
        _webClipboardCopy(text, onSuccess, onFail);
    }

    function _webClipboardCopy(text, onSuccess, onFail) {
        // 2. 使用 Web Clipboard API
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _fallbackCopy(text, onSuccess, onFail);
            });
        } else {
            _fallbackCopy(text, onSuccess, onFail);
        }
    }

    function _fallbackCopy(text, onSuccess, onFail) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '0';
        ta.style.top = '0';
        ta.style.width = '1px';
        ta.style.height = '1px';
        ta.style.opacity = '0.01';
        ta.style.pointerEvents = 'none';
        ta.style.zIndex = '-1';
        ta.readOnly = true;
        document.body.appendChild(ta);
        try {
            ta.focus();
            ta.select();
            var ok = document.execCommand('copy');
            if (ok) {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            } else {
                if (onFail) onFail();
            }
        } catch (e) {
            if (onFail) onFail();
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

    // ============ ExoPlayer 播放状态确认轮询 ============
    // 点击/切换电台时，图标立即进入等待状态（月亮脉动）并停止字幕滚动，
    // 等 ExoPlayer 确认真正开始播放后才切换到太阳旋转+字幕滚动。
    // 防止电台链接无法播放时仍错误显示"太阳旋转+滚动字幕"
    window._startExoPlaybackCheck = function(station, index) {
        if (!window.RadioPlayer) return;

        // 立即进入等待状态（月亮脉动）+ 停止字幕滚动
        var playIcon = document.getElementById('playIcon');
        if (playIcon) {
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
        }
        var mq = document.getElementById('stationMarquee');
        if (mq) {
            mq.classList.add('stopped');
        }

        _exoPlayingGen++;
        var myGen = _exoPlayingGen;
        if (_exoPlaybackTimer) { clearInterval(_exoPlaybackTimer); _exoPlaybackTimer = null; }
        var elapsed = 0;
        _exoPlaybackTimer = setInterval(function() {
            elapsed += 500;
            if (myGen !== _exoPlayingGen) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                return;
            }
            try {
                if (window.RadioPlayer.isPlaying && window.RadioPlayer.isPlaying()) {
                    clearInterval(_exoPlaybackTimer);
                    _exoPlaybackTimer = null;
                    var playIcon = document.getElementById('playIcon');
                    if (playIcon) {
                        playIcon.classList.remove('paused', 'pulse-simulated');
                        playIcon.classList.add('playing', 'pulse-simulated');
                    }
                    updatePlayerFavoriteBtn();
                    if (station) {
                        startMarquee(station.name);
                        markStationConnected(station);
                    }
                    updateStationHighlight();
                    return;
                }
            } catch(e) {}
            if (elapsed >= 15000) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                // 超时未开始播放——停留在等待状态（月亮脉动），不做额外操作
            }
        }, 500);
    };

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
