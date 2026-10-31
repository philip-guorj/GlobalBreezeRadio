/**
 * region-picker.js — 地区选择面板（国家 / 省份）
 *
 * 用途
 * ----
 * 供"附近电台"纠正地区：IP 定位在代理/VPN 下会跑到异地，用户可在此手动指定
 * 国家与省份；选择结果交给 user-location.js 持久化，优先级高于 GPS 与 IP。
 *
 * 对外接口
 * -------
 *   window.showRegionPicker()   打开面板
 */
(function () {
    'use strict';

    var STYLE_ID = 'brrp-style';
    var ZH_NAMES = {
        CN: '中国', HK: '中国香港', TW: '中国台湾', MO: '中国澳门',
        US: '美国', JP: '日本', KR: '韩国', GB: '英国', FR: '法国', DE: '德国',
        IT: '意大利', ES: '西班牙', PT: '葡萄牙', RU: '俄罗斯', BR: '巴西',
        IN: '印度', VN: '越南', TH: '泰国', ID: '印度尼西亚', MY: '马来西亚',
        PH: '菲律宾', SG: '新加坡', NL: '荷兰', BE: '比利时', CH: '瑞士',
        SE: '瑞典', NO: '挪威', DK: '丹麦', FI: '芬兰', PL: '波兰',
        CZ: '捷克', AT: '奥地利', HU: '匈牙利', RO: '罗马尼亚', UA: '乌克兰',
        TR: '土耳其', GR: '希腊', IE: '爱尔兰', EG: '埃及', ZA: '南非',
        NG: '尼日利亚', KE: '肯尼亚', AR: '阿根廷', MX: '墨西哥',
        CO: '哥伦比亚', CL: '智利', PE: '秘鲁', AU: '澳大利亚', NZ: '新西兰',
        CA: '加拿大', SA: '沙特阿拉伯', AE: '阿联酋', IL: '以色列',
        PK: '巴基斯坦', BD: '孟加拉国', MM: '缅甸'
    };

    function _t(key, fallback) {
        var v = (typeof window.t === 'function') ? window.t(key) : key;
        return (v && v !== key) ? v : fallback;
    }

    function _toast(msg, type) {
        if (typeof window.showToast === 'function') window.showToast(msg, type || 'info', 3000);
    }

    function _apiBase() {
        return (typeof window.getApiUrl === 'function')
            ? window.getApiUrl()
            : 'https://dev.breezeradio.com.cn/api/v1';
    }

    function _isZh() {
        try {
            return (typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh') === 'zh';
        } catch (e) {
            return true;
        }
    }

    function _flag(cc) {
        var code = String(cc || '').toUpperCase();
        if (code.length !== 2) return '🏳️';
        var out = '';
        for (var i = 0; i < 2; i++) {
            var n = code.charCodeAt(i);
            if (n < 65 || n > 90) return '🏳️';
            out += String.fromCodePoint(0x1F1E6 + n - 65);
        }
        return out;
    }

    /** 国家显示名：中文界面优先中文名，搜索时中英文都能命中 */
    function _countryLabel(row) {
        var zh = ZH_NAMES[row.countrycode];
        if (_isZh() && zh) return zh;
        return row.country || row.countrycode;
    }

    // ------------------------------------------------------------- 样式

    function _injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        var css = [
            '.brrp-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;',
            'display:flex;align-items:center;justify-content:center;padding:16px;',
            '-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);}',
            '.brrp-panel{background:#1b1f27;color:#e8eaed;border-radius:14px;width:100%;max-width:420px;',
            'max-height:82vh;display:flex;flex-direction:column;overflow:hidden;',
            'box-shadow:0 12px 40px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.08);}',
            '.brrp-head{display:flex;align-items:center;justify-content:space-between;',
            'padding:14px 16px;border-bottom:1px solid rgba(255,255,255,.08);flex:none;}',
            '.brrp-title{font-size:16px;font-weight:600;}',
            '.brrp-close{background:none;border:none;color:#9aa0a6;font-size:18px;cursor:pointer;padding:2px 6px;}',
            '.brrp-close:hover{color:#fff;}',
            '.brrp-current{padding:10px 16px;font-size:12px;color:#9aa0a6;flex:none;',
            'border-bottom:1px solid rgba(255,255,255,.05);word-break:break-all;}',
            '.brrp-actions{display:flex;gap:8px;padding:10px 16px;flex:none;}',
            '.brrp-btn{flex:1;padding:9px 10px;border-radius:9px;font-size:13px;cursor:pointer;',
            'border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e8eaed;}',
            '.brrp-btn:hover{background:rgba(255,255,255,.12);}',
            '.brrp-btn:disabled{opacity:.5;cursor:default;}',
            '.brrp-search{padding:0 16px 8px;flex:none;}',
            '.brrp-search input{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:9px;',
            'border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#e8eaed;font-size:13px;outline:none;}',
            '.brrp-list{overflow-y:auto;-webkit-overflow-scrolling:touch;padding:0 8px 12px;}',
            '.brrp-row{display:flex;align-items:center;justify-content:space-between;gap:8px;',
            'padding:10px 12px;border-radius:9px;cursor:pointer;font-size:14px;}',
            '.brrp-row:hover{background:rgba(255,255,255,.08);}',
            '.brrp-row-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
            '.brrp-row-sub{font-size:11px;color:#8a9099;flex:none;}',
            '.brrp-flag{margin-right:8px;}',
            '.brrp-back{background:none;border:none;color:#f0764f;font-size:13px;cursor:pointer;padding:8px 16px 0;}',
            '.brrp-empty{padding:24px 16px;text-align:center;color:#8a9099;font-size:13px;}'
        ].join('');
        var el = document.createElement('style');
        el.id = STYLE_ID;
        el.textContent = css;
        document.head.appendChild(el);
    }

    // ------------------------------------------------------------- 数据

    var _countriesCache = null;
    var _statesCache = {};

    function _loadCountries() {
        if (_countriesCache) return Promise.resolve(_countriesCache);
        return fetch(_apiBase() + '/countries', { mode: 'cors' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                var rows = (j && (j.data || j)) || [];
                var byCode = {};
                rows.forEach(function (r) {
                    if (!r) return;
                    var cc = String(r.countrycode || '').toUpperCase();
                    if (cc.length !== 2) return;
                    var total = parseInt(r.total, 10) || 0;
                    var cur = byCode[cc];
                    if (!cur) {
                        byCode[cc] = { countrycode: cc, country: r.country || cc, total: total, _top: total };
                    } else {
                        cur.total += total;
                        // 同一国家代码可能有多个名称，取电台数更多的那个
                        if (total > cur._top) { cur._top = total; cur.country = r.country || cur.country; }
                    }
                });
                var list = [];
                Object.keys(byCode).forEach(function (cc) {
                    var row = byCode[cc];
                    delete row._top;
                    list.push(row);
                });
                list.sort(function (a, b) { return b.total - a.total; });
                _countriesCache = list;
                return list;
            })
            .catch(function () { return []; });
    }

    function _loadStates(cc) {
        if (_statesCache[cc]) return Promise.resolve(_statesCache[cc]);
        return fetch(_apiBase() + '/states?country=' + encodeURIComponent(cc), { mode: 'cors' })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                var rows = (j && (j.data || j)) || [];
                var out = [];
                rows.forEach(function (r) {
                    if (!r || !r.state) return;
                    out.push({ state: r.state, total: parseInt(r.total, 10) || 0 });
                });
                out.sort(function (a, b) { return b.total - a.total; });
                _statesCache[cc] = out;
                return out;
            })
            .catch(function () { return []; });
    }

    // ------------------------------------------------------------- 面板

    var _overlay = null;

    function close() {
        if (_overlay && _overlay.parentNode) _overlay.parentNode.removeChild(_overlay);
        _overlay = null;
        document.removeEventListener('keydown', _onKey);
    }

    function _onKey(e) {
        if (e.key === 'Escape') close();
    }

    function _row(label, sub, onClick) {
        var row = document.createElement('div');
        row.className = 'brrp-row';
        var left = document.createElement('span');
        left.className = 'brrp-row-label';
        left.textContent = label;
        row.appendChild(left);
        if (sub) {
            var right = document.createElement('span');
            right.className = 'brrp-row-sub';
            right.textContent = sub;
            row.appendChild(right);
        }
        row.onclick = onClick;
        return row;
    }

    function _setBody(node) {
        var old = _overlay.querySelector('.brrp-body');
        if (old) old.parentNode.removeChild(old);
        node.className = (node.className ? node.className + ' ' : '') + 'brrp-body';
        node.style.display = 'flex';
        node.style.flexDirection = 'column';
        node.style.minHeight = '0';
        node.style.overflow = 'hidden';
        _overlay.querySelector('.brrp-panel').appendChild(node);
    }

    function _applyRegion(cc, countryName, state) {
        if (!window.UserLocation) { _toast(_t('regionModuleMissing', '定位模块未加载'), 'error'); return; }
        var loc = {
            country: cc,
            country_name: countryName || cc,
            state: state || '',
            state_name: state || '',
            origin: 'manual'
        };
        window.UserLocation.setManualRegion(loc, 'picker');
        // setManualRegion 内部走的是异步 refresh()，此处直接用刚提交的地区生成文案，避免读到旧值
        _toast((_t('regionSaved', '已更新地区：{0}')).replace('{0}', window.UserLocation.describe(loc)), 'info');
        close();
    }

    function _renderCountries() {
        var wrap = document.createElement('div');
        var searchBox = document.createElement('div');
        searchBox.className = 'brrp-search';
        var input = document.createElement('input');
        input.type = 'search';
        input.placeholder = _t('regionSearchPlaceholder', '搜索国家/地区');
        searchBox.appendChild(input);
        wrap.appendChild(searchBox);

        var list = document.createElement('div');
        list.className = 'brrp-list';
        wrap.appendChild(list);
        _setBody(wrap);

        function paint(keyword) {
            list.innerHTML = '';
            var kw = String(keyword || '').trim().toLowerCase();
            var shown = 0;
            (_countriesCache || []).forEach(function (row) {
                var zh = ZH_NAMES[row.countrycode] || '';
                var hay = (row.country + ' ' + row.countrycode + ' ' + zh).toLowerCase();
                if (kw && hay.indexOf(kw) === -1) return;
                shown++;
                var label = _flag(row.countrycode) + '  ' + _countryLabel(row);
                list.appendChild(_row(label, row.countrycode + ' · ' + row.total, function () {
                    _openStates(row);
                }));
            });
            if (!shown) {
                var empty = document.createElement('div');
                empty.className = 'brrp-empty';
                empty.textContent = _t('regionNoMatch', '没有匹配的地区');
                list.appendChild(empty);
            }
        }

        input.addEventListener('input', function () { paint(input.value); });
        paint('');
        _loadCountries().then(function () { paint(input.value); });
    }

    function _openStates(countryRow) {
        var cc = countryRow.countrycode;
        var countryName = _countryLabel(countryRow);

        var wrap = document.createElement('div');
        var back = document.createElement('button');
        back.className = 'brrp-back';
        back.textContent = '‹ ' + _t('regionBack', '返回国家列表');
        back.onclick = _renderCountries;
        wrap.appendChild(back);

        var list = document.createElement('div');
        list.className = 'brrp-list';
        wrap.appendChild(list);
        _setBody(wrap);

        var loading = document.createElement('div');
        loading.className = 'brrp-empty';
        loading.textContent = _t('regionLoading', '加载中…');
        list.appendChild(loading);

        _loadStates(cc).then(function (states) {
            list.innerHTML = '';
            list.appendChild(_row(
                _flag(cc) + '  ' + _t('regionStateAll', '全部（不限省份）'),
                _t('regionWholeCountry', '全国'),
                function () { _applyRegion(cc, countryRow.country || countryName, ''); }
            ));
            states.forEach(function (st) {
                list.appendChild(_row(st.state, String(st.total), function () {
                    _applyRegion(cc, countryRow.country || countryName, st.state);
                }));
            });
        });
    }

    function _currentText() {
        if (!window.UserLocation) return _t('regionUnknown', '未定位');
        var loc = window.UserLocation.getCurrent() || window.UserLocation.getManualRegion();
        return window.UserLocation.describe(loc);
    }

    function showRegionPicker() {
        if (_overlay) { close(); return; }
        _injectStyle();

        var overlay = document.createElement('div');
        overlay.className = 'brrp-overlay';
        overlay.onclick = function (e) { if (e.target === overlay) close(); };

        var panel = document.createElement('div');
        panel.className = 'brrp-panel';

        var head = document.createElement('div');
        head.className = 'brrp-head';
        var title = document.createElement('span');
        title.className = 'brrp-title';
        title.textContent = _t('regionTitle', '选择地区');
        var closeBtn = document.createElement('button');
        closeBtn.className = 'brrp-close';
        closeBtn.textContent = '\u2715';
        closeBtn.setAttribute('aria-label', _t('settingsClose', '关闭'));
        closeBtn.onclick = close;
        head.appendChild(title);
        head.appendChild(closeBtn);
        panel.appendChild(head);

        var cur = document.createElement('div');
        cur.className = 'brrp-current';
        cur.textContent = _t('regionCurrent', '当前地区') + '：' + _currentText();
        panel.appendChild(cur);

        var actions = document.createElement('div');
        actions.className = 'brrp-actions';

        var autoBtn = document.createElement('button');
        autoBtn.className = 'brrp-btn';
        autoBtn.textContent = _t('regionAuto', '自动（跟随定位）');
        autoBtn.onclick = function () {
            if (!window.UserLocation) return;
            window.UserLocation.clearManualRegion();
            _toast(_t('regionAutoDone', '已切换为自动定位'), 'info');
            close();
        };

        var gpsBtn = document.createElement('button');
        gpsBtn.className = 'brrp-btn';
        gpsBtn.textContent = _t('regionUseGps', '使用我的当前位置');
        gpsBtn.onclick = function () {
            if (!window.UserLocation) return;
            gpsBtn.disabled = true;
            gpsBtn.textContent = _t('regionGpsLocating', '正在定位…');
            window.UserLocation.requestGps().then(function (loc) {
                gpsBtn.disabled = false;
                gpsBtn.textContent = _t('regionUseGps', '使用我的当前位置');
                if (loc) {
                    _toast((_t('regionSaved', '已更新地区：{0}')).replace('{0}', window.UserLocation.describe(loc)), 'info');
                    close();
                } else {
                    _toast(_t('regionGpsFailed', '定位失败，请检查定位权限后重试'), 'error');
                }
            });
        };

        actions.appendChild(autoBtn);
        actions.appendChild(gpsBtn);
        panel.appendChild(actions);

        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        _overlay = overlay;
        document.addEventListener('keydown', _onKey);

        _renderCountries();
    }

    window.showRegionPicker = showRegionPicker;
})();
