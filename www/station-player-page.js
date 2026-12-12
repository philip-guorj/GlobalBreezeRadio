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
            var existing = new Set(mapped.map(function(m) { return m.index; }));
            var fallback = [];
            // 兜底1: 名称关键词匹配（提取当前电台名称中的词语，找名称中包含相同词语的电台）
            var myNameWords = String(station.name || '').toLowerCase().split(/[\s,.\-–—/]+/).filter(function(w){return w.length > 1;});
            if (myNameWords.length > 0) {
                var nameScores = [];
                for (var i = 0; i < window.stations.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    var sName = (s.name || '').toLowerCase();
                    var nInter = 0;
                    for (var k = 0; k < myNameWords.length; k++) { if (sName.indexOf(myNameWords[k]) >= 0) nInter++; }
                    if (nInter > 0) nameScores.push({ station: s, index: i, score: nInter });
                }
                nameScores.sort(function(a, b) { return b.score - a.score; });
                for (var i = 0; i < nameScores.length && fallback.length < need - mapped.length; i++) {
                    fallback.push({ station: nameScores[i].station, index: nameScores[i].index });
                    existing.add(nameScores[i].index);
                }
            }
            // 兜底2: 同国家（仅当以上都不够时）
            if (myCountry && fallback.length < need - mapped.length) {
                for (var i = 0; i < window.stations.length && fallback.length < need - mapped.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    if ((s.country || '').toLowerCase() === myCountry) {
                        fallback.push({ station: s, index: i });
                        existing.add(i);
                    }
                }
            }
            // 兜底3: 同语言（最宽松的兜底）
            if (myLang && fallback.length < need - mapped.length) {
                for (var i = 0; i < window.stations.length && fallback.length < need - mapped.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    if ((s.language || '').toLowerCase() === myLang) {
                        fallback.push({ station: s, index: i });
                        existing.add(i);
                    }
                }
            }
            // 最终保底：取当前数据中热度最高的电台（至少有推荐，不是空列表）
            if (fallback.length < need - mapped.length) {
                var remaining = [];
                for (var i = 0; i < window.stations.length; i++) {
                    var s = window.stations[i];
                    if (!s || s === station || s.is_active === false || existing.has(i)) continue;
                    fallback.push({ station: s, index: i });
                    if (fallback.length >= need) break;
                }
            }
            mapped = mapped.concat(fallback);
        }
        return mapped.slice(0, need);
    }

    // ===== 数据库相似推荐缓存（60s 内同电台不重复请求） =====
    var _dbRecCache = {};
    var _dbRecCacheTTL = 60 * 1000;
    var _dbRecInflight = {};

    /**
     * 从数据库搜索相似电台（新推荐策略，优先于本地计算）
     * 返回 Promise<Array<station>>，失败或空返回 []
     */
    function _fetchDbRecommendations(station) {
        var uuid = station && (station.station_uuid || station.station_id || station.id || '');
        if (!uuid) return Promise.resolve([]);
        var now = Date.now();
        var cached = _dbRecCache[uuid];
        if (cached && (now - cached.t) < _dbRecCacheTTL) return Promise.resolve(cached.list);
        // in-flight 复用：避免重试期间同一电台重复请求
        if (_dbRecInflight[uuid]) return _dbRecInflight[uuid];
        var apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : 'https://breezeradio.com.cn/api/v1';
        var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, 8000);
        // 2026-12-12：库外内置台（凤凰卫视资讯台等）uuid 不在 stations 表，
        // 只传 uuid 服务端无特征可回退，必然返回空列表。统一附带台名/标签/语言/
        // 国家/URL 作为回退特征；服务端命中库内记录时仍以库内特征为准。
        var q = '/stations/similar?station_uuid=' + encodeURIComponent(uuid) + '&limit=12'
            + '&name=' + encodeURIComponent(station.name || '')
            + '&tags=' + encodeURIComponent(station.tags || '')
            + '&language=' + encodeURIComponent(station.language || '')
            + '&country=' + encodeURIComponent(station.country || '');
        var _surl = String(station.url_resolved || station.url || '').trim();
        if (_surl) q += '&station_url=' + encodeURIComponent(_surl);
        var p = fetch(apiBase + q, ctrl ? { signal: ctrl.signal, mode: 'cors' } : { mode: 'cors' })
            .then(function(r) {
                clearTimeout(timer);
                if (!r.ok) throw new Error('http ' + r.status);
                return r.json();
            })
            .then(function(d) {
                var list = (d && d.data) || [];
                _dbRecCache[uuid] = { t: Date.now(), list: list };
                return list;
            })
            .catch(function(e) {
                clearTimeout(timer);
                console.warn('[rec] 数据库相似推荐失败，降级本地:', e && e.message ? e.message : e);
                return [];
            })
            .finally(function() {
                delete _dbRecInflight[uuid];
            });
        _dbRecInflight[uuid] = p;
        return p;
    }

    /** 推荐区状态文案（加载中/暂无相似）。推荐区只承载「卡片」与「状态」两类内容，
     *  状态用纯文本节点表达，切换电台时先清空旧卡片，避免残留。 */
    function _setRecStatus(container, msg) {
        if (!container) return;
        var st = container.querySelector('.spp-rec-status');
        if (!st) {
            st = document.createElement('div');
            st.className = 'spp-rec-empty spp-rec-status';
        }
        st.textContent = msg;
        container.innerHTML = '';
        container.appendChild(st);
    }

    /** 渲染推荐项（items: [{station, index}]，index=-1 表示数据库候选，不在 window.stations 中） */
    function _renderRecItems(container, items) {
        if (!container) return;
        if (!items || !items.length) {
            _setRecStatus(container, (window.t ? window.t('sppNoSimilar') : '暂无相似电台'));
            return;
        }

        let html = '';
        items.forEach(function(r) {
            const st = r.station || {};
            const name = String(st.name || (window.t ? window.t('sppUnknown') : '电台')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
            // 延迟分类颜色小球（右上角）
            const delayMs = st.delay_ms || 0;
            const lastcheck = st.lastchecktime || '';
            const now = Date.now();
            const checkAge = lastcheck ? (now - new Date(lastcheck + 'Z').getTime()) : Infinity;
            const isFresh = checkAge < 36 * 3600 * 1000;
            const isOnline = isFresh && (st.lastcheckok === true || st.lastcheckok === 1);
            let dotCls = 'dot-gray';
            if (isOnline) {
                // 按全站延迟分位着色；未测到延迟（delayMs=0）落灰，不冒充"很慢"
                if (delayMs > 0 && delayMs < delayStats.p33) dotCls = 'dot-green';
                else if (delayMs >= delayStats.p33 && delayMs < delayStats.p66) dotCls = 'dot-orange';
                else if (delayMs > 0) dotCls = 'dot-red';
                else dotCls = 'dot-gray';
            } else if (isFresh && (st.lastcheckok === false || st.lastcheckok === 0)) {
                dotCls = 'dot-red';
            }
            const dotTitle = (window.t ? window.t('delay') : '延迟') + ': ' + (delayMs > 0 ? delayMs + 'ms' : '--');
            var flagText = st.countrycode || st.country ? (st.countrycode || st.country || '').substring(0, 2).toUpperCase() : '';
            var suid = st.station_uuid || st.station_id || st.id || '';
            // 2026-12-08：相似电台卡补播放热度。统一走 brHeat（生成列 heat），
            // 与首页方卡同口径：只出格式化数字，火焰档位保留在列表页。
            var _hv = (typeof window.brHeat === 'function') ? window.brHeat(st) : (parseInt(st.clickcount, 10) || 0);
            var _heatHtml = '';
            if (_hv > 0 && typeof formatClicks === 'function') {
                var _hn = formatClicks(_hv);
                if (_hn) {
                    var _ht = (window.t ? window.t('clicks') : '点击量') + ': ' + _hv;
                    _heatHtml = '<span class="spp-rec-heat" title="' + _ht.replace(/"/g, '&quot;').replace(/</g, '&lt;') + '">' + _hn + '</span>';
                }
            }
            html += '<button type="button" class="spp-rec-item" data-idx="' + r.index + '" data-uuid="' + (suid || '').replace(/"/g, '&quot;') + '">'
                + window._faviconImgTag(st.favicon, 'spp-rec-logo', '', '', st)
                + '<span class="spp-rec-name-wrap"><span class="spp-rec-name">' + name + '</span></span>'
                + '<span class="spp-rec-meta">'
                + _heatHtml
                + (flagText ? '<span class="spp-rec-flag">' + flagText + '</span>' : '')
                + '</span>'
                + '</button>';
        });
        container.innerHTML = html;
        Array.prototype.forEach.call(container.querySelectorAll('.spp-rec-item'), function(btn) {
            btn.addEventListener('click', function() {
                const idx = parseInt(btn.getAttribute('data-idx'), 10);
                if (!isNaN(idx) && idx >= 0) {
                    // 本地候选：按 window.stations 索引播放
                    if (typeof window.playStation === 'function') {
                        window.playStation(idx);
                        setTimeout(function() {
                            if (window.stations && window.stations[idx]) window.openStationPlayerPage(window.stations[idx], idx);
                        }, 350);
                    }
                    return;
                }
                // 数据库候选（不在 window.stations 中）：按 uuid 在 stations 里找，找不到则 URL 直连
                const suid = btn.getAttribute('data-uuid') || '';
                let found = -1;
                for (let i = 0; i < (window.stations || []).length; i++) {
                    const s = window.stations[i];
                    if (s && suid && (s.station_uuid === suid || s.station_id === suid || String(s.id) === suid)) {
                        found = i; break;
                    }
                }
                if (found >= 0) {
                    if (typeof window.playStation === 'function') {
                        window.playStation(found);
                        setTimeout(function() {
                            if (window.stations && window.stations[found]) window.openStationPlayerPage(window.stations[found], found);
                        }, 350);
                    }
                } else if (typeof window.playStationByUrl === 'function') {
                    // 从 items 中找到该候选 station 的完整对象
                    let target = null;
                    items.forEach(function(r) {
                        const st = r.station || {};
                        if (!target && suid && (st.station_uuid === suid || st.station_id === suid || String(st.id) === suid)) target = st;
                    });
                    if (target) {
                        const url = resolveStreamUrl(target) || '';
                        if (url) window.playStationByUrl(url, target.name, target.favicon, suid, target);
                    }
                }
            });
        });
    }

    /** 本地兜底推荐：基于 window.stations 计算相似（原算法） */
    function _renderLocalRecommendations(container, station) {
        const recs = _computeRecommendations(station, 0);
        _renderRecItems(container, recs);
    }

    /** 切换电台时刷新播放详情页（不重置滚动位置，不重新打开） */
    window._refreshStationPlayerPage = function(station) {
        if (!station) return;
        _sppState.station = station;
        // 更新头部信息
        var logo = document.getElementById('sppLogo');
        if (logo) {
            logo.classList.remove('spinning');
            window._faviconBindImg(logo, station.favicon, station);
        }
        var nameEl = document.getElementById('sppName');
        if (nameEl) nameEl.textContent = station.name || (window.t ? window.t('unknownStation') : '电台');
        if (window.renderHqBadge) window.renderHqBadge(station);
        var flag = (typeof window.countryToFlag === 'function') ? window.countryToFlag(station.countrycode || '') : '';
        var locParts = [];
        if (flag) locParts.push(flag);
        if (station.country) locParts.push(station.country);
        if (station.language) locParts.push('\ud83c\udf10 ' + station.language);
        var locEl = document.getElementById('sppLoc');
        if (locEl) locEl.textContent = locParts.join('  ') || '\u2014';
        _fillMeta(station);
        _loadDescription(station);
        _updateSppPlayBtn();
        _syncAllFavButtons();
        // 刷新相似推荐
        _renderSppRecWithRetry(station);
    };

    /** 推荐渲染入口：优先数据库搜索，失败/空则本地兜底 */
    function _renderRecommendations(container, station) {
        if (!container) return;
        var uuid = station && (station.station_uuid || station.station_id || station.id || '');
        if (!uuid) {
            _renderLocalRecommendations(container, station);
            return;
        }
        // 先显示加载中，避免闪烁；同一电台的秒级重试不再重复显示（否则会清掉刚渲染的卡片）
        if (container.getAttribute('data-rec-target') !== uuid) {
            container.setAttribute('data-rec-target', uuid);
            _setRecStatus(container, (window.t ? window.t('loading') : '加载中...'));
        }
        _fetchDbRecommendations(station).then(function(dbList) {
            if (!container || !container.isConnected) return;
            if (dbList && dbList.length) {
                // 数据库候选 index 标记 -1，点击时走 uuid 定位/URL 直连
                container.setAttribute('data-rec-source', 'db');
                container.setAttribute('data-rec-station', uuid);
                const items = dbList.map(function(s) { return { station: s, index: -1 }; });
                _renderRecItems(container, items);
            } else {
                container.removeAttribute('data-rec-source');
                _renderLocalRecommendations(container, station);
            }
        }).catch(function() {
            if (!container || !container.isConnected) return;
            container.removeAttribute('data-rec-source');
            _renderLocalRecommendations(container, station);
        });
    }

    /** 带重试的推荐渲染：优先数据库（不依赖 stations），本地兜底需 stations 就绪 */
    function _renderSppRecWithRetry(station, attempt) {
        if (!attempt) attempt = 0;
        var container = document.getElementById('sppRecommend');
        if (!container) return;
        // 切换电台时清除旧缓存标记，让新电台的推荐正常加载
        var curUuid = (station && (station.station_uuid || station.station_id || station.id || '')) || '';
        if (container.getAttribute('data-rec-source') === 'db' &&
            container.getAttribute('data-rec-station') !== curUuid) {
            container.removeAttribute('data-rec-source');
            container.removeAttribute('data-rec-station');
        }
        _renderRecommendations(container, station);
        // 本地兜底依赖 stations：未加载完则延后重试（数据库结果先到就跳过）
        if (!(window.stations && window.stations.length > 500)) {
            if (attempt < 5) {
                setTimeout(function() {
                    // 用户已切到别的电台：放弃这条重试链，否则旧电台的推荐会盖掉当前电台的
                    var cur = _sppState && _sppState.station;
                    var liveUuid = (cur && (cur.station_uuid || cur.station_id || cur.id || '')) || '';
                    if (liveUuid !== curUuid) return;
                    _renderSppRecWithRetry(station, attempt + 1);
                }, 1000);
            } else {
                _renderRecommendations(container, station);
            }
        }
    }

    function _buildFallbackDesc(station, lang) {
        // 优先复用预生成的 AI 简介（但要确保不是服务端字段拼接文本，且与当前界面语言匹配）
        if (station && station.ai_description) {
            var _ai = station.ai_description;
            if (!/，来自.+电台，标签:/.test(_ai) && !/, a .* radio station from .*\. Tags:/i.test(_ai)) {
                // 语言匹配检测：中文模式只复用含中文的简介，英文模式只复用不含中文的简介，
                // 防止上次语言请求写入的旧简介被错误复用（如从英文切回中文后误显示英文简介）
                var _hasZh = /[\u4e00-\u9fa5]/.test(_ai);
                if ((lang === 'zh' && _hasZh) || (lang !== 'zh' && !_hasZh)) {
                    return _ai;
                }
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

    // 清理 AI 简介中残留的 sep 分隔符变体（---sep---、——sep---、--sep-- 等），替换为换行
    function _cleanSepNoise(text) {
        if (!text) return text;
        var t = String(text);
        t = t.replace(/[-—–－]{1,5}\s*sep\s*[-—–－]{1,5}/gi, '\n');
        // 兜底：行首/行尾孤立的 sep--- 样式残留
        t = t.replace(/^\s*sep\s*[-—–－]{1,5}\s*$/gim, '\n');
        t = t.replace(/^\s*[-—–－]{1,5}\s*sep\s*$/gim, '\n');
        return t;
    }

    function _setDescText(text) {
        const descEl = document.getElementById('sppDesc');
        if (!descEl) return;
        descEl.textContent = _cleanSepNoise(text);
    }

    // 简介请求序号：每次 _loadDescription 调用都 +1，只有最新一次的响应才允许写 DOM。
    // 不能再用「比对 _sppState.station 的 uuid」判断 —— 迷你条同步（_syncMini，
    // 本文件第 734 行的 `_sppState.station = st`）会在请求飞行途中无条件重写
    // _sppState.station，换成另一个来源的电台对象（字段形态可能缺少
    // station_uuid / id）。此时 uuid 比对必然失败，已拿到的 AI 简介被静默丢弃，
    // 界面就永远停在 _buildFallbackDesc 的模板文案上（"您现在收听的《X》来自…"）。
    // 用序号判新旧是切台场景的正确判据：切台会再次调用本函数把序号推进，
    // 旧请求自然作废；迷你条只改状态对象、不推进序号，不影响本次渲染。
    var _descReqSeq = 0;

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
        var _reqSeq = ++_descReqSeq;
        var _reqUuid = uuid;
        var _fetchFn = (typeof window.fetchWithTimeout === 'function') ? window.fetchWithTimeout : window.fetch;
        var _apiBase = (typeof window.getApiUrl === 'function') ? window.getApiUrl() : '';
        _fetchFn(_apiBase + '/ai/describe?station_uuid=' + encodeURIComponent(uuid) + '&lang=' + lang, 35000)
            .then(function(resp){ if(!resp.ok) throw new Error('http '+resp.status); return resp.json(); })
            .then(function(data){
                // 只接受真正的 AI 简介，忽略服务端字段拼接的 fallback
                if (data.source === 'fallback') return;
                const text = data.description || data.ai_description || data.text || '';
                // 二次兜底：检测文本是否仍是服务端字段拼接的模式（服务端可能未返回 source=fallback）
                if (/，来自.+电台，标签:/.test(text) || /, a .* radio station from .*\. Tags:/i.test(text)) return;
                // 语言校验：防止模型偶尔跑偏或缓存串语言（按中文字符占比判断主体语言）
                // zh 模式要求中文字符占主体（占比 >= 30%），避免英文简介混入个别中文（如电台名）被放行
                var _zhChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
                var _totalChars = text.length || 1;
                var _zhRatio = _zhChars / _totalChars;
                if (lang === 'zh' && _zhRatio < 0.3) return;
                if (lang !== 'zh' && _zhRatio >= 0.3) return;
                if (!text) return;
                // 先落缓存与回写电台对象：即使下面因切台而不渲染，下次打开浮动页、
                // 或 station-share.js 复用 ai_description 时都能直接拿到，不用重算
                if (cacheKey) _sppState.descCache[cacheKey] = text;
                try { if (station) station.ai_description = text; } catch (e) {}
                // 只有最新一次请求才写 DOM（切台后旧请求由序号自动作废）
                if (_reqSeq !== _descReqSeq) return;
                _setDescText(text);
            })
            .catch(function(){});
    }


// 浮动页电台信息表已移除（用户需求），保留签名以免改动调用点
    function _fillMeta(station) {
        return;
    }
    function _syncAllFavButtons() {
        const btn = document.getElementById('sppFavBtn');
        const miniBtn = document.getElementById('sppMiniFavBtn');
        if (!btn && !miniBtn) { console.log('[FavSync] 两个按钮都找不到'); return; }
        const st = _sppState.station;
        if (!st) { console.log('[FavSync] _sppState.station 为空'); return; }
        const isFav = isFavorite(st);
        console.log('[FavSync] isFav=' + isFav + ' st.url=' + st.url + ' totalFavs=' + (favorites ? favorites.length : 0));
        const label = document.getElementById('sppFavLabel');
        if (label) label.textContent = (typeof window.t === 'function' ? window.t('sppFav') : '收藏');
        // 星形图标一律由 CSS(.is-favorite) 控制填充：
        // 早前用 textContent 写 '★'/'☆' 会把 <svg> 整个替换成文字，图标从此再也不受控。
        if (btn) btn.classList.toggle('is-favorite', isFav);
        if (miniBtn) {
            miniBtn.classList.toggle('is-favorite', isFav);
            console.log('[FavSync] sppMiniFavBtn 已更新, isFav=' + isFav);
        } else {
            console.log('[FavSync] sppMiniFavBtn 未找到!');
        }
        // 强制重绘，确保 WebView 渲染（双保险）
        if (miniBtn) void miniBtn.offsetWidth;
    }
    window._syncAllFavButtons = _syncAllFavButtons;

    function _updateSppPlayBtn() {
        const page = document.getElementById('stationPlayerPage');
        const btn = document.getElementById('sppPlayBtn');
        if (!btn) return;
        const playIcon = document.getElementById('playIcon');
        const playing = !!(playIcon && playIcon.classList.contains('playing'));
        const icon = btn.querySelector('.spp-action-icon');
        const label = btn.querySelector('.spp-action-label');
        if (icon && icon.tagName === 'svg') {
            icon.innerHTML = playing
                ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
        }
        var sppBtnLabel = (typeof window.t === 'function' ? window.t(playing ? 'sppPause' : 'sppPlay') : (playing ? '暂停' : '播放'));
        label.textContent = sppBtnLabel;
        btn.title = sppBtnLabel;
        if (page) page.classList.toggle('playing', playing);
    }

    // 2026-11-04 审核合规：_updateSppRecordBtn（下载按钮状态）已随离线下载功能移除

    function _bindSppEvents() {
        const page = document.getElementById('stationPlayerPage');
        if (!page || page._sppBound) return;
        page._sppBound = true;

        document.getElementById('sppClose').addEventListener('click', function(){ window.closeStationPlayerPage(); });
        document.getElementById('sppFavBtn').addEventListener('click', function(e){
            e.stopPropagation();  // 防止冒泡到页面触摸事件
            if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
                window._toggleStationFavorite(_sppState.station, null);
                _syncAllFavButtons();
            }
        });
        document.getElementById('sppPlayBtn').addEventListener('click', function(){
            if (typeof window.togglePlay === 'function') window.togglePlay();
            setTimeout(_updateSppPlayBtn, 250);
        });
        document.getElementById('sppShareBtn').addEventListener('click', function(){
            if (typeof window.shareCurrentStation === 'function') window.shareCurrentStation();
        });
        // 2026-11-04 审核合规：浮动页「下载」按钮（sppRecordBtn）已随离线下载功能移除

        // 同步播放图标状态 → 更新浮动页播放按钮 / 均衡器
        const playIcon = document.getElementById('playIcon');
        if (playIcon && !_sppState.observer) {
            _sppState.observer = new MutationObserver(function(){ _updateSppPlayBtn(); });
            _sppState.observer.observe(playIcon, { attributes: true, attributeFilter: ['class'] });
        }

        // ============ 手势收起：Pointer Events + 弹簧(速度继承/动量投影/橡皮筋) ============
        // 弹簧：从当前值起算，继承释放速度；临界阻尼(~1.0)平滑收尾，无过冲（apple-design 原则3/4/5）
        function _sppSpring(axis, from, to, vel, onDone) {
            if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                page.style.transition = 'transform .2s ease';
                page.style.transform = (axis === 'y' ? 'translateY(' : 'translateX(') + to + 'px)';
                setTimeout(function () { page.style.transition = ''; if (onDone) onDone(); }, 220);
                return;
            }
            var stiffness = 170, damping = 24, mass = 1; // damping/mass≈1 → 临界阻尼
            var x = from, v = vel, last = performance.now();
            function frame(now) {
                var dt = Math.min((now - last) / 1000, 0.032); last = now;
                var F = -stiffness * (x - to) - damping * v;
                v += F / mass * dt; x += v * dt;
                page.style.transform = (axis === 'y' ? 'translateY(' : 'translateX(') + x + 'px)';
                if (Math.abs(v) < 0.5 && Math.abs(x - to) < 0.5) {
                    page.style.transform = (axis === 'y' ? 'translateY(' : 'translateX(') + to + 'px)';
                    if (onDone) onDone();
                    return;
                }
                requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
        }
        // 收尾：清空内联 transform/transition，交还 .open 类控制；关闭则走原生 close()
        function _sppFinish(keepOpen) {
            page.style.transition = ''; page.style.transform = '';
            if (!keepOpen) window.closeStationPlayerPage();
        }
        // 橡皮筋：向下过度拖拽(>0)时超出越多跟随越少（原则9）
        function _sppRubber(overshoot, dim) {
            var k = 0.55;
            return (overshoot * dim * k) / (dim + k * Math.abs(overshoot));
        }
        // 动量投影：位移 OR 释放速度任一越界即判定关闭（原则6）
        function _sppShouldClose(dy, vel) {
            var proj = Math.abs(vel) / 1000 * 0.998 / (1 - 0.998);
            return Math.abs(dy) > 120 || Math.abs(vel) > 500 || proj > 120;
        }

        // ---- grabber：纵向拖拽收起（Pointer Events，支持鼠标/触控笔，原则2）----
        const grabber = document.getElementById('sppGrabber');
        let g = { on: false, startY: 0, dy: 0, lastY: 0, lastT: 0, vel: 0 };
        grabber.addEventListener('pointerdown', function (e) {
            g.on = true; g.startY = e.clientY; g.dy = 0; g.lastY = e.clientY; g.lastT = performance.now(); g.vel = 0;
            page.style.transition = 'none';
            try { grabber.setPointerCapture(e.pointerId); } catch (_) {}
        });
        grabber.addEventListener('pointermove', function (e) {
            if (!g.on) return;
            var now = performance.now(), dt = now - g.lastT || 16;
            g.vel = (e.clientY - g.lastY) / dt * 1000; g.lastY = e.clientY; g.lastT = now;
            g.dy = e.clientY - g.startY;
            // 向下(关闭方向)过度拖拽加橡皮筋阻力；向上回弹不限制
            var yy = g.dy > 0 ? _sppRubber(g.dy, window.innerHeight) : g.dy;
            page.style.transform = 'translateY(' + yy + 'px)';
        });
        function _gEnd() {
            if (!g.on) return; g.on = false;
            if (_sppShouldClose(g.dy, g.vel)) {
                _sppSpring('y', g.dy, window.innerHeight, g.vel, function () { _sppFinish(false); });
            } else {
                _sppSpring('y', g.dy, 0, g.vel, function () { _sppFinish(true); });
            }
        }
        grabber.addEventListener('pointerup', _gEnd);
        grabber.addEventListener('pointercancel', _gEnd);

        // ---- body：滚动到顶/底时纵向拖拽收起（保留 touch 以兼容原生滚动，原则2/Flexibility）----
        const sppBody = document.getElementById('sppBody');
        let b = { on: false, startY: 0, dy: 0, dir: 0, vel: 0, lastY: 0, lastT: 0 };
        sppBody.addEventListener('touchstart', function (e) {
            b.startY = e.touches[0].clientY; b.dy = 0; b.dir = 0; b.vel = 0; b.lastY = e.touches[0].clientY; b.lastT = performance.now();
        }, { passive: true });
        sppBody.addEventListener('touchmove', function (e) {
            var y = e.touches[0].clientY;
            var dy = y - b.startY;
            var atTop = sppBody.scrollTop <= 2;
            var atBottom = sppBody.scrollTop + sppBody.clientHeight >= sppBody.scrollHeight - 2;
            if (!b.on) {
                // 顶部下滑 或 底部上滑 → 激活收起手势（下滑为底部抽屉的自然收起方向）
                if ((atTop && dy > 0) || (atBottom && dy < 0)) {
                    b.on = true; b.dir = dy > 0 ? 1 : -1; b.startY = y; b.dy = 0;
                    page.style.transition = 'none';
                } else { return; } // 内容可滚动：保持正常滚动
            }
            b.dy = y - b.startY;
            // 方向与激活方向相反 → 放弃收起，恢复滚动
            if ((b.dir === 1 && b.dy < 0) || (b.dir === -1 && b.dy > 0)) {
                b.on = false; page.style.transition = ''; page.style.transform = ''; return;
            }
            var now = performance.now(), dt = now - b.lastT || 16;
            b.vel = (y - b.lastY) / dt * 1000; b.lastY = y; b.lastT = now;
            e.preventDefault();
            page.style.transform = 'translateY(' + b.dy + 'px)';
        }, { passive: false });
        sppBody.addEventListener('touchend', function () {
            if (!b.on) return; b.on = false;
            if (_sppShouldClose(b.dy, b.vel)) {
                _sppSpring('y', b.dy, window.innerHeight, b.vel, function () { _sppFinish(false); });
            } else {
                _sppSpring('y', b.dy, 0, b.vel, function () { _sppFinish(true); });
            }
        });

        // ---- 屏幕边缘向内滑动收起（Pointer Events，仅触摸以避免与鼠标选择冲突）----
        const EDGE = 30; // 边缘检测宽度 px
        let ed = { on: false, startX: 0, startY: 0, dx: 0, edge: null, vel: 0, lastX: 0, lastT: 0 };
        page.addEventListener('pointerdown', function (e) {
            if (e.pointerType && e.pointerType !== 'touch') return; // 边缘手势仅触摸
            var x = e.clientX;
            if (x < EDGE) ed.edge = 'left';
            else if (x > window.innerWidth - EDGE) ed.edge = 'right';
            else { ed.edge = null; return; }
            ed.on = true; ed.startX = x; ed.startY = e.clientY; ed.dx = 0; ed.vel = 0; ed.lastX = x; ed.lastT = performance.now();
            page.style.transition = 'none';
        });
        page.addEventListener('pointermove', function (e) {
            if (!ed.on || !ed.edge) return;
            var dx = e.clientX - ed.startX, dy = e.clientY - ed.startY;
            if (Math.abs(dy) > Math.abs(dx) * 1.2) { ed.on = false; page.style.transition = ''; page.style.transform = ''; page.style.opacity = ''; return; }
            if ((ed.edge === 'left' && dx < 0) || (ed.edge === 'right' && dx > 0)) { ed.on = false; page.style.transition = ''; page.style.transform = ''; page.style.opacity = ''; return; }
            var now = performance.now(), dt = now - ed.lastT || 16;
            ed.vel = (dx - ed.lastX) / dt * 1000; ed.lastX = e.clientX; ed.lastT = now;
            e.preventDefault();
            page.style.transform = 'translateX(' + dx + 'px)';
            page.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / 300));
        });
        function _edEnd() {
            if (!ed.on) return; ed.on = false;
            var target = (ed.edge === 'left' ? -window.innerWidth : window.innerWidth);
            if (Math.abs(ed.dx) > 100 || Math.abs(ed.vel) > 500) {
                _sppSpring('x', ed.dx, target, ed.vel, function () { page.style.opacity = ''; _sppFinish(false); });
            } else {
                _sppSpring('x', ed.dx, 0, ed.vel, function () { page.style.opacity = ''; _sppFinish(true); });
            }
        }
        page.addEventListener('pointerup', _edEnd);
        page.addEventListener('pointercancel', _edEnd);

        // 迷你条事件已移至 _showSppMini 中绑定
    }

    function _showSppMini(station) {
        const mini = document.getElementById('sppMini');
        if (!mini) return;

        // 多源解析当前电台：优先形参传入，其次兜底各全局状态（彻底解决冷启动自动播放未开详情页导致 station 为空的问题）
        const st = station ||
                   (_sppState && _sppState.station) ||
                   (window.__BR && window.__BR._sppState && window.__BR._sppState.station) ||
                   (window.__BR && window.__BR._currentPlayingStation) ||
                   (typeof window._currentPlayingStation !== 'undefined' && window._currentPlayingStation) ||
                   (typeof window.currentStationIndex === 'number' && window.currentStationIndex >= 0 && Array.isArray(window.stations) ? window.stations[window.currentStationIndex] : null);

        if (!st) return;

        // 双向同步状态对象，确保后续点击展开浮动页能读到正确电台
        if (typeof _sppState !== 'undefined' && _sppState) _sppState.station = st;
        if (window.__BR && window.__BR._sppState) window.__BR._sppState.station = st;

        const logo = document.getElementById('sppMiniLogo');
        if (logo) {
            window._faviconBindImg(logo, st.favicon, st);
        }
        const txt = document.getElementById('sppMiniText');
        // P1-③: 台名槽只收 DB 台名（name/station_name）；流元数据（Icecast title）只进「正在播放」行与副标题，禁止进台名槽
        if (txt) txt.textContent = st.name || st.station_name || (window.t ? window.t('unknownStation') : '电台');
        // 切台时清除副标题（防止残留上一台的流元数据）
        const sub = document.getElementById('sppMiniSub');
        if (sub && !sub.textContent) sub.textContent = '';
        _syncMiniSubState();
        _syncAllFavButtons();

        // 每次调用都无条件同步一次播放按钮的视觉状态（修复冷启动自动播放时图标未翻转）
        var _playIcon = document.getElementById('playIcon');
        var isPlaying = _playIcon ? _playIcon.classList.contains('playing') : true;
        mini.classList.toggle('playing', isPlaying);
        var playBtn = document.getElementById('sppMiniPlayBtn');
        if (playBtn) {
            var playSvg = playBtn.querySelector('svg');
            if (playSvg) {
                playSvg.innerHTML = isPlaying
                    ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                    : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
            }
        }
        // 事件绑定：首次显示迷你条时绑定
        // 展开箭头 → 单击打开浮动页
        // 迷你条主体 → 双击打开浮动页，单击切换播放/暂停
        if (!mini._sppBound) {
            mini._sppBound = true;
            mini.addEventListener('click', function(e){
                // 播放/暂停按钮：点击多半落在按钮内部的 <svg>/<polygon> 上，
                // 旧代码用 e.target.classList.contains('spp-mini-playbtn') 判定必然落空，
                // 于是掉进下面的"双击展开"分支——单击延迟 300ms，连点两次反而弹出浮动页。
                // 必须用 closest 归一化到按钮本身，并阻断冒泡，不再参与双击手势。
                if (e.target.closest && e.target.closest('.spp-mini-playbtn')) {
                    e.stopPropagation();
                    // 用统一的 togglePlay（按当前播放状态切换，不依赖索引），修复安卓端点按不能暂停
                    if (typeof window.togglePlay === 'function') window.togglePlay();
                    // 1680：按钮起播/暂停同样即时同步极简页旋转类。
                    // _wasPlaying2 = 点击前「不」在播（点击后将播放）→ 作为新播放态入参。
                    var _pi2 = document.getElementById('playIcon');
                    var _wasPlaying2 = !(_pi2 && _pi2.classList.contains('playing'));
                    if (window.PureListen && typeof window.PureListen.syncPlayState === 'function') {
                        try { window.PureListen.syncPlayState(_wasPlaying2); } catch (err) {}
                    }
                    return;
                }
                // 1675（用户 2026-11-22）：点台标 → 切换播放/暂停（与播放/暂停按钮同一语义）。
                // 台标是 <img>，点击落在标签本身。
                // ⚠️ 必须立刻同步 .spp-mini 的 playing 类：点台标起播后 _showSppMini 不会
                // 再被调用（showSppMini 只在 station-renderer 的 markStationConnected 触发，
                // 切台/首次播才走），而 716 行的播放按钮翻转与 780 行的 MutationObserver
                // 都绑在 playIcon（隐藏 img）的 class 上——安卓端 togglePlay 走原生桥时
                // 未必在 8s 内给 playIcon 加 playing 类，logo 的旋转/呼吸动画
                // （.spp-mini.playing .spp-mini-logo）就不亮。点台标的意图就是「播/停」，
                // 按点击瞬间的播放态翻转本条状态即可，后续 playIcon 变化由 observer 接管。
                if (e.target.closest && e.target.closest('#sppMiniLogo')) {
                    e.stopPropagation();
                    if (typeof window.togglePlay === 'function') window.togglePlay();
                    var _pi = document.getElementById('playIcon');
                    var _wasPlaying = !(_pi && _pi.classList.contains('playing'));
                    mini.classList.toggle('playing', _wasPlaying);
                    var _lb = document.getElementById('sppMiniPlayBtn');
                    if (_lb) {
                        var _ls = _lb.querySelector('svg');
                        if (_ls) {
                            _ls.innerHTML = _wasPlaying
                                ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                                : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
                        }
                    }
                    // 1680：极简页（PureListen）的旋转类 pl-is-playing 在它自己的
                    // #pureListenView root 上，只认 300ms 轮询；点台标起播后立刻
                    // 进极简页会读到旧态不转。
                    // _wasPlaying = 点击前「不」在播（即点击后将要播放）→ 直接作为
                    // syncPlayState 的"点击后新播放态"入参（toggle 幂等）。
                    if (window.PureListen && typeof window.PureListen.syncPlayState === 'function') {
                        try { window.PureListen.syncPlayState(_wasPlaying); } catch (err) {}
                    }
                    return;
                }
                // 收藏星星点击（同上，closest 判定，避免点到 svg 时误触发播放/暂停）
                if (e.target.closest && e.target.closest('.spp-mini-favbtn')) {
                    e.stopPropagation();
                    if (_sppState.station && typeof window._toggleStationFavorite === 'function') {
                        window._toggleStationFavorite(_sppState.station, null);
                        _syncAllFavButtons();
                    }
                    return;
                }
                // 定时按钮有自己的菜单处理，不参与「点主体进播放页」
                if (e.target.closest && e.target.closest('.spp-mini-timerbtn')) {
                    return;
                }
                // 展开箭头单击：1572 起优先「进入分栏形态」；1575 起两个方向都由
                // enterMainSplit() 接管 —— h 方向是左栏主界面 + 右栏极简页，
                // v 方向是全屏极简页的 pl-fold-split 上下分栏（旋转时不经过满屏）。
                // 只有「几何放不下 / 未登录」才返回 false，此时退回打开普通全屏极简页。
                if (e.target.closest('.spp-mini-expand')) {
                    if (window.PureListen && typeof window.PureListen.enterMainSplit === 'function'
                        && window.PureListen.enterMainSplit()) {
                        return;
                    }
                    if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
                    return;
                }
                // 主体单击直接进播放页：去掉双击判定和 300ms 延迟（播放键/台标/收藏/定时各有独立分支）
                if (_sppState.station) window.openStationPlayerPage(_sppState.station, _sppState.index);
            });
            // 监听 playIcon 的 playing 状态，同步到迷你条
            var _playIcon = document.getElementById('playIcon');
            if (_playIcon) {
                var _miniObserver = new MutationObserver(function(){
                    var playing = _playIcon.classList.contains('playing');
                    mini.classList.toggle('playing', playing);
                    var btn = document.getElementById('sppMiniPlayBtn');
                    if (btn) {
                        var svg = btn.querySelector('svg');
                        if (svg) {
                            svg.innerHTML = playing
                                ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                                : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
                        }
                    }
                });
                _miniObserver.observe(_playIcon, { attributes: true, attributeFilter: ['class'] });
                // 初始同步
                var playing = _playIcon.classList.contains('playing');
                mini.classList.toggle('playing', playing);
                var btn = document.getElementById('sppMiniPlayBtn');
                if (btn) {
                    var svg = btn.querySelector('svg');
                    if (svg) {
                        svg.innerHTML = playing
                            ? '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>'
                            : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
                    }
                }
            }
        }
        // 固定头部高度变化后更新占位
        if (typeof window.updateHeaderPlaceholder === 'function') window.updateHeaderPlaceholder();
    }

    // 对外暴露 showSppMini，供 station-renderer.js 的 markStationConnected 调用
    window.showSppMini = _showSppMini;

    /**
     * 迷你条台名滚动同步（1550 恢复）。
     *
     * 历史：滚动原本靠 `.spp-mini.playing .spp-mini-text { padding-left:100% + translateX(-100%) }`。
     * 1453 界面审计为「台名不跑马」加了 `.spp-mini.playing .spp-mini-text { animation:none !important }`，
     * 同时又给 .spp-mini-text 加了 overflow:hidden + text-overflow:ellipsis —— 后者会让
     * padding-left:100% 的文字被自身裁掉，所以单纯删掉那行 animation:none 也滚不起来。
     *
     * 现方案：JS 只负责判断「文本是否真的超出容器」，超出才打 .spp-scrolling 并算出
     * 需要位移的距离与时长；动画本身交给 CSS，且由 .spp-mini.playing 门控。
     * 好处：① 短台名不空转（原实现任何台名都会滚一遍，观感很怪）；
     *       ② 速度恒定（按像素/秒换算，长名不会滚太快）；
     *       ③ 位移量精确等于溢出宽度，文字尾部刚好停住，不会滚出空白。
     */
    function _syncMiniMarquee() {
        const txt = document.getElementById('sppMiniText');
        if (!txt) return;
        const box = txt.parentElement;   // .spp-mini-marquee（overflow:hidden）
        if (!box) return;

        // 先清掉滚动状态，让文本回到「居中 + ellipsis」的自然状态再去量
        txt.classList.remove('spp-scrolling');
        txt.style.removeProperty('--spp-scroll-dist');
        txt.style.removeProperty('--spp-scroll-dur');

        const avail = box.clientWidth;
        const natural = txt.scrollWidth;   // 文本自然宽度（受 white-space:nowrap 保证）
        // 留 1px 容差，避免亚像素误差导致几乎不溢出的台名也被判定为需要滚
        const overflow = natural - avail;
        if (avail <= 0 || overflow <= 1) return;

        // 速度约 34px/s，最短 6s、最长 18s。
        // 上限别放宽太多：配合 keyframes 的 2% 首尾停顿，18s 下静止仅约 0.36s；
        // 若放宽到 24s 且停顿 8%，开头会静止近 1.7s，观感上像「没在滚」。
        const dur = Math.min(18, Math.max(6, (natural + 24) / 34));
        txt.style.setProperty('--spp-scroll-dist', (-overflow) + 'px');
        txt.style.setProperty('--spp-scroll-dur', dur.toFixed(2) + 's');
        txt.classList.add('spp-scrolling');
    }
    window._syncMiniMarquee = _syncMiniMarquee;

    /** 同步迷你条状态（保留接口，供外部调用） */
    function _syncMiniSubState() {
        // 副标题与台名各自独立；这里顺带重算台名是否需要滚动
        // （副标题何时出现会影响 marquee 容器的可用宽度）
        try { _syncMiniMarquee(); } catch (e) {}
    }
    window._syncMiniSubState = _syncMiniSubState;

    // 视口变化 / 字体档位切换后可用宽度会变，需重算是否滚动（防抖 150ms）
    let _miniMarqueeTimer = null;
    function _scheduleMiniMarquee() {
        if (_miniMarqueeTimer) clearTimeout(_miniMarqueeTimer);
        _miniMarqueeTimer = setTimeout(function () {
            _miniMarqueeTimer = null;
            try { _syncMiniMarquee(); } catch (e) {}
        }, 150);
    }
    window.addEventListener('resize', _scheduleMiniMarquee, { passive: true });
    window.addEventListener('orientationchange', _scheduleMiniMarquee, { passive: true });

    // 台名文本被任何路径改写时都能重算（切台 / 换语言 / 冷启动恢复）
    (function _watchMiniText() {
        const txt = document.getElementById('sppMiniText');
        if (!txt) { document.addEventListener('DOMContentLoaded', _watchMiniText, { once: true }); return; }
        if (txt._mmWatched) return;
        txt._mmWatched = true;
        _syncMiniMarquee();
        new MutationObserver(function () { _syncMiniMarquee(); })
            .observe(txt, { childList: true, characterData: true, subtree: true });
    })();

    // 监听副标题变化：任何路径（EPG 轮询 / ICY 元数据 / Java 推送）写入时都能同步状态
    function _watchMiniSub() {
        const sub = document.getElementById('sppMiniSub');
        if (!sub || sub._subWatched) return;
        sub._subWatched = true;
        _syncMiniSubState();
        new MutationObserver(function(){
            _syncMiniSubState();
        }).observe(sub, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['textContent'] });
    }
    // DOM 就绪后启动监听（迷你条元素在 index.html 中始终存在）
    if (document.getElementById('sppMiniSub')) {
        _watchMiniSub();
    } else {
        document.addEventListener('DOMContentLoaded', _watchMiniSub);
    }

    /** 接收 Java 侧推送的当前歌曲/节目名 — 显示在电台名下方副标题
     *  P2-③：收口到 NowPlaying.setMiniSub（icy=流歌曲名，与 Web ICY 轮询同优先级）
     */
    window.updateNowPlaying = function(title) {
        if (!title) return;
        if (typeof window.NowPlaying !== 'undefined' && typeof window.NowPlaying.setMiniSub === 'function') {
            window.NowPlaying.setMiniSub('icy', title);
        } else {
            var sub = document.getElementById('sppMiniSub');
            if (sub) sub.textContent = title;
        }
        _syncMiniSubState();
    };


    // 供 i18n 模块在语言切换时刷新浮动页动态按钮（播放/收藏）文案
    window._refreshSppLabels = function() {
        _updateSppPlayBtn();
        _syncAllFavButtons();
    };
    // 供 i18n 模块在语言切换时重新拉取对应语种的简介（descCache 按 lang 分键，不会命中旧语种）
    window._refreshSppDesc = function() {
        if (_sppState && _sppState.station) _loadDescription(_sppState.station);
    };


    // 1394（用户插入）：浮动播放页已移除——「呼出」动作全部由极简播放页（PureListen）接管。
    // 原调用点（迷你条双击/展开箭头、分类卡片、历史直连等）统一走此入口，改为打开极简播放页；
    // VIP 门控移到极简页内容层（AI 简介 / 相似电台推荐），呼出本身不再设 VIP 闸门。
    window.openStationPlayerPage = function(station, index) {
        if (window.PureListen && typeof window.PureListen.open === 'function') window.PureListen.open();
    };

    window.closeStationPlayerPage = function() {
        // 浮动播放页已移除；保留空实现兼容旧调用方（gesture-handler 下滑收起等）
    };
    window.isStationPlayerOpen = function() { return false; };

    // 剥净路由前缀：exoplayer:// -> 可选一层 direct:// / tencent:// -> 真实 HTTP URL。
    // 单一职责，供 playStationByUrl / playDirectUrl 复用（与 cache-system.js getRealAudioUrl 同范式）。
    function _stripRoutePrefix(u) {
        if (!u) return '';
        return String(u)
            .replace(/^exoplayer:\/\/(?:direct:\/\/|tencent:\/\/)?/, '')
            .replace(/^(?:direct:\/\/|tencent:\/\/)+/, '');
    }

    /**
     * 通过 URL 查找电台并播放（供收听历史/我的收听点击使用）
     */
    window.playStationByUrl = function(url, name, favicon, stationId, extra) {
        if (!url) return;
        // 调用方可能传入带路由前缀的地址（exoplayer://[direct://|tencent://]<真实URL>）。
        // 这里先剥净，否则既匹配不上 stations、又会被 playDirectUrl 原样入库，形成脏 url。
        url = _stripRoutePrefix(url);
        for (var i = 0; i < stations.length; i++) {
            var s = stations[i];
            if (s.url_resolved === url || s.url === url) {
                // 历史直连/旧数据可能残缺（缺 favicon、delay_ms、countrycode 等），
                // 用调用方携带的完整元数据现场补全后再播放，保证后续收藏/历史字段完整
                if (extra && typeof extra === 'object') {
                    _mergeStationFields(s, extra);
                }
                playStation(i);
                return;
            }
        }
        // 没找到 → 用 URL 直接播放（extra 携带完整元数据时一并保存，避免收藏缺图标/延迟）
        console.warn('[playStationByUrl] 电台不在列表中，直接播放:', (url || '').substring(0, 80));
        window.playDirectUrl(url, name, favicon, stationId, extra);
    };

    /**
     * 从卡片内嵌的 data-station JSON 还原完整电台对象并播放（播放/收藏同源）。
     * 分类网格、探索网格、磁贴、推荐、场景歌单等卡片统一入口：
     * - 有内嵌 JSON → 用其完整字段（含 stations 命中时现场补全残缺索引对象）
     * - 无内嵌 JSON（老页面）→ 回退到 data-* 属性路径
     */
    // ============ 播放列表：按"栏目(板块)"聚合 ============
    // 仅当用户点击某栏目里的电台时，才把播放列表替换为该栏目；仅浏览/加载某页不更新播放列表。
    function _collectStationsFromContainer(container) {
        if (!container || !container.querySelectorAll) return [];
        var nodes = container.querySelectorAll('[data-station]');
        var seen = (typeof Set !== 'undefined') ? new Set() : null;
        var list = [];
        for (var i = 0; i < nodes.length; i++) {
            var raw = nodes[i].getAttribute('data-station');
            if (!raw) continue;
            if (raw.indexOf('&') >= 0) raw = raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
            var st = null;
            try { st = JSON.parse(raw); } catch (e) { continue; }
            if (!st) continue;
            var k = st.id || st.station_uuid || st.station_id || resolveStreamUrl(st) || ('i' + i);
            if (seen) { if (seen.has(k)) continue; seen.add(k); }
            list.push(st);
            if (list.length >= 8000) break;
        }
        return list;
    }

    // 点某栏目里的电台：把播放列表替换为该栏目(板块)的电台列表。
    function _applyColumnFromEl(el) {
        if (!el || !el.closest) return;
        var list = null;
        // 0) 收藏分组（含「全部电台」ALL_ID）：点分组内电台 → 播放列表=该分组，耳机/通知栏在组内环绕
        var _fg = el.closest('[data-group-id]');
        if (_fg) {
            var _gid = _fg.getAttribute('data-group-id');
            if (_gid && window.FavGroups && window.FavGroups.getGroupStations) {
                var _gst = window.FavGroups.getGroupStations(_gid);
                if (_gst && _gst.length) list = _gst;
            }
        }
        // 1) 分类页：瓦片展开面板 = 一个栏目，数据挂在面板容器 _tileStations
        var tilePanel = el.closest('.cat-tile-panel-content');
        if (tilePanel && tilePanel._tileStations && tilePanel._tileStations.length) {
            list = tilePanel._tileStations;
        } else if (tilePanel) {
            // 磁贴面板：_tileStations 未就绪时，回退到渲染时登记的完整数组
            var _tk = tilePanel.getAttribute('data-section-key');
            if (_tk && window.__tileSectionMap && window.__tileSectionMap[_tk] && window.__tileSectionMap[_tk].length) {
                list = window.__tileSectionMap[_tk];
            }
        }
        if (!list || !list.length) {
            // 2) 推荐页：各板块(recommend-section) → 优先全量 _sectionStationsMap（渲染时登记的完整数组）；
            //    没有登记时回退取板块内卡片
            var sec = el.closest('.recommend-section');
            if (sec) {
                var skey = sec.getAttribute('data-section-key');
                if (skey && _sectionStationsMap[skey] && _sectionStationsMap[skey].length) {
                    list = _sectionStationsMap[skey];
                } else {
                    list = _collectStationsFromContainer(sec);
                }
                // 1418：主页栏目发起播放 → 同步极简页切台序列与栏目高亮（localStorage 持久，打开时按此栏目）
                if (skey && window.PureListen && typeof window.PureListen.setListSource === 'function') {
                    window.PureListen.setListSource(skey);
                }
            } else {
                // 3) 发现页(若启用)：分组 → 扫该组卡片
                var disc = el.closest('.discovery-group');
                if (disc) {
                    list = _collectStationsFromContainer(disc);
                } else {
                    // 4) 其它带 data-section 的网格分组(历史遗留/兜底)
                    var grid = el.closest('[data-section]');
                    if (grid) {
                        var gkey = grid.getAttribute('data-section');
                        if (gkey && _sectionStationsMap[gkey] && _sectionStationsMap[gkey].length) {
                            list = _sectionStationsMap[gkey];
                        } else if (typeof _pagedData !== 'undefined' && _pagedData && _pagedData[gkey] && _pagedData[gkey].stations && _pagedData[gkey].stations.length) {
                            list = _pagedData[gkey].stations;
                        } else {
                            list = _collectStationsFromContainer(grid);
                        }
                    }
                }
            }
        }
        // 兜底：点击的是主列表/搜索/收藏等扁平列表里的电台（无板块容器）
        if (!list || !list.length) {
            var _mainList = document.getElementById('stationList');
            if (_mainList && _mainList.contains(el)) {
                if (_currentPage === 'favorites') {
                    // 收藏页面整体是一个列表 → 播放列表=全部收藏
                    list = (typeof window.buildFavoritesDisplayList === 'function') ? window.buildFavoritesDisplayList() : _collectStationsFromContainer(_mainList);
                } else if (window._currentListViewStations && window._currentListViewStations.length) {
                    // 列表/搜索视图：直接复制该栏目完整列表(不做语言/搜索/收藏筛选)成为播放列表
                    list = window._currentListViewStations;
                } else {
                    list = _collectStationsFromContainer(_mainList);
                }
            }
        }
        if (list && list.length) {
            BRState.setDisplayList(list); // 触发 setter → syncPlaylistToNative
            return list;
        }
        return null;
    }

    window.playStationByEl = function(el) {
        if (!el || !el.getAttribute) return;
        var url = el.getAttribute('data-url');
        if (!url) return;
        // 乐观反馈：点击瞬间就把卡片切到"连接中"，不等音频真正起播
        // （起播成功走 markStationConnected → setCardPlayState('playing')；失败则回滚）
        // 点击正在播放的卡片属于"暂停"意图，交给暂停分支处理，这里不置 connecting
        if (typeof window.setCardPlayState === 'function' && !el.classList.contains('playing')) {
            window.setCardPlayState({ url: url, url_resolved: url }, 'connecting');
            // 兜底回滚：起播成功/失败两条回调都没到达时（例如被并发锁提前 return），
            // 8s 后清掉残留的"连接中"，避免卡片永久卡在等待态
            setTimeout(function() {
                var icon = document.getElementById('playIcon');
                if (icon && icon.classList.contains('playing')) return;
                var stuck = document.querySelectorAll('.connecting');
                for (var k = 0; k < stuck.length; k++) stuck[k].classList.remove('connecting');
            }, 8000);
        }
        var st = (typeof _stationFromDataAttr === 'function') ? _stationFromDataAttr(el) : null;
        if (!st) {
            var nameEl = el.querySelector('.station-card-name, .recommend-card-name, .category-card-name, .category-all-name, .search-result-name');
            var name = nameEl ? nameEl.textContent : '';
            var favicon = el.getAttribute('data-favicon') || '';
            var sidLegacy = el.getAttribute('data-station-id') || '';
            if (typeof window.playStationByUrl === 'function') {
                window.playStationByUrl(url, name, favicon, sidLegacy, null);
            }
            _applyColumnFromEl(el); // 无 data-station 的兜底卡片也按所在列表更新播放列表
            return;
        }
        // 播放列表按"栏目(板块)"聚合：点某栏目里的电台 → 收缩为该栏目
        _applyColumnFromEl(el);
        // 先在 stations 中定位：命中则用全量索引对象播放，并把卡片 JSON 的完整元数据补进残字段
        for (var i = 0; i < (window.stations || []).length; i++) {
            var s = window.stations[i];
            if (s && (s.url_resolved === url || s.url === url)) {
                if (typeof window._mergeStationFields === 'function') window._mergeStationFields(s, st);
                if (typeof window.playStation === 'function') window.playStation(i);
                return;
            }
        }
        var sid = st.id || st.station_uuid || st.station_id || '';
        window.playStationByUrl(url, st.name || '电台', st.favicon || '', sid, st);
    };

    // 用 source 补全 target 的空字段（只补非空，不覆盖已有值；零值如 bitrate=0 视为空一并补）
    function _mergeStationFields(target, source) {
        if (!target || !source || typeof source !== 'object') return;
        ['favicon', 'delay_ms', 'countrycode', 'country', 'language', 'tags', 'codec', 'bitrate', 'clickcount', 'station_uuid', 'name', 'id'].forEach(function(k) {
            if (source[k] !== undefined && source[k] !== null && source[k] !== ''
                && (target[k] === undefined || target[k] === null || target[k] === '' || target[k] === 0)) {
                target[k] = source[k];
            }
        });
    }
    window._mergeStationFields = _mergeStationFields;

    /**
     * 直接播放指定 URL（无需 station 已在列表中）
     * 创建一个最小化 station 对象添加到 stations 数组尾部再播放
     */
    window.playDirectUrl = function(url, name, favicon, stationId, extra) {
        if (!url) return;
        // 【必须】入库前剥净路由前缀：station.url 一旦带着 tencent:// 前缀，后续
        // getAudioUrl() 会再叠一层 exoplayer://tencent:// → 双重前缀 → 原生代理地址错误 → 无声。
        url = _stripRoutePrefix(url);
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
        // 调用方若持有完整 station（分类/搜索结果等），补全空字段
        if (extra && typeof extra === 'object') {
            _mergeStationFields(station, extra);
        }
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









    // "我的"按钮：在主列表区域渲染完整收藏列表

    // 构建收藏电台的显示列表（仅保留在全局 stations 中能找到的收藏）

    // 在主列表区域渲染完整收藏列表（与 displayStations 渲染格式一致）


    // ============ 举报电台（App Store 1.2 内容治理，2026-10-18） ============
    // 用户在播放详情页一键举报问题电台；
    // 后端 POST /api/v1/stations/report（匿名可用，同设备同电台幂等去重）。

    var _REPORT_REASONS = [
        { key: 'nsfw',      labelKey: 'reportReasonNsfw',      def: '含色情/成人内容' },
        { key: 'violence',  labelKey: 'reportReasonViolence',  def: '含暴力/仇恨内容' },
        { key: 'copyright', labelKey: 'reportReasonCopyright', def: '侵权/盗用内容' },
        { key: 'broken',    labelKey: 'reportReasonBroken',    def: '信号异常或长期无法播放' },
        { key: 'other',     labelKey: 'reportReasonOther',     def: '其他问题' },
    ];

    function _reportText(key, def) {
        try {
            var v = window.t ? window.t(key) : null;
            if (v && v !== key) return v;
        } catch (err) { /* 无 i18n 时用默认中文 */ }
        return def;
    }

    window._openStationReportModal = function () {
        var st = (typeof _sppState !== 'undefined' && _sppState) ? _sppState.station : null;
        if (!st) {
            if (window.showToast) window.showToast(_reportText('reportNoStation', '当前没有正在查看的电台'));
            return;
        }

        // 复用全局遮罩模式：同一时间只保留一个弹层
        var old = document.getElementById('brReportOverlay');
        if (old) old.remove();

        var bodyRadio = '';
        for (var i = 0; i < _REPORT_REASONS.length; i++) {
            var r = _REPORT_REASONS[i];
            bodyRadio += '<label style="display:flex;align-items:center;gap:8px;padding:9px 10px;border-radius:10px;cursor:pointer;font-size:14px;color:#222;'
                + (i % 2 ? 'background:rgba(0,0,0,0.03);' : '')
                + '"><input type="radio" name="brReportReason" value="' + r.key + '"'
                + (i === 0 ? ' checked' : '')
                + ' style="accent-color:#2563eb;width:16px;height:16px;">'
                + _reportText(r.labelKey, r.def) + '</label>';
        }

        // 联系邮箱：已登录则预填账号邮箱；未登录让用户手填（提交时校验）
        var _emailPrefill = '';
        try {
            var _ui = (typeof window.getUserInfo === 'function') ? window.getUserInfo() : null;
            if (_ui && _ui.email) _emailPrefill = String(_ui.email);
        } catch (err2) { /* 未登录等 */ }
        var emailEsc = _emailPrefill.replace(/[<>&"]/g, function (c) {
            return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c];
        });

        var sname = String(st.name || '').replace(/[<>&"]/g, function (c) {
            return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c];
        });

        var ov = document.createElement('div');
        ov.id = 'brReportOverlay';
        ov.style.cssText = 'position:fixed;inset:0;z-index:12000;background:rgba(0,0,0,0.45);display:flex;align-items:flex-end;justify-content:center;';
        ov.innerHTML =
            '<div role="dialog" aria-modal="true" id="brReportCard" style="background:#fff;width:100%;max-width:520px;max-height:86vh;overflow-y:auto;border-radius:20px 20px 0 0;padding:18px 20px calc(16px + env(safe-area-inset-bottom));font-family:inherit;">'
            + '<div style="width:36px;height:4px;border-radius:2px;background:#d8d8de;margin:0 auto 12px;"></div>'
            + '<div style="font-size:16px;font-weight:700;color:#111;margin-bottom:4px;">' + _reportText('reportTitle', '举报电台') + '</div>'
            + '<div style="font-size:12px;color:#8a8a92;margin-bottom:10px;">' + _reportText('reportStationName', '电台') + '：' + sname + '</div>'
            + '<div style="display:flex;flex-direction:column;gap:2px;margin-bottom:10px;">' + bodyRadio + '</div>'
            + '<div style="margin-bottom:10px;">'
            + '<input id="brReportEmail" type="email" inputmode="email" autocomplete="email" maxlength="254" placeholder="'
            + _reportText('reportEmailPlaceholder', '联系邮箱（必填，用于接收处理结果）')
            + '" value="' + emailEsc
            + '" style="width:100%;box-sizing:border-box;padding:10px;border:1px solid #e3e3e8;border-radius:10px;font-size:13px;font-family:inherit;">'
            + '</div>'
            + '<textarea id="brReportDetail" maxlength="500" rows="2" placeholder="'
            + _reportText('reportDetailPlaceholder', '补充说明（可选）')
            + '" style="width:100%;box-sizing:border-box;padding:10px;border:1px solid #e3e3e8;border-radius:10px;font-size:13px;resize:none;font-family:inherit;"></textarea>'
            + '<div style="display:flex;gap:10px;margin-top:12px;">'
            + '<button type="button" id="brReportCancel" style="flex:1;padding:11px 0;border:0;border-radius:12px;background:#f1f1f4;color:#333;font-size:14px;cursor:pointer;">'
            + _reportText('reportCancel', '取消') + '</button>'
            + '<button type="button" id="brReportSubmit" style="flex:2;padding:11px 0;border:0;border-radius:12px;background:#ef4444;color:#fff;font-size:14px;font-weight:600;cursor:pointer;">'
            + _reportText('reportSubmit', '提交举报') + '</button>'
            + '</div></div>';
        document.body.appendChild(ov);

        function close() { if (ov) { ov.remove(); ov = null; } }
        ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
        ov.querySelector('#brReportCancel').addEventListener('click', close);

        ov.querySelector('#brReportSubmit').addEventListener('click', function () {
            var reasonEl = ov.querySelector('input[name="brReportReason"]:checked');
            var reason = reasonEl ? reasonEl.value : 'other';
            var detail = (ov.querySelector('#brReportDetail').value || '').trim();
            var email = (ov.querySelector('#brReportEmail').value || '').trim();
            // 邮箱必填：用于把处理结果反馈给举报人（App Store 1.2 内容治理闭环）
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                if (window.showToast) window.showToast(_reportText('reportEmailInvalid', '请输入有效的邮箱地址'));
                ov.querySelector('#brReportEmail').focus();
                return;
            }
            var btn = ov.querySelector('#brReportSubmit');
            btn.disabled = true;
            btn.style.opacity = '0.6';
            btn.textContent = _reportText('reportSubmitting', '提交中…');

            var suid = st.station_uuid || st.uuid || '';
            var base = (typeof API_BASE_URL !== 'undefined' && API_BASE_URL) ? API_BASE_URL : 'https://breezeradio.com.cn';
            var deviceId = (window.Entitlement && window.Entitlement.deviceId) ? window.Entitlement.deviceId() : '';

            fetch(base + '/api/v1/stations/report', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    station_uuid: String(suid),
                    station_name: String(st.name || ''),
                    reason: reason,
                    detail: detail,
                    contact_email: email,
                    device_id: deviceId
                })
            }).then(function (resp) {
                if (!resp.ok) return resp.text().then(function (t) { throw new Error(t || ('HTTP ' + resp.status)); });
                return resp.json();
            }).then(function (data) {
                close();
                if (window.showToast) {
                    window.showToast((data && data.message) || _reportText('reportDone', '已收到举报，我们将在 24 小时内核实处理'));
                }
            }).catch(function () {
                close();
                if (window.showToast) window.showToast(_reportText('reportFail', '提交失败，请稍后重试或通过「关于」页的邮箱联系我们'));
            });
        });
    };

    // 「我的」页面举报入口：自动填入当前播放电台信息（若存在）
    // 逻辑：优先 _sppState.station（浮动页最后选中的），其次 window.currentStationIndex
    //       都没有则提示用户先播放一个电台
    window.openReportFromMine = function () {
        // 取当前电台
        var st = null;
        if (window.__BR && window.__BR._sppState && window.__BR._sppState.station) {
            st = window.__BR._sppState.station;
        } else if (window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex]) {
            st = window.stations[window.currentStationIndex];
        }
        if (!st) {
            if (window.showToast) window.showToast(_reportText('reportNoStation', '请先播放一个电台，再来举报'));
            return;
        }
        // 同步到 _sppState 让弹窗复用原有逻辑
        if (window.__BR && window.__BR._sppState) {
            window.__BR._sppState.station = st;
        }
        window._openStationReportModal();
    };

