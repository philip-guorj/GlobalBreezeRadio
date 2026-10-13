/**
 * station-search.js - 电台搜索模块：模糊搜索、AI 语义搜索
 * 从 station-manager.js 提取，全局作用域
 * 
 * 加载顺序依赖：
 *   1. station-manager.js   (必须在此模块之前加载 — 提供 stations/currentSearchQuery/searchOffset/_isAISearchMode 等全局变量)
 *   2. station-search.js    (本模块)
 *   3. 其他文件
 */
// 注意：不使用 'use strict' —— 全局作用域下存在大量隐式变量赋值
//（如 currentSearchQuery、searchOffset、_isAISearchMode、stations），
// 这些变量由 station-manager.js 创建并跨脚本共享，严格模式会抛 ReferenceError。

// ============ 搜索函数提取自 station-manager.js ============
// 依赖 station-manager.js 提供的全局变量：
//   stations, currentSearchQuery, searchOffset, _isAISearchMode, displayStations, loadStations

let _searchDebounce = null;

    async function searchStations() {
        const query = document.getElementById('searchInput').value.trim();
        currentSearchQuery = query;

        if (!query) {
            loadStations();
            return;
        }
        try { window.trackBehavior && window.trackBehavior.event('search', null, { query: query.substring(0, 100) }); } catch(e) {}
        await bottomSearchStationsAPI(query);
    }

    function clearSearch() {
        document.getElementById('searchInput').value = '';
        document.getElementById('searchClearBtn').style.display = 'none';
        loadStations();
    }

    // ============ 底部搜索框相关 ============
    function onBottomSearchInput() {
        const input = document.getElementById('topSearchInput');
        if (!input) return; // 顶部搜索栏已移除
        const q = input.value.trim();
        currentSearchQuery = q;
        const clearBtn = document.getElementById('topSearchClearBtn');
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
            // 方案B：服务端据此判定平台（未登录请求的缓存 key 也依赖它）
            if (window.Entitlement) params.set('platform', window.Entitlement.platform());
            const url = getApiUrl() + '/stations?' + params.toString();
            const resp = await apiFetch(url, {}, 15000);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const json = await resp.json();
            const results = json.data || json;

            if (results && results.length > 0) {
                // 去重追加
                const existingUrls = new Set(stations.map(s => resolveStreamUrl(s)));
                results.forEach(s => {
                    const key = resolveStreamUrl(s);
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
        /** AI 语义搜索 -- 优先使用本地模型 API，降级到服务器 API，再降级到 ILIKE */
        // 检查本地模型是否配置
        const localEndpoint = (function() {
            try { var e = localStorage.getItem('radioAILocalEndpoint'); return e || ''; } catch(ex) { return ''; }
        })();
        const localVerified = (function() {
            try { return localStorage.getItem('radioAILocalVerified') === 'true'; } catch(ex) { return false; }
        })();

        if (localEndpoint && localVerified) {
            // 使用本地模型 API（OpenAI 兼容）
            try {
                var apiKey = (function() {
                    try { return localStorage.getItem('radioAILocalKey') || ''; } catch(ex) { return ''; }
                })();
                var chatUrl = localEndpoint.replace(/\/+$/, '') + '/chat/completions';
                var headers = { 'Content-Type': 'application/json' };
                if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
                var prompt = 'You are a radio station search engine. Based on the user query "' + query
                    + '", suggest 5-8 radio station names and keywords. '
                    + 'Return a JSON array of objects with fields: "name" (station name), "keywords" (comma-separated tags). '
                    + 'Example: [{"name":"Jazz FM","keywords":"jazz,music,usa"},{"name":"BBC Radio 1","keywords":"pop,uk,english"}]'
                    + 'Return ONLY the JSON array, no other text.';
                var resp = await apiFetch(chatUrl, {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify({
                        model: 'gpt-3.5-turbo',
                        messages: [{ role: 'user', content: prompt }],
                        temperature: 0.3,
                        max_tokens: 500,
                    })
                }, 30000);
                if (!resp.ok) throw new Error('HTTP ' + resp.status);
                var json = await resp.json();
                var content = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
                if (!content) throw new Error('Empty response');
                // 解析 JSON
                var suggestions = JSON.parse(content);
                if (!Array.isArray(suggestions) || suggestions.length === 0) throw new Error('Invalid format');
                // 提取消歧义关键词（从建议中提取所有 keywords 并去重）
                var keywords = [];
                suggestions.forEach(function(s) {
                    if (s.name) keywords.push(s.name.toLowerCase());
                    if (s.keywords) s.keywords.split(',').forEach(function(k) { var t = k.trim().toLowerCase(); if (t) keywords.push(t); });
                });
                // 本地匹配
                var matchedStations = stations.filter(function(s) {
                    var name = (s.name || '').toLowerCase();
                    var tags = (s.tags || '').toLowerCase();
                    var lang = (s.language || '').toLowerCase();
                    var country = (s.country || '').toLowerCase();
                    return keywords.some(function(k) {
                        return name.indexOf(k) >= 0 || tags.indexOf(k) >= 0
                            || lang.indexOf(k) >= 0 || country.indexOf(k) >= 0;
                    });
                });
                if (matchedStations.length > 0) {
                    _isAISearchMode = true;
                    currentSearchQuery = query;
                    stations.length = 0;
                    matchedStations.forEach(function(s) { stations.push(s); });
                    searchOffset = matchedStations.length;
                    displayStations(stations, true);
                    return;
                }
                // 本地无匹配，降级到 ILIKE
                console.warn('本地 AI 搜索结果在本地无匹配，降级到模糊搜索');
                _isAISearchMode = false;
                BRState.setStations([]);
                searchOffset = 0;
                await bottomSearchStationsAPI(query);
                return;
            } catch (e) {
                console.warn('本地模型 AI 搜索失败，降级到服务器 AI', e.message);
                // 降级到服务端 AI
            }
        }

        // 服务端 AI 搜索
        try {
            var url = getApiUrl() + '/ai/search?q=' + encodeURIComponent(query) + '&limit=8';
            if (window.Entitlement) {
                url += '&platform=' + encodeURIComponent(window.Entitlement.platform())
                     + '&device_id=' + encodeURIComponent(window.Entitlement.deviceId());
            }
            const resp = await apiFetch(url, {}, 20000);
            // 方案B：非会员（iOS/Web）→ 弹开通引导；Android 配额耗尽同样走这里
            if (resp.status === 402) {
                if (window.Entitlement) window.Entitlement.showVipPrompt('AI 智能搜索');
                return;
            }
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const json = await resp.json();
            const results = json.data || [];
            const source = json.source || 'ai';

            if (results.length > 0) {
                // AI 语义搜索：保持 currentSearchQuery 供"加载更多"使用，用标记跳过本地过滤
                _isAISearchMode = true;
                currentSearchQuery = query;
                // 用 AI 结果替换当前列表
                stations.length = 0;
                results.forEach(s => stations.push(s));
                searchOffset = results.length;
                displayStations(stations, true);
            } else {
                console.warn('AI 搜索无结果，降级到普通搜索');
                _isAISearchMode = false;
                BRState.setStations([]);
                searchOffset = 0;
                await bottomSearchStationsAPI(query);
                return;
            }
        } catch (e) {
            console.warn('AI 搜索失败，降级到普通搜索', e.message);
            // 降级到 ILIKE
            _isAISearchMode = false;
            BRState.setStations([]);
            searchOffset = 0;
            await bottomSearchStationsAPI(query);
        }
    }

    function bottomSearchStations() {
        // Enter 键：始终触发模糊搜索（非 AI 搜索）
        const input = document.getElementById('topSearchInput');
        if (!input) return; // 顶部搜索栏已移除
        const q = input.value.trim();
        if (!q) return;
        // 新搜索：清空 stations 和 offset，只保留搜索结果
        BRState.setStations([]);
        searchOffset = 0;
        currentSearchQuery = q;
        _isAISearchMode = false;
        bottomSearchStationsAPI(q);
    }

    function bottomAISearch() {
        // 🤖 按钮点击：强制 AI 搜索，检查开关和次数
        const input = document.getElementById('topSearchInput');
        if (!input) return; // 顶部搜索栏已移除
        const q = input.value.trim();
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
        const btn = document.getElementById('topAISearchBtn');
        if (btn) btn.textContent = window.t('aiSearching');
        aiSearchStations(q).finally(() => {
            updateAISearchButtonState();
        });
    }

    function bottomClearSearch() {
        const input = document.getElementById('topSearchInput');
        if (input) input.value = '';
        currentSearchQuery = '';
        searchOffset = 0;
        _isAISearchMode = false;
        // 恢复为正常列表（重新从 API 加载）
        loadStations();
        const clearBtn = document.getElementById('topSearchClearBtn');
        if (clearBtn) clearBtn.style.display = 'none';
    }

    /**
     * 更新 AI 搜索按钮的禁用状态和文字
     * 当设置关闭或次数用尽时，按钮变灰禁用
     */
    function updateAISearchButtonState() {
        const btn = document.getElementById('topAISearchBtn');
        if (!btn) return;

        var enabled = typeof window.isAISearchEnabled === 'function' ? window.isAISearchEnabled() : true;
        var remaining = typeof window.getAISearchRemaining === 'function' ? window.getAISearchRemaining() : 10;
        var canUse = enabled && remaining > 0;

        btn.disabled = !canUse;
        btn.textContent = window.t ? window.t('aiSearch') : 'AI搜索';
        btn.title = canUse
            ? (window.t ? window.t('aiSearch') : 'AI 搜索')
            : !enabled
                ? (window.t ? window.t('settingsAISearchDesc') : 'AI搜索已关闭')
                : (window.t ? window.t('aiSearchNoCredits') : '免费次数已用完');
    }



    // ============ 暴露到全局 ============
    window.searchStations = searchStations;
    window.clearSearch = clearSearch;
    window.onBottomSearchInput = onBottomSearchInput;
    window.bottomSearchStationsAPI = bottomSearchStationsAPI;
    window.bottomSearchStations = bottomSearchStations;
    window.bottomAISearch = bottomAISearch;
    window.aiSearchStations = aiSearchStations;
    window.bottomClearSearch = bottomClearSearch;
    window.updateAISearchButtonState = updateAISearchButtonState;

    // ============ 顶部搜索栏 ============

    /** 输入时：显示/隐藏清除按钮，清空时恢复列表 */
    window.onTopSearchInput = function() {
        var input = document.getElementById('topSearchInput');
        if (!input) return;
        var q = input.value.trim();
        var clearBtn = document.getElementById('topSearchClearBtn');
        if (clearBtn) clearBtn.style.display = q ? 'inline-block' : 'none';

        if (!q) {
            window.topClearSearch();
            return;
        }
    };

    /** 清除搜索：恢复 stationList 为正常电台列表 */
    window.topClearSearch = function() {
        var input = document.getElementById('topSearchInput');
        if (input) input.value = '';
        var clearBtn = document.getElementById('topSearchClearBtn');
        if (clearBtn) clearBtn.style.display = 'none';
        currentSearchQuery = '';
        searchOffset = 0;
        _isAISearchMode = false;
        window._savedStations = null;  // 清除备份，下次搜索重新快照
        if (typeof loadStations === 'function') loadStations();
    };

    /** Enter 键：数据库搜索为主，本地 stations 为兜底，AI 搜索补强 */
    window.topSearchStations = function() {
        var input = document.getElementById('topSearchInput');
        if (!input) return;
        var query = input.value.trim();
        if (!query) return;

        if (!window._savedStations) {
            window._savedStations = (window.stations || []).slice();
        }

        currentSearchQuery = query;
        searchOffset = 0;
        _isAISearchMode = false;

        // === 1. 本地兜底搜索（立即显示） ===
        var queryLower = query.toLowerCase();
        var localResults = (_baseAllStations()).filter(function(s) {
            var name = (s.name || '').toLowerCase();
            var country = (s.country || '').toLowerCase();
            var language = (s.language || '').toLowerCase();
            var tags = (s.tags || '').toLowerCase();
            var state = (s.state || '').toLowerCase();
            return name.indexOf(queryLower) >= 0 || country.indexOf(queryLower) >= 0
                || language.indexOf(queryLower) >= 0 || tags.indexOf(queryLower) >= 0
                || state.indexOf(queryLower) >= 0;
        }).sort(function(a, b) {
            var aNm = (a.name || '').toLowerCase().indexOf(queryLower) >= 0;
            var bNm = (b.name || '').toLowerCase().indexOf(queryLower) >= 0;
            if (aNm && !bNm) return -1;
            if (!aNm && bNm) return 1;
            return (b.clickcount || 0) - (a.clickcount || 0);
        }).slice(0, 50);

        var seen = new Set();
        function _addToSeen(arr) {
            (arr || []).forEach(function(s) {
                var key = resolveStreamUrl(s) || '';
                if (!seen.has(key)) { seen.add(key); }
            });
        }
        _addToSeen(localResults);

        _showResults(localResults);

        // === 2. DB 搜索 → 到达即刷新 ===
        _tryDBSearch(query).then(function(dbResults) {
            if (!dbResults || !dbResults.length) return;
            var merged = _mergeInto(localResults, dbResults, seen);
            _showResults(merged);
            // 更新 localResults 引用供 AI 合并用
            localResults = merged;
            _addToSeen(dbResults);
        }).catch(function() {});

        // === 3. AI 搜索 → 到达即刷新 ===
        var aiEnabled = (typeof window.isAISearchEnabled === 'function') ? window.isAISearchEnabled() : true;
        if (aiEnabled) {
            _tryAISearch(query).then(function(aiResults) {
                if (!aiResults || !aiResults.length) return;
                var merged = _mergeInto(localResults, aiResults, seen);
                _isAISearchMode = true;
                _showResults(merged);
            }).catch(function() {});
        }
    };

    /** 获取所有可用电台（搜索基准） */
    function _baseAllStations() {
        return (window._savedStations && window._savedStations.length > 0)
            ? window._savedStations
            : (window.stations || []);
    }

    /** 将结果写入 stations 并刷新列表 */
    function _showResults(results) {
        stations.length = 0;
        (results || []).forEach(function(s) { stations.push(s); });
        searchOffset = stations.length;
        if (typeof displayStations === 'function') displayStations(stations, true);
        else if (typeof window.loadStations === 'function') window.loadStations();
    }

    /** 将 newItems 合并到 existing 前面（去重），返回新数组 */
    function _mergeInto(existing, newItems, seen) {
        var out = [];
        var s = seen || new Set();
        (newItems || []).forEach(function(item) {
            var key = resolveStreamUrl(item) || '';
            if (!s.has(key)) { out.push(item); s.add(key); }
        });
        (existing || []).forEach(function(item) {
            var key = resolveStreamUrl(item) || '';
            if (!s.has(key)) { out.push(item); s.add(key); }
        });
        return out;
    }

    /** AI 搜索：调用服务端 AI API */
    async function _tryAISearch(query) {
        try {
            var url = getApiUrl() + '/ai/search?q=' + encodeURIComponent(query) + '&limit=15';
            if (window.Entitlement) {
                url += '&platform=' + encodeURIComponent(window.Entitlement.platform())
                     + '&device_id=' + encodeURIComponent(window.Entitlement.deviceId());
            }
            var resp = await apiFetch(url, {}, 15000);
            if (resp.status === 402) {
                if (window.Entitlement) window.Entitlement.showVipPrompt('AI 智能搜索');
                return [];
            }
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            var json = await resp.json();
            var data = json.data || [];
            if (data.length > 0) return data;
        } catch (e) {
            console.warn('[topSearch] 服务端 AI 搜索失败:', e.message);
        }
        return [];
    }

    /** 数据库搜索：调用 /stations API 全库模糊搜索 */
    async function _tryDBSearch(query) {
        try {
            var params = new URLSearchParams({
                keyword: query,
                limit: 50,
                offset: 0,
                sort: 'clickcount',
                order: 'desc'
            });
            var url = getApiUrl() + '/stations?' + params.toString();
            var resp = await apiFetch(url, {}, 15000);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            var json = await resp.json();
            var data = json.data || json;
            return Array.isArray(data) ? data : [];
        } catch (e) {
            console.warn('[topSearch] 数据库搜索失败:', e.message);
        }
        return [];
    }

