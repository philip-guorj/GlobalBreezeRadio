    window._openStatePicker = function() {
        if (!_exploreState.country) return;
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var _t = window.t || function(k) { return k; };
        // 关闭已打开的 picker
        var existing = document.querySelector('.explore-overlay');
        if (existing) { existing.remove(); return; }
        // picker 头部国家名跟随界面语言：countryNames 有译名用译名，查不到回退 API 原名
        var _cn = ((_t('countryNames') || {})[String(_exploreState.country || '').toUpperCase()]) || _exploreState.countryName || '';
        var overlay = document.createElement('div');
        overlay.className = 'explore-overlay';
        overlay.innerHTML = '<div class="explore-picker"><div class="explore-picker-header"><span>' + _escapeHtml(_cn) + '</span><button class="explore-picker-close" onclick="this.closest(\'.explore-overlay\').remove()">✕</button></div><div class="explore-picker-list" id="exploreStateList">' + _t('exploreLoading') + '</div></div>';
        // 挂载到按钮所在行（position:relative），使 top:100% 的下拉紧贴按钮下方，而非 explore-section 底部
        var stateBtn = document.getElementById('exploreStateBtn');
        var row = stateBtn ? stateBtn.closest('.explore-row') : null;
        if (row) row.appendChild(overlay);
        else { var section = document.querySelector('.explore-section'); if (section) section.appendChild(overlay); }
        setTimeout(function() { document.addEventListener('click', _closeExplorePicker); }, 0);
        fetch(apiBase + '/states?country=' + _exploreState.country)
            .then(function(r) { return r.json(); })
            .then(function(j) {
                // 剔除「其他/??」兜底项，按电台数量降序
                var data = (j.data || [])
                    .filter(function(s) {
                        var n = String(s.state || '').trim().toLowerCase();
                        return !!n && n !== 'other' && n !== 'others' && n !== 'xx' && n !== '??' && n !== 'none' && n !== '无';
                    })
                    .sort(function(a, b) { return (b.total || 0) - (a.total || 0); });
                var list = document.getElementById('exploreStateList');
                if (!list) return;
                var _t = window.t || function(k) { return k; };
                list.innerHTML = '<div class="explore-picker-item" onclick="_selectState(\'\')"><span class="explore-picker-name">' + _t('exploreStateUnlimited') + '</span><span class="explore-picker-count"></span></div>'
                    + data.map(function(s) {
                        var name = _escapeHtml(s.state || '');
                        var total = s.total || 0;
                        var encName = encodeURIComponent(s.state || '').replace(/'/g, '%27');
                        // 翻译省份名称
                        var sNames = _t('stateNames') || {};
                        var _stateKey = s.state || '';
                        var _translated = sNames[_stateKey] || sNames[_stateKey.toLowerCase()] || _stateKey;
                        var displayName = _translated ? _escapeHtml(_translated) : name;
                        return '<div class="explore-picker-item" onclick="_selectState(\'' + encName + '\')">'
                            + '<span class="explore-picker-name">' + displayName + '</span>'
                            + '<span class="explore-picker-count">' + total + '台</span></div>';
                    }).join('');
            })
            .catch(function() {
                var _t = window.t || function(k) { return k; };
                var list = document.getElementById('exploreStateList');
                if (list) list.innerHTML = '<div class="explore-picker-empty">' + _t('exploreFailed') + '</div>';
            });
    };

    window._selectState = function(name) {
        _exploreState.state = name ? decodeURIComponent(name) : null;
        var _t = window.t || function(k) { return k; };
        var sn = _t('stateNames') || {};
        var raw = _exploreState.state;
        var btn = document.getElementById('exploreStateBtn');
        // 省/州按钮跟随界面语言：stateNames 有译名用译名，查不到回退 API 原名；不限用对应语言文案
        if (btn) btn.textContent = raw ? (sn[raw] || sn[raw.toLowerCase()] || raw) : _t('exploreStateUnlimited');
        var overlay = document.querySelector('.explore-overlay');
        if (overlay) overlay.remove();
    };

    // ============ 探索搜索 ============

    var _exploreResultsData = null;

    function _renderExploreChunk(resultsEl) {
        var data = _exploreResultsData;
        if (!data || !data.stations || data.stations.length === 0) return;

        var start = data.offset;
        var end = Math.min(start + data.pageSize, data.stations.length);
        var chunk = data.stations.slice(start, end);
        if (chunk.length === 0) return;

        var _t = window.t || function(k) { return k; };
        var grid = resultsEl.querySelector('.category-grid');
        if (!grid) return;

        chunk.forEach(function(st) {
            var name = _escapeHtml(st.name || st.station_name || '电台');
            var fav = (typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(st.favicon) : (st.favicon || 'app-icon.png');
            var delayMs = st.delay_ms || 0;
            var delayCls = delayClass(delayMs);
            var flag = countryToFlag(st.countrycode || '');
            var sid = st.id || st.station_uuid || '';
            var url = resolveStreamUrl(st) || '';
            var isFav = isFavorite({url: st.url, url_resolved: st.url_resolved});
            grid.innerHTML += '<div class="category-card' + (isFav ? ' favorited' : '') + '" data-url="' + url + '" data-station-id="' + sid + '" data-station="' + _stationDataAttr(st) + '" data-favicon="' + (st.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (st.countrycode || '') + '" onclick="window.playStationByEl(this);event.stopPropagation();">'
                + window._faviconImgTag(st.favicon, 'category-card-icon', '', '', st)
                + _buildTimeSegmentBar(st)
                + '<div class="category-card-name" title="' + name + '">' + name + '</div>'
                + '<div class="category-card-meta">'
                + (flag ? '<span class="category-card-flag">' + flag + '</span>' : '')
                + _speechRateBadge(st)
                + '<span class="category-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
                + '</div>'
                + '</div>';
        });
        if (typeof window._bindCategoryItemEvents === 'function') {
            window._bindCategoryItemEvents(grid);
        }

        data.offset = end;

        // 管理"加载更多"按钮
        // two sources of "more": 本地还没渲染完（hasLocal），或服务端还有下一页（canRemote）
        var oldBtn = resultsEl.querySelector('.explore-load-more');
        var hasLocal = end < data.stations.length;
        if (hasLocal) {
            var remaining = data.stations.length - end;
            var _canMore = !!(window.Entitlement && window.Entitlement.canLoadMore());
            var _moreLabel = (window.brT
                ? window.brT('catLoadMoreCount', '加载更多 ({0} 台)').replace('{0}', remaining)
                : '加载更多 (' + remaining + ' 台)');
            // 非会员：「加载更多」直接展示 VIP 🔒 锁定标识
            var _moreText = _canMore ? _moreLabel : ('VIP 🔒 ' + _moreLabel);
            var _lockedCls = _canMore ? '' : ' vip-locked';
            if (oldBtn) {
                oldBtn.textContent = _moreText;
                oldBtn.className = 'explore-load-more paged-load-more' + _lockedCls;
            } else {
                var btn = document.createElement('button');
                btn.className = 'explore-load-more paged-load-more' + _lockedCls;
                btn.textContent = _moreText;
                // 点击时重新读状态，避免按钮被复用后闭包里的 hasLocal/canRemote 过期
                btn.onclick = function() {
                    if (!window.Entitlement || !window.Entitlement.canLoadMore()) {
                        if (window.Entitlement) window.Entitlement.showVipPrompt('查看更多电台');
                        return;
                    }
                    _renderExploreChunk(resultsEl);
                };
                resultsEl.appendChild(btn);
            }
        } else if (oldBtn) {
            oldBtn.remove();
        }
    }

    var _exploreReqSeq = 0;

    /** 同步 AI 按钮状态：VIP 才解锁；设置里关掉 AI 时直接隐藏 */
    window._syncExploreAiLock = function() {
        var btn = document.getElementById('exploreAiBtn');
        if (!btn) return;
        var aiEnabled = (typeof window.isAISearchEnabled === 'function') ? window.isAISearchEnabled() : true;
        btn.style.display = aiEnabled ? '' : 'none';
        var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
        btn.classList.toggle('vip-locked', !isVip);
        var lock = document.getElementById('exploreAiLock');
        if (lock) lock.textContent = isVip ? '' : 'VIP 🔒';
    };

    /**
     * 简单搜索：关键词 + 筛选条件（全库 /explore），所有用户可用。
     * 固定 100 条上限，每次显示 12 条，点「显示更多」继续拉取。
     * 非会员：「加载更多」加 VIP 🔒；会员：可翻完这 100 条。
     */
    window._doExploreSearch = function() {
        console.log('[DEBUG] _doExploreSearch called');
        var resultsEl = document.getElementById('exploreResults');
        console.log('[DEBUG] resultsEl:', resultsEl);
        if (!resultsEl) return;
        var keyword = document.getElementById('exploreKeyword');
        var kw = keyword ? keyword.value.trim() : '';
        _exploreState.keyword = kw;
        _exploreFetchAPI(kw, ++_exploreReqSeq, resultsEl);
    };

    /** AI 搜索：大白话语义检索。显式按钮触发，仅 VIP 可用。 */
    window._doExploreAISearch = function() {
        console.log('[DEBUG] _doExploreAISearch called');
        var _t = window.t || function(k) { return k; };
        var resultsEl = document.getElementById('exploreResults');
        if (!resultsEl) { console.log('[DEBUG] exploreResults NOT FOUND'); return; }
        console.log('[DEBUG] exploreResults found:', resultsEl);
        if (!resultsEl) return;
        var kwInput = document.getElementById('exploreKeyword');
        var kw = kwInput ? kwInput.value.trim() : '';

        if (!kw) {
            if (typeof window.showToast === 'function') {
                window.showToast(_t('aiNeedKeyword') || '先输入想听的场景或内容，再用 AI 搜索', 'info', 2600);
            }
            if (kwInput) kwInput.focus();
            return;
        }

        window._syncExploreAiLock();
        var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
        if (!isVip) {
            if (window.Entitlement && window.Entitlement.showVipPrompt) {
                window.Entitlement.showVipPrompt('AI 智能搜索');
            }
            return;
        }

        _exploreState.keyword = kw;
        _exploreAISearch(kw, ++_exploreReqSeq, resultsEl);
    };

    /** 把 AI 理解出的核心词填回输入框，方便用户改完再搜 */
    window._editAiIntent = function() {
        var coreEl = document.querySelector('.ai-intent-core');
        var input = document.getElementById('exploreKeyword');
        if (!coreEl || !input) return;
        input.value = coreEl.textContent.trim();
        try { input.focus(); input.select(); } catch (e) {}
        if (input.scrollIntoView) {
            input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (typeof window.showToast === 'function') {
            window.showToast((window.t ? window.t('aiEditHint') : '改完点「AI 智能搜索」重搜'), 'info', 2600);
        }
    };

    /**
     * AI 搜索实现。
     * - 402：明确引导开通（这是用户主动点的按钮，不能静默降级成简单搜索）
     * - 其他失败：退回简单搜索，避免白屏
     */
    async function _exploreAISearch(kw, seq, el) {
        var _t = window.t || function(k) { return k; };
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var url = apiBase + '/ai/semantic-search?q=' + encodeURIComponent(kw) + '&limit=12&rerank=1';
        if (window.Entitlement) {
            url += '&platform=' + encodeURIComponent(window.Entitlement.platform())
                 + '&device_id=' + encodeURIComponent(window.Entitlement.deviceId());
        }
        // VIP 判定依赖 Authorization 头：走 authApiFetch 带登录 token
        var fetcher = (typeof window.authApiFetch === 'function')
            ? window.authApiFetch
            : function(u) { return fetch(u, { signal: AbortSignal.timeout(30000) }); };

        el.innerHTML = '<div class="explore-loading">' + (_t('aiSearching') || 'AI 智能搜索中...') + '</div>';
        try {
            var r = await fetcher(url);
            if (seq !== _exploreReqSeq) return;

            if (r.status === 402) {
                el.innerHTML = '<div class="explore-empty">'
                    + (_t('aiVipRequired') || 'AI 智能搜索为会员功能，开通后可用') + '</div>';
                if (window.Entitlement && window.Entitlement.showVipPrompt) {
                    window.Entitlement.showVipPrompt('AI 智能搜索');
                }
                return;
            }
            if (!r.ok) throw new Error('HTTP ' + r.status);

            var j = await r.json();
            if (seq !== _exploreReqSeq) return;
            var data = (j && j.data) || [];
            if (!data.length) {
                el.innerHTML = '<div class="explore-empty">'
                    + (_t('aiNoResult') || '没找到贴合的电台，换个说法试试') + '</div>';
                return;
            }
            // AI 结果固定 12 条，不分页
            _exploreResultsData = { stations: data, offset: 0, pageSize: 12, keyword: kw };

            // 意图回显：让用户看到 AI 把你的话理解成了什么，并能直接改词重搜
            var core = (j && (j.semantic_core || (j.intent && j.intent.semantic_core))) || '';
            var intentBar = '';
            if (core) {
                intentBar = '<div class="ai-intent-bar">'
                    + '<span class="ai-intent-label">' + (_t('aiUnderstood') || 'AI 理解为：') + '</span>'
                    + '<span class="ai-intent-core">' + _escapeHtml(core) + '</span>'
                    + '<button class="ai-intent-edit" onclick="_editAiIntent()">'
                    + (_t('aiEditQuery') || '改词') + '</button>'
                    + '</div>';
            }

            el.innerHTML = intentBar
                + '<div class="explore-result-header">' + _t('exploreResultCount').replace('{0}', data.length) + '</div>'
                + '<div class="category-grid"></div>';
            _renderExploreChunk(el);
        } catch (e) {
            if (seq !== _exploreReqSeq) return;
            _exploreFetchAPI(kw, ++_exploreReqSeq, el);
        }
    }

    /** 简单搜索：/explore 关键词 + 筛选。固定取 100 条，不做翻页。 */
    /** 单次 /explore 请求：参数构造与结果解析都收敛在这里，供原词与英文补充词并行调用；失败不抛错，返回 {ok,data} */
    function _exploreFetchOne(keyword) {
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        var params = [];
        if (_exploreState.continent) params.push('continent=' + _exploreState.continent);
        if (_exploreState.country) params.push('country=' + _exploreState.country);
        if (_exploreState.state) params.push('state=' + encodeURIComponent(_exploreState.state));
        if (_exploreState.category) params.push('category=' + _exploreState.category);
        if (_exploreState.language) params.push('language=' + _exploreState.language);
        if (keyword) params.push('keyword=' + encodeURIComponent(keyword));
        params.push('limit=100');

        var url = apiBase + '/explore?' + params.join('&');
        return fetch(url)
            .then(function(r) { return r.json(); })
            .then(function(j) { return { ok: true, data: (j && j.data) || [] }; })
            .catch(function() { return { ok: false, data: [] }; });
    }

    /**
     * 简单搜索入口：原词结果在前；中文界面下再按本地翻译的英文词补搜一遍（query-en.js 护栏：
     * 仅 zh + 含 CJK + 词典全命中才返回非 null，翻译绝不出网），英文结果去重后排在后面。
     */
    function _exploreFetchAPI(kw, seq, el) {
        var _t = window.t || function(k) { return k; };
        var enKw = (typeof window.queryToEn === 'function') ? window.queryToEn(kw) : null;

        el.innerHTML = '<div class="explore-loading">' + _t('exploreLoading') + '</div>';

        Promise.all([_exploreFetchOne(kw), enKw ? _exploreFetchOne(enKw) : Promise.resolve({ ok: true, data: [] })])
            .then(function(res) {
                if (seq !== _exploreReqSeq) return;
                var orig = res[0], sup = res[1];
                if (!orig.ok && !sup.ok) {
                    el.innerHTML = '<div class="explore-empty">' + _t('exploreFailed') + '</div>';
                    return;
                }
                // 原始结果在前，英文补充结果按 station_uuid||id||url 去重后追加
                var merged = orig.data.slice();
                var seen = {};
                for (var i = 0; i < merged.length; i++) {
                    var m = merged[i];
                    seen[m.station_uuid || m.id || m.url || ''] = 1;
                }
                for (var k = 0; k < sup.data.length; k++) {
                    var s = sup.data[k];
                    var key = s.station_uuid || s.id || s.url || '';
                    if (!seen[key]) { seen[key] = 1; merged.push(s); }
                }
                if (!merged.length) {
                    el.innerHTML = '<div class="explore-empty">' + _t('exploreNoResults') + '</div>';
                    return;
                }
                // 原词没搜到、英文补搜有结果时，给一句说明（zh 界面才会走到这里）
                var hint = '';
                if (!orig.data.length && enKw) {
                    hint = '<div class="explore-en-hint" style="padding:8px 12px;font-size:12px;color:var(--gray-500,#999)">'
                        + _t('exploreEnHint').replace('{0}', _escapeHtml(kw)).replace('{1}', _escapeHtml(enKw)) + '</div>';
                }
                // 保存完整数据集，分页只在本地合并集里翻（「加载更多」行为不变）
                _exploreResultsData = { stations: merged, offset: 0, pageSize: 12, keyword: kw };
                el.innerHTML = hint
                    + '<div class="explore-result-header">' + _t('exploreResultCount').replace('{0}', merged.length) + '</div>'
                    + '<div class="category-grid"></div>';
                _renderExploreChunk(el);
            });
    }

    // ============ 语音搜索（P2：纯 Web 录音 → 上传 → 转写 → 搜）============
    // 不用系统 ASR：App 内录音，上传后端由 ASR 转写。
    // 麦克风权限在 WebView 里属于原生配置（P3），浏览器里由浏览器授权。
    var _voice = { rec: null, chunks: [], stream: null, timer: null, uploading: false, MAX_MS: 30000 };

    function _vToast(msg, type) {
        if (typeof window.showToast === 'function') window.showToast(msg, type || 'info', 3000);
    }

    function _pickAudioMime() {
        if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
        // iOS WKWebView 只支持 mp4/aac，安卓 Chrome 支持 webm/opus
        var cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'];
        for (var i = 0; i < cands.length; i++) {
            if (MediaRecorder.isTypeSupported(cands[i])) return cands[i];
        }
        return '';
    }

    window._voiceSupported = function() {
        return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia
                  && window.MediaRecorder && _pickAudioMime());
    };

    /** 计算浮动按钮该离底部多远：避让导航栏和迷你播放条 */
    function _positionMicFab() {
        _bindMicHold();
    }
    window._positionMicFab = _positionMicFab;

    /** 同步麦克风按钮：不支持/关掉 AI → 隐藏；非会员 → 锁 */
    window._syncVoiceBtn = function() {
        var btn = document.getElementById('exploreMicBtn');
        if (!btn) return;
        var _t = window.t || function(k) { return k; };
        var aiEnabled = (typeof window.isAISearchEnabled === 'function') ? window.isAISearchEnabled() : true;
        if (!window._voiceSupported() || !aiEnabled) { btn.style.display = 'none'; return; }
        btn.style.display = '';
        if (_voice.rec || _voice.uploading) return;
        var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
        btn.classList.toggle('vip-locked', !isVip);
        // 胶囊按钮：图标+文字双span
        var icon = btn.querySelector('.explore-mic-icon');
        var text = btn.querySelector('.explore-mic-text');
        if (icon) icon.textContent = isVip ? '🎤' : '🔒';
        if (text) text.textContent = isVip ? (_t('voiceBtnLabel') || '🎤 语音搜索') : 'VIP';
        btn.title = isVip ? (_t('voiceSearch') || '语音搜索') : 'VIP';
        _positionMicFab();
    };

    function _setMicState(state) {
        var btn = document.getElementById('exploreMicBtn');
        if (!btn) return;
        var icon = btn.querySelector('.explore-mic-icon');
        var text = btn.querySelector('.explore-mic-text');
        var _t = window.t || function(k) { return k; };
        if (state === 'recording') {
            btn.classList.add('recording');
            btn.classList.remove('vip-locked');
            if (icon) icon.textContent = '●';
            if (text) text.textContent = _t('voiceBtnRecording') || '● 录音中…';
            btn.disabled = false;
        } else if (state === 'busy') {
            btn.classList.remove('recording');
            if (icon) icon.textContent = '…';
            if (text) text.textContent = _t('voiceBtnBusy') || '… 识别中…';
            btn.disabled = true;
        } else {
            btn.classList.remove('recording');
            if (icon) icon.textContent = '🎤';
            if (text) text.textContent = _t('voiceBtnLabel') || '🎤 语音搜索';
            btn.disabled = false;
            window._syncVoiceBtn();
        }
        _positionMicFab();
    }

    function _cleanupVoice() {
        if (_voice.timer) { clearTimeout(_voice.timer); _voice.timer = null; }
        try {
            if (_voice.stream) _voice.stream.getTracks().forEach(function(t) { t.stop(); });
        } catch (e) { /* ignore */ }
        _voice.stream = null;
        _voice.rec = null;
        _voice.chunks = [];
        _voice.startedAt = 0;
        _voice.holding = false;
        _voice.discard = false;
    }

    /**
     * 按住说话：按下开始录音，松手发送。
     * 松手早于麦克风就绪（首次授权弹窗）时丢弃，避免录到空音频。
     */
    window._startVoiceHold = function() {
        var _t = window.t || function(k) { return k; };
        if (_voice.rec || _voice.uploading) return;

        var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
        if (!isVip) {
            if (window.Entitlement && window.Entitlement.showVipPrompt) window.Entitlement.showVipPrompt('AI 语音搜索');
            return;
        }
        if (!window._voiceSupported()) { _vToast(_t('voiceUnsupported') || '当前环境不支持录音'); return; }

        _voice.holding = true;
        _voice.discard = false;

        // 暂停电台播放，避免外放声音灌进麦克风。
        // 原生（ExoPlayer）与网页 <audio> 两条播放链路都要判断/暂停，
        // 否则在某些机型上会漏停（isPlaying 只反映原生播放器）。
        var _nativePlaying = false;
        try {
            _nativePlaying = !!(window.RadioPlayer &&
                typeof window.RadioPlayer.isPlaying === 'function' &&
                window.RadioPlayer.isPlaying());
        } catch (e) { /* ignore */ }
        var _audioEl = document.getElementById('audioPlayer');
        var _domPlaying = !!(_audioEl && !_audioEl.paused && !_audioEl.ended);
        _voice.wasPlayingBefore = _nativePlaying || _domPlaying;
        if (_voice.wasPlayingBefore) {
            try {
                if (window.RadioPlayer && typeof window.RadioPlayer.pause === 'function') {
                    window.RadioPlayer.pause();
                }
            } catch (e) { /* ignore */ }
            try {
                if (_audioEl && !_audioEl.paused) _audioEl.pause();
            } catch (e) { /* ignore */ }
        }

        navigator.mediaDevices.getUserMedia({ audio: true }).then(function(stream) {
            if (!_voice.holding) {
                // 授权弹窗还没结束就已经松手：直接释放麦克风
                stream.getTracks().forEach(function(t) { t.stop(); });
                _setMicState('idle');
                return;
            }
            var mime = _pickAudioMime();
            var rec;
            try { rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
            catch (e) { rec = new MediaRecorder(stream); }

            _voice.stream = stream;
            _voice.rec = rec;
            _voice.chunks = [];
            _voice.startedAt = Date.now();

            rec.ondataavailable = function(e) { if (e.data && e.data.size) _voice.chunks.push(e.data); };
            rec.onstop = function() {
                var type = rec.mimeType || mime || 'audio/webm';
                var blob = new Blob(_voice.chunks, { type: type });
                var ms = Date.now() - (_voice.startedAt || Date.now());
                var discard = _voice.discard;
                _cleanupVoice();
                _setMicState('idle');
                if (discard) return;
                if (ms < 400 || blob.size < 1024) { _vToast(_t('voiceTooShort') || '按住说话，松开发送'); return; }
                _uploadVoice(blob);
            };

            rec.start();
            _setMicState('recording');
            _vToast(
                _t('voiceRecording') || '按住说话，松开发送（最长 30 秒）',
                undefined
            );
            if (_voice.wasPlayingBefore) {
                setTimeout(function() {
                    _vToast(_t('voicePlayingNote') || '已暂停电台播放，录音中');
                }, 1600);
            }
            _voice.timer = setTimeout(function() { window._endVoiceHold(true); }, _voice.MAX_MS);
        }).catch(function(err) {
            _voice.holding = false;
            _cleanupVoice();
            _setMicState('idle');
            var denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
            _vToast(denied
                ? (_t('voiceNoPermission') || '需要麦克风权限，请在系统设置中允许')
                : (_t('voiceFailed') || '语音识别失败，请手动输入'));
        });
    };

    /** 松手：send=true 上传识别；false 丢弃（被系统打断/滑出取消） */
    window._endVoiceHold = function(send) {
        _voice.holding = false;
        if (!_voice.rec) return;
        if (send === false) _voice.discard = true;
        try {
            if (_voice.rec.state !== 'inactive') _voice.rec.stop();
        } catch (e) {
            _cleanupVoice();
            _setMicState('idle');
        }
    };

    /** 绑定按住说话（按钮可能被重渲染，用标记位避免重复绑定） */
    function _bindMicHold() {
        var btn = document.getElementById('exploreMicBtn');
        if (!btn || btn._brHoldBound) return;
        btn._brHoldBound = true;

        btn.addEventListener('contextmenu', function(e) { e.preventDefault(); });
        btn.addEventListener('pointerdown', function(e) {
            if (e.button && e.button !== 0) return;   // 只响应左键/单指
            e.preventDefault();
            try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
            window._startVoiceHold();
        });
        btn.addEventListener('pointerup', function(e) {
            e.preventDefault();
            window._endVoiceHold(true);
        });
        btn.addEventListener('pointercancel', function() { window._endVoiceHold(false); });
    }

    // 兜底：手指滑出按钮后才松开，pointerup 不落在按钮上
    if (!window._brMicUpHooked) {
        window._brMicUpHooked = true;
        window.addEventListener('pointerup', function() {
            if (_voice.holding && _voice.rec) window._endVoiceHold(true);
        });
        window.addEventListener('pointercancel', function() {
            if (_voice.holding && _voice.rec) window._endVoiceHold(false);
        });
    }

    // 兼容旧调用点：等价于松手发送
    window._stopVoice = function() { window._endVoiceHold(true); };

    function _uploadVoice(blob) {
        var _t = window.t || function(k) { return k; };
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl('').replace(/\/+$/, '') : 'https://breezeradio.com.cn/api/v1';
        if (apiBase.slice(-3) !== '/v1') apiBase += '/v1';
        var url = apiBase + '/ai/transcribe';
        var qs = [];
        if (window.Entitlement) {
            qs.push('platform=' + encodeURIComponent(window.Entitlement.platform()));
            qs.push('device_id=' + encodeURIComponent(window.Entitlement.deviceId()));
        }
        if (qs.length) url += '?' + qs.join('&');

        var fd = new FormData();
        var ext = blob.type.indexOf('mp4') >= 0 ? 'm4a' : 'webm';
        fd.append('file', blob, 'voice.' + ext);

        var headers = {};
        try {
            var token = (typeof window.getAuthToken === 'function') ? window.getAuthToken() : null;
            if (token) headers['Authorization'] = 'Bearer ' + token;
        } catch (e) { /* 匿名继续，服务端会 402 */ }

        _voice.uploading = true;
        _setMicState('busy');
        _vToast(_t('voiceUploading') || '正在识别…');

        fetch(url, { method: 'POST', headers: headers, body: fd, signal: AbortSignal.timeout(30000) })
            .then(function(r) {
                if (r.status === 402) {
                    if (window.Entitlement && window.Entitlement.showVipPrompt) window.Entitlement.showVipPrompt('AI 语音搜索');
                    throw { __handled: true };
                }
                if (!r.ok) throw { __handled: true };
                return r.json();
            })
            .then(function(j) {
                var text = ((j && j.text) || '').trim();
                if (!text) { _vToast(_t('voiceEmpty') || '没听清，再说一次'); return; }
                var input = document.getElementById('exploreKeyword');
                if (input) input.value = text;
                _vToast((_t('voiceHeard') || '听到：') + text);
                if (typeof window._doExploreAISearch === 'function') window._doExploreAISearch();
            })
            .catch(function(e) {
                if (e && e.__handled) return;
                _vToast(_t('voiceFailed') || '语音识别失败，请手动输入', 'warning');
            })
            .then(function() {
                _voice.uploading = false;
                _setMicState('idle');
            });
    }

    /**
     * 分类页「查看更多」→ 跳转搜索页并自动带筛选条件搜索
     * @param {string} tileType - 'language' | 'category' | 'continent' | 'region'
     * @param {string|object} tileValue - 磁贴值，如 'chinese' / 'news' / 'asia'；
     *        tileType='region' 时传 { country, countryName, state }
     */
    window.goExploreWithFilter = function(tileType, tileValue) {
        var _t = window.t || function(k) { return k; };

        // 保存筛选参数（_renderExplorePage 会清空 _exploreState，需在 setTimeout 中重新设置）
        var _pendingFilter = { type: tileType, value: tileValue };

        // 切换到搜索（探索）页（会触发 _renderExplorePage 清空 _exploreState）
        if (typeof window.switchPage === 'function') {
            window.switchPage('explore');
        } else if (typeof window.renderExplorePage === 'function') {
            window.renderExplorePage();
        }

        // 渲染完成后重新设置筛选条件、同步按钮文本并自动搜索
        setTimeout(function() {
            // 重置筛选状态
            _exploreState.language = '';
            _exploreState.category = '';
            _exploreState.continent = '';
            _exploreState.country = null;
            _exploreState.countryName = null;
            _exploreState.state = null;
            _exploreState.keyword = '';

            // 根据磁贴类型设置对应筛选
            if (_pendingFilter.type === 'language') {
                _exploreState.language = _pendingFilter.value;
                var langBtn = document.getElementById('exploreLangBtn');
                if (langBtn) {
                    var langItem = _LANG_LIST.filter(function(l) { return l.code === _pendingFilter.value; })[0];
                    langBtn.textContent = langItem ? langItem.name : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'category') {
                _exploreState.category = _pendingFilter.value;
                var catBtn = document.getElementById('exploreCatBtn');
                if (catBtn) {
                    var catItem = _CAT_LIST.filter(function(c) { return c.code === _pendingFilter.value; })[0];
                    catBtn.textContent = catItem ? (catItem.icon ? catItem.icon + ' ' : '') + _t(catItem.label) : _t('exploreAll');
                }
            } else if (_pendingFilter.type === 'continent') {
                _exploreState.continent = _pendingFilter.value;
                var contNames = {
                    'asia': _t('contAsia'),
                    'europe': _t('contEurope'),
                    'africa': _t('contAfrica'),
                    'north_america': _t('contNorthAmerica'),
                    'south_america': _t('contSouthAmerica'),
                    'oceania': _t('contOceania')
                };
                _exploreState.countryName = contNames[_pendingFilter.value] || _pendingFilter.value;
                var countryBtn = document.getElementById('exploreCountryBtn');
                if (countryBtn) countryBtn.textContent = _exploreState.countryName || _t('exploreAll');
            } else if (_pendingFilter.type === 'region') {
                var rv = _pendingFilter.value || {};
                _exploreState.country = rv.country || null;
                _exploreState.countryName = rv.countryName || rv.country || null;
                _exploreState.state = rv.state || null;
                var regionBtn = document.getElementById('exploreCountryBtn');
                if (regionBtn) regionBtn.textContent = _exploreState.countryName || _t('exploreAll');
                var regionStateBtn = document.getElementById('exploreStateBtn');
                if (regionStateBtn) {
                    regionStateBtn.textContent = _exploreState.state || _t('exploreStateUnlimited');
                    regionStateBtn.classList.toggle('explore-btn-hidden', !_exploreState.state);
                }
            }
            if (typeof window._doExploreSearch === 'function') window._doExploreSearch();
        }, 60);
    };



    /**
     * 构建电台卡片（网格布局）
     */
    function _buildStationCard(station, idx, prefix) {
        var name = _escapeHtml(station.name || '电台');
        var flag = countryToFlag(station.countrycode || '');
        var delayMs = station.delay_ms || 0;
        var delayCls = delayClass(delayMs);
        // 与 renderStationItemHTML 对齐：favicon 需先过 isValidFavicon 校验，无效时直接使用默认图标，
        // 避免收藏缓存中的无效 favicon（如 'null'/失效链接）发起无效请求后才回退
        var faviconOk = station.favicon && (typeof window.isValidFavicon !== 'function' || window.isValidFavicon(station.favicon));
        var fav = faviconOk ? ((typeof window.safeFaviconUrl === 'function') ? window.safeFaviconUrl(station.favicon) : station.favicon) : '';
        var url = resolveStreamUrl(station) || '';
        // 收藏页（prefix==='fav'）的卡片本身就来自 favorites 数组，必为已收藏 → 直接显示 ★，
        // 彻底规避任何匹配失败（url/url_resolved 不一致、缺 url/uuid、纯名字脏数据等）导致收藏页反而丢星。
        // 其它栏目（分类/推荐/搜索）才按 url/url_resolved 真实判定收藏态。
        var isFav = (prefix === 'fav') ? true : isFavorite({url: station.url, url_resolved: station.url_resolved});
        // 播放态判定改用权威的 playingStationRef()（与 setCardPlayState / 推荐页同源），
        // 不再只比对 window.stations[currentStationIndex]——否则「从分类/API 收藏、不在 stations(240) 内」
        // 的电台经 playStationByUrl 播放后，收藏页点击触发的整页重绘(_renderFavoritesPage)会把 .playing 擦掉，
        // 导致收藏页正在播放的卡片失去主题色环（其它 .station-card 页面同理）。
        var _brPlaying = (typeof window.playingStationRef === 'function') ? window.playingStationRef() : null;
        var isPlaying = !!(_brPlaying && url && (_brPlaying.url_resolved === url || _brPlaying.url === url));
        var cardCls = 'station-card' + (isFav ? ' favorited' : '') + (isPlaying ? ' playing' : '');
        var sid = station.id || station.station_uuid || station.station_id || '';
        // 收藏卡补回 station-item-fav-{idx} id（favorites 数组下标），供 updateStationHighlight / cache-system 定位
        var cardId = (prefix === 'fav') ? ' id="station-item-fav-' + idx + '"' : '';

        return '<button type="button" class="' + cardCls + '"' + cardId + ' data-url="' + url + '" data-station-id="' + sid
            + '" data-station="' + _stationDataAttr(station) + '" data-favicon="' + (station.favicon || '') + '" data-delay-ms="' + delayMs + '" data-countrycode="' + (station.countrycode || '') + '">'
            + window._faviconImgTag(faviconOk ? station.favicon : '', 'station-card-icon', '', '', station)
            + _buildTimeSegmentBar(station)
            + '<div class="station-card-name" title="' + name + '">' + name + '</div>'
            + '<div class="station-card-meta">'
            + (flag ? '<span class="station-card-flag">' + flag + '</span>' : '')
            + _speechRateBadge(station)
            + '<span class="station-card-dot ' + delayCls + '" title="' + (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--') + '">●</span>'
            + '</div>'
            + '<span class="card-ring" aria-hidden="true"></span>'
            + '</button>';
    }

    /**
     * 绑定分类项目点击事件
     */
    function _bindCategoryItemEvents(container) {
        function _findStationIndex(url) {
            if (!url) return -1;
            for (var i = 0; i < (window.stations || []).length; i++) {
                var s = window.stations[i];
                if (s && (s.url_resolved === url || s.url === url)) return i;
            }
            return -1;
        }

        container.querySelectorAll('.category-card, .station-card, .recommend-card').forEach(function(btn) {
            // === 单击：播放 ===
            // 统一走 playStationByEl：卡片内嵌 data-station 完整 JSON 时与收藏路径同源还原，
            // 保证不在 stations(240) 内的站播放后仍持有完整字段（图标/语言/延迟等）
            btn.addEventListener('click', function() {
                if (typeof window.playStationByEl === 'function') {
                    window.playStationByEl(btn);
                } else {
                    // 兜底：纯 data-* 属性路径（老版本）
                    var url = btn.getAttribute('data-url');
                    var idx = _findStationIndex(url);
                    if (idx >= 0 && typeof window.playStation === 'function') {
                        window.playStation(idx);
                    } else if (typeof window.playStationByUrl === 'function') {
                        var nameEl = btn.querySelector('.category-card-name, .station-card-name, .recommend-card-name, .search-result-name');
                        var name = nameEl ? nameEl.textContent : '';
                        var favicon = btn.getAttribute('data-favicon') || '';
                        var stationId = btn.getAttribute('data-station-id') || '';
                        var _dms = parseInt(btn.getAttribute('data-delay-ms')) || 0;
                        var _cc = btn.getAttribute('data-countrycode') || '';
                        window.playStationByUrl(url, name, favicon, stationId,
                            (_dms > 0 || _cc) ? { delay_ms: _dms, countrycode: _cc } : null);
                    }
                }
                // 播放列表按栏目(板块)替换的逻辑已下沉到 playStationByEl → _applyColumnFromEl（统一覆盖推荐/分类/发现等所有卡片）
            });
        });
    }

