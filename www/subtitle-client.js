/**
 * subtitle-client.js — 电台实时字幕（沙箱接入版）
 *
 * 链路：本机 hls.js 正在播的 HLS 台 → 每 2s 把「当前分片序号 sn」发给字幕 Worker
 *       → Worker 只转写/翻译 sn 前方最多 8 段 → 返回带 sn 的字幕
 *       → 前端等播放进度真的走到该 sn 才上屏（音字对齐的关键）
 *
 * 为什么按 sn 对齐：hls.js 默认落后直播边缘 ~3 个分片（6.4s 分片 ≈ 19s），
 * 服务端字幕是从「边缘」取的；直接显示会比声音早十几秒。按分片序号出字，
 * 无论缓冲多深，字幕和声音始终同一段。
 *
 * 依赖：window.__BR._currentPlayingStation / window.resolveStreamUrl /
 *       #audioPlayer 上的 hls.js 实例（audio._hls）
 */
(function () {
    'use strict';

    var WORKER = 'https://subtitle.breezeradio.com.cn';
    var POLL_MS = 800;     // v0.3：1200→800，配合 Worker MAX_AHEAD=4 提前量，HLS 首字延迟 19s→~10s
    var TICK_MS = 500;

    var st = {
        on: false,
        stationId: null,
        url: '',
        mode: '',            // 'hls' | 'live'（live = MP3/AAC 直连流按墙钟窗口对齐）
        pollTimer: null,
        tickTimer: null,
        pending: [],
        unsupported: 0,
        dueAt: 0,
        entitled: null,
        latestSn: 0,
        avgDur: 6.4,
        snOffset: 3,
        switching: false,
        usedSec: 0,
        trialStartAt: 0,     // VIP 体验开始时间戳（72 小时窗口起点；0=未使用过）
        trialMode: false,
        quotaDate: '',
        lastTickAt: 0,
        switchedToHls: false,
        probed: false,
        shownSn: 0,
        shown: null,
        localMode: false,    // 2026-11-24：旗舰机端侧字幕（无网络/无鉴权）
        shownAt: 0,
        lastSn: 0,
        failures: 0,
    };

    function t(key, fb) {
        try { return (window.t && window.t(key)) || fb; } catch (e) { return fb; }
    }

    function toast(msg, type, ms) {
        if (typeof window.showToast === 'function') window.showToast(msg, type || 'info', ms || 2600);
    }

    // ---------- SVIP 权益（字幕单独购买，与 VIP 完全无关）----------
    // 服务端：/api/v2/subtitle/status（账号级，来自 vip_orders 的 subtitle 订单）；
    // 沙箱测试通道：?sub=1 或 localStorage 标记。
    // ---------- 语言（方案 A：HLS 台全量 + 按台语言翻译）----------
    var LANG_NAME = {
        english: 'English', american: 'English', british: 'English',
        chinese: 'Chinese', mandarin: 'Chinese', cantonese: 'Chinese',
        spanish: 'Spanish', french: 'French', german: 'German', japanese: 'Japanese',
        korean: 'Korean', russian: 'Russian', arabic: 'Arabic', portuguese: 'Portuguese',
        italian: 'Italian', hindi: 'Hindi', dutch: 'Dutch', turkish: 'Turkish',
        polish: 'Polish', thai: 'Thai', vietnamese: 'Vietnamese', indonesian: 'Indonesian',
        malay: 'Malay', swedish: 'Swedish', norwegian: 'Norwegian', danish: 'Danish',
        finnish: 'Finnish', greek: 'Greek', czech: 'Czech', romanian: 'Romanian',
        hungarian: 'Hungarian', ukrainian: 'Ukrainian', hebrew: 'Hebrew',
        persian: 'Persian', farsi: 'Persian', urdu: 'Urdu', bengali: 'Bengali',
        tamil: 'Tamil', filipino: 'Filipino', tagalog: 'Filipino', swahili: 'Swahili',
        afrikaans: 'Afrikaans'
    };
    function stationLangName(station) {
        var raw = String((station && station.language) || '').toLowerCase();
        var parts = raw.split(/[,;/|]/);
        for (var i = 0; i < parts.length; i++) {
            var k = parts[i].trim();
            if (LANG_NAME[k]) return LANG_NAME[k];
            for (var key in LANG_NAME) {
                if (k.indexOf(key) >= 0) return LANG_NAME[key];
            }
        }
        return 'English';
    }
    function uiLangName() {
        try {
            var l = (typeof window.getLanguage === 'function') ? window.getLanguage() : 'zh';
            return String(l).toLowerCase().indexOf('en') === 0 ? 'English' : 'Chinese';
        } catch (e) { return 'Chinese'; }
    }
    function langPair(station) {
        var src = stationLangName(station);
        var dst = uiLangName();
        if (dst === src) dst = src === 'Chinese' ? 'English' : 'Chinese';
        return { src: src, dst: dst };
    }

    /** 个别台主播放是 MP3（无分片序号，无法对齐），但它有同一路的 HLS 变体。
     *  BBC World Service 主条目(232342)就是 MP3，HLS 128k 变体与它同播。
     *  用户开字幕时切到 HLS 变体，音字才能对齐；播放失败则回退原 MP3。 */
    // 每日额度（白名单已于 2026-11-24 去掉，直连流不再按台拦截）
    var DAILY_LIMIT_MIN = 60;       // 每人每天字幕时长上限（分钟）
    /**
     * VIP 免费体验字幕：**首次开启后 72 小时内不限时长**（用户 2026-11-24 定）。
     *
     * 与旧实现的区别：旧的是「累计 15 分钟」，说话断断续续也算时长，
     * 用户看不懂「3 天」这种说法。改成时间窗口后，用户只需知道
     * 「点开后 3 天内随便用」，提示一目了然。
     */
    var TRIAL_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;   // 3 天 = 72 小时
    var TRIAL_KEY = 'br_sub_trial_start';            // 存首次开启的时间戳（ms）
    var QUOTA_KEY = 'br_sub_quota';

    var HLS_PREFER = {
        '232342': 'http://as-hls-ww-live.akamaized.net/pool_87948813/live/ww/bbc_world_service/bbc_world_service.isml/bbc_world_service-audio%3d96000.norewind.m3u8'
    };
    function hlsPrefer(station) {
        return (station && HLS_PREFER[String(station.id)]) || '';
    }

    /** API 基址：APK 的 WebView origin 是 https://localhost，相对路径会打到本地壳，
     *  必须用 getApiUrl() 的绝对地址（沙箱/生产由构建时域名改写决定）。 */
    function apiBase() {
        try {
            var b = (typeof window.getApiUrl === 'function') ? String(window.getApiUrl('') || '') : '';
            if (b) return b.replace(/\/v1\/?$/, '/v2');
        } catch (e) { /* fallthrough */ }
        return '/api/v2';
    }

    function token() { try { return localStorage.getItem('brUserToken') || ''; } catch (e) { return ''; } }
    function deviceId() {
        try { return (typeof window.getOrCreateDeviceId === 'function' && window.getOrCreateDeviceId()) || ''; } catch (e) { return ''; }
    }
    function loggedIn() { return !!token(); }

    function platform() {
        try {
            if (window.Entitlement && typeof window.Entitlement.platform === 'function') return window.Entitlement.platform();
        } catch (e) { /* ignore */ }
        return 'web';
    }
    /** 能否在端内购买：iOS 与 Google Play 版一律不显示（商店规则） */
    function canBuy() {
        if (window.BR_PLAY_BUILD) return false;
        return platform() !== 'ios';
    }

    function testFlag() {
        try {
            // 1688：测试后门（?sub=1 与 localStorage 标记）仅限沙箱域 dev.breezeradio.com.cn。
            // 生产域（breezeradio.com.cn，非 dev 前缀）一律不认，强制走 /subtitle/status 的
            // 账号级校验——此前生产也认 localStorage['br_svip_subtitle_entitled']，等于任何人在
            // 控制台 setItem 一下即可白嫖字幕（user 3 实测：无 subtitle 订单仍见字幕，即此残留）。
            var host = String(location.hostname || '').toLowerCase();
            var isSandbox = host === 'dev.breezeradio.com.cn' || /(^|\.)dev\.breezeradio\.com\.cn$/.test(host);
            if (!isSandbox) return false;
            if (new URLSearchParams(location.search).get('sub') === '1') return true;
            return localStorage.getItem('br_svip_subtitle_entitled') === '1';
        } catch (e) { return false; }
    }

    /** 同步读缓存值；未知时返回 null（由 loadStatus 刷新） */
    function isEntitled() {
        if (testFlag()) return true;
        return st.entitled;
    }

    function loadStatus(cb) {
        if (testFlag()) { st.entitled = true; if (cb) cb(true); return; }
        if (!loggedIn()) { st.entitled = false; if (cb) cb(false); return; }
        fetch(apiBase() + '/subtitle/status', { headers: { Authorization: 'Bearer ' + token() } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) { st.entitled = !!(j && j.active); if (cb) cb(st.entitled); })
            .catch(function () { st.entitled = false; if (cb) cb(false); });
    }

    // ---------- 当前电台 / HLS 实例 ----------
    function currentStation() {
        var BR = window.__BR || {};
        return BR._currentPlayingStation || null;
    }

    function audioEl() { return document.getElementById('audioPlayer'); }

    function hlsRef() {
        var a = audioEl();
        return (a && a._hls) || null;
    }

    /** APK 用 ExoPlayer 播（没有 hls.js）：只要原生桥在、且在播，就算可用 */
    function nativePlayer() {
        if (hlsRef()) return null;
        var rp = window.RadioPlayer;
        return (rp && typeof rp.isPlaying === 'function') ? rp : null;
    }

    function isPlayingNow() {
        var np = nativePlayer();
        if (np) { try { return !!np.isPlaying(); } catch (e) { return false; } }
        var a = audioEl();
        return !!(a && !a.paused);
    }

    /** 字幕 Worker 要的是「原始 HLS 地址」：优先 url_resolved/url 里的 .m3u8，
     *  因为 resolveStreamUrl 在 https 页面里会把 http 流改写成 /proxy/audio 代理地址，
     *  那个地址 Worker 拉不了、也不是播放列表本身。 */
    function streamUrl(station) {
        if (!station) return '';
        var raw = station.url_resolved || station.url || '';
        if (/\.m3u8/i.test(raw)) return raw;
        var pref = hlsPrefer(station);
        if (pref) return pref;
        try { return (window.resolveStreamUrl && window.resolveStreamUrl(station)) || ''; } catch (e) { return ''; }
    }

    /** 播放位置所在的分片（按 audio.currentTime 在 frag list 里定位）。
     *  不能用 hls.fragPlaying —— 部分流它为空/滞后；更不能用播放列表最后一片
     *  （那是直播边缘，会比声音早十几秒，正是「字幕领先」的来源）。 */
    function fragAtPlayback() {
        var h = hlsRef();
        var a = audioEl();
        if (!h || !a) return null;
        try {
            var d = h.latestLevelDetails;
            if (d && d.fragments && d.fragments.length) {
                var t = a.currentTime;
                for (var i = 0; i < d.fragments.length; i++) {
                    var f = d.fragments[i];
                    if (t >= f.start && t < f.start + f.duration) return f;
                }
                if (t < d.fragments[0].start) return d.fragments[0];
                // 播放位置已越过当前已知窗口末尾（level details 还没刷新）：
                // 先返回最后一片保持轮询，刷新后自然纠正。
                // 否则这里返回 null → poll 直接 return → 字幕「一阵子后不再更新」。
                return d.fragments[d.fragments.length - 1];
            }
            var fp = h.fragPlaying;
            if (fp && typeof fp.sn === 'number') return fp;
        } catch (e) { /* ignore */ }
        return null;
    }

    /** 当前播放位置对应的分片序号（多级回退，保证「永远有 sn 可轮询」）：
     *  ① 用 latestLevelDetails.fragments 按 currentTime 精确定位；
     *  ② 定位不到（details 未刷新/为空）→ 用 hls.js 的 latency 与最近一次
     *     latest_sn 反推（sn ≈ latest_sn − latency/分片时长）；
     *  ③ fragPlaying；
     *  ④ 上一次的值。
     *  live 模式（MP3/AAC 直连流）：墙钟窗口序号 = floor((now - lagMs) / LIVE_WINDOW_S)，
     *  lagMs = 播放器落后直播边缘（buffered.end - currentTime + 流传输延迟 1s）。 */
    function currentSn() {
        if (st.mode === 'live') return liveSn();
        var f = fragAtPlayback();
        if (f && typeof f.sn === 'number') {
            // 自校准：播放位置与直播边缘差几个分片（hls.js 默认 3）。
            // 之后即使拿不到 frag list，也能按这个偏移反推当前 sn。
            if (st.latestSn && f.sn <= st.latestSn) st.snOffset = st.latestSn - f.sn;
            return f.sn;
        }
        if (st.latestSn) {
            var np = nativePlayer();
            if (np) {
                try {
                    var pos = (typeof np.getPlaybackPositionMs === 'function') ? Number(np.getPlaybackPositionMs()) : -1;
                    var dur = (typeof np.getPlaybackDurationMs === 'function') ? Number(np.getPlaybackDurationMs()) : -1;
                    if (pos >= 0 && dur > pos) {
                        var latSec = (dur - pos) / 1000;   // ExoPlayer：直播窗口剩余时长 ≈ 落后直播边缘
                        return Math.max(1, st.latestSn - Math.round(latSec / (st.avgDur || 6.4)));
                    }
                } catch (e) { /* 老 APK 没有这两个方法 → 走默认偏移 */ }
            }
            return Math.max(1, st.latestSn - (st.snOffset || 3));
        }
        var h = hlsRef();
        if (h && h.fragPlaying && typeof h.fragPlaying.sn === 'number') return h.fragPlaying.sn;
        return st.lastSn || 0;
    }

    /** live 模式 sn = 墙钟窗口序号（LIVE_WINDOW_S 对齐 Worker 侧窗口）：
     *  客户端播放进度落后直播边缘 = buffered.end - currentTime + 流传输延迟(~1s)；
     *  对应窗口 = floor((现在 − lagMs) / LIVE_WINDOW_S)，与 Worker 抓「现在」的
     *  音频编号一致。 */
    function liveSn() {
        var WIN = (st.avgDur && st.avgDur > 0) ? st.avgDur : 5; // 跟 Worker 返回的窗口长度（原硬编码 8）
        var a = audioEl();
        var lagMs = 1000; // 流传输延迟保底
        if (a && a.buffered && a.buffered.length) {
            var end = a.buffered.end(a.buffered.length - 1);
            var pos = a.currentTime || 0;
            lagMs = Math.max(500, (end - pos) * 1000 + 500);
        }
        return Math.max(1, Math.floor((Date.now() - lagMs) / 1000 / WIN));
    }

    /** 字幕相对分片起点延后多少毫秒再上屏。
     *  一段 6.4s 音频的整段文字如果一进分片就显示，会比真正说到那句话早最多几秒；
     *  默认 1200ms 作为折中，可在控制台 BRSubtitle.setLeadMs(ms) 调。 */
    var LEAD_MS = 0;
    try { var _lm = Number(localStorage.getItem('br_sub_lead_ms')); if (_lm > 0) LEAD_MS = _lm; } catch (e) { /* ignore */ }

    // ---------- UI ----------
    function pureBox() {
        var b = document.getElementById('plSubbox');
        return (b && document.getElementById('plCcBtn')) ? b : null;
    }

    function ensureUi() {
        var box = pureBox();
        if (box) {
            var cc = document.getElementById('plCcBtn');
            if (!cc.dataset.brWired) {
                cc.dataset.brWired = '1';
                cc.addEventListener('click', toggle);
            }
            // 字幕入口只在极简播放页内；旧版浮动按钮一律移除
            var fb = document.getElementById('brSubBtn');
            if (fb) fb.remove();
            return;
        }
        // 极简页还没创建时：不要注入任何浮动入口（用户反馈迷你栏上方多一个 CC）
        if (!document.getElementById('brSubOverlay')) {
            var o = document.createElement('div');
            o.id = 'brSubOverlay';
            o.className = 'br-sub-overlay';
            o.innerHTML = '<div class="br-sub-trans"></div><div class="br-sub-orig"></div>';
            document.body.appendChild(o);
        }
    }

    function showOverlay(trans, orig) {
        // 原文在上、译文在下（2026-11-24 用户指定）；各限 1 行 → 合计 2 行。
        // 只有原文（interim 阶段）时留在原文字幕位，不要顶到译文行。
        var tEl = document.getElementById('plSubTrans');
        var oEl = document.getElementById('plSubOrig');
        if (tEl) { tEl.textContent = trans || ''; if (oEl) oEl.textContent = orig || ''; return; }
        var o = document.getElementById('brSubOverlay');
        if (!o) return;
        o.querySelector('.br-sub-trans').textContent = trans || '';
        o.querySelector('.br-sub-orig').textContent = orig || '';
        o.classList.add('br-sub-visible');
    }

    function hideOverlay() {
        var tEl = document.getElementById('plSubTrans');
        if (tEl) { tEl.textContent = ''; var oEl = document.getElementById('plSubOrig'); if (oEl) oEl.textContent = ''; }
        // 兜底浮层也要清空文本：只去掉 visible 类的话，下次显示会先闪上一句旧字幕
        var o = document.getElementById('brSubOverlay');
        if (o) {
            o.classList.remove('br-sub-visible');
            var tt = o.querySelector('.br-sub-trans');
            var oo = o.querySelector('.br-sub-orig');
            if (tt) tt.textContent = '';
            if (oo) oo.textContent = '';
        }
    }

    function setBtnState(on) {
        var cc = document.getElementById('plCcBtn');
        if (cc) cc.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    // ==================== 端侧字幕（LiteRT，2026-11-24）====================
    // 原生桥 window.BRLocalSubtitle 由 LocalSubtitleBridge 注入（仅 Android App）。
    // 链路：ExoPlayer PCM tap → LiteRT Whisper-Tiny 端侧识别（模型首次点 CC 按需下载，
    // 不进 APK）→ 原文回调；译文走云端 /api/v2/translate（Agnes 故障自动切 DeepSeek，
    // 云端全挂时端侧直接显示原文）。无桥或 isSupported()=false → 走原云端字幕流程。
    function localBridge() {
        return (typeof window !== 'undefined' && window.BRLocalSubtitle) ? window.BRLocalSubtitle : null;
    }

    /**
     * 端侧字幕当前只支持英语源（用户 2026-11-24 决定：先不做中文）。
     *
     * 技术原因：Whisper-Tiny 的解码器固定 <|en|> 前缀，只有英语词表。
     * 中文/日韩等语音会被强行转成英文乱码（真机实测：中文台输出
     * "(speaking in foreign language)"、"Beijing's largest public..."），
     * 再翻译也毫无意义。要支持中文需换 Qwen3-ASR（960MB，30 语言 + 22 方言）。
     *
     * 所以非英语电台**不给端侧字幕入口**，回落到云端字幕（SVIP）。
     * 将来接入多语言模型时，把这里改成 return true（或按模型能力判断）。
     */
    function localSupportsStation(station) {
        var tag = langOf(station);
        return tag === 'en';
    }

    function localSupported() {
        var b = localBridge();
        if (!b || typeof b.isSupported !== 'function') return false;
        try { return !!b.isSupported(); } catch (e) { return false; }
    }

    function toggleLocal() {
        if (st.localMode && st.on) {
            stopLocal(true);
            return;
        }
        var station = currentStation();
        if (!station) return;
        // 兜底（防绕过）：英语模型不能用于非英语台，否则只会产出英文乱码。
        // 这里是最后一道闸，即使别的路径误调进来也不会启动。
        if (!localSupportsStation(station)) {
            toast(t('subtitleLocalEnglishOnly', '端侧字幕目前仅支持英语电台'), 'info', 3000);
            return;
        }
        // 权益闸门（方案 A）：端侧字幕同属 SVIP 权益。
        // 试用模式(st.trialMode)由 toggle 放行；这里拦的是绕过 toggle 的调用。
        if (!st.trialMode && isEntitled() !== true) {
            toast(t('subtitleNeedSvip', '字幕为 SVIP 权益，请先开通'), 'info', 3000);
            return;
        }
        st.on = true;
        st.localMode = true;
        st.stationId = station.id;
        _localFallbackToasted = false;
        setBtnState(true);
        // 权益计量（方案 A）：端侧同样消耗试用额度/日额度，否则 VIP 试用端侧
        // 等于无限免费（tick 原先只在云端 start() 里启动，端侧漏了）。
        loadQuota();
        loadTrial();
        stopTimers();
        st.lastTickAt = Date.now();
        st.tickTimer = setInterval(tick, TICK_MS);
        startVisWatch();
        // 刻意不显示任何占位文字：字幕行只留给真实字幕（用户明确要求不要占位）。
        // 模型下载有 downloading 状态自带进度提示，首次加载的几秒保持空白即可。
        hideOverlay();
        try { localBridge().start(langOf(station), targetLangOf()); } catch (e) {
            toast(t('subtitleLocalFail', '端侧字幕启动失败'), 'error', 3000);
            stopLocal(false);
        }
    }

    // ===== 极简播放页不在前端 → 字幕暂停（用户 2026-11-24 指定）=====
    /**
     * 极简播放页是否真的"在前端"（用户能看见）。
     *
     * 为什么不能只用 PureListen.isOpen()：
     *   · 内嵌分栏态（右栏）下 close() 会提前 return，state.open 一直是 true，
     *     但用户点了右栏 × 收起后页面其实已不可见；
     *   · 页面用 opacity 过渡显隐（.pl-view 未激活时 opacity:0，仍在布局里），
     *     所以 getBoundingClientRect 始终有面积，只能靠 computed opacity 判断。
     * 另外 App 切到后台（document.hidden）也算"不在前端"。
     */
    function minimalPageInFront() {
        try {
            if (document.hidden) return false;
            if (document.visibilityState && document.visibilityState !== 'visible') return false;
            var root = document.getElementById('pureListenView');
            if (!root) return false;
            // 分栏内嵌：必须有 br-main-split 才算真的显示在右栏
            var embed = root.classList.contains('pl-embed')
                && document.documentElement.classList.contains('br-main-split');
            var PL = window.PureListen;
            var open = !!(PL && typeof PL.isOpen === 'function' && PL.isOpen());
            if (!open && !embed) return false;
            var op = parseFloat(getComputedStyle(root).opacity);
            if (!isNaN(op) && op <= 0.02) return false;   // 透明 = 不可见（含关闭动画结束）
            return true;
        } catch (e) {
            // 判断异常时按"可见"处理，绝不因此误停用户的字幕
            return true;
        }
    }

    var VIS_CHECK_MS = 800;
    var _visTimer = null;
    var _pausedByHidden = null;    // 非空 = 本轮是被可见性守卫暂停的（记住原模式以便恢复）
    var _pausingByWatcher = false; // 区分"守卫暂停"与"用户主动关闭"

    function startVisWatch() {
        if (_visTimer) return;
        _visTimer = setInterval(checkVisibility, VIS_CHECK_MS);
    }
    function stopVisWatch() {
        if (_visTimer) { clearInterval(_visTimer); _visTimer = null; }
    }

    function checkVisibility() {
        var front = minimalPageInFront();
        if (!front && st.on) {
            // 离开前记得原模式，回来时按原样恢复
            _pausedByHidden = { local: st.localMode, trial: st.trialMode };
            st.trialMode = false;               // 避免恢复时被当成新试用
            _pausingByWatcher = true;
            try {
                if (st.localMode) stopLocal(false); else stop(false);
            } finally {
                _pausingByWatcher = false;
            }
            // stop/stopLocal 内部会 stopVisWatch()，但"守卫暂停"必须保留巡检，
            // 否则没有人负责发现用户回到了前端 → 字幕永远不恢复（真机踩到）。
            startVisWatch();
            return;
        }
        if (front && !st.on && _pausedByHidden) {
            var m = _pausedByHidden;
            _pausedByHidden = null;
            // 恢复前重判权益/试用：离开期间可能已到期
            if (m.local) {
                if (localSupportsStation(currentStation())) {
                    if (m.trial) {
                        if (trialLeft()) { st.trialMode = true; toggleLocal(); }
                    } else if (isEntitled() === true) {
                        toggleLocal();
                    }
                }
            } else if (isEntitled() === true) {
                start();
            }
        }
    }

    function stopLocal(notify) {
        if (_resumeTimer) { clearTimeout(_resumeTimer); _resumeTimer = null; }
        if (st.tickTimer) { clearInterval(st.tickTimer); st.tickTimer = null; }
        stopVisWatch();
        // 用户主动关闭 → 不要在他回来时自动恢复
        if (!_pausingByWatcher) _pausedByHidden = null;
        st.on = false;
        st.localMode = false;
        st.localTrans = '';
        st.localOrig = '';
        setBtnState(false);
        hideOverlay();
        try { if (localBridge()) localBridge().stop(); } catch (e) { /* ignore */ }
        if (notify) toast(t('subtitleOff', '字幕已关闭'), 'info', 1600);
    }

    // 原生 ensureReady 完成 → 开始采集 + 流式识别
    var _localFallbackToasted = false;
    // 换台后自动重启字幕的定时器。
    // 注意：那 6 秒的"音频延后"由原生 DelayAudioProcessor 完成（新台先静音攒缓冲，
    // 6 秒后音频与字幕一起出来）。前端只等播放器落定（几百毫秒）就立刻拉起字幕，
    // 不能在这里再等 6 秒，否则变成双重延迟。
    var _resumeTimer = null;
    var RESUME_DELAY_MS = 700;

    function scheduleResumeAfterSwitch() {
        if (_resumeTimer) clearTimeout(_resumeTimer);
        _resumeTimer = setTimeout(function () {
            _resumeTimer = null;
            var station = currentStation();
            if (!station || st.on) return;
            // 换成非英语台时不再自动拉起端侧字幕（会出英文乱码），直接放弃
            if (!localSupported() || !localSupportsStation(station)) return;
            // 新台已起播才算数；没播起来就再等一轮
            if (!isPlayingNow()) { scheduleResumeAfterSwitch(); return; }
            toggleLocal();
        }, RESUME_DELAY_MS);
    }
    window._onBRLocalSubtitleState = function (d) {
        var s = (d && d.state) || '';
        if (!st.localMode) return;
        if (s === 'ready') {
            try { if (localBridge()) localBridge().begin(); } catch (e) { /* ignore */ }
        } else if (s === 'unsupported-lang') {
            // 原生闸门拒绝：当前模型只支持英语
            toast(t('subtitleLocalEnglishOnly', '端侧字幕目前仅支持英语电台'), 'info', 3000);
            stopLocal(false);
        } else if (s === 'unsupported' || s === 'error') {
            toast(t('subtitleLocalUnsupported', '本设备暂不支持端侧字幕'), 'info', 4000);
            stopLocal(false);
        } else if (s === 'active') {
            // 渐进对齐：不动音频，字幕 10 秒内自动收敛。
            // 这里刻意不显示任何占位文字——任何浮层/提示都会盖住真实字幕位，
            // 反而让人以为字幕卡住了。字幕区保持空白直到第一句出来。
        } else if (s === 'downloading') {
            var pct = (d && d.detail) ? (' ' + d.detail + '%') : '';
            showOverlay('', t('subtitleLocalDownloading', '端侧字幕模型下载中…') + pct);
        } else if (s === 'translate-fallback') {
            // 云端翻译（Agnes→DeepSeek）全挂 → 端侧显示原文，仅提示一次避免刷屏
            if (!_localFallbackToasted) {
                _localFallbackToasted = true;
                toast(t('subtitleLocalTranslateFallback', '翻译服务暂不可用，已显示原文'), 'info', 2500);
            }
        }
    };

    window._onBRLocalSubtitleOriginal = function (d) {
        if (!st.localMode || !st.on) return;
        // 原文放第二行（小字），译文放第一行（大字）；当前只有原文时先顶上
        st.localOrig = (d && d.text) || '';
        showOverlay(st.localTrans || '', st.localOrig);
    };

    window._onBRLocalSubtitleTranslated = function (d) {
        if (!st.localMode || !st.on) return;
        st.localTrans = (d && d.text) || '';
        showOverlay(st.localTrans, st.localOrig || '');
    };

    window._onBRLocalSubtitleError = function (d) {
        if (!st.localMode || !st.on) return;
        var msg = (d && d.message) || '';
        showOverlay('', t('subtitleLocalErrInline', '端侧字幕出错：') + msg.slice(0, 60));
    };

    /**
     * 译文字幕的目标语言 = 当前界面语言（用户 2026-11-24 指定）。
     * 中文界面 → zh-CN；英文界面 → en-US。
     * 若电台语言与界面语言相同（英语台 + 英文界面），原生侧会自动跳过翻译，
     * 只显示原文那一行，不会做无意义的"英译英"。
     */
    function targetLangOf() {
        var ui = '';
        try { ui = (typeof window.getLanguage === 'function') ? window.getLanguage() : ''; } catch (e) { ui = ''; }
        if (!ui) ui = (document.documentElement.lang || 'zh');
        ui = String(ui).toLowerCase();
        return ui.indexOf('en') === 0 ? 'en-US' : 'zh-CN';
    }

    /**
     * 电台语言 → BCP-47 标签（字幕识别源语言）。
     *
     * 注意：stations 数据里的 language 字段是**完整语言名**（Chinese / French /
     * German / Italian / Dutch / Spanish / Arabic / Hindi…），也有少量小写变体和
     * 语言码（chinese / zh / nl / it），还可能出现 "English,Filipino" 这种多值。
     * 旧实现只按 zh / ja / fr 前缀匹配 → Chinese 被当成英文，
     * German / Italian / Dutch / Spanish / Arabic / Hindi 全部落到英文，
     * 导致识别源语言与翻译方向都错（2026-11-24 修真）。
     */
    var LANG_TAG = {
        chinese: 'zh-CN', zh: 'zh-CN', cmn: 'zh-CN', mandarin: 'zh-CN',
        english: 'en', en: 'en',
        japanese: 'ja-JP', ja: 'ja-JP',
        korean: 'ko-KR', ko: 'ko-KR',
        french: 'fr-FR', fr: 'fr-FR',
        german: 'de-DE', de: 'de-DE',
        spanish: 'es-ES', es: 'es-ES',
        italian: 'it-IT', it: 'it-IT',
        dutch: 'nl-NL', nl: 'nl-NL',
        portuguese: 'pt-PT', pt: 'pt-PT',
        russian: 'ru-RU', ru: 'ru-RU',
        arabic: 'ar', ar: 'ar',
        hindi: 'hi', hi: 'hi',
        turkish: 'tr-TR', tr: 'tr-TR',
        polish: 'pl-PL', pl: 'pl-PL',
        swedish: 'sv-SE', sv: 'sv-SE',
        norwegian: 'no', no: 'no',
        danish: 'da-DK', da: 'da-DK',
        finnish: 'fi-FI', fi: 'fi-FI',
        greek: 'el-GR', el: 'el-GR',
        hebrew: 'he', he: 'he',
        thai: 'th-TH', th: 'th-TH',
        vietnamese: 'vi-VN', vi: 'vi-VN',
        indonesian: 'id-ID', id: 'id-ID',
        malay: 'ms-MY', ms: 'ms-MY',
        filipino: 'fil-PH', tagalog: 'fil-PH',
        ukrainian: 'uk-UA', uk: 'uk-UA',
        czech: 'cs-CZ', cs: 'cs-CZ',
        hungarian: 'hu-HU', hu: 'hu-HU',
        romanian: 'ro-RO', ro: 'ro-RO'
    };

    function langOf(station) {
        var raw = String((station && station.language) || 'en').toLowerCase().trim();
        // 多值如 "English,Filipino" 取第一个
        var first = raw.split(/[,;/|]/)[0].trim();
        if (LANG_TAG[first]) return LANG_TAG[first];
        // 已经是 BCP-47（zh-cn / en-us）→ 用主语言子标签再查一次
        var base = first.split('-')[0];
        if (LANG_TAG[base]) return LANG_TAG[base];
        return 'en';
    }

    // ---------- 主流程 ----------
    function toggle() {
        ensureUi();
        // 字幕只对英语台开放（用户 2026-11-24 明确要求）。
        // 非英语台：无论端侧还是云端一律不提供字幕，直接提示并退出。
        // （端侧 Whisper 只有英语词表；云端字幕目前也只覆盖英语音源。
        //   按钮本身已隐藏，这里是防绕过/防旧状态残留的最后一道闸。）
        if (!localSupportsStation(currentStation())) {
            toast(t('subtitleLocalEnglishOnly', '字幕目前仅支持英语电台'), 'info', 3000);
            return;
        }
        // 英语台：端侧优先执行（识别在本机，不走网络、不耗服务器），
        // 但**权益与云端一致**：字幕是 SVIP 权益（用户 2026-11-24 定方案 A）。
        // 端侧只是把"算力"放在手机上，并不改变"是否付费"这件事。
        if (localSupported()) {
            if (isEntitled() === true) { toggleLocal(); return; }
            if (isEntitled() === false) {
                // VIP 非 SVIP：给试用额度（与云端一致）
                if (isVip() && trialLeft()) {
                    st.trialMode = true;
                    startTrialIfNeeded();          // 记下首次开启时刻（72 小时窗口起点）
                    toggleLocal();
                    toast(trialStartMsg(), 'info', 5000);
                    return;
                }
                askPurchase();
                return;
            }
            // 权益状态未知：先查再决定
            loadStatus(function (ok) {
                if (ok) { toggleLocal(); return; }
                if (isVip() && trialLeft()) {
                    st.trialMode = true;
                    startTrialIfNeeded();          // 记下首次开启时刻（72 小时窗口起点）
                    toggleLocal();
                    toast(trialStartMsg(), 'info', 5000);
                    return;
                }
                askPurchase();
            });
            return;
        }
        if (st.on) { stop(true); return; }
        if (isEntitled() === true) { start(); return; }
        if (isEntitled() === false) {
            // VIP 非 SVIP：给 30 分钟试用额度
            if (isVip() && trialLeft()) {
                st.trialMode = true;
                startTrialIfNeeded();
                start();
                toast(trialStartMsg(), 'info', 5000);
                return;
            }
            askPurchase();
            return;
        }
        loadStatus(function (ok) {
            if (ok) { start(); return; }
            if (isVip() && trialLeft()) {
                st.trialMode = true;
                startTrialIfNeeded();
                start();
                toast(trialStartMsg(), 'info', 5000);
                return;
            }
            askPurchase();
        });
    }

    function askPurchase() {
        if (!loggedIn()) { toast(t('subtitleNeedLogin', '请先登录后再开通字幕 SVIP'), 'info', 3000); return; }
        if (!canBuy()) { toast(t('subtitleWebOnly', '字幕 SVIP 请在网站开通'), 'info', 3000); return; }
        openPurchase();
    }

    function start() {
        var station = currentStation();
        if (!station) return;
        var rawUrl = station.url_resolved || station.url || '';
        var pref = hlsPrefer(station);
        // MP3 主条目 + 有 HLS 变体：先切到 HLS 变体（同一路节目），否则没法对齐
        if (!/\.m3u8/i.test(rawUrl) && pref && !st.switchedToHls) {
            switchToHlsThenStart(station, pref, rawUrl);
            return;
        }
        var url = streamUrl(station);
        var isHls = /\.m3u8/i.test(url);
        // live 模式：非 HLS（MP3/AAC 直连流）走墙钟窗口对齐
        st.mode = isHls ? 'hls' : 'live';
        if (isHls) {
            if (!hlsRef() && !nativePlayer()) { toast(t('subtitleUnsupported', '该电台暂不支持字幕')); return; }
        } else {
            if (st.mode === 'live' && !isPlayingNow()) { toast(t('subtitleUnsupported', '该电台暂不支持字幕')); return; }
        }

        loadQuota();
        loadTrial();
        if (st.usedSec >= DAILY_LIMIT_MIN * 60) {
            toast(t('subtitleQuotaOut', '今日字幕额度已用完，明天再来'), 'info', 3000);
            return;
        }
        st.on = true;
        st.stationId = station.id;
        st.url = url;
        st.pending = [];
        st.shownSn = 0;
        st.shown = null;
        st.failures = 0;
        st.latestSn = 0;
        st.lastSn = 0;
        // HLS 低延迟：字幕开启时播放器贴近直播边缘（3→1 个分片），关闭字幕时恢复。
        // 代价：弱网抗抖动缓冲变浅（约 13s → 7s），换字幕延迟 19s → ~10s。
        if (isHls) applyHlsLowLatency(true);
        setBtnState(true);
        showOverlay(t('subtitleLoading', '字幕加载中…'), '');
        stopTimers();
        st.lastTickAt = Date.now();
        st.pollTimer = setInterval(poll, POLL_MS);
        st.tickTimer = setInterval(tick, TICK_MS);
        startVisWatch();
        poll();
    }

    /** 字幕开启/关闭时调整 hls.js 直播同步深度（默认 3 个分片 ≈ 19s 落后）。
     *  开字幕：liveSyncDurationCount=1（≈ 6.4s 落后），字幕首字延迟大幅下降；
     *  关字幕：恢复默认 3（弱网抗抖动缓冲）。运行时改 config 即可，hls.js 的
     *  latencyController 每个 level update 会重新计算 liveSyncPosition。 */
    function applyHlsLowLatency(on) {
        var h = hlsRef();
        if (!h || !h.config) return;
        try {
            h.config.liveSyncDurationCount = on ? 1 : 3;
            if (on) {
                // 立即贴近边缘：seek 到新的 liveSyncPosition（hls.js 的
                // synchronizeToLiveEdge 会在下一个 tick 自动执行，这里主动触发一次）
                var pos = h.liveSyncPosition;
                var a = audioEl();
                if (a && pos > 0 && Math.abs(a.currentTime - pos) > 3) {
                    a.currentTime = pos;
                }
            }
        } catch (e) { /* 老版本 hls.js 无该参数 → 静默 */ }
    }

    /** 切到同台的 HLS 变体，等 hls.js/原生就绪后再开字幕；失败回退原地址。 */
    function switchToHlsThenStart(station, hlsUrl, originalUrl) {
        if (st.switching) return;
        st.switching = true;
        st.hlsTargetUrl = hlsUrl;   // 记住「这是我们自己切的」，poll 别把它当用户换台
        window.__BR = window.__BR || {};
        window.__BR._subtitleSwitching = true;
        try {
            if (typeof window.playStationByUrl === 'function') {
                window.playStationByUrl(hlsUrl, station.name || '', station.favicon || '', station.id, {});
            }
        } catch (e) { /* ignore */ }
        var tries = 0;
        var timer = setInterval(function () {
            tries++;
            if (hlsRef() || (nativePlayer() && tries >= 4)) {
                clearInterval(timer);
                st.switching = false;
                window.__BR._subtitleSwitching = false;
                st.switchedToHls = true;
                start();
                return;
            }
            if (tries >= 20) {
                clearInterval(timer);
                st.switching = false;
                window.__BR._subtitleSwitching = false;
                toast(t('subtitleUnsupported', '该电台暂不支持字幕'));
                try {
                    if (typeof window.playStationByUrl === 'function') {
                        window.playStationByUrl(originalUrl, station.name || '', station.favicon || '', station.id, {});
                    }
                } catch (e) { /* ignore */ }
            }
        }, 500);
    }

    function stop(notify) {
        // 端侧字幕：走本地清理（停原生采集 + 清双行缓存）
        if (st.localMode) { stopLocal(notify); return; }
        st.on = false;
        st.lastTickAt = 0;
        saveQuota();
        stopTimers();
        stopVisWatch();
        if (!_pausingByWatcher) _pausedByHidden = null;
        st.pending = [];
        st.mode = '';
        // 恢复播放器默认缓冲深度（弱网抗抖动）
        applyHlsLowLatency(false);
        setBtnState(false);
        hideOverlay();
        if (notify) toast(t('subtitleOff', '字幕已关闭'), 'info', 1600);
    }

    function stopTimers() {
        if (st.pollTimer) { clearInterval(st.pollTimer); st.pollTimer = null; }
        if (st.tickTimer) { clearInterval(st.tickTimer); st.tickTimer = null; }
    }

    function poll() {
        if (!st.on) return;
        var snap = currentStation();
        if (!snap) {
            // 切 HLS 变体时播放器会短暂清空当前台，别立刻判死
            st.missCount = (st.missCount || 0) + 1;
            if (st.missCount >= 5) stop(false);
            return;
        }
        st.missCount = 0;
        if (snap.id !== st.stationId) {
            var nu2 = streamUrl(snap);
            var ours = st.switching || (st.hlsTargetUrl && nu2 === st.hlsTargetUrl);
            if (ours) {
                // 这是我们自己把 BBC 这类 MP3 台切到 HLS 变体，不算用户换台：原地换绑继续
                st.stationId = snap.id;
                st.url = nu2;
                st.mode = /\.m3u8/i.test(nu2) ? 'hls' : 'live';
                st.pending = [];
                st.shownSn = 0;
                return;
            }
            // 用户换台（用户 2026-11-24 指定）：端侧字幕模式下采集不断流，
            // 原生已通过 onStationChanged() 把音频源切到新电台，这里只需清屏。
            if (st.localMode) {
                st.stationId = snap.id;
                st.localTrans = '';
                st.localOrig = '';
                hideOverlay();
                // 换成非英语台：端侧（英语模型）识别不了，直接停掉，不产生乱码字幕
                if (!localSupportsStation(snap)) stop(false);
                return;
            }
            // 云端字幕模式：仍按原逻辑停止（依赖服务端按台取字幕）
            var wasOn = st.on;
            stop(false);
            if (wasOn) scheduleResumeAfterSwitch();
            return;
        }
        var sn = currentSn();
        if (!sn && st.probed) return;   // 已知 latest 却仍算不出 sn，等下一次
        st.lastSn = sn || st.lastSn;
        var lp = langPair(currentStation());
        var q = WORKER + '/api/subtitle?sn=' + sn + '&url=' + encodeURIComponent(st.url)
              + '&src=' + encodeURIComponent(lp.src) + '&dst=' + encodeURIComponent(lp.dst)
              + (st.mode === 'live' ? '&mode=live' : '')
              + (deviceId() ? '&dev=' + encodeURIComponent(deviceId()) : '');
        var reqUrl = st.url;
        fetch(q, { credentials: 'omit' })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (!st.on || reqUrl !== st.url) return;
                if (!j || !j.supported) {
                    if (j && j.reason === 'daily_quota') {
                        stop(false);
                        toast(t('subtitleQuotaOut', '今日字幕额度已用完，明天再来'), 'info', 3500);
                        return;
                    }
                    st.unsupported = (st.unsupported || 0) + 1;
                    if (st.unsupported >= 3) { stop(false); toast(t('subtitleUnsupported', '该电台暂不支持字幕')); }
                    return;
                }
                st.failures = 0;
                st.unsupported = 0;
                st.probed = true;
                if (j.latest_sn) st.latestSn = j.latest_sn;
                if (j.avg_duration_s) st.avgDur = j.avg_duration_s;
                var known = {};
                for (var i = 0; i < st.pending.length; i++) known[st.pending[i].sn] = 1;
                if (st.shown) known[st.shown.sn] = 1;
                (j.captions || []).forEach(function (c) {
                    if (c.sn > st.shownSn && !known[c.sn] && c.translation) st.pending.push(c);
                });
                st.pending.sort(function (a, b) { return a.sn - b.sn; });
            })
            .catch(function () {
                // 网络抖动不停用：继续按 2s 重试（此前 5 次失败就整体停掉，
                // 表现就是「字幕一阵子后消失、要重新点 CC」）
                st.failures++;
            });
    }

    /** 每 500ms：播放进度真的走到某段（并过 LEAD_MS）才上屏；
     *  字幕保持到下一句/暂停/关闭，不再「过一会儿自动消失」。 */
    function tick() {
        if (!st.on) return;
        var a = audioEl();
        if (!a) return;
        if (!isPlayingNow()) return; // 暂停不清屏，恢复后继续
        var now = Date.now();
        if (st.lastTickAt) {
            var delta = Math.min(2, (now - st.lastTickAt) / 1000);
            if (delta > 0) {
                st.usedSec += delta;

                // ① VIP 体验期：首次开启后 72 小时内**不限时长**（用户 2026-11-24 定）。
                //    只判断窗口是否到期，不再累计分钟数 —— 「3 天」对用户才说得清。
                if (st.trialMode && trialLeftMs() <= 0) {
                    st.trialMode = false;
                    saveQuota();
                    if (st.localMode) stopLocal(false); else stop(false);
                    try {
                        toast(t('subtitleTrialEnd',
                            'VIP 免费体验 3 天已结束。开通字幕 SVIP（¥10/月）可继续使用，SVIP 同时包含 VIP 全部权益'),
                            'info', 5000);
                    } catch (e) { /* ignore */ }
                    setTimeout(function () { try { askPurchase(); } catch (e) { /* ignore */ } }, 0);
                    return;
                }

                // ② 每日时长上限：只对**既没付费也不在体验期**的情况生效。
                //    付费 SVIP 与 VIP 体验期都不应被 60 分钟卡住（付了钱还限时不合理）。
                var quotaApplies = !st.trialMode && isEntitled() !== true;
                if (quotaApplies && st.usedSec >= DAILY_LIMIT_MIN * 60) {
                    saveQuota();
                    if (st.localMode) stopLocal(false); else stop(false);
                    toast(t('subtitleQuotaOut', '今日字幕额度已用完，明天再来'), 'info', 3500);
                    return;
                }
                if (Math.floor(st.usedSec) % 10 === 0) saveQuota();
            }
        }
        st.lastTickAt = now;
        var f = fragAtPlayback();
        var sn = currentSn();
        if (!sn) return;
        var t = a.currentTime;
        while (st.pending.length) {
            var c = st.pending[0];
            var due = f
                ? ((c.sn < f.sn) || (c.sn === f.sn && (t - f.start) * 1000 >= LEAD_MS))
                : (c.sn <= sn);
            if (!due) break;
            // 统一延后 LEAD_MS 再上屏：整段文字在分片一开始就显示，会比真正
            // 说到那句话早几秒（用户反馈「字幕领先」的主要残余来源）。
            if (!st.dueAt) st.dueAt = Date.now() + LEAD_MS;
            if (Date.now() < st.dueAt) break;
            st.dueAt = 0;
            st.pending.shift();
            // 落后超过 2 段的字幕直接丢弃，避免积压后一次性刷屏
            if (f && c.sn < f.sn - 2) continue;
            st.shown = c;
            st.shownSn = c.sn;
            st.shownAt = Date.now();
            showOverlay(c.translation, c.text);
        }
    }

    function _today() {
        var d = new Date();
        return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    }

    function isVip() {
        try { return !!(window.Entitlement && typeof window.Entitlement.isVip === 'function' && window.Entitlement.isVip()); }
        catch (e) { return false; }
    }
    /** 读取体验起始时间戳；0 表示还没用过体验 */
    function loadTrial() {
        try {
            var v = Number(localStorage.getItem(TRIAL_KEY) || 0) || 0;
            // 兼容旧值：以前存的是「已用秒数」（0~900），不是时间戳。
            // 时间戳必然 > 1e12，小于它的都视为旧数据，重置为未使用。
            st.trialStartAt = (v > 1e12) ? v : 0;
        } catch (e) { st.trialStartAt = 0; }
    }
    /** 记录体验开始（只在第一次开启字幕时写一次） */
    function startTrialIfNeeded() {
        if (st.trialStartAt) return;
        st.trialStartAt = Date.now();
        try { localStorage.setItem(TRIAL_KEY, String(st.trialStartAt)); } catch (e) { /* ignore */ }
    }
    /** 体验剩余毫秒数（未开始=满额；已过期=0） */
    function trialLeftMs() {
        if (!st.trialStartAt) return TRIAL_WINDOW_MS;
        return Math.max(0, TRIAL_WINDOW_MS - (Date.now() - st.trialStartAt));
    }
    /** 还剩几天（向上取整，用于提示文案） */
    function trialDaysLeft() {
        var ms = trialLeftMs();
        return ms <= 0 ? 0 : Math.ceil(ms / 86400000);
    }
    /** 是否还有体验额度（未用过 或 仍在 72 小时窗口内） */
    function trialLeft() { return trialLeftMs() > 0; }

    /**
     * 体验开始的提示（用户 2026-11-24 要求「提示要明确」）。
     *
     * 必须讲清三件事，否则用户不知道自己在用什么、还能用多久、之后要付多少：
     *   1. 这是 VIP 的免费体验，共 3 天（不是 15 分钟，也不是无限制）；
     *   2. 还剩几天；
     *   3. 体验结束后怎么办：字幕 SVIP ¥10/月，且**包含 VIP 全部权益**。
     */
    function trialStartMsg() {
        var d = trialDaysLeft();
        var v = d > 0 ? d : 3;   // 刚开启时窗口是满的，兜底显示 3
        return t('subtitleTrialStart3d',
            'VIP 可免费体验字幕 3 天（剩 {d} 天）。到期后需开通字幕 SVIP ¥10/月，SVIP 含 VIP 全部权益')
            .replace('{d}', v);
    }

    function loadQuota() {
        try {
            var o = JSON.parse(localStorage.getItem(QUOTA_KEY) || 'null');
            var today = _today();
            if (o && o.date === today) { st.usedSec = Number(o.sec) || 0; st.quotaDate = today; }
            else { st.usedSec = 0; st.quotaDate = today; }
        } catch (e) { st.usedSec = 0; st.quotaDate = _today(); }
    }
    function saveQuota() {
        try { localStorage.setItem(QUOTA_KEY, JSON.stringify({ date: st.quotaDate, sec: Math.round(st.usedSec) })); } catch (e) { /* ignore */ }
    }

    /** 当前台是否支持字幕：HLS（.m3u8 + hls.js 实例）或 live（MP3/AAC 直连流，播放中即可）。
     *  2026-11-24：去掉直连流的白名单门槛——成本已由 SVIP 权益 + 每日 60 分钟
     *  + 服务端 1h/设备额度兜住，白名单只会让用户点开新闻台却发现没字幕。 */
    function supportedStation() {
        var station = currentStation();
        if (!station) return false;
        var url = streamUrl(station);
        var isHls = /\.m3u8/i.test(url);
        if (isHls) {
            if (hlsPrefer(station) && !window.__BR._subtitleSwitching) return true;
            return !!(hlsRef() || nativePlayer());
        }
        // live 模式：直连流播放中即可（浏览器 audio 元素正在播）
        return isPlayingNow();
    }

    // ---------- 购买弹窗（¥10/月，手动续费）----------
    function openPurchase() {
        if (document.getElementById('brSubBuy')) return;
        var qr = '/assets/vip/wechat-qr.jpg';
        var wrap = document.createElement('div');
        wrap.id = 'brSubBuy';
        wrap.className = 'br-sub-buy';
        wrap.innerHTML =
            '<div class="br-sub-buy-card">' +
              '<div class="br-sub-buy-title">' + esc(t('subtitleBuyTitle', '字幕 SVIP · ¥10/月')) + '</div>' +
              '<div class="br-sub-buy-note">' + esc(t('subtitleBuyNote', '网站 / Android App 内开通，按月续费；不开通商店内购')) + '</div>' +
              '<img class="br-sub-buy-qr" alt="WeChat" src="' + qr + '">' +
              '<div class="br-sub-buy-price">' + esc(t('subtitleBuyPrice', '扫码支付 ¥10（备注里可写邮箱）')) + '</div>' +
              '<input class="br-sub-buy-email" id="brSubEmail" type="email" placeholder="' + esc(t('subtitleBuyEmail', '邮箱（用于开通通知，可选）')) + '">' +
              '<label class="br-sub-buy-file" for="brSubFile">' +
                '<span class="br-sub-buy-filetxt" id="brSubFileTxt">' + esc(t('subtitleBuyPick', '上传付款成功截图')) + '</span>' +
                '<input id="brSubFile" type="file" accept="image/*" hidden></label>' +
              '<img class="br-sub-buy-preview" id="brSubPreview" alt="" hidden>' +
              '<div class="br-sub-buy-actions">' +
                '<button type="button" class="br-sub-buy-cancel" id="brSubCancel">' + esc(t('cancel', '取消')) + '</button>' +
                '<button type="button" class="br-sub-buy-ok" id="brSubSubmit">' + esc(t('subtitleBuySubmit', '提交核验')) + '</button>' +
              '</div>' +
              '<div class="br-sub-buy-msg" id="brSubMsg"></div>' +
            '</div>';
        document.body.appendChild(wrap);
        var fileEl = wrap.querySelector('#brSubFile');
        var preview = wrap.querySelector('#brSubPreview');
        var txt = wrap.querySelector('#brSubFileTxt');
        fileEl.addEventListener('change', function () {
            var f = fileEl.files && fileEl.files[0];
            wrap.querySelector('.br-sub-buy-file').classList.toggle('has-file', !!f);
            if (!f) { txt.textContent = t('subtitleBuyPick', '上传付款成功截图'); preview.hidden = true; return; }
            txt.textContent = f.name;
            try {
                preview.src = URL.createObjectURL(f);
                preview.hidden = false;
            } catch (e) { preview.hidden = true; }
        });
        wrap.querySelector('#brSubCancel').onclick = function () { wrap.remove(); };
        wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.remove(); });
        wrap.querySelector('#brSubSubmit').onclick = function () { submitPurchase(wrap); };
    }

    function submitPurchase(wrap) {
        var fileEl = wrap.querySelector('#brSubFile');
        var msg = wrap.querySelector('#brSubMsg');
        var f = fileEl.files && fileEl.files[0];
        if (!f) { msg.textContent = t('subtitleBuyNeedShot', '请先上传付款成功截图'); return; }
        var fd = new FormData();
        fd.append('image', f);
        var email = (wrap.querySelector('#brSubEmail').value || '').trim();
        if (email) fd.append('email', email);
        msg.textContent = t('subtitleBuyChecking', '核验中…');
        fetch(apiBase() + '/subtitle/submit', { method: 'POST', headers: { Authorization: 'Bearer ' + token() }, body: fd })
            .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
            .then(function (res) {
                if (res.ok && res.j && res.j.active) {
                    st.entitled = true;
                    wrap.remove();
                    toast(t('subtitleBuyOk', '字幕 SVIP 已开通'), 'success', 3000);
                    // 开通后立刻用最佳路径起字幕：能力支持就走端侧（免费算力在本机），
                    // 否则走云端。原先无条件 start() 会让端侧设备白跑云端链路。
                    if (localSupported() && localSupportsStation(currentStation())) {
                        toggleLocal();
                    } else {
                        start();
                    }
                    return;
                }
                var d = res.j && (res.j.detail || res.j.message);
                msg.textContent = d || t('subtitleBuyFail', '核验未通过，请确认截图与金额');
            })
            .catch(function () { msg.textContent = t('subtitleBuyFail', '核验未通过，请稍后再试'); });
    }

    function esc(x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }

    // 初始化：注入 UI；只在「正在播 HLS 台」时显示按钮，
    // 避免首页悬浮无意义按钮，也避免 MP3 台点了才发现不支持。
    function boot() {
        ensureUi();
        setBtnState(false);
        loadStatus();
        loadQuota();
        loadTrial();
        setInterval(function () {
            ensureUi();  // 极简播放页是懒创建的：每次检查一次，出现后接管 UI
            var ok = supportedStation();
            var station = currentStation();
            if (st.on && !station) stop(false);
            var buyable = canBuy();
            var box = document.getElementById('plSubbox');
            // 字幕**只对英语台开放**（用户 2026-11-24 明确要求）：
            // 非英语台（中文/日韩等）整个字幕入口隐藏 —— 既不显示 CC 按钮，
            // 也不会出现任何字幕，包括原本云端 SVIP 那条路径。
            // 原因：端侧 Whisper 只有英语词表，云端字幕目前也只做英语音源；
            // 展示一个点了没用的入口只会让人困惑。
            var englishStation = !!station && localSupportsStation(station);
            var localOk = localSupported() && englishStation;
            if (box) {
                box.hidden = !englishStation
                        || !(localOk || (ok && (isEntitled() || buyable)) || st.on);
            }
            // 换成非英语台：若字幕正在跑（端侧或云端），立即停掉并清屏
            if (!englishStation && st.on) stop(false);
            var legacy = document.getElementById('brSubBtn');
            if (legacy) legacy.remove();
        }, 1000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    window.BRSubtitle = {
        toggle: toggle,
        start: start,
        stop: stop,
        isOn: function () { return st.on; },
        setLeadMs: function (ms) {
            LEAD_MS = Math.max(0, Number(ms) || 0);
            try { localStorage.setItem('br_sub_lead_ms', String(LEAD_MS)); } catch (e) { /* ignore */ }
            return LEAD_MS;
        },
        getLeadMs: function () { return LEAD_MS; },
        _debug: function () {
            var f = fragAtPlayback();
            return { on: st.on, sn: f ? f.sn : null, t: (audioEl()||{}).currentTime,
                     pending: st.pending.length, shown: st.shown ? st.shown.sn : null,
                     latest: st.latestSn, avg: st.avgDur, offset: st.snOffset, probed: st.probed,
                     failures: st.failures, unsupported: st.unsupported, url: st.url.slice(0,60) };
        },
        _isEntitled: isEntitled,
        // 换台动作发生时立刻调用（由 playStation 钩子触发）：
        // poll 最多 800ms 才检测到换台，那段时间旧字幕会挂在屏上，
        // 这里提前清屏 + 停采集，做到"换台即清"（用户 2026-11-24 指定）。
        onStationSwitching: function () {
            if (!st.on) return;
            // 先无条件清屏：换台瞬间屏上必须是空的（用户 2026-11-24 指定）
            st.localTrans = '';
            st.localOrig = '';
            st.pending = [];
            hideOverlay();

            var ns = currentStation();
            // 换到非英语台：字幕整个功能关闭（按钮由 boot 定时器隐藏），
            // 端侧采集与云端轮询都要停，不留下任何字幕痕迹。
            if (ns && !localSupportsStation(ns)) {
                stop(false);
                return;
            }
            // 英语台 + 端侧模式：**不停止采集、不重启** —— 原生 onStationChanged()
            // 直接把音频源切到新电台（tap 是单例，新 player 自动复用），零空档，
            // 新台第一帧就开始识别。
        },
        _isLocalSupported: localSupported,
        _localMode: function () { return st.localMode; },
        /** 购买/开通后重新拉取字幕权益（外部调用，如扫码页开通成功时） */
        _reloadStatus: function (cb) {
            st.entitled = null;
            loadStatus(function (ok) { if (cb) cb(ok); });
        },
    };
})();
