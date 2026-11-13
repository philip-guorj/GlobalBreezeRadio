/**
 * language-prefs.js - 新闻类语言偏好（一期）
 *
 * 概念：用户选定新闻类节目的偏好语言，用于过滤【新闻类/语言类】电台（新闻/访谈/娱乐等），
 * 音乐类电台不受影响。与界面语言（radioLanguage，zh/en）完全分离。
 *
 * 存储：
 *   radioAudibleLangs       JSON 数组，如 ["chinese","english"]；空数组 = 不限语言
 *   radioAudibleOnboarded   首启引导完成标记（"done" 或 "skip"）
 *
 * 过滤判定（只滤"语言类节目"）：
 *   at (audio_type): speech → 受滤；music → 不滤；mixed/缺失 → 看 tags
 *   tags: 命中音乐词 → 不滤；命中语言类词 → 受滤；完全无信息 → 不滤（防误伤，音乐台占大头）
 *
 * 语言匹配：双通道 lc（languagecodes）+ l（language 全名），经别名归一
 *   （zh/zho/zh-cn/cmn ↔ chinese 等）。库内存在脏数据（如俄语台 lc=en），
 *   靠 language 全名兜底。
 *
 * 对外接口（window.LanguagePrefs）：
 *   get()             → string[]（[] = 不限）
 *   set(codes)        → 写偏好 + 广播 br:audible-langs-changed
 *   filterList(list)  → 过滤后列表（_dataIsLangFiltered guard）
 *   isSpeech(s)       → 是否"语言类"内容（只有它受偏好过滤）
 *   langMatch(s,codes)→ 该电台是否匹配任一偏好语言
 *   renderMine(el)    → 渲染「我的」页语言 chips（点击即时生效）
 *   needsOnboarding() → 是否该弹首启引导
 *   showOnboarding()  → 动态注入全屏引导层（UserLocation 预选，跳过=不限）
 *   relaxSession()    → 本次会话临时放宽
 *   isRelaxed()       → 是否处于放宽态
 *
 * 事件：br:audible-langs-changed（station-media.js 监听后重滤主列表）
 *
 * 加载顺序要求：本文件位于 user-location.js 之后、station-media.js 之前
 * （station-media.js 启动 IIFE 会立即用 filterList 过滤内置电台）。
 */
(function () {
    'use strict';

    var LS_PREFS = 'radioAudibleLangs';
    var LS_ONBOARD = 'radioAudibleOnboarded';
    var EVT = 'br:audible-langs-changed';

    // 语种枚举：与探索页 _LANG_LIST（30 语种）一致，code 为 radio-browser 小写英文
    var LANGS = [
        { code: 'chinese', name: '中文' },
        { code: 'english', name: 'English' },
        { code: 'japanese', name: '日本語' },
        { code: 'korean', name: '한국어' },
        { code: 'french', name: 'Français' },
        { code: 'german', name: 'Deutsch' },
        { code: 'spanish', name: 'Español' },
        { code: 'portuguese', name: 'Português' },
        { code: 'italian', name: 'Italiano' },
        { code: 'russian', name: 'Русский' },
        { code: 'arabic', name: 'العربية' },
        { code: 'persian', name: 'فارسی' },
        { code: 'vietnamese', name: 'Tiếng Việt' },
        { code: 'thai', name: 'ไทย' },
        { code: 'greek', name: 'Ελληνικά' },
        { code: 'dutch', name: 'Nederlands' },
        { code: 'polish', name: 'Polski' },
        { code: 'romanian', name: 'Română' },
        { code: 'hindi', name: 'हिन्दी' },
        { code: 'serbian', name: 'Српски' },
        { code: 'tamil', name: 'தமிழ்' },
        { code: 'turkish', name: 'Türkçe' },
        { code: 'ukrainian', name: 'Українська' },
        { code: 'hungarian', name: 'Magyar' },
        { code: 'indonesian', name: 'Bahasa Indonesia' },
        { code: 'czech', name: 'Čeština' },
        { code: 'croatian', name: 'Hrvatski' },
        { code: 'bulgarian', name: 'Български' },
        { code: 'bosnian', name: 'Bosanski' },
        { code: 'swahili', name: 'Kiswahili' }
    ];

    // 语种名 exonym 映射（英文界面）：EN UI 下用英语通名（中文 → Chinese、日本語 → Japanese、Kiswahili → Swahili）；
    // 其它语言界面保持原生名。按服务端语种码（chinese/japanese/...）取键。
    var EN_NAMES = {
        chinese: 'Chinese', english: 'English', japanese: 'Japanese', korean: 'Korean',
        french: 'French', german: 'German', spanish: 'Spanish', portuguese: 'Portuguese',
        italian: 'Italian', russian: 'Russian', arabic: 'Arabic', persian: 'Persian',
        vietnamese: 'Vietnamese', thai: 'Thai', greek: 'Greek', dutch: 'Dutch',
        polish: 'Polish', romanian: 'Romanian', hindi: 'Hindi', serbian: 'Serbian',
        tamil: 'Tamil', turkish: 'Turkish', ukrainian: 'Ukrainian', hungarian: 'Hungarian',
        indonesian: 'Indonesian', czech: 'Czech', croatian: 'Croatian', bulgarian: 'Bulgarian',
        bosnian: 'Bosnian', swahili: 'Swahili',
        // 探索磁贴/语种选择器的扩展码
        akan: 'Akan', nepali: 'Nepali', danish: 'Danish', slovak: 'Slovak',
        malay: 'Malay', chichewa: 'Chichewa'
    };
    function _uiLang() { try { return String(localStorage.getItem('radioLanguage') || 'zh').toLowerCase(); } catch (e) { return 'zh'; } }
    // 语种显示名（UI 语言感知）：EN 界面 exonym，其它界面原生名
    function displayName(l) {
        if (_uiLang() === 'en' && EN_NAMES[l.code]) return EN_NAMES[l.code];
        return l.name;
    }

    // 别名归一：任意 tag/编号/全名 → 规范 code（用于 langMatch 与地区推荐）
    var ALIAS = {};
    (function buildAlias() {
        var code2alias = {
            'chinese': ['zh', 'zho', 'zh-cn', 'zh-hans', 'cmn', 'mandarin', '中文'],
            'english': ['en', 'eng', 'english'],
            'japanese': ['ja', 'jpn', 'japanese'],
            'korean': ['ko', 'kor', 'korean'],
            'french': ['fr', 'fra', 'fre', 'french'],
            'german': ['de', 'deu', 'ger', 'german'],
            'spanish': ['es', 'spa', 'espanol', 'español', 'spanish'],
            'portuguese': ['pt', 'por', 'portuguese'],
            'italian': ['it', 'ita', 'italian'],
            'russian': ['ru', 'rus', 'russian'],
            'arabic': ['ar', 'ara', 'arabic'],
            'persian': ['fa', 'fas', 'farsi', 'persian'],
            'vietnamese': ['vi', 'vie', 'vietnamese'],
            'thai': ['th', 'tha', 'thai'],
            'greek': ['el', 'ell', 'greek'],
            'dutch': ['nl', 'nld', 'dutch'],
            'polish': ['pl', 'pol', 'polish'],
            'romanian': ['ro', 'ron', 'romani', 'romanian'],
            'hindi': ['hi', 'hin', 'hindi'],
            'serbian': ['sr', 'srp', 'serbian'],
            'tamil': ['ta', 'tam', 'tamil'],
            'turkish': ['tr', 'tur', 'turkish'],
            'ukrainian': ['uk', 'ukr', 'ukrainian'],
            'hungarian': ['hu', 'hun', 'hungarian'],
            'indonesian': ['id', 'ind', 'indonesian', 'bahasa'],
            'czech': ['cs', 'ces', 'cze', 'czech'],
            'croatian': ['hr', 'hrv', 'croatian'],
            'bulgarian': ['bg', 'bul', 'bulgarian'],
            'bosnian': ['bs', 'bos', 'bosnian'],
            'swahili': ['sw', 'swh', 'swahili', 'kiswahili'],
            'akan': ['ak', 'aka', 'akan']
        };
        // 语种别名 + 规范 code 本身都注册进 ALIAS
        for (var code in code2alias) {
            ALIAS[code] = code;
            var lst = code2alias[code];
            for (var i = 0; i < lst.length; i++) ALIAS[lst[i].toLowerCase()] = code;
        }
        // langMatch 的 token 化会把整名拆碎，这里为 12 个"空格型"全名注册整名别名
        ALIAS['bahasa indonesia'] = 'indonesian';
        for (var c in ALIAS) {
            // "chinese / mandarin / 中文" 等规范名之外的组合词无需额外处理
        }
        // 常见服务端 language 字段写法兜底
        ALIAS['mandarin chinese'] = 'chinese';
        ALIAS['cantonese'] = 'chinese';
        ALIAS['简体中文'] = 'chinese';
        ALIAS['美国英语'] = 'english';
        ALIAS['british english'] = 'english';
        ALIAS['american english'] = 'english';
    })();

    function _canon(tok) {
        if (!tok) return '';
        var s = String(tok).toLowerCase().trim();
        return ALIAS[s] || '';
    }

    // ---------- 偏好读写 ----------
    function _readPrefs() {
        try {
            var raw = localStorage.getItem(LS_PREFS);
            if (!raw) return null; // 未设置过
            var arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return null;
            return arr.map(String).filter(function (c) { return ALIAS[c.toLowerCase()]; });
        } catch (e) {
            return null;
        }
    }

    function _writePrefs(codes) {
        _relaxed = false; // 重新选择语言 = 结束本次会话的放宽
        try { localStorage.setItem(LS_PREFS, JSON.stringify(codes || [])); } catch (e) {}
        dispatchEvent(new CustomEvent(EVT, { detail: { codes: codes || [] } }));
    }

    function get() {
        var p = _readPrefs();
        return p === null ? [] : p;
    }

    // ---------- 内容判定：是否"语言类"（只有它受偏好过滤） ----------
    var MUSIC_WORDS = {
        'music': 1, 'musique': 1, 'musik': 1, 'musica': 1, 'música': 1, 'müzik': 1,
        'pop': 1, 'rock': 1, 'jazz': 1, 'jazz and blues': 1, 'blues': 1, 'country': 1,
        'metal': 1, 'punk': 1, 'reggae': 1, 'soul': 1, 'funk': 1, 'r&b': 1, 'rb': 1,
        'hip hop': 1, 'hip-hop': 1, 'rap': 1, 'electronic': 1, 'edm': 1,
        'dance': 1, 'techno': 1, 'house': 1, 'trance': 1, 'dnb': 1,
        'classical': 1, 'classic': 1, 'folk': 1, 'ambient': 1, 'chillout': 1,
        'lofi': 1, 'lo-fi': 1, 'acoustic': 1, 'latin': 1, 'sax': 1, 'disco': 1,
        'top 40': 1, 'hits': 1, 'oldies': 1, 'easy listening': 1, 'instrumental': 1,
        '80s': 1, '90s': 1, '80s music': 1, '90s music': 1, '2000s': 1, '2000s music': 1,
        'film & music': 1, 'various music': 1, 'rock music': 1, 'pop music': 1,
        'kpop': 1, 'jpop': 1, 'cpop': 1, 'anime': 1, 'game': 1, 'gaming': 1,
        'evergreens': 1, 'evergreen': 1, 'charts': 1, 'chart': 1, 'dj': 1,
        'mix': 1, 'mixes': 1, 'soundtrack': 1, 'soundtracks': 1, 'world music': 1,
        'lounge': 1, 'chill': 1, 'instrumentals': 1, 'schlagers': 1, 'chanson': 1
    };
    var SPEECH_WORDS = {
        'news': 1, 'nachrichten': 1, 'information': 1, 'info': 1,
        'noticias': 1, 'aktualnosci': 1, 'novinky': 1, 'news talk': 1,
        'talk': 1, 'talk radio': 1, 'talk show': 1, 'public broadcasting': 1,
        'public radio': 1, 'bbc world service': 1, 'radio 4': 1,
        'interview': 1, 'interviews': 1, 'debate': 1, 'discussion': 1, 'diskussion': 1,
        'culture': 1, 'kultur': 1, 'cultural': 1, 'literature': 1, 'books': 1,
        'politics': 1, 'political': 1, 'current affairs': 1, 'society': 1,
        'comedy': 1, 'humor': 1, 'joke': 1, 'entertainment': 1, 'entertainment news': 1,
        'religious': 1, 'religion': 1, 'spiritual': 1, 'spirituality': 1,
        'sports': 1, 'sport': 1, 'sport news': 1, 'sports talk': 1,
        'christian': 1, 'islam': 1, 'buddhist': 1, 'evangelical': 1,
        'christliche': 1, 'katholisch': 1, 'orthodox': 1,
        'talk show radio': 1, 'morning show': 1, 'radio drama': 1, 'podcast': 1,
        'podcasts': 1, 'educational': 1, 'education': 1, 'children': 1, 'kids': 1,
        'youth': 1, 'young people': 1, 'talkformat': 1, 'talkformatting': 1
    };

    function _tagSet(s) {
        var raw = s.tags || s.t || '';
        if (!raw) return [];
        return String(raw).toLowerCase().split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    }

    /**
     * 是否"语言类"内容（新闻/访谈/宗教/体育解说等）。只有返回 true 的台受偏好过滤；
     * 音乐类和"无信息"的台一律保留（音乐台占大头，防误伤）。
     */
    function isSpeech(s) {
        if (!s) return false;
        var at = (s.at || s.audio_type || '').toLowerCase();
        if (at === 'music') return false;
        if (at === 'speech') return true;
        // mixed / 未知 / 缺失 → 按 tags 打分：播报词命中数必须多于音乐词，才视为播报类。
        // 只看"是否命中音乐词"会漏掉「news + music」型新闻台（如 NPO Radio 1），
        // 单纯"命中播报词即播报"又会误伤「talk + 音乐」型音乐台（如 NPO Radio 2）。
        var tags = _tagSet(s);
        if (tags.length === 0) return false;
        var speechHits = 0, musicHits = 0;
        for (var i = 0; i < tags.length; i++) {
            var tg = tags[i];
            if (MUSIC_WORDS[tg] === 1) { musicHits++; continue; }
            if (SPEECH_WORDS[tg] === 1
                || tg.indexOf('news') !== -1 || tg.indexOf('talk') !== -1 || tg.indexOf('sport') !== -1) {
                speechHits++;
            }
        }
        return speechHits > 0 && speechHits > musicHits;
    }

    /** 该电台是否匹配任一偏好语言（双通道：lc + l，别名归一） */
    function langMatch(s, codes) {
        if (!codes || codes.length === 0) return true;
        var lcs = (s.lc || s.languagecodes || '');
        var full = s.l || s.language || '';
        var pool = String(lcs).toLowerCase() + ' ' + String(full).toLowerCase();
        var tokens = pool.split(/[\s,;]+/).filter(Boolean);
        var canonSet = {};
        for (var k = 0; k < codes.length; k++) canonSet[ALIAS[String(codes[k]).toLowerCase()]] = 1;
        for (var i = 0; i < tokens.length; i++) {
            var c = _canon(tokens[i]);
            if (c && canonSet[c]) return true;
        }
        // language 全名可能带逗号/空格，整体归一再试
        var c2 = _canon(String(full).trim());
        return c2 ? !!canonSet[c2] : false;
    }

    // ---------- 过滤 ----------
    var _relaxed = false;

    /**
     * 过滤列表：只移除"语言类 且 不匹配偏好"的台；音乐类/无信息一律保留。
     * guard：_dataIsLangFiltered === true 时（当前列表已由语言磁贴服务端筛过）直接返回原列表。
     */
    var _lastStats = null; // 最近一次过滤统计 {before, after}

    function _applyFilter(list) {
        if (_relaxed) return list;
        var prefs = get();
        if (!prefs || prefs.length === 0) { _lastStats = null; return list; }
        if (!list || !list.length) return list;
        var out = list.filter(function (s) {
            if (!isSpeech(s)) return true;
            return langMatch(s, prefs);
        });
        _lastStats = { before: list.length, after: out.length };
        return out;
    }

    function filterList(list) {
        // 语言磁贴模式：列表已由服务端按磁贴语言筛过，不再重复过滤
        if (window._dataIsLangFiltered === true) { _lastStats = null; return list; }
        return _applyFilter(list);
    }

    /** 渲染层强制过滤：忽略磁贴 guard（推荐页/新闻页等独立数据流用） */
    function filterListStrict(list) {
        return _applyFilter(list);
    }

    // ---------- 「我的」页 / 引导页共用的 chips ----------
    /**
     * 在 el 内渲染语言 chips（已选高亮）。
     * @param {Element} el 容器
     * @param {object} [opts] { compact: 只渲染前12个+更多展开, onToggle: fn(code) }
     */
    function renderChips(el, opts) {
        if (!el) return;
        opts = opts || {};
        _injectStyles(); // 「我的」卡片不在引导页内，确保样式已注入
        var prefs = opts.commitOnly ? (_pending || []) : (get() || []);
        var _zhUi = false;
        try { _zhUi = /^zh/i.test(String(typeof window.getLanguage === 'function' ? window.getLanguage() : '')); } catch (e) {}
        var shown = LANGS;
        if (opts.compact && !opts._expanded) {
            shown = LANGS.slice(0, 12);
        }
        el.innerHTML = '';

        function setChipVisual(chip, on, lang) {
            chip.classList.toggle('lp-chip-on', on);
            chip.setAttribute('aria-pressed', on ? 'true' : 'false');
            chip.innerHTML = '<span class="lp-chip-name">' + (on ? '✓ ' : '') + displayName(lang) + '</span>';
        }

        // 状态行（仅「我的」卡片）：已选 N 个 / 未选择=不限
        var statusEl = null;

        // 全量渲染时加搜索框（仅「我的」卡片）
        var box = null;
        if (!opts.compact && !opts.commitOnly) {
            box = document.createElement('input');
            box.type = 'text';
            box.className = 'lp-search';
            box.setAttribute('placeholder', (typeof window.t === 'function' ? window.t('lpSearchPh') : '搜索语言…'));
            box.addEventListener('input', function () {
                var q = box.value.toLowerCase().trim();
                var chips = el.querySelectorAll('.lp-chip[data-lp-code]');
                for (var i = 0; i < chips.length; i++) {
                    var c = chips[i];
                    var hay = (c.getAttribute('data-lp-name') + ' ' + c.getAttribute('data-lp-sub') + ' ' + c.getAttribute('data-lp-code')).toLowerCase();
                    c.style.display = (!q || hay.indexOf(q) !== -1) ? '' : 'none';
                }
            });
            el.appendChild(box);
        }
        if (!opts.compact && !opts.commitOnly) {
            statusEl = document.createElement('div');
            statusEl.className = 'lp-status';
            statusEl.id = 'lpMineStatus';
            statusEl.textContent = _mineStatusText();
            el.appendChild(statusEl);
        }

        shown.forEach(function (lang) {
            var chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'lp-chip' + (prefs.indexOf(lang.code) !== -1 ? ' lp-chip-on' : '');
            chip.textContent = displayName(lang);
            chip.setAttribute('data-lp-code', lang.code);
            chip.setAttribute('data-lp-name', lang.name);
            chip.setAttribute('data-lp-sub', lang.sub || '');
            chip.setAttribute('aria-pressed', prefs.indexOf(lang.code) !== -1 ? 'true' : 'false');
            chip.innerHTML = '<span class="lp-chip-name">'
                + (prefs.indexOf(lang.code) !== -1 ? '✓ ' : '') + displayName(lang) + '</span>';
            chip.addEventListener('click', function () {
                if (opts.commitOnly) {
                    // 引导页：只改视觉 + _pending，点"开始使用"才落库；每个语种独立乒乓
                    _pending = _pending ? _pending.slice() : [];
                    var p = _pending.indexOf(lang.code);
                    var onP = p === -1;
                    if (onP) _pending.push(lang.code); else _pending.splice(p, 1);
                    setChipVisual(chip, onP, lang);
                    return;
                }
                // 「我的」卡片：每个语种独立乒乓 —— 点一次选中、再点取消，互不影响
                var cur = get() || [];
                var idx = cur.indexOf(lang.code);
                var on = idx === -1;
                if (on) cur.push(lang.code); else cur.splice(idx, 1);
                setChipVisual(chip, on, lang);
                _writePrefs(cur);
                var st = document.getElementById('lpMineStatus');
                if (st) st.textContent = _mineStatusText();
            });
            el.appendChild(chip);
        });

        if (opts.compact && !opts._expanded) {
            var more = document.createElement('button');
            more.type = 'button';
            more.className = 'lp-chip lp-chip-more';
            more.textContent = (typeof window.t === 'function' ? window.t('lpMore') : '更多语言') + ' (' + (LANGS.length - 12) + ')';
            more.addEventListener('click', function () {
                opts._expanded = true;
                renderChips(el, opts);
            });
            el.appendChild(more);
        }
    }

    function _mineStatusText() {
        var t = window.t || function (k) { return k; };
        var n = (get() || []).length;
        if (n > 0) return String(t('lpSelectedCount') || '已选 {0} 个语种').replace('{0}', n);
        return t('lpNoSelection') || '未选择 = 不限语言';
    }

    var _pending = null;

    // ---------- 首启引导 ----------
    function needsOnboarding() {
        try {
            return !localStorage.getItem(LS_ONBOARD) && _readPrefs() === null;
        } catch (e) {
            return false; // 隐私模式：不弹引导
        }
    }

    var _styleInjected = false;
    function _injectStyles() {
        if (_styleInjected) return;
        _styleInjected = true;
        var css = [
            '.lp-overlay{position:fixed;inset:0;z-index:9999;background:rgba(10,14,20,.92);display:flex;flex-direction:column;justify-content:center;padding:20px;box-sizing:border-box;}',
            '.lp-box{width:100%;max-width:420px;margin:auto;background:var(--card-bg,#1e2635);border:1px solid var(--border-c,#2a3446);border-radius:16px;padding:20px;color:var(--text-c,#fff);box-shadow:0 12px 40px rgba(0,0,0,.45);max-height:92vh;overflow:auto;}',
            '.lp-title{font-size:18px;font-weight:700;margin-bottom:6px;}',
            '.lp-sub{font-size:13px;color:var(--gray-400,#9aa4b5);margin-bottom:14px;line-height:1.5;}',
            '.lp-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;margin-bottom:14px;}',
            '.lp-chip{border:1px solid var(--border-c,#3a465c);background:transparent;color:var(--text-c,#e8ecf4);border-radius:999px;padding:6px 14px;font-size:13px;cursor:pointer;transition:border-color .15s,background .15s;}',
            '.lp-chip:hover{border-color:var(--accent-c,#4f8cff);}',
            '.lp-chip-on{background:var(--accent-c,#4f8cff);border-color:var(--accent-c,#4f8cff);color:#fff;font-weight:600;}',
            '.lp-rec{font-size:12px;color:var(--gray-400,#9aa4b5);margin-bottom:8px;}',
            '.lp-rec b{color:var(--accent-c,#4f8cff);}',
            '.lp-actions{display:flex;gap:10px;margin-top:6px;}',
            '.lp-chips .lp-chip{justify-content:center;box-sizing:border-box;padding:7px 8px;font-size:12px;min-width:0;overflow:hidden;}',
            '.lp-chips .lp-chip-more,.lp-mine .lp-chip-more{grid-column:1/-1;}',
            '.lp-go{flex:1;padding:10px;border-radius:10px;border:none;background:var(--primary,#d5432f);color:#fff;font-size:14px;font-weight:600;cursor:pointer;}',
            '.lp-skip{flex:1;padding:10px;border-radius:10px;border:1px solid var(--border-c,#3a465c);background:transparent;color:var(--gray-400,#9aa4b5);font-size:14px;cursor:pointer;}',
            '.lp-mine{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:8px;}',
            '.lp-search{grid-column:1/-1;width:100%;box-sizing:border-box;margin:0 0 4px;padding:8px 12px;border:1px solid var(--border-c,#3a465c);border-radius:8px;background:var(--input-bg,#121826);color:var(--text-c,#e8ecf4);font-size:13px;outline:none;}',
            '.lp-search:focus{border-color:var(--accent-c,#4f8cff);}',
            '.lp-search::placeholder{color:var(--gray-500,#6b7484);}',
            '.lp-mine .lp-chip{display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:8px 10px;font-size:14px;background:var(--input-bg,#121826);width:100%;min-width:0;overflow:hidden;}',
            '.lp-chip-name{display:block;width:100%;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
            '.lp-mine .lp-chip:hover{background:var(--input-bg2,#1a2334);border-color:var(--accent-c,#4f8cff);}',
            '.lp-mine .lp-chip-on{background:var(--accent-c,#4f8cff);border-color:var(--accent-c,#4f8cff);color:#fff;font-weight:600;}',
            '.lp-mine .lp-chip-on:hover{background:var(--accent-c,#4f8cff);}',
            '.lp-status{grid-column:1/-1;width:100%;font-size:12px;color:var(--gray-500,#6b7484);margin:2px 0;}',
            '.lp-mine .lp-chip-more{background:transparent;border-style:dashed;}',
            '.lp-relax-hint{display:flex;align-items:center;gap:10px;justify-content:space-between;margin:10px 12px;padding:10px 12px;border-radius:10px;background:rgba(79,140,255,.12);border:1px solid rgba(79,140,255,.35);color:var(--text-c,#e8ecf4);font-size:13px;line-height:1.45;}',
            '.lp-relax-text{flex:1 1 auto;}',
            '.lp-relax-btn{flex:0 0 auto;border:1px solid var(--accent-c,#4f8cff);background:transparent;color:var(--accent-c,#4f8cff);border-radius:8px;padding:5px 12px;font-size:13px;cursor:pointer;white-space:nowrap;}',
            '.lp-relax-btn:hover{background:var(--accent-c,#4f8cff);color:#fff;}'
        ].join('');
        var st = document.createElement('style');
        st.setAttribute('data-lp-injected', '1');
        st.textContent = css;
        document.head.appendChild(st);
    }

    /** 地区推荐语言（复用 UserLocation：手动 > GPS > IP） */
    function _recommend() {
        return new Promise(function (resolve) {
            try {
                if (window.UserLocation && typeof window.UserLocation.resolve === 'function') {
                    window.UserLocation.resolve().then(function (loc) {
                        resolve(_locSuggest(loc));
                    })['catch'](function () { resolve([_uiFallback()]); });
                } else {
                    resolve([_uiFallback()]);
                }
            } catch (e) {
                resolve([_uiFallback()]);
            }
        });
    }

    function _locSuggest(loc) {
        var out = [];
        if (loc && loc.language) {
            var c = _canon(loc.language);
            if (c && out.indexOf(c) === -1) out.push(c);
        }
        if (loc && loc.language_code) {
            var c2 = _canon(loc.language_code);
            if (c2 && out.indexOf(c2) === -1) out.push(c2);
        }
        if (out.length === 0) out.push(_uiFallback());
        return out;
    }

    function _uiFallback() {
        var ui = 'en';
        try { ui = (typeof window.getLanguage === 'function' ? window.getLanguage() : 'en') || 'en'; } catch (e) {}
        var m = { 'zh': 'chinese', 'zh-cn': 'chinese', 'en': 'english', 'ja': 'japanese', 'ko': 'korean' };
        return m[String(ui).toLowerCase()] || 'english';
    }


    /** P0-4：判断登录卡是否可见。closeLogin() 仅 display:none 不摘除 DOM，
     *  必须按可见性而非元素存在来判断「消失」。 */
    function _authCardVisible() {
        var el = document.querySelector('.br-auth-overlay');
        if (!el) return false;
        try {
            if (el.style.display === 'none') return false;
            if (window.getComputedStyle(el).display === 'none') return false;
        } catch (e) {}
        return true;
    }

    /** 全屏首启引导：预选地区推荐语言，可多选；"开始使用"落库，"跳过"=不限 */
    function showOnboarding() {
        if (document.querySelector('.lp-overlay')) return; // 已存在
        if (!needsOnboarding()) return; // P0-4
        if (_authCardVisible()) {
            _deferWhileAuthOverlay();
            return;
        }
        _retryIfAuthNotYetVisible(0);
    }

    /** P0-4：showOnboarding 被 800ms 定时器触发时，登录卡可能尚未注入（竞态），
     *  最多再重试 8 次（每次 200ms，累计 ~1.6s）：登录卡若在此期间出现则转入
     *  _deferWhileAuthOverlay 等待；超时仍无登录卡则直接渲染一次。 */
    function _retryIfAuthNotYetVisible(n) {
        if (n >= 8) { _renderOnboarding(); return; }
        if (_authCardVisible()) {
            _deferWhileAuthOverlay();
            return;
        }
        setTimeout(function () { _retryIfAuthNotYetVisible(n + 1); }, 200);
    }

    /** P0-4：登录卡 .br-auth-overlay（z-index 30000）盖住语言层 .lp-overlay（9999），
     *  登录卡移除后语言层「露出」= 二次弹出。此处先持有注入，轮询等登录卡消失后：
     *  用户刚「跳过登录卡」（brLoginSkipped 新写入）→ 静默完成引导（等价「先不限语言」）；
     *  否则（登录成功关闭等）→ 正常弹一次。 */
    function _deferWhileAuthOverlay() {
        var SKIP_KEY = 'brLoginSkipped';
        var hadSkipBefore = false;
        try { hadSkipBefore = !!localStorage.getItem(SKIP_KEY); } catch (e) {}
        var poll = 0, MAX_POLL = 400; // 400×300ms ≈ 2min 上限：超时本次不弹，下次加载重试
        var timer = setInterval(function () {
            poll++;
            if (_authCardVisible()) {
                if (poll < MAX_POLL) return;
                clearInterval(timer);
                return;
            }
            clearInterval(timer);
            var skippedNow = false;
            try { skippedNow = !hadSkipBefore && !!localStorage.getItem(SKIP_KEY); } catch (e) {}
            if (skippedNow) {
                _writePrefs([]); // 等价「先不限语言」
                try { localStorage.setItem(LS_ONBOARD, 'skip'); } catch (e) {}
                return;
            }
            showOnboarding(); // 登录卡已消失 → 走 _renderOnboarding 弹一次
        }, 300);
    }

    function _renderOnboarding() {
        if (document.querySelector('.lp-overlay')) return; // 已存在
        _injectStyles();
        var t = window.t || function (k) { return k; };

        var ov = document.createElement('div');
        ov.className = 'lp-overlay';
        var box = document.createElement('div');
        box.className = 'lp-box';
        box.innerHTML =
            '<div class="lp-title">' + t('lpOnbTitle') + '</div>' +
            '<div class="lp-sub">' + t('lpOnbSub') + '</div>' +
            '<div class="lp-rec" id="lpRec"></div>' +
            '<div class="lp-chips" id="lpChips"></div>' +
            '<div class="lp-actions">' +
            '<button type="button" class="lp-go" id="lpGo">' + t('lpOnbGo') + '</button>' +
            '<button type="button" class="lp-skip" id="lpSkip">' + t('lpOnbSkip') + '</button>' +
            '</div>';
        ov.appendChild(box);
        document.body.appendChild(ov);

        var chipsEl = box.querySelector('#lpChips');
        var recEl = box.querySelector('#lpRec');
        _recommend().then(function (rec) {
            if (recEl) recEl.innerHTML = t('lpOnbRec') + ' <b>' + _langName(rec[0] || 'english') + '</b>';
            renderChips(chipsEl, { commitOnly: true, compact: true });
            // 预选推荐语言（视觉 + _pending 同步）
            if (rec && rec.length && chipsEl) {
                rec.forEach(function (code) {
                    var chip = chipsEl.querySelector('[data-lp-code="' + code + '"]');
                    if (chip) {
                        chip.classList.add('lp-chip-on');
                        chip.setAttribute('aria-pressed', 'true');
                    }
                    _pending = _pending ? _pending.slice() : [];
                    if (_pending.indexOf(code) === -1) _pending.push(code);
                });
            }
        });

        function finish(codes) {
            _writePrefs(codes || []);
            try { localStorage.setItem(LS_ONBOARD, codes && codes.length ? 'done' : 'skip'); } catch (e) {}
            ov.remove();
        }
        box.querySelector('#lpGo').addEventListener('click', function () {
            finish(_pending && _pending.length ? _pending.slice() : []);
            _pending = null;
        });
        box.querySelector('#lpSkip').addEventListener('click', function () {
            finish([]); // 跳过 = 不限语言
            _pending = null;
        });
    }

    function _langName(code) {
        for (var i = 0; i < LANGS.length; i++) if (LANGS[i].code === code) return LANGS[i].name;
        return code;
    }

    // ---------- 放宽（会话级） ----------
    function relaxSession() { _relaxed = true; }
    function isRelaxed() { return _relaxed; }

    // ---------- 滤后不足 3 台的「放宽限制」提示条 ----------
    /** 是否需要显示放宽提示（count = 当前将要显示的列表长度） */
    function needsRelaxHint(count) {
        if (_relaxed) return false;
        var prefs = get();
        if (!prefs || prefs.length === 0) return false;
        if (window._dataIsLangFiltered === true) return false;
        if (!_lastStats || _lastStats.after !== count) return false;
        return _lastStats.after < 3 && _lastStats.before > _lastStats.after;
    }

    /** 在 #stationList 上方挂提示条；不满足条件时移除已有条 */
    function renderRelaxHint(count) {
        var listEl = document.getElementById('stationList');
        if (!listEl || !listEl.parentNode) return;
        var old = document.getElementById('lpRelaxHint');
        if (!needsRelaxHint(count)) {
            if (old) old.remove();
            return;
        }
        _injectStyles();
        var t = window.t || function (k) { return k; };
        var txt = _lastStats.after === 0
            ? (t('lpFewHintZero') || '没有符合你语言选择的新闻类电台')
            : String(t('lpFewHint') || '只有 {0} 个新闻类电台符合你的语言选择').replace('{0}', _lastStats.after);
        if (old) {
            var txtEl = old.querySelector('.lp-relax-text');
            if (txtEl) txtEl.textContent = txt;
            return;
        }
        var bar = document.createElement('div');
        bar.id = 'lpRelaxHint';
        bar.className = 'lp-relax-hint';
        var span = document.createElement('span');
        span.className = 'lp-relax-text';
        span.textContent = txt;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lp-relax-btn';
        btn.textContent = t('lpFewRelax') || '放宽限制';
        btn.addEventListener('click', function () {
            relaxSession();          // 本次会话不再按语言过滤
            bar.remove();
            // 广播：station-media 收到后按放宽态恢复全量列表
            try { dispatchEvent(new CustomEvent(EVT, { detail: { relaxed: true } })); } catch (e) {}
        });
        bar.appendChild(span);
        bar.appendChild(btn);
        listEl.parentNode.insertBefore(bar, listEl);
    }

    // ---------- 「我的」页卡片 ----------
    /** 把偏好 chips 渲染进「我的」页容器（点击即时生效 + 广播） */
    function renderMine(el) {
        if (el) renderChips(el, {});
        try {
            var t = window.t || function (k) { return k; };
            var title = document.getElementById('mineAudibleLangTitle');
            if (title) title.textContent = t('audibleCardTitle');
            var desc = document.getElementById('mineAudibleLangDesc');
            if (desc) desc.textContent = t('audibleCardDesc');
        } catch (e) {}
    }

    window.LanguagePrefs = {
        get: function () { var p = _readPrefs(); return p === null ? [] : p; },
        set: function (codes) { _writePrefs(codes || []); },
        filterList: filterList,
        filterListStrict: filterListStrict,
        isSpeech: isSpeech,
        langMatch: langMatch,
        needsOnboarding: needsOnboarding,
        showOnboarding: showOnboarding,
        renderChips: renderChips,
        renderMine: renderMine,
        relaxSession: relaxSession,
        isRelaxed: isRelaxed,
        needsRelaxHint: needsRelaxHint,
        renderRelaxHint: renderRelaxHint,
        LANGS: LANGS,
        // 语种显示名（UI 语言感知）：「我的」页语言卡 / 探索语种选择等展示点共用
        displayName: displayName,
        enNameOf: function (serverCode) { return EN_NAMES[serverCode] || null; },
        uiLang: _uiLang
    };

    // 界面语言切换后重渲染「我的」页语种 chips（原生名 ↔ exonym 显示随语言切换）
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        window.eventBus.on('language-changed', function () {
            var el = document.getElementById('mineAudibleLangOptions');
            if (el) renderMine(el);
        });
    }

    // ---------- 自动初始化 ----------
    function _init() {
        var mineEl = document.getElementById('mineAudibleLangOptions');
        if (mineEl) renderMine(mineEl);
        if (needsOnboarding()) {
            setTimeout(showOnboarding, 800); // 等 UI 稳定后再弹
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _init);
    } else {
        _init();
    }
})();
