    async function playStation(index, isResume) {
        // 长按已触发收藏切换，跳过本次 click 避免进入播放
        if (_lpSkipClick) {
            _lpSkipClick = 0;
            return;
        }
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
            // 切换电台时显式进入暂停状态，迷你条停止动画
            playIcon.classList.remove('playing');
            playIcon.classList.add('paused');
        }
        // 给浏览器一个微任务的时间释放资源，同时让暂停状态短暂可见
        await new Promise(r => setTimeout(r, 80));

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
        const getUrl = typeof window.getPlaybackUrl === 'function' ? window.getPlaybackUrl : null;
        const audioUrl = getUrl ? await getUrl(station) : '';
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
                // 传递音频编码类型，ExoPlayer 跳过流探测直接初始化解码器
                if (window.RadioPlayer.setCodec) {
                    window.RadioPlayer.setCodec(station.codec || station.stream_type || '');
                }
                // 传递电台图标（URL 快速通 + base64 精确通，base64 带生成锁防竞态）
                var iconUrl = station.favicon || station.icon || '';
                if (window.RadioPlayer.setStationIcon) {
                    try { window.RadioPlayer.setStationIcon(iconUrl); } catch(e) {}
                }
                // 启动播放（先播再异步传 base64 图标，确保播放成功后才更新通知栏图标）
                window.RadioPlayer.play(currentExoPlayerUrl);
                // 异步传 base64 图标（与迷你条图标同源，保证通知栏一致；无图标时传 APP 默认图标）
                window._iconGen = (window._iconGen || 0) + 1;
                var curGen = window._iconGen;
                if (window.RadioPlayer.setStationIconBitmap) {
                    var loadUrl = iconUrl || 'app-icon.png';
                    (function(url, gen) {
                        var __img = new Image();
                        __img.crossOrigin = 'Anonymous';
                        __img.onload = function() {
                            if (gen !== window._iconGen) return;
                            var __c = document.createElement('canvas');
                            __c.width = 128; __c.height = 128;
                            var __ctx = __c.getContext('2d');
                            __ctx.drawImage(__img, 0, 0, 128, 128);
                            try { window.RadioPlayer.setStationIconBitmap(__c.toDataURL('image/png')); } catch(e) {}
                            __c = null;
                        };
                        __img.onerror = function() {};
                        __img.src = url;
                    })(loadUrl, curGen);
                }
                startListenSession(station);  // 新收听会话
                // 启动 ICY+EPG 轮询
                if (typeof window.NowPlaying !== 'undefined' && window.NowPlaying.start) {
                    var _streamUrl = station.url_resolved || station.url || '';
                    var _uuid = station.station_uuid || station.stationuuid || station.id || '';
                    window.NowPlaying.start(_streamUrl, station.name, _uuid, station);
                }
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
            // 启动 ICY+EPG 轮询
            if (typeof window.NowPlaying !== 'undefined' && window.NowPlaying.start) {
                var _streamUrl = station.url_resolved || station.url || '';
                var _uuid = station.station_uuid || station.stationuuid || station.id || '';
                window.NowPlaying.start(_streamUrl, station.name, _uuid, station);
            }
            // 立即显示规则推断标签作为副标题（EPG 轮询还会覆盖）
            var initialTag = (typeof window.getContentTag === 'function') ? window.getContentTag(station) : '';
            var sub = document.getElementById('sppMiniSub');
            if (sub && initialTag) sub.textContent = initialTag;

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
        if (!window.stations || !station) return [];
        const myTags = String(station.tags || '').split(',').map(function(t){return t.trim().toLowerCase();}).filter(Boolean);
        const myLang = (station.language || '').toLowerCase();
        const myCountry = (station.country || '').toLowerCase();
        const scored = [];
        const seen = new Set();
        for (let i = 0; i < window.stations.length; i++) {
            const s = window.stations[i];
            if (!s || s === station) continue;
            if (s.is_active === false) continue;
            seen.add(i);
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
        var mapped = scored.map(function(o){ return { station: o.s, index: o.i }; });
        // 兜底策略：用 limit 决定是否启用（_renderRecommendations 传 limit=0 为全部，传 12 为限制数）
        var need = (limit && limit > 0) ? limit : 12;
        if (mapped.length < need) {
