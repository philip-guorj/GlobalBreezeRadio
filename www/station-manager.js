/**
 * station-manager.js - 电台管理：加载、显示、播放
 * 从 index.html 提取，全局作用域
 */
'use strict';

// ============ 全局变量（与 index.html 共享）============
    let stations = [];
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
    let currentLanguage = 'all';
    let currentSearchQuery = '';
    let favorites = [];
    let savedVolume = 1.0;
    window.isStabilized = true;
    let longPressTimer = null;
    let longPressIndex = -1;
    const testedStationUrls = new Set();

    // ============ 模块函数 ============

    function loadStations() {
        const listEl = document.getElementById('stationList');
        if (!listEl) return;
        
        listEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>正在加载电台列表...</p></div>';
        
        currentLanguage = 'all';
        currentSearchQuery = '';
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = '';
        
        // 先显示内置电台列表，API 成功后再覆盖
        try {
            if (typeof BUILTIN_STATIONS !== 'undefined' && BUILTIN_STATIONS.length > 0) {
                stations = BUILTIN_STATIONS;
                displayStations(stations, false);
                console.log('已显示内置电台（' + stations.length + '个），后台尝试连接 API...');
            } else {
                // 降级：使用备份的5个电台
                stations = getBackupStations();
                displayStations(stations, true, true);
                console.log('已显示备用电台，后台尝试连接 API...');
            }
        } catch (e) {
            console.error('加载备用电台失败:', e);
        }
        
        loadStationsFromAPI();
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

    async function loadStationsFromAPI() {
        try {
            const apiBase = getApiUrl();
            const url = apiBase + '?limit=200&sort=clickcount&order=desc';
            console.log('[loadStationsFromAPI] 请求 API:', url);
            const response = await apiFetch(url, {}, 15000);
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            
            const result = await response.json();
            const apiStations = result.data || [];
            
            // 字段映射：腾讯云 API -> 前端期望的格式
            const validStations = apiStations.map(s => ({
                stationuuid: s.station_uuid || s.id,
                name: s.name,
                url: s.url,
                url_resolved: s.url_resolved,
                homepage: s.homepage,
                favicon: s.favicon,
                country: s.country,
                countrycode: s.countrycode,
                state: s.state,
                language: s.language,
                languagecodes: s.languagecodes,
                tags: s.tags,
                codec: s.codec,
                bitrate: s.bitrate,
                hls: s.hls,
                stream_type: (() => {
                    // 优先用 API 已有字段，实在没有再猜
                    if (s.stream_type) return s.stream_type;
                    if (s.hls) return 'hls';
                    const codec = (s.codec || '').toUpperCase();
                    const url = (s.url || '') + '|' + (s.url_resolved || '');
                    if (/\.m3u8(\?|$)/i.test(url)) return 'hls';
                    if (codec === 'MP3' || /\.mp3(\?|$)/i.test(url)) return 'mp3_direct';
                    if (codec === 'AAC' || codec === 'AAC+' || /\.aac(\?|$)/i.test(url)) return 'aac_direct';
                    if (codec === 'OGG' || codec === 'OPUS' || /\.(ogg|opus)(\?|$)/i.test(url)) return 'ogg';
                    if (/:\d{4,5}\//.test(s.url || '')) return 'icecast';
                    return 'generic';
                })(),
                votes: s.votes,
                clickcount: s.clickcount,
                delay_ms: s.delay_ms,
                lastcheckok: s.lastcheckok === true ? 1 : 0,
                lastchecktime: s.lastchecktime
            }));
            
            if (validStations.length > 0) {
                stations = validStations;
                displayStations(stations, false);
                console.log('✅ API 电台加载成功（' + validStations.length + '个）');
                
                const statusEl = document.getElementById('statusMessage');
                if (statusEl) {
                    statusEl.style.display = 'none';
                }
            }
        } catch (error) {
            console.error('❌ API 加载失败:', error.message);
            const statusEl = document.getElementById('statusMessage');
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.style.background = '#fff3e0';
                statusEl.style.color = '#e65100';
                statusEl.innerHTML = '⚠️ 无法连接电台服务器（' + error.message + '），当前显示备用电台。<button onclick="loadStationsFromAPI()" style="margin-left:8px;padding:4px 12px;border:none;border-radius:6px;background:#e65100;color:white;cursor:pointer;">重试</button>';
            }
        }
    }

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

    function isValidFavicon(url) {
        return url
            && url !== 'null'
            && url !== 'undefined'
            && url !== ''
            && /^https?:\/\//.test(url);
    }

    function displayStations(stationList, showMoreButton = true, forceShow = false) {
        const listEl = document.getElementById('stationList');
        if (!listEl) return;
        
        const audio = document.getElementById('audioPlayer');
        const playIcon = document.getElementById('playIcon');
        // 用 playIcon 的 CSS class 判断播放状态（而非 isUsingExoPlayer 布尔值），
        // 因为 ExoPlayer 暂停后 isUsingExoPlayer 仍为 true 会导致绿点误显示
        const isAudioPlaying = (audio && !audio.paused && !audio.ended) || 
            (playIcon && playIcon.classList.contains('playing'));
        const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;
        
        if (!stationList || stationList.length === 0) {
            listEl.innerHTML = '<div class="error">未找到电台</div>';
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

        // 收藏筛选
        if (currentLanguage === 'favorites') {
            const favUrls = new Set();
            favorites.forEach(f => {
                if (f.url) favUrls.add(f.url);
                if (f.url_resolved) favUrls.add(f.url_resolved);
            });
            validStations = validStations.filter(s => s && (favUrls.has(s.url) || favUrls.has(s.url_resolved)));
        }

        // 搜索筛选
        if (currentSearchQuery) {
            const q = currentSearchQuery.toLowerCase();
            validStations = validStations.filter(s =>
                s && (
                    (s.name && s.name.toLowerCase().includes(q)) ||
                    (s.country && s.country.toLowerCase().includes(q)) ||
                    (s.language && s.language.toLowerCase().includes(q)) ||
                    (s.tags && s.tags.toLowerCase().includes(q))
                )
            );
        }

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
            if (n >= 10000) return (n / 10000).toFixed(1) + '万';
            if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
            return n.toString();
        }

        // 延迟等级
        function delayClass(ms) {
            if (!ms || ms === 0) return '';
            if (ms < 300) return 'delay-good';
            if (ms < 800) return 'delay-warn';
            return 'delay-bad';
        }
        
        let html = validStations.map((station, index) => {
            if (!station) return '';
            
            const sName = (station.name || '未知电台').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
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
            
            // 延迟着色圆点: green(<300) / yellow(300-800) / red(>800)
            let dotColor = '#aaa';  // 灰色默认
            let dotLabel = '';
            if (isCheckedToday && isOnline) {
                if (delayMs > 0 && delayMs < 300) dotColor = '#22c55e';
                else if (delayMs >= 300 && delayMs < 800) dotColor = '#ef9f27';
                else dotColor = '#dc2626';
                dotLabel = '●';
            } else if (isOffline) {
                dotLabel = '○';
            }
            
            const clicksFormatted = formatClicks(station.clickcount);
            const tagsText = (station.tags || '').replace(/,/g, ', ');
            const codecText = (station.codec && station.codec !== 'UNKNOWN') ? station.codec : '';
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
                        ? `<img src="${station.favicon}" onerror="this.style.display='none'">`
                        : `<img src="app-icon.png" onerror="this.style.display='none'">`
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
                        ${techInfo ? '<span class="station-codec">' + techInfo + '</span>' : ''}
                        <span class="station-delay ${delayClass(delayMs)}">⏱ ${delayMs > 0 ? delayMs + 'ms' : '--ms'}</span>
                        <span class="station-dot" style="color:${dotColor}">${dotLabel || '○'}</span>
                        ${isCached ? '<span class="station-cached">📦 已下载</span>' : ''}
                        ${cacheRange ? '<span class="station-cache-range">' + cacheRange + '</span>' : ''}
                    </div>
                </div>
                <button class="cache-btn ${cacheClass}"
                        onclick="event.stopPropagation(); showCachePicker(event, ${realIndex})"
                        title="${isCached ? '已下载，点击管理' : '下载此电台'}">
                    💾
                </button>
                <button class="favorite-btn ${isFavorited ? 'is-favorite' : ''}"
                        onclick="event.stopPropagation(); toggleFavorite(${realIndex})">
                    ★
                </button>
            </div>
            `;
        }).join('');
        
        listEl.innerHTML = html;
    }

    async function playStation(index) {
        hasShownError = false;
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
        if (isFavorited) {
            const favIndex = favorites.findIndex(f =>
                f.url === station.url || f.url_resolved === station.url_resolved
            );
            if (favIndex > 0) {
                const favStation = favorites.splice(favIndex, 1)[0];
                favorites.unshift(favStation);
                saveFavorites();
            }
        }
        
        // 使用 StreamRouter 解析播放 URL（debug 模式：控制台可见 handler 匹配日志）
        const router = window.StreamRouter.createRouter({ debug: true });
        const { url, platform, proxy } = router.resolve(station);
        console.log(`[Play] ${station.name} | handler=${router.handlers.find(h => h.canHandle(station))?.name || '?'}| platform=${platform} | proxy=${proxy} | url=${url.substring(0,80)}`);
        let audioUrl = url;
        
        // Web 端：优先使用缓存版本
        if (window.getCachedUrl) {
            const cachedUrl = await window.getCachedUrl(station);
            if (cachedUrl) audioUrl = cachedUrl;
        }
        if (!audioUrl) {
            console.warn('该电台没有有效的播放地址:', station.name);
            return;
        }
        
        if (audioUrl.startsWith('exoplayer://') && window.RadioPlayer) {
            isUsingExoPlayer = true;
            currentExoPlayerUrl = audioUrl.replace('exoplayer://', '');
            try {
                window.RadioPlayer.setStationName(station.name);
                window.RadioPlayer.play(currentExoPlayerUrl);
                startMarquee(station.name);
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
            markStationConnected(station);
            return;
        }
        
        isUsingExoPlayer = false;
        const actualUrl = audioUrl.startsWith('exoplayer://') ? audioUrl.replace('exoplayer://', '') : audioUrl;
        if (!actualUrl) {
            console.error('[Play] audioUrl 为空，无法播放');
            playStation.isLoading = false;
            return;
        }
        initAudioContext();

        // 关键：在设置新 src 前，先重置 audio 元素
        // 用 removeAttribute('src') + load() 来 abort 前一个 pending 的 play()
        // 注意：不能调用 audio.pause()，因为会打断正在进行中的 play() 并抛出 AbortError
        // 参考：https://goo.gl/LdLk22
        if (!audio.paused || audio.src) {
            audio.removeAttribute('src');
            audio.load();  // 完全重置 media element，abort 任何 pending 的 play promise
        }

        // 清理旧 HLS 实例
        if (audio._hls) { audio._hls.destroy(); audio._hls = null; }

        // HLS (.m3u8) 流：使用 HLS.js 加载
        const isHls = actualUrl.includes('.m3u8');
        if (isHls && typeof Hls !== 'undefined' && Hls.isSupported()) {
            const hls = new Hls();
            hls.loadSource(actualUrl);
            hls.attachMedia(audio);
            audio._hls = hls;
            hls.on(Hls.Events.ERROR, function(event, data) {
                if (data.fatal) {
                    console.error('HLS 播放致命错误:', data.type, data.details);
                    markStationInvalidIcon(index);
                }
            });
            // HLS.js 会自动触发 play()，不需要手动调用
        } else {
            audio.src = actualUrl;
            audio.load();
        }

        // 非 HLS 需要手动 play()
        if (!isHls || typeof Hls === 'undefined' || !Hls.isSupported()) {
            audio.play().then(() => {
                // 同步设置 UI 状态
                startMarquee(station.name);
                const playIcon = document.getElementById('playIcon');
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing');
                updatePlayerFavoriteBtn();
                markStationConnected(station);
                updateStationHighlight();
                startVisualization();
                playStation.isLoading = false;
            }).catch(err => {
                // AbortError 是预期行为（切换电台时 play() 被 abort），不报错
                if (err.name === 'AbortError') {
                    playStation.isLoading = false;
                    return;
                }
                console.error('播放失败:', err);
                currentStationIndex = -1;
                updateStationHighlight();
                markStationInvalidIcon(index);
                playStation.isLoading = false;
            });
        } else {
            // HLS：监听 playing 事件来设置 UI
            audio.addEventListener('playing', function onPlaying() {
                audio.removeEventListener('playing', onPlaying);
                startMarquee(station.name);
                const playIcon = document.getElementById('playIcon');
                playIcon.classList.remove('paused');
                playIcon.classList.add('playing');
                updatePlayerFavoriteBtn();
                markStationConnected(station);
                updateStationHighlight();
                startVisualization();
                playStation.isLoading = false;
            });
            audio.addEventListener('error', function onError() {
                audio.removeEventListener('error', onError);
                console.error('HLS 播放失败');
                currentStationIndex = -1;
                updateStationHighlight();
                markStationInvalidIcon(index);
                playStation.isLoading = false;
            });
        }

        // ----- stall 检测：缓存播完卡住时自动重连 -----
        // 每 5 秒检查 currentTime 是否在推进，15 秒不动则 reload
        if (audio._stallMonitor) clearInterval(audio._stallMonitor);
        let lastTime = audio.currentTime;
        let stallCount = 0;
        audio._stallMonitor = setInterval(() => {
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
                    const curStation = stations[currentStationIndex];
                    let curUrl = audio.src;
                    if (curStation) {
                        const { url } = window.StreamRouter.createRouter({ debug: true }).resolve(curStation);
                        curUrl = url;
                    }
                    if (curUrl && !curUrl.startsWith('exoplayer://')) {
                        audio.src = curUrl;
                        audio.load();
                        audio.play().catch(e => {
                            // AbortError 是预期行为（切换电台时 play() 被 abort），不需要报错
                            if (e.name !== 'AbortError') console.error('stall 重播失败:', e);
                        });
                    }
                }
            } else {
                stallCount = 0;
            }
            lastTime = ct;
        }, 5000);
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
            favorites.unshift({
                name: station.name,
                url: station.url,
                url_resolved: station.url_resolved,
                country: station.country,
                language: station.language
            });
        }
        
        saveFavorites();
        displayStations(stations);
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
            favorites.unshift({
                name: station.name,
                url: station.url,
                url_resolved: station.url_resolved,
                country: station.country,
                language: station.language
            });
        }
        
        saveFavorites();
        displayFavorites();
        displayStations(stations);
        updatePlayerFavoriteBtn();
    }

    function updatePlayerFavoriteBtn() {
        // 播放器收藏按钮已移除，此函数留空保持调用兼容
    }

    function displayFavorites() {
        const section = document.getElementById('favoritesSection');
        const list = document.getElementById('favoritesList');
        if (!section || !list) return;
        
        if (favorites.length === 0) {
            section.style.display = 'none';
            updateHeaderPlaceholder();
            return;
        }
        
        section.style.display = 'block';
        updateHeaderPlaceholder();
        list.innerHTML = favorites.map((station, index) => {
            // 用 URL 判断播放状态，同时检查 playIcon 确保暂停后正确清除高亮
            const currentStation = (currentStationIndex >= 0 && currentStationIndex < stations.length) ? stations[currentStationIndex] : null;
            const playIconEl = document.getElementById('playIcon');
            const isReallyPlaying = playIconEl && playIconEl.classList.contains('playing');
            const isPlaying = isReallyPlaying && currentStation && station &&
                ((station.url && currentStation.url && station.url === currentStation.url) ||
                 (station.url_resolved && currentStation.url_resolved && station.url_resolved === currentStation.url_resolved));
            return `
                <div class="favorite-item${isPlaying ? ' playing' : ''}"
                     data-fav-index="${index}"
                     onclick="playFavorite(${index})"
                     oncontextmenu="event.preventDefault(); removeFavorite(${index})"
                     ontouchstart="startLongPress(${index}, event)"
                     ontouchend="cancelLongPress()"
                     ontouchmove="cancelLongPress()">
                    <div class="favorite-item-content">
                        <div class="favorite-item-name" id="fav-name-${index}"><span>${station.name}</span></div>
                    </div>
                </div>
            `;
        }).join('');
    }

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
            displayStations(stations);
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
            displayStations(stations, false);
        }
    }

    function startMarquee(name) {
        currentStationName = name || '未知电台';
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

    function scrollToTop() {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function saveFavorites() {
        localStorage.setItem('radioFavorites', JSON.stringify(favorites));
    }

    function loadFavorites() {
        try {
            const saved = localStorage.getItem('radioFavorites');
            if (saved) {
                favorites = JSON.parse(saved);
                displayFavorites();
            }
        } catch (e) {
            console.error('加载收藏数据失败:', e);
            try { localStorage.removeItem('radioFavorites'); } catch(ex) {}
        }
    }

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
        // 音量稳定默认开启，不受历史设置影响
        window.isStabilized = true;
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

    async function detectProxy() {
        // 检测腾讯云 API 是否可访问
        try {
            const resp = await fetchWithTimeout('https://breezeradio.com.cn/health', 3000);
            if (resp.ok) {
                console.log('✅ 腾讯云 API 连通');
                return;
            }
        } catch (e) {}
        
        // 都失败
        showStatusMsg('⚠️ 无法连接到电台服务，请检查网络');
    }

    async function searchStations() {
        const query = document.getElementById('searchInput').value.trim();
        currentSearchQuery = query;
        
        if (!query) {
            loadStations();
            return;
        }
        
        const listEl = document.getElementById('stationList');
        listEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>搜索中...</p></div>';
        
        try {
            const filteredStations = stations.filter(station => {
                const name = (station.name || '').toLowerCase();
                const country = (station.country || '').toLowerCase();
                const language = (station.language || '').toLowerCase();
                const queryLower = query.toLowerCase();
                
                return name.includes(queryLower) || 
                       country.includes(queryLower) || 
                       language.includes(queryLower);
            });
            
            if (filteredStations.length > 0) {
                stations = filteredStations;
                displayStations(stations);
            } else {
                // 使用腾讯云 API 的搜索功能
                const response = await apiFetch(`${getApiUrl()}?search=${encodeURIComponent(query)}&limit=20`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const result = await response.json();
                const apiStations = result.data || [];
                
                // 字段映射
                stations = apiStations.map(s => ({
                    stationuuid: s.station_uuid || s.id,
                    name: s.name,
                    url: s.url,
                    url_resolved: s.url_resolved,
                    favicon: s.favicon,
                    country: s.country,
                    countrycode: s.countrycode,
                    language: s.language,
                    tags: s.tags,
                    codec: s.codec,
                    bitrate: s.bitrate,
                    clickcount: s.clickcount,
                    lastcheckok: s.lastcheckok === true ? 1 : 0
                }));
                displayStations(stations);
            }
        } catch (error) {
            console.error('搜索失败:', error);
            listEl.innerHTML = `<div class="error">搜索失败: ${error.message}</div>`;
        }
    }

    function clearSearch() {
        document.getElementById('searchInput').value = '';
        document.getElementById('searchClearBtn').style.display = 'none';
        loadStations();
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
    window.displayStations = displayStations;
    window.playStation = playStation;
    window.togglePlay = togglePlay;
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
    window.startMarquee = startMarquee;
    window.markStationConnected = markStationConnected;
    window.markStationInvalidIcon = markStationInvalidIcon;
    window.scrollToTop = scrollToTop;
    window.saveFavorites = saveFavorites;
    window.loadFavorites = loadFavorites;
    window.saveVolumeSettings = saveVolumeSettings;
    window.loadVolumeSettings = loadVolumeSettings;
    window.loadInvalidStations = loadInvalidStations;
    window.saveInvalidStations = saveInvalidStations;
    window.detectProxy = detectProxy;
    window.searchStations = searchStations;
    window.clearSearch = clearSearch;
    window.updateHeaderPlaceholder = updateHeaderPlaceholder;



    // ============ 语言筛选 ============
    function filterByLanguage(lang, btn) {
        console.log('[filterByLanguage] 被调用, lang:', lang, '| stations.length:', stations.length);
        currentLanguage = lang;
        // 更新所有筛选按钮的 active 状态
        document.querySelectorAll('.filter-btn').forEach(function(b) {
            b.classList.remove('active');
        });
        if (btn) btn.classList.add('active');
        console.log('[filterByLanguage] 调用 displayStations(), currentLanguage:', currentLanguage);
        displayStations(stations);
        // 提升语言到 UI 显示位（排除全部/收藏）
        if (lang !== 'all' && lang !== 'favorites' && typeof promoteLanguage === 'function') {
            promoteLanguage(lang);
        }
    }

    window.filterByLanguage = filterByLanguage;
    console.log('[station-manager.js] filterByLanguage 已注册');
