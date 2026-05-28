/**
 * station-manager.js - 电台管理：加载、显示、播放
 * 从 index.html 提取，全局作用域
 */
'use strict';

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

    // ============ 模块函数 ============

    function loadStations() {
        const listEl = document.getElementById('stationList');
        if (!listEl) return;
        
        listEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + window.t('loading') + '</p></div>';
        
        currentLanguage = 'english';
        currentSearchQuery = '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';
        
        // 先显示内置电台列表，API 成功后再覆盖
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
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
        
        // 后台拉取服务器 top100，失败则保留内置列表
        fetchTop100().then(function() {
            // stations 加载完成后，补全旧收藏数据
            if (typeof enrichFavorites === 'function') enrichFavorites();
        });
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
        try {
            if (!isLoadMore) currentOffset = 0;
            const apiBase = getApiUrl();
            
            // 语言筛选模式：循环拉取，直到凑够 20 个匹配的电台
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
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
                    let url = apiBase + '/stations?limit=100&offset=' + apiOffset + '&rand=1&language=' + encodeURIComponent(currentLanguage);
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
            
            // 非语言筛选：原有逻辑
            let url;
            if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
                url = apiBase + '/stations?limit=100&rand=1&language=' + encodeURIComponent(currentLanguage);
            } else {
                url = apiBase + '/stations?limit=100&offset=' + currentOffset + '&sort=clickcount&order=desc';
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


    // ============ 拉取服务器 top100（启动时调用）============
    async function fetchTop100(retryCount) {
        if (retryCount === undefined) retryCount = 0;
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
        // 收藏页面不触发"更多"（主列表区域显示的是收藏列表，不能被覆盖）
        if (currentLanguage === 'favorites') return;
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

    function updateStationHighlight() {
        // 同步高亮和绿点状态
        const playIcon = document.getElementById('playIcon');
        const isReallyPlaying = playIcon && playIcon.classList.contains('playing');

        // 只清除 playing 高亮，不清除 connected 绿点
        document.querySelectorAll('.station-item').forEach(el => {
            el.classList.remove('playing');
            // connected 绿点保持，不清除
        });

        // 根据 data-tested 属性同步绿点状态（绿点保持）
        document.querySelectorAll('.station-item').forEach(el => {
            if (el.getAttribute('data-tested') === 'true') {
                el.classList.add('connected');
            } else {
                el.classList.remove('connected');
            }
        });

        if (currentStationIndex >= 0 && isReallyPlaying) {
            const el = document.getElementById(`station-item-${currentStationIndex}`);
            if (el) {
                el.classList.add('playing');
            }
        }
    }

    // 已知 favicon 无效域名（CORS 403 / 永远 404 / Google 图片代理垃圾 URL）
    const INVALID_FAVICON_PATTERNS = [
        /encrypted-tbn/i,           // Google 图片代理，永远 404
        /gstatic\.com/i,             // 同上，非真实 favicon
        /ibb\.co/i,                  // 外链图床，经常失效
        /radio357\.pl/i,             // CORS 403
        /slowturk\.com\.tr/i,       // 404
        /assets\.blupoint\.io/i,     // 404
        /lxmi\.org/i,                // 经常失效
        /_next\/image/i,             // Next.js 图片优化 API，返回 400
        /img\.nrj\.fr/i,             // HTTPS 下 CORS 403
    ];

    function isValidFavicon(url) {
        if (!url || url === 'null' || url === 'undefined' || url === '') return false;
        if (!/^https?:\/\//.test(url)) return false;
        // 屏蔽已知无效域名
        if (INVALID_FAVICON_PATTERNS.some(p => p.test(url))) return false;
        return true;
    }

    // 将 favicon URL 转为 HTTPS（HTTPS 页面加载 HTTP 图片会被浏览器拦截）
    function safeFaviconUrl(url) {
        if (!url) return '';
        return url.replace(/^http:\/\//i, 'https://');
    }

    // 延迟等级（基于服务端下发的动态百分位阈值）—— 单独声明，供 displayStations 和 displayFavoritesList 共用
    function delayClass(ms) {
        if (!ms || ms === 0) return '';
        if (ms < delayStats.p33) return 'delay-good';
        if (ms < delayStats.p66) return 'delay-warn';
        return 'delay-bad';
    }

    function displayStations(stationList, showMoreButton = true, forceShow = false) {
        // 🔴 收藏页面（我的）不渲染主列表，防止 stations 不完整导致列表缩短
        if (currentLanguage === 'favorites') return;
        // 只要收藏不为空，收藏栏始终显示；只有真正没有收藏时才允许隐藏
        const favSection = document.getElementById('favoritesSection');
        if (favSection && (!Array.isArray(favorites) || favorites.length === 0)) {
            // 没有收藏，允许根据语言筛选隐藏
            if (currentLanguage !== 'favorites') {
                favSection.style.display = 'none';
            }
        }
        // 有收藏时，上面不会隐藏，下面 displayFavorites() 会确保 display:flex
        const listEl = document.getElementById('stationList');
        if (listEl) listEl.style.display = '';  // 恢复显示（重置为默认 block）
        
        const audio = document.getElementById('audioPlayer');
        const playIcon = document.getElementById('playIcon');
        // 用 playIcon 的 CSS class 判断播放状态（而非 isUsingExoPlayer 布尔值），
        // 因为 ExoPlayer 暂停后 isUsingExoPlayer 仍为 true 会导致绿点误显示
        const isAudioPlaying = (audio && !audio.paused && !audio.ended) || 
            (playIcon && playIcon.classList.contains('playing'));
        const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;
        
        if (!stationList || stationList.length === 0) {
            listEl.innerHTML = '<div class="error">' + window.t('noStations') + '</div>';
            return;
        }
        
        let validStations = stationList;

        // ============ 筛选逻辑 ============
        // 语言筛选（模糊匹配，兼容 API 返回的大小写变体）
        if (currentLanguage && currentLanguage !== 'all' && currentLanguage !== 'favorites') {
            const langLower = currentLanguage.toLowerCase();
            console.log('[displayStations] 语言筛选开始, currentLanguage:', currentLanguage, '| langLower:', langLower);
            console.log('[displayStations] 筛选前数量:', validStations.length);
            validStations = validStations.filter(s => {
                if (!s || !s.language) return false;
                const langMatch = s.language.toLowerCase().includes(langLower);
                if (langMatch) console.log('[displayStations] 匹配到电台:', s.name, '| language:', s.language);
                return langMatch;
            });
            console.log('[displayStations] 筛选后数量:', validStations.length);
        }

        // 过滤服务端标记为不可用的电台（is_active = false）
        validStations = validStations.filter(s => s && s.is_active !== false);

        // 收藏筛选
        if (currentLanguage === 'favorites') {
            const favUrls = new Set();
            favorites.forEach(f => {
                if (f.url) favUrls.add(f.url);
                if (f.url_resolved) favUrls.add(f.url_resolved);
            });
            validStations = validStations.filter(s => s && (favUrls.has(s.url) || favUrls.has(s.url_resolved)));
        }

        if (currentSearchQuery) {
            const q = currentSearchQuery.toLowerCase();
            validStations = validStations.filter(s =>
                s && (
                    (s.name && s.name.toLowerCase().includes(q)) ||
                    (s.country && s.country.toLowerCase().includes(q)) ||
                    (s.countrycode && s.countrycode.toLowerCase().includes(q)) ||
                    (s.state && s.state.toLowerCase().includes(q)) ||
                    (s.language && s.language.toLowerCase().includes(q)) ||
                    (s.tags && s.tags.toLowerCase().includes(q))
                )
            );
        }

        // 保存当前筛选后的列表（供上一首/下一首在显示范围内切换）
        _currentDisplayList = validStations;

        // 国家转国旗标识（文本代码，兼容 Android WebView）
        function countryToFlag(code) {
            if (!code || code.length !== 2) return '';
            return code.toUpperCase();
        }
        
        // 热度等级
        function heatLevel(clicks) {
            if (!clicks) return '';
            if (clicks >= 50000) return '🔥🔥';
            if (clicks >= 10000) return '🔥';
            return '';
        }

        // 播放量格式化
        function formatClicks(n) {
            if (!n || n === 0) return '';
            if (n >= 10000) return (n / 10000).toFixed(1) + window.t('tenThousand');
            if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
            return n.toString();
        }


        
        let html = validStations.map((station, index) => {
            if (!station) return '';
            
            const sName = (station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
            const sCountry = (station.country || '').replace(/'/g, '&#39;');
            const sLanguage = (station.language || '').replace(/'/g, '&#39;');
            const flag = countryToFlag(station.countrycode || '');
            const heat = heatLevel(station.clickcount);
            
            const isFavorited = favorites.some(f => 
                f.url === station.url || f.url_resolved === station.url_resolved
            );
            
            const realIndex = stations.findIndex(s => 
                (s && s.url && station.url && s.url === station.url) || 
                (s && s.url_resolved && station.url_resolved && s.url_resolved === station.url_resolved)
            );
            
            const isPlaying = isAudioPlaying && currentStation && (
                station === currentStation ||
                (station.url && station.url === currentStation.url) ||
                (station.url_resolved && station.url_resolved === currentStation.url_resolved)
            );
            
            const isTested = testedStationUrls.has(station.url) || testedStationUrls.has(station.url_resolved);
            const delayMs = station.delay_ms || 0;
            const lastcheck = station.lastchecktime || '';
            
            // 只有我们自己的检测器测过的才算数（24小时内）
            const now = Date.now();
            const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
            const isCheckedToday = checkAge < 24 * 3600 * 1000;
            const isOnline = isCheckedToday && (station.lastcheckok === true || station.lastcheckok === 1);
            const isOffline = isCheckedToday && !isOnline;
            
            // 延迟着色圆点: green(<p33) / yellow(p33~p66) / red(>p66)
            let dotColor = '#aaa';  // 灰色默认
            let dotLabel = '';
            if (isCheckedToday && isOnline) {
                if (delayMs > 0 && delayMs < delayStats.p33) dotColor = '#22c55e';
                else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotColor = '#ef9f27';
                else dotColor = '#dc2626';
                dotLabel = '●';
            } else if (isOffline) {
                dotLabel = '○';
            }
            
            const clicksFormatted = formatClicks(station.clickcount);
            const tagsText = String(station.tags || '').replace(/,/g, ', ');
            const codecText = (station.codec && String(station.codec) !== 'UNKNOWN') ? String(station.codec) : '';
            const bitrateText = (station.bitrate && station.bitrate > 0) ? station.bitrate + 'kbps' : '';
            const techInfo = [codecText, bitrateText].filter(Boolean).join(' ');
            
            const cacheInfo = getCacheInfo(station);
            const isCached = cacheInfo !== null;
            const cacheClass = isCached ? 'is-cached' : '';
            
            const cacheRange = isCached ? formatCacheRange(cacheInfo) : '';
            
            return `
            <div class="station-item${isPlaying ? ' playing' : ''}${isCached ? ' cached' : ''}" id="station-item-${realIndex}"${isCheckedToday ? ' data-tested="true"' : ''} onclick="playStation(${realIndex})">
                <div class="station-icon">
                    ${isValidFavicon(station.favicon)
                        ? `<img src="${safeFaviconUrl(station.favicon)}" onerror="this.onerror=null;this.style.display='none'">`
                        : `<img src="app-icon.png" onerror="this.onerror=null;this.style.display='none'">`
                    }
                </div>
                <div class="station-info">
                    <div class="station-name-row">
                        <span class="station-name">${sName}</span>
                        ${clicksFormatted ? `<span class="station-heat">${heat}${clicksFormatted}</span>` : ''}
                        ${tagsText ? `<span class="station-tags">${tagsText}</span>` : ''}
                    </div>
                    <div class="station-meta">
                        ${flag ? '<span class="country-tag">' + flag + '</span>' : ''}
                        ${sLanguage ? '<span class="meta-lang">🌐 ' + sLanguage + '</span>' : ''}
                        ${station.ai_reason ? '<span class="meta-ai-reason">🤖 ' + station.ai_reason.replace(/'/g, '&#39;') + '</span>' : ''}
                        ${techInfo ? '<span class="station-codec">' + techInfo + '</span>' : ''}
                        <span class="station-delay ${delayClass(delayMs)}">⏱ ${delayMs > 0 ? delayMs + 'ms' : '--ms'}</span>
                        <span class="station-dot" style="color:${dotColor}">${dotLabel || '○'}</span>
                        ${isCached ? '<span class="station-cached">📦 ' + window.t('downloadedLabel') + '</span>' : ''}
                        ${cacheRange ? '<span class="station-cache-range">' + cacheRange + '</span>' : ''}
                    </div>
                </div>
                <button class="cache-btn ${cacheClass}"
                        onclick="event.stopPropagation(); showCachePicker(event, ${realIndex})"
                        title="${isCached ? window.t('cachedManage') : window.t('downloadStationTitle')}">
                    💾
                </button>
                ${station.homepage ? '<button class="homepage-btn" onclick="event.stopPropagation(); window.open(stations[' + realIndex + '].homepage)" title="主页">🏠</button>' : ''}
                <button class="favorite-btn ${isFavorited ? 'is-favorite' : ''}"
                        onclick="event.stopPropagation(); toggleFavorite(${realIndex})">
                    ★
                </button>
            </div>
            `;
        }).join('');
        
        listEl.innerHTML = html;
        updateHeaderPlaceholder();
        // 只要收藏不为空，始终恢复收藏栏显示
        if (Array.isArray(favorites) && favorites.length > 0) {
            displayFavorites();
        }
    }

    // ============================================================
    // HLS CORS 受限域名：这些服务器不发送正确 CORS 头，浏览器 XHR 会被拦
    // 必须通过代理加载，并改写 m3u8 中的相对路径为代理绝对路径
    // ============================================================
    const _CORS_BAD = [
        'ngcdn.cnr.cn', 'ngcdn001.cnr.cn', 'ngcdn002.cnr.cn',
        'satellitepull.cnr.cn', 'lhttp.qtfm.cn',
        'playtv-live.ifeng.com'
    ];
    function _isCorsRestricted(url) {
        return _CORS_BAD.some(function(d) { return url.indexOf(d) >= 0; });
    }
    window._isCorsRestricted = _isCorsRestricted;

    // 自定义 Hls.js loader — 拦截 playlist 加载，通过代理拉取并重写 .ts URL
    // 解决 Blob URL 快照无法刷新直播 playlist 的问题
    function _createHlsProxyLoader(proxyBase) {
        var DefaultLoader = Hls && Hls.DefaultConfig && Hls.DefaultConfig.loader;
        return function HlsProxyLoader(config) {
            var _loader = DefaultLoader ? new DefaultLoader(config) : null;
            return {
                load: function(context, loadConfig, callbacks) {
                    var lType = context.type;
                    if (_loader && (lType === 'manifest' || lType === 'level')) {
                        // 首次加载未走代理 → 路由到代理
                        if (context.url.indexOf(proxyBase) !== 0) {
                            context.url = proxyBase + encodeURIComponent(context.url);
                        }
                        // 首次 + 后续刷新 playlist 时都重写 .ts 分段 URL
                        var origSuccess = callbacks.onSuccess;
                        callbacks.onSuccess = function(response, stats, ctx, details) {
                            if (response && typeof response.data === 'string') {
                                // 从 ctx.url（可能是代理 URL）提取原始 URL 作为 base
                                var fetchUrl = (ctx ? ctx.url : '') || '';
                                var origUrl = fetchUrl;
                                if (origUrl.indexOf(proxyBase) === 0) {
                                    origUrl = decodeURIComponent(origUrl.substring(proxyBase.length));
                                }
                                var base = origUrl.slice(0, origUrl.lastIndexOf('/') + 1);
                                response.data = response.data.split('\n').map(function(ln) {
                                    var t = ln.trim();
                                    if (!t || t.charAt(0) === '#') return ln;
                                    try {
                                        return proxyBase + encodeURIComponent(new URL(t, base).toString());
                                    } catch(e) { return ln; }
                                }).join('\n');
                            }
                            origSuccess(response, stats, ctx, details);
                        };
                    }
                    if (_loader) _loader.load(context, loadConfig, callbacks);
                },
                abort: function() { if (_loader) _loader.abort(); },
                destroy: function() { if (_loader) _loader.destroy(); },
                get stats() { return _loader ? _loader.stats : { aborted: false, loaded: 0, total: 0 }; },
            };
        };
    }

    async function _loadHlsViaProxy(m3u8Url, audioEl) {
        var pb = (window.RadioConfig && window.RadioConfig.cloudProxyUrl) || 'https://breezeradio.com.cn/proxy/audio?url=';
        var hls = new Hls({
            loader: _createHlsProxyLoader(pb),
            maxRetry: 6,
            retryDelay: 1000,
            maxRetryDelay: 15000,
            enableWorker: true,
            lowLatencyMode: false,
            manifestLoadingTimeOut: 10000,
            levelLoadingTimeOut: 10000,
            fragLoadingTimeOut: 5000,
        });
        hls.loadSource(m3u8Url);   // 原始 m3u8 URL，自定义 loader 拦截后自动走代理
        hls.attachMedia(audioEl);
        audioEl._hls = hls;
        hls.on(Hls.Events.ERROR, function(ev, data) {
            if (data.fatal) console.error('[HLS] 代理加载 致命:', data.type, data.details);
        });
    }
    // ============ 刷新电台 URL（HLS 网络错误时获取新 token）============
    async function _getFreshStationUrl(station) {
        const uuid = station.stationuuid || station.id;
        if (!uuid) return null;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 8000);
            const resp = await fetch(
                'https://de1.api.radio-browser.info/json/stations/byuuid/' + encodeURIComponent(uuid),
                { signal: controller.signal }
            );
            clearTimeout(timer);
            if (!resp.ok) return null;
            const data = await resp.json();
            if (data && data.length > 0) {
                const newUrl = data[0].url_resolved || data[0].url;
                if (newUrl && typeof newUrl === 'string' && newUrl.length > 10) {
                    return newUrl;
                }
            }
        } catch(e) {
            console.warn('[_getFreshStationUrl] 获取失败:', e.message);
        }
        return null;
    }
    // ============================================================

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
                    playIcon.classList.add('pulse-simulated');
                    playIcon.classList.remove('paused');
                    playIcon.classList.add('playing');
                    updateStationHighlight();
                    displayFavorites();
                } else if (audio) {
                    audio.play().then(() => {
                        startVisualization();
                        playIcon.classList.remove('paused');
                        playIcon.classList.add('playing');
                        updateStationHighlight();
                    }).catch(err => console.error('恢复播放失败:', err));
                }
                return;
            }
        }

        // 切换电台前，先彻底停止上一个播放，防止 AbortError
        // 必须在任何 audio.src / hls.loadSource 之前执行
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
                window.RadioPlayer.setStationName(station.name);
                window.RadioPlayer.play(currentExoPlayerUrl);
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
        
        // HLS (.m3u8) 流：使用 HLS.js 加载，Chrome 原生不支持
        const isHls = /\.m3u8(\?|$)/i.test(actualUrl);
        if (isHls && typeof Hls !== 'undefined' && Hls.isSupported()) {
            if (audio._hls) { audio._hls.destroy(); audio._hls = null; }

            // CORS 受限域名（如 ngcdn.cnr.cn）不发送正确 CORS 头，浏览器 XHR 会被拦
            // → 代理拉取 m3u8 + 改写 .ts 路径为代理绝对地址，HLS.js 从代理加载
            if (_isCorsRestricted(actualUrl)) {
                try {
                    await _loadHlsViaProxy(actualUrl, audio);
                } catch(e) {
                    console.error('HLS 代理加载失败:', e);
                    markStationInvalidIcon(index);
                    currentStationIndex = -1;
                    updateStationHighlight();
                    return;
                }
            } else {
                // HLS.js 直连：改进配置，增强弱网容错
                const hls = new Hls({
                    maxRetry: 6,               // 每个 segment 最多重试 6 次
                    retryDelay: 1000,            // 初始重试延迟 1s
                    maxRetryDelay: 15000,         // 最大重试延迟 15s
                    enableWorker: true,
                    lowLatencyMode: false,
                    manifestLoadingTimeOut: 10000,  // manifest 加载超时 10s
                    levelLoadingTimeOut: 10000,    // level 加载超时 10s
                    fragLoadingTimeOut: 5000,     // fragment 加载超时 5s（弱网快速跳过）
                });
                hls.loadSource(actualUrl);
                hls.attachMedia(audio);
                audio._hls = hls;

                let _hlsRetryCount = 0;
                const _maxHlsRetries = 8;

                hls.on(Hls.Events.ERROR, function(event, data) {
                    if (!data.fatal) {
                        // 非致命错误：记录但不中断（如单个 segment 失败，HLS 内部会自动重试）
                        console.warn('[HLS] 非致命:', data.type, data.details);
                        return;
                    }
                    console.error('[HLS] 致命错误:', data.type, data.details, '|', station.name);
                    if (data.type === 'mediaError') {
                        _hlsRetryCount++;
                        if (_hlsRetryCount <= _maxHlsRetries) {
                            console.warn('[HLS] mediaError 恢复，第', _hlsRetryCount, '次');
                            hls.recoverMediaError();
                        } else {
                            console.error('[HLS] mediaError 重试次数耗尽');
                            markStationInvalidIcon(index);
                        }
                    } else if (data.type === 'networkError') {
                        _hlsRetryCount++;
                        if (_hlsRetryCount <= _maxHlsRetries) {
                            const delay = Math.min(2000 * Math.pow(1.6, _hlsRetryCount - 1), 30000);
                            console.warn('[HLS] 网络错误，' + (delay / 1000) + 's 后重试 (第' + _hlsRetryCount + '次)...');
                            setTimeout(async function() {
                                if (audio._hls !== hls) return;   // HLS 实例已更换
                                try {
                                    const freshUrl = await _getFreshStationUrl(station);
                                    if (freshUrl && freshUrl !== actualUrl) {
                                        console.warn('[HLS] 获取到新 URL，使用新地址重试...');
                                        hls.loadSource(freshUrl);
                                        return;
                                    }
                                } catch (e) {}
                                hls.loadSource(actualUrl);
                            }, delay);
                        } else {
                            console.error('[HLS] 网络错误重试次数耗尽');
                            markStationInvalidIcon(index);
                        }
                    } else {
                        markStationInvalidIcon(index);
                    }
                });
            }
        } else {
            audio.src = actualUrl;
            audio.load();
        }

        audio.play().then(() => {
            // currentStationIndex 已在前面同步设置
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
                playIcon.classList.remove('playing', 'pulse-simulated');
                playIcon.classList.add('paused');
                if (window.RadioPlayer) window.RadioPlayer.pause();
                stopVisualization();
                updateStationHighlight();
                displayFavorites();
            } else {
                // 使用 play(url) 而非 resume()，更可靠
                if (window.RadioPlayer && currentExoPlayerUrl) {
                    try {
                        window.RadioPlayer.play(currentExoPlayerUrl);
                    } catch (e) {
                        console.error('togglePlay ExoPlayer 恢复失败:', e);
                    }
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
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing');
                startVisualization();
                updateStationHighlight();
            });
        } else {
            audio.pause();
            playIcon.classList.remove('playing');
            playIcon.classList.add('paused');
            stopVisualization();
            updateStationHighlight();
        }
    }

    function toggleFavorite(index) {
        const station = stations[index];
        const existingIndex = favorites.findIndex(f =>
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        
        if (existingIndex !== -1) {
            favorites.splice(existingIndex, 1);
        } else {
            // 保存完整 station 对象，确保 displayFavoritesList 能渲染所有字段
            const stationClone = Object.assign({}, station);
            favorites.unshift(stationClone);
        }
        
        saveFavorites();
        // 收藏页面必须渲染 favorites 完整列表，不能用 stations（可能不完整）
        if (currentLanguage === 'favorites') {
            displayFavoritesList();
        } else {
            displayStations(stations);
        }
        displayFavorites();
    }

    function toggleCurrentFavorite() {
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return;
        
        const station = stations[currentStationIndex];
        const existingIndex = favorites.findIndex(f => 
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        
        if (existingIndex !== -1) {
            favorites.splice(existingIndex, 1);
        } else {
            // 保存完整 station 对象，确保 displayFavoritesList 能渲染所有字段
            const stationClone = Object.assign({}, station);
            favorites.unshift(stationClone);
        }
        
        saveFavorites();
        displayFavorites();
        // 收藏页面必须渲染 favorites 完整列表，不能用 stations（可能不完整）
        if (currentLanguage === 'favorites') {
            displayFavoritesList();
        } else {
            displayStations(stations);
        }
        updatePlayerFavoriteBtn();
    }

    function updatePlayerFavoriteBtn() {
        const btn = document.getElementById('favStarBtn');
        if (!btn) return;
        if (currentStationIndex < 0 || currentStationIndex >= stations.length) return;
        const station = stations[currentStationIndex];
        const isFav = favorites.some(f =>
            f.url === station.url || f.url_resolved === station.url_resolved
        );
        btn.textContent = isFav ? '★' : '☆';
        btn.classList.toggle('is-favorite', isFav);
    }

    function displayFavorites() {
        const section = document.getElementById('favoritesSection');
        const list = document.getElementById('favoritesList');
        if (!section || !list) return;

        // 始终显示顶部收藏横幅，不隐藏；flex 布局让星星固定在左端
        section.style.display = 'flex';

        if (!Array.isArray(favorites)) {
            console.warn('[displayFavorites] favorites 不是数组', favorites);
            list.innerHTML = '';
            updateHeaderPlaceholder();
            return;
        }
        if (favorites.length === 0) {
            list.innerHTML = '<div style="color:rgba(255,255,255,0.6);font-size:12px;padding:4px 0;white-space:nowrap;">' + window.t('noFavorites') + '</div>';
            updateHeaderPlaceholder();
            return;
        }

        const playIconEl = document.getElementById('playIcon');
        const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
        let currentStation = null;
        try {
            if (currentStationIndex >= 0 && Array.isArray(stations) && currentStationIndex < stations.length) {
                currentStation = stations[currentStationIndex];
            }
        } catch(e) {
            console.warn('[displayFavorites] 读取 currentStation 失败', e);
        }

        list.innerHTML = favorites.map((station, i) => {
            if (!station) return '';
            const isPlaying = isReallyPlaying && currentStation && station &&
                ((station.url && currentStation.url && station.url === currentStation.url) ||
                 (station.url_resolved && currentStation.url_resolved && station.url_resolved === currentStation.url_resolved));
            return '<div class="favorite-item' + (isPlaying ? ' playing' : '') + '"' +
                     ' data-fav-index="' + i + '"' +
                     ' onclick="playFavorite(' + i + ')"' +
                     ' oncontextmenu="event.preventDefault(); removeFavorite(' + i + ')"' +
                     ' ontouchstart="startLongPress(' + i + ', event)"' +
                     ' ontouchend="cancelLongPress()"' +
                     ' ontouchmove="cancelLongPress()">' +
                    '<div class="favorite-item-content">' +
                        '<div class="favorite-item-name" id="fav-name-' + i + '"><span>' + (station.name || window.t('unknownStation')) + '</span></div>' +
                    '</div>' +
                '</div>';
        }).join('');
    }

    // "我的"按钮：在主列表区域渲染完整收藏列表
    function showFavorites(btn) {
        console.log('[showFavorites] 被调用, favorites.length=', favorites.length);
        currentLanguage = 'favorites';

        // 更新筛选按钮 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) { b.classList.remove('active'); });
        if (btn) btn.classList.add('active');

        // 在主列表区域渲染收藏列表
        displayFavoritesList();

        // 构建收藏列表的显示列表供上一首/下一首使用
        _currentDisplayList = buildFavoritesDisplayList();
    }
    window.showFavorites = showFavorites;

    // 构建收藏电台的显示列表（仅保留在全局 stations 中能找到的收藏）
    function buildFavoritesDisplayList() {
        if (!Array.isArray(favorites) || favorites.length === 0) return [];
        return favorites.filter(function(fav) {
            return stations.some(function(s) {
                return s && fav && (
                    (s.url && fav.url && s.url === fav.url) ||
                    (s.url_resolved && fav.url_resolved && s.url_resolved === fav.url_resolved)
                );
            });
        });
    }

    // 在主列表区域渲染完整收藏列表（与 displayStations 渲染格式一致）
    function displayFavoritesList() {
        // 先用 stations 数据补全收藏，防止 stations 加载后未同步
        if (typeof enrichFavorites === 'function') {
            try { enrichFavorites(); } catch(e) { console.warn('[displayFavoritesList] enrichFavorites 失败:', e); }
        }

        const listEl = document.getElementById('stationList');
        if (!listEl) {
            console.warn('[displayFavoritesList] stationList 元素未找到');
            return;
        }

        if (!Array.isArray(favorites) || favorites.length === 0) {
            listEl.innerHTML = '<div class="empty-hint" style="text-align:center;padding:24px;color:#888;">' + window.t('noFavoritesHint') + '</div>';
            return;
        }

        const playIconEl = document.getElementById('playIcon');
        const isAudioPlaying = playIconEl && playIconEl.classList.contains('playing');
        const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;

        // 复用 displayStations 的渲染逻辑，只是数据源换成 favorites
        const html = favorites.map((station, favIndex) => {
            if (!station) return '';

            const sName = String(station.name || window.t('unknownStation')).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
            const flag = String(station.countrycode || '').toUpperCase();
            const sLanguage = String(station.language || '').replace(/'/g, '&#39;');

            // 是否正在播放
            const isPlaying = isAudioPlaying && currentStation && (
                (station.url && station.url === currentStation.url) ||
                (station.url_resolved && station.url_resolved === currentStation.url_resolved)
            );

            // 在线检测（复用 displayStations 的逻辑）
            const isTested = testedStationUrls.has(station.url) || testedStationUrls.has(station.url_resolved);
            const delayMs = station.delay_ms || 0;
            const lastcheck = station.lastchecktime || '';
            const now = Date.now();
            const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
            const isCheckedToday = checkAge < 24 * 3600 * 1000;
            const isOnline = isCheckedToday && (station.lastcheckok === true || station.lastcheckok === 1);
            const isOffline = isCheckedToday && !isOnline;

            let dotColor = '#aaa';
            let dotLabel = '';
            if (isCheckedToday && isOnline) {
                if (delayMs > 0 && delayMs < delayStats.p33) dotColor = '#22c55e';
                else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotColor = '#ef9f27';
                else dotColor = '#dc2626';
                dotLabel = '●';
            } else if (isOffline) {
                dotLabel = '○';
            }

            const heat = (station.clickcount >= 50000) ? '🔥🔥' : (station.clickcount >= 10000) ? '🔥' : '';
            const clicksFormatted = station.clickcount ? (station.clickcount >= 10000 ? (station.clickcount / 10000).toFixed(1) + window.t('tenThousand') : (station.clickcount >= 1000 ? (station.clickcount / 1000).toFixed(1) + 'k' : station.clickcount.toString())) : '';
            const tagsText = String(station.tags || '').replace(/,/g, ', ');
            const codecText = (station.codec && String(station.codec) !== 'UNKNOWN') ? String(station.codec) : '';
            const bitrateText = (station.bitrate && station.bitrate > 0) ? station.bitrate + 'kbps' : '';
            const techInfo = [codecText, bitrateText].filter(Boolean).join(' ');

            const cacheInfo = getCacheInfo(station);
            const isCached = cacheInfo !== null;
            const cacheClass = isCached ? 'is-cached' : '';
            const cacheRange = isCached ? formatCacheRange(cacheInfo) : '';

            return `
            <div class="station-item${isPlaying ? ' playing' : ''}${isCached ? ' cached' : ''}" id="station-item-fav-${favIndex}" onclick="playFavorite(${favIndex})">
                <div class="station-icon">
                    ${isValidFavicon(station.favicon)
                        ? '<img src="' + safeFaviconUrl(station.favicon) + '" onerror="this.onerror=null;this.style.display=&quot;none&quot;">'
                        : '<img src="app-icon.png" onerror="this.onerror=null;this.style.display=&quot;none&quot;">'}
                </div>
                <div class="station-info">
                    <div class="station-name-row">
                        <span class="station-name">${sName}</span>
                        ${clicksFormatted ? '<span class="station-heat">' + heat + clicksFormatted + '</span>' : ''}
                        ${tagsText ? '<span class="station-tags">' + tagsText + '</span>' : ''}
                    </div>
                    <div class="station-meta">
                        ${flag ? '<span class="country-tag">' + flag + '</span>' : ''}
                        ${sLanguage ? '<span class="meta-lang">🌐 ' + sLanguage + '</span>' : ''}
                        ${techInfo ? '<span class="station-codec">' + techInfo + '</span>' : ''}
                        <span class="station-delay ${delayClass(delayMs)}">⏱ ${delayMs > 0 ? delayMs + 'ms' : '--ms'}</span>
                        <span class="station-dot" style="color:${dotColor}">${dotLabel || '○'}</span>
                        ${isCached ? '<span class="station-cached">📦 ' + window.t('downloadedLabel') + '</span>' : ''}
                        ${cacheRange ? '<span class="station-cache-range">' + cacheRange + '</span>' : ''}
                    </div>
                </div>
                <button class="cache-btn ${cacheClass}"
                        onclick="event.stopPropagation(); showCachePicker(event, ${favIndex}, true)">
                    💾
                </button>
                ${station.homepage ? '<button class="homepage-btn" onclick="event.stopPropagation(); window.open(favorites[' + favIndex + '].homepage)" title="主页">🏠</button>' : ''}
                <button class="favorite-btn is-favorite"
                        onclick="event.stopPropagation(); removeFavorite(${favIndex})"
                        title="${window.t('unfavorite')}">
                    ★
                </button>
            </div>
            `;
        }).join('');

        listEl.innerHTML = html;
        updateHeaderPlaceholder();
    }
    window.displayFavoritesList = displayFavoritesList;

    function playFavorite(favIndex) {
        hasShownError = false;
        const station = favorites[favIndex];

        let stationIndex = stations.findIndex(s =>
            (s.url && station.url && s.url === station.url) ||
            (s.url_resolved && station.url_resolved && s.url_resolved === station.url_resolved)
        );

        if (stationIndex === -1) {
            stations.push(station);
            stationIndex = stations.length - 1;
        }

        // 委托给 playStation，它会自动处理播放/暂停切换
        // 同时把收藏移到第一位
        if (favIndex > 0) {
            favorites.splice(favIndex, 1);
            favorites.unshift(station);
            saveFavorites();
        }

        // 不要在这里设置 currentStationIndex，让 playStation() 自己处理
        playStation(stationIndex);
        displayFavorites();
    }

    function startLongPress(index, e) {
        // 正在播放的收藏不能删除
        var el = e.currentTarget;
        if (el && el.classList.contains('playing')) {
            if (navigator.vibrate) navigator.vibrate(50);
            return;
        }
        longPressIndex = index;
        if (el) el.classList.add('long-pressing');
        longPressTimer = setTimeout(function() {
            if (longPressIndex >= 0) {
                if (navigator.vibrate) navigator.vibrate(30);
                removeFavorite(longPressIndex);
            }
            if (el) el.classList.remove('long-pressing');
            longPressTimer = null;
            longPressIndex = -1;
        }, 600);
    }

    function cancelLongPress() {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
        var el = document.querySelector('.favorite-item.long-pressing');
        if (el) el.classList.remove('long-pressing');
        longPressIndex = -1;
    }

    function removeFavorite(index) {
        if (index >= 0 && index < favorites.length) {
            // 正在播放的收藏不能删除
            const station = favorites[index];
            const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;
            const playIconEl = document.getElementById('playIcon');
            const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
            if (isReallyPlaying && currentStation && station &&
                ((station.url && currentStation.url && station.url === currentStation.url) ||
                 (station.url_resolved && currentStation.url_resolved && station.url_resolved === currentStation.url_resolved))) {
                return;
            }
            favorites.splice(index, 1);
            saveFavorites();
            displayFavorites();
            // 如果当前在收藏页面，刷新收藏列表；否则刷新主列表
            if (currentLanguage === 'favorites') {
                displayFavoritesList();
            } else {
                displayStations(stations);
            }
        }
    }

    function reportPlayback(station, delayMs) {
        const sid = station && (station.stationuuid || station.id);
        if (!sid) return;
        try {
            var body = JSON.stringify({station_id: sid, delay_ms: Math.round(delayMs), success: true});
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

    function startMarquee(name) {
        currentStationName = name || window.t('unknownStation');
        const mq = document.getElementById('stationMarquee');
        if (!mq) return;
        mq.textContent = t('nowPlaying') + currentStationName;
        mq.classList.remove('stopped');
        void mq.offsetWidth;
        mq.style.animation = 'none';
        void mq.offsetWidth;
        mq.style.animation = '';
    }

    function markStationConnected(station) {
        // 记录到 Set，确保 displayStations 重绘后绿点不丢失
        if (station) {
            testedStationUrls.add(station.url || station.url_resolved);
        }
        // 播放成功，上报延迟到数据库（需要有有效标识）
        var sid = station && (station.stationuuid || station.id);
        if (sid && playbackStartTime > 0) {
            var now = Date.now();
            reportPlayback(station, now - playbackStartTime);
            playbackStartTime = 0;
        }
    }

    function markStationInvalidIcon(idx) {
        const el = document.getElementById(`station-item-${idx}`);
        if (el) {
            el.classList.add('invalid');
            el.setAttribute('data-invalid', 'true');
        }
    }



    function saveFavorites() {
        localStorage.setItem('radioFavorites', JSON.stringify(favorites));
    }

    function loadFavorites() {
        try {
            const saved = localStorage.getItem('radioFavorites');
            if (saved) {
                favorites = JSON.parse(saved).filter(f => f && (f.url || f.url_resolved));
                // 旧收藏缺少字段时，从 stations 数组查找补全
                enrichFavorites();
                displayFavorites();
            }
        } catch (e) {
            console.error('加载收藏数据失败:', e);
            try { localStorage.removeItem('radioFavorites'); } catch(ex) {}
        }
    }

    // 用 stations 数组的完整数据补全收藏（每次 stations 加载后都执行）
    function enrichFavorites() {
        if (!Array.isArray(favorites) || favorites.length === 0 || !Array.isArray(stations)) return;
        let changed = false;
        favorites.forEach(function(fav, i) {
            if (!fav || (!fav.url && !fav.url_resolved)) return; // 无 URL，跳过
            const full = stations.find(function(s) {
                return s && ((s.url && s.url === fav.url) || (s.url_resolved && s.url_resolved === fav.url_resolved));
            });
            if (full) {
                const url = fav.url, url_resolved = fav.url_resolved;
                Object.assign(fav, full, { url: url, url_resolved: url_resolved });
                changed = true;
            }
        });
        if (changed) {
            saveFavorites();
            console.log('[enrichFavorites] 收藏数据已补全并保存');
        }
    }
    window.enrichFavorites = enrichFavorites;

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

    async function searchStations() {
        const query = document.getElementById('searchInput').value.trim();
        currentSearchQuery = query;

        if (!query) {
            loadStations();
            return;
        }
        await bottomSearchStationsAPI(query);
    }

    function clearSearch() {
        document.getElementById('searchInput').value = '';
        document.getElementById('searchClearBtn').style.display = 'none';
        loadStations();
    }

    // ============ 底部搜索框相关 ============
    let _searchDebounce = null;
    function onBottomSearchInput() {
        const q = document.getElementById('bottomSearchInput').value.trim();
        currentSearchQuery = q;
        const clearBtn = document.getElementById('bottomSearchClearBtn');
        if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';

        // 清空时恢复列表
        if (!q) {
            searchOffset = 0;
            displayStations(stations, true);
            return;
        }

        // 输入时只做本地过滤（秒出结果）
        searchOffset = 0;
        displayStations(stations, true);

    }

    async function bottomSearchStationsAPI(query) {
        // 从服务器搜索，追加结果到 stations
        try {
            const params = new URLSearchParams({
                keyword: query,
                limit: 50,
                offset: searchOffset,
                sort: 'clickcount',
                order: 'desc'
            });
            const url = getApiUrl() + '/stations?' + params.toString();
            const resp = await apiFetch(url, {}, 15000);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const json = await resp.json();
            const results = json.data || json;

            if (results && results.length > 0) {
                // 去重追加
                const existingUrls = new Set(stations.map(s => s.url_resolved || s.url));
                results.forEach(s => {
                    const key = s.url_resolved || s.url;
                    if (!existingUrls.has(key)) {
                        stations.push(s);
                        existingUrls.add(key);
                    }
                });
                searchOffset += results.length;
                displayStations(stations, true);
            } else if (searchOffset === 0) {
                const listEl = document.getElementById('stationList');
                if (listEl) listEl.innerHTML = '<div class="error">' + window.t('noMoreStations') + '</div>';
            }
        } catch (e) {
            console.warn('服务器搜索失败，已显示本地结果', e.message);
        }
    }

    async function aiSearchStations(query) {
        /** AI 语义搜索 -- 调用 /api/v1/ai/search，降级到 ILIKE */
        try {
            const url = getApiUrl() + '/ai/search?q=' + encodeURIComponent(query) + '&limit=8';
            const resp = await apiFetch(url, {}, 20000);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const json = await resp.json();
            const results = json.data || [];
            const source = json.source || 'ai';

            if (results.length > 0) {
                // 清除文字搜索条件，避免 AI 结果被二次过滤掉导致列表消失
                currentSearchQuery = '';
                // 用 AI 结果替换当前列表
                stations.length = 0;
                results.forEach(s => stations.push(s));
                searchOffset = results.length;
                displayStations(stations, true);
            } else {
                console.warn('AI 搜索无结果，降级到普通搜索');
                await bottomSearchStationsAPI(query);
                return;
            }
        } catch (e) {
            console.warn('AI 搜索失败，降级到普通搜索', e.message);
            // 降级到 ILIKE
            await bottomSearchStationsAPI(query);
        }
    }

    function bottomSearchStations() {
        // Enter 键：始终触发模糊搜索（非 AI 搜索）
        const q = document.getElementById('bottomSearchInput').value.trim();
        if (!q) return;
        bottomSearchStationsAPI(q);
    }

    function bottomAISearch() {
        // 🤖 按钮点击：强制 AI 搜索，检查开关和次数
        const q = document.getElementById('bottomSearchInput').value.trim();
        if (!q) return;
        // 先检查 AI 搜索是否被关闭
        if (typeof window.isAISearchEnabled === 'function' && !window.isAISearchEnabled()) {
            var msgOff = window.t ? window.t('settingsAISearchOff') : 'AI search disabled, using fuzzy search';
            if (window.showStatusMsg) window.showStatusMsg(msgOff, 3000);
            bottomSearchStationsAPI(q);
            return;
        }
        // 检查是否有剩余次数
        var remaining = typeof window.getAISearchRemaining === 'function'
            ? window.getAISearchRemaining() : 0;
        if (remaining <= 0) {
            var msg = window.t ? window.t('aiSearchNoCredits') : 'AI search credits exhausted, using fuzzy search';
            if (window.showStatusMsg) window.showStatusMsg(msg, 3000);
            bottomSearchStationsAPI(q);
            return;
        }
        // 扣减次数
        if (typeof window.checkAndUseAISearch === 'function') window.checkAndUseAISearch();
        const btn = document.getElementById('bottomAISearchBtn');
        if (btn) btn.textContent = window.t('aiSearching');
        aiSearchStations(q).finally(() => {
            updateAISearchButtonState();
        });
    }

    function bottomClearSearch() {
        document.getElementById('bottomSearchInput').value = '';
        currentSearchQuery = '';
        searchOffset = 0;
        // 恢复为正常列表（重新从 API 加载）
        loadStations();
        const clearBtn = document.getElementById('bottomSearchClearBtn');
        if (clearBtn) clearBtn.style.display = 'none';
    }

    /**
     * 更新 AI 搜索按钮的禁用状态和文字
     * 当设置关闭或次数用尽时，按钮变灰禁用
     */
    function updateAISearchButtonState() {
        const btn = document.getElementById('bottomAISearchBtn');
        if (!btn) return;

        var enabled = typeof window.isAISearchEnabled === 'function' ? window.isAISearchEnabled() : true;
        var remaining = typeof window.getAISearchRemaining === 'function' ? window.getAISearchRemaining() : 10;
        var canUse = enabled && remaining > 0;

        btn.disabled = !canUse;
        btn.title = canUse
            ? (window.t ? window.t('aiSearch') : 'AI 搜索')
            : !enabled
                ? (window.t ? window.t('settingsAISearchDesc') : 'AI搜索已关闭')
                : (window.t ? window.t('aiSearchNoCredits') : '免费次数已用完');
    }





    function updateHeaderPlaceholder() {
        const header = document.querySelector('.sticky-header');
        const placeholder = document.getElementById('headerPlaceholder');
        if (header && placeholder) {
            const h = header.offsetHeight;
            if (h > 0) {
                placeholder.style.height = h + 'px';
            }
        }
    }

    // ============ 暴露到全局 ============
    window.loadStations = loadStations;
    window.getBackupStations = getBackupStations;
    window.loadStationsFromAPI = loadStationsFromAPI;
    window.updateStationHighlight = updateStationHighlight;
    window.isValidFavicon = isValidFavicon;
    window.safeFaviconUrl = safeFaviconUrl;
    window.displayStations = displayStations;
    window.playStation = playStation;
    window.togglePlay = togglePlay;
    window.playNextStation = playNextStation;
    window.playPreviousStation = playPreviousStation;
    window.toggleFavorite = toggleFavorite;
    window.toggleCurrentFavorite = toggleCurrentFavorite;
    window.updatePlayerFavoriteBtn = updatePlayerFavoriteBtn;
    window.displayFavorites = displayFavorites;
    window.playFavorite = playFavorite;
    window.startLongPress = startLongPress;
    window.cancelLongPress = cancelLongPress;
    window.removeFavorite = removeFavorite;
    window.reportPlayback = reportPlayback;
    window.initViewMode = initViewMode;
    window.setViewMode = setViewMode;
    window.toggleViewMode = toggleViewMode;
    window.startMarquee = startMarquee;
    window.markStationConnected = markStationConnected;
    window.markStationInvalidIcon = markStationInvalidIcon;

    window.saveFavorites = saveFavorites;
    window.loadFavorites = loadFavorites;
    window.saveVolumeSettings = saveVolumeSettings;
    window.loadVolumeSettings = loadVolumeSettings;
    window.loadInvalidStations = loadInvalidStations;
    window.saveInvalidStations = saveInvalidStations;
    window.getAudioUrl = getAudioUrl;
    window.detectProxy = detectProxy;
    window.searchStations = searchStations;
    window.clearSearch = clearSearch;
    window.updateHeaderPlaceholder = updateHeaderPlaceholder;
    window.onBottomSearchInput = onBottomSearchInput;
    window.bottomSearchStations = bottomSearchStations;
    window.bottomAISearch = bottomAISearch;
    window.aiSearchStations = aiSearchStations;
    window.bottomClearSearch = bottomClearSearch;
    window.updateAISearchButtonState = updateAISearchButtonState;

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
        currentLanguage = lang;
        currentOffset = 0;
        // 更新所有筛选按钮的 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');

        if (lang === 'all') {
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
        // 只在"全部"或语言筛选状态下触发，搜索/收藏不触发
        if (currentSearchQuery) return;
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

    window.filterByLanguage = filterByLanguage;
    console.log('[station-manager.js] filterByLanguage 已注册');
