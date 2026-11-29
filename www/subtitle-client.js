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
        latestSn: 0,
        avgDur: 6.4,
        snOffset: 3,
        nativeEdgeMs: 0,     // 上次参与反推的 loadedEnd；未推进时保持偏移，避免假性超前
        switching: false,
        switchedToHls: false,
        probed: false,
        shownSn: 0,
        shown: null,
        localMode: false,    // 2026-11-24：旗舰机端侧字幕（无网络/无鉴权）
        localGotText: false, // 端侧是否已经吐出过一句真实字幕
        localDownloading: false,
        _subLastReported: 0, // 字幕时长上报的增量游标（已上报到的秒数）
        lastSubReportAt: 0, // 上次心跳上报时间戳（ms），tick 里每 30s 一次
        shownAt: 0,
        lastSn: 0,
        failures: 0,
        startedAt: 0,        // 本次开启时间戳（ms），用于计算使用时长
    };

    function t(key, fb) {
        try { return (window.t && window.t(key)) || fb; } catch (e) { return fb; }
    }

    /** 字幕链路专属的轻量反馈：底部小胶囊，不遮罩、不阻断操作。
     *  不用全局 window.showToast（index.html:216 产品决定置空：全屏弹出式通知不展示）——
     *  若改回 showToast，会把十几处历史静默化调用一并复活。这里只影响字幕本身。
     *  颜色沿用 .br-toast 的四色约定（success/warning/error/info），不引入新样式。 */
    var _subToastEl = null, _subToastTimer = 0;
    var _firstCaptionTimer = 0;   // 云端字幕首字超时：避免「字幕加载中…」无限转圈
    function toast(msg, type, ms) {
        if (!msg) return;
        try {
            var el = document.getElementById('brSubToast');
            if (!el) {
                el = document.createElement('div');
                el.id = 'brSubToast';
                el.style.cssText = 'position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:16000;background:rgba(20,16,14,.9);color:#fff;padding:8px 18px;border-radius:9999px;font-size:13px;line-height:1.35;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;pointer-events:none;opacity:0;transition:opacity .18s ease;white-space:nowrap;max-width:82vw;overflow:hidden;text-overflow:ellipsis;box-shadow:0 4px 18px rgba(0,0,0,.35);';
                document.body.appendChild(el);
            }
            var ty = type || 'info';
            el.textContent = msg;
            // 与 .br-toast 同色：error 红 / warning 黄 / success 绿 / info 暖橙
            el.style.color = ty === 'error' ? '#ef4444' : ty === 'warning' ? '#eab308' : ty === 'success' ? '#22c55e' : '#f0a08f';
            el.style.opacity = '1';
            _subToastTimer = clearTimeout(_subToastTimer);
            _subToastTimer = setTimeout(function () { el.style.opacity = '0'; }, ms || 2600);
        } catch (e) { /* 反馈失败不影响主流程 */ }
    }

    // ---------- 字幕权益：VIP 会员专属（2026-11-24 起取消独立字幕付费档）----------
    // 字幕不再单独售卖：权益直接等于 Entitlement.isVip()（账号级 + 设备级均认）。
    // 因此 /subtitle/status 轮询、3 天试用、每日额度、¥10/月购买弹窗全部移除。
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
    var HLS_PREFER = {
        '232342': 'http://as-hls-ww-live.akamaized.net/pool_87948813/live/ww/bbc_world_service/bbc_world_service.isml/bbc_world_service-audio%3d96000.norewind.m3u8'
    };
    function hlsPrefer(station) {
        return (station && HLS_PREFER[String(station.id)]) || '';
    }

    function deviceId() {
        try { return (typeof window.getOrCreateDeviceId === 'function' && window.getOrCreateDeviceId()) || ''; } catch (e) { return ''; }
    }

    function testFlag() {
        try {
            // 测试后门（?sub=1 与 localStorage 标记）仅限沙箱域 dev.breezeradio.com.cn。
            // 生产域一律不认，强制走 Entitlement.isVip() 的账号/设备级会员校验。
            var host = String(location.hostname || '').toLowerCase();
            var isSandbox = host === 'dev.breezeradio.com.cn' || /(^|\.)dev\.breezeradio\.com\.cn$/.test(host);
            if (!isSandbox) return false;
            if (new URLSearchParams(location.search).get('sub') === '1') return true;
            return localStorage.getItem('br_vip_subtitle_test') === '1';
        } catch (e) { return false; }
    }

    /** 同步读权益：VIP（账号级 + 设备级均认）即有权使用字幕。
     *  不再有独立的字幕付费档，也不再查 /subtitle/status。 */
    function isEntitled() {
        if (testFlag()) return true;
        return isVip();
    }

    /** 刷新会员状态后再判定，避免登录/开通刚完成时权益缓存仍是旧值而误拦会员。 */
    function loadStatus(cb) {
        var done = function () { if (cb) cb(isEntitled()); };
        try {
            if (window.Entitlement && typeof window.Entitlement.refresh === 'function') {
                window.Entitlement.refresh().then(done, done);
                return;
            }
        } catch (e) { /* ignore */ }
        done();
    }

    // ---------- 当前电台 / HLS 实例 ----------
    /** 当前播放的台。
     *  只读 __BR._currentPlayingStation 不够：冷启动恢复播放、从迷你栏进极简页等场景
     *  这个全局可能还没被赋值，字幕模块于是判定「没有台」→ 直接隐藏整个 CC 按钮
     *  （用户反馈「永久 VIP 在极简页看不到 CC」就是这么来的）。
     *  这里沿用 listen-heartbeat 的同源兜底链：播放中的卡片 → PlayerCore → stations[idx]。 */
    function currentStation() {
        var BR = window.__BR || {};
        if (BR._currentPlayingStation) return BR._currentPlayingStation;
        try {
            var card = document.querySelector('[data-station].playing');
            if (card && card.dataset && card.dataset.station) {
                var parsed = JSON.parse(card.dataset.station);
                if (parsed && (parsed.station_uuid || parsed.url)) return parsed;
            }
        } catch (e) { /* ignore */ }
        try {
            var pc = window.PlayerCore;
            if (pc && typeof pc._findCurrentInDisplayList === 'function') {
                var s = pc._findCurrentInDisplayList();
                if (s && (s.station_uuid || s.url)) return s;
            }
        } catch (e) { /* ignore */ }
        try {
            var list = window.stations, idx = window.currentStationIndex;
            if (Array.isArray(list) && typeof idx === 'number' && idx >= 0 && list[idx]) return list[idx];
        } catch (e) { /* ignore */ }
        return null;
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
                    var nt0 = window.__brNativePlaybackTime || {};
                    if (pos >= 0 && (dur > pos || (typeof nt0.loaded === 'number' && nt0.loaded > pos))) {
                        // iOS AVPlayer 的 seekableEnd 在直播 HLS 上会停在旧位置，实测
                        // (seekableEnd-pos) 在 -1s~3s 间抖动，不能当直播边缘；
                        // loadedEnd 才是已缓冲到的最新位置，实测稳定比 pos 大 ~19s（3 段）。
                        // 优先用 loadedEnd，退而求其次才用 duration（Android ExoPlayer）。
                        var nativeTime = window.__brNativePlaybackTime || {};
                        var usingLoaded = (typeof nativeTime.loaded === 'number' && nativeTime.loaded > pos);
                        var edgeMs = usingLoaded ? nativeTime.loaded : dur;
                        // iOS 端侧字幕实测晚于音频：原生播放器反推的段号保守了一段，
                        // 先扣 3 秒提前量看效果（仅 iOS 原生桥，Android 不受影响）。
                        var leadMs = (typeof np.__nativeTimeEndLagsOneSegment === 'boolean' && np.__nativeTimeEndLagsOneSegment)
                            ? (typeof st.iosLeadMs === 'number' ? st.iosLeadMs : 3000) : 0;
                        var latSec = (edgeMs - pos - leadMs) / 1000;
                        // 旧 APK 的 getPlaybackDurationMs 返回的是整段直播窗口（几十秒甚至更长），
                        // 换算出来会是「落后 5~20 个分片」——而 Worker 只处理 sn+1..sn+4，
                        // 于是永远在请求已经播过的片段，返回空 captions，前端卡在「字幕加载中」。
                        // 夹在 0~3 片（hls.js 常态）以内，越界就退回默认偏移。
                        // 只有退回 seekableEnd 时才补回 AVPlayer 少算的一段；loadedEnd 已是边缘，不补。
                        var edgeCorrection = (!usingLoaded && np.__nativeTimeEndLagsOneSegment) ? 1 : 0;
                        var hopsRaw = Math.round(latSec / (st.avgDur || 6.4)) + edgeCorrection;
                        var hops = (isFinite(hopsRaw) && hopsRaw >= 0 && hopsRaw <= 3)
                            ? hopsRaw : (st.snOffset || 3);
                        // loadedEnd 按分片 6.4s 一跳；两次跳变之间 pos 会持续前移，
                        // 直接重算会让 offset 假性从 3 掉到 2（字幕超前 ~3s）。
                        // 只在边缘真的推进时才更新偏移。
                        if (usingLoaded && nativeTime.loaded === (st.nativeEdgeMs || 0) && st.snOffset) {
                            hops = st.snOffset;
                        } else if (usingLoaded) {
                            // 首次采样时缓冲区可能还没跟上直播边缘；iOS 直播 HLS 常态落后 3 段，
                            // 先按 3 段起算，等 loadedEnd 真正推进后再按实测校准，避免首句超前。
                            // 但用户实测字幕晚于音频，已加 iosLeadMs 提前量（默认 3s）：
                            // 保底必须同步扣掉，否则首句与边缘推进前一直被钉在 3 段，提前失效。
                            if (!st.nativeEdgeMs && np.__nativeTimeEndLagsOneSegment) {
                                var baseHops = 3 - Math.round(leadMs / ((st.avgDur || 6.4) * 1000));
                                hops = Math.max(Math.max(0, baseHops), hops);
                            }
                            st.nativeEdgeMs = nativeTime.loaded;
                        }
                        st.snOffset = hops;   // 回写，供位置接口短暂失效时继续用真实值
                        return Math.max(1, st.latestSn - hops);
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
     * 所以非英语电台**不提供任何字幕入口**（端侧与云端都不给）。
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


    var _localWatchdog = null;
    function clearLocalWatchdog() {
        if (_localWatchdog) { clearTimeout(_localWatchdog); _localWatchdog = null; }
    }
    /** 端侧没真正跑起来（老 APK 的桥没有 tap / 模型加载失败 / 引擎沉默）时，
     *  自动回落云端字幕——否则用户点了 CC 什么都不会发生，观感就是「点不动」。
     *  armLocalWatchdog(毫秒)：到点仍没有真实字幕就切云端。 */
    function armLocalWatchdog(ms) {
        clearLocalWatchdog();
        _localWatchdog = setTimeout(function () {
            _localWatchdog = null;
            if (!st.localMode || !st.on) return;
            if (st.localGotText) return;
            if (st.localDownloading) { armLocalWatchdog(60000); return; } // 模型在下载：再等一分钟
            stopLocal(false);
            toast(t('subtitleLocalFallback', '端侧字幕未启动，已切到云端'), 'info', 2600);
            start();
        }, ms);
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
        // 权益闸门：字幕属于 VIP 会员权益（防绕过 toggle 直接调用）。
        if (!isEntitled()) {
            toast(t('subtitleNeedVip', '字幕为 VIP 权益，请先开通 VIP'), 'info', 3000);
            return;
        }
        st.on = true;
        st.localMode = true;
        st.stationId = station.id;
        st.localGotText = false;
        st.localDownloading = false;
        _localFallbackToasted = false;
        setBtnState(true);
        stopTimers();
        st.tickTimer = setInterval(tick, TICK_MS);
        startVisWatch();
        // 刻意不显示任何占位文字：字幕行只留给真实字幕（用户明确要求不要占位）。
        // 模型下载有 downloading 状态自带进度提示，首次加载的几秒保持空白即可。
        hideOverlay();
        try {
            localBridge().start(langOf(station), targetLangOf());
        } catch (e) {
            toast(t('subtitleLocalFail', '端侧字幕启动失败'), 'error', 3000);
            stopLocal(false);
            return;
        }
        // 12s 内引擎没给任何状态（或 ready 后 15s 没出字）→ 回落云端
        armLocalWatchdog(12000);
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

    function startVisWatch() {
        if (_visTimer) return;
        _visTimer = setInterval(checkVisibility, VIS_CHECK_MS);
    }
    function stopVisWatch() {
        if (_visTimer) { clearInterval(_visTimer); _visTimer = null; }
    }

    /**
     * 巡检：只要极简页不在前端，就立即关掉字幕。
     *
     * 只在字幕处于开启状态时才需要巡检；字幕关掉后停表（stopVisWatch 由
     * stop/stopLocal 负责），不再空转。
     *
     * 注意：**离开即关闭，回到前端不自动恢复**（用户 2026-11-24 明确指定）。
     * 这样用户重新进极简页时看到的是"字幕已关"的干净状态，不会被上次的
     * 字幕突然续上而困惑；需要时按 CC 重新开启即可。
     */
    function checkVisibility() {
        if (!st.on) { stopVisWatch(); return; }
        if (minimalPageInFront()) return;
        if (st.localMode) stopLocal(false); else stop(false);
    }

    function stopLocal(notify) {
        _reportSubtitleUse();
        clearLocalWatchdog();
        if (_resumeTimer) { clearTimeout(_resumeTimer); _resumeTimer = null; }
        if (st.tickTimer) { clearInterval(st.tickTimer); st.tickTimer = null; }
        stopVisWatch();
        st.on = false;
        st.startedAt = 0;
        st._subLastReported = 0;
        st.lastSubReportAt = 0;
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
            st.localDownloading = false;
            try { if (localBridge()) localBridge().begin(); } catch (e) { /* ignore */ }
            armLocalWatchdog(15000);   // ready 后 15s 还没出字 → 回落云端
        } else if (s === 'unsupported-lang') {
            // 原生闸门拒绝：当前模型只支持英语
            toast(t('subtitleLocalEnglishOnly', '端侧字幕目前仅支持英语电台'), 'info', 3000);
            stopLocal(false);
        } else if (s === 'unsupported' || s === 'error') {
            // 区分「设备/引擎不支持」与「iOS 语音识别未授权」：
            // 后者是用户可修复的（去系统设置点允许），提示内容必须不同，
            // 否则 iPhone 上弹「需 Android 8+」这种平台错配的文案。
            var detail = ((d && d.detail) || '').toString();
            var authDenied = /auth denied|未授权|not authorized|denied/i.test(detail);
            // 识别会话初始化失败（模拟器常见 "session error" / "Failed to initialize recognizer"）
            // 是可恢复的引擎故障，不是设备不支持；必须单独提示，否则用户会以为手机没这功能。
            var engineBusy = /session error|recognizer|识别会话|引擎/i.test(detail);
            if (authDenied) {
                toast(t('subtitleLocalAuthDenied', '请在系统设置中允许「语音识别」后重试'), 'info', 4500);
            } else if (engineBusy) {
                toast(t('subtitleLocalEngineBusy', '端侧字幕引擎暂时不可用，正在尝试云端字幕'), 'info', 4000);
            } else {
                toast(t('subtitleLocalUnsupported', '本设备暂不支持端侧字幕'), 'info', 4000);
            }
            stopLocal(false);
            // 端侧不可用 → 直接回落云端（云端链路已修复，缺字比没有强）
            if (localSupportsStation(currentStation()) && isEntitled()) start();
        } else if (s === 'active') {
            // 渐进对齐：不动音频，字幕 10 秒内自动收敛。
            // 这里刻意不显示任何占位文字——任何浮层/提示都会盖住真实字幕位，
            // 反而让人以为字幕卡住了。字幕区保持空白直到第一句出来。
        } else if (s === 'downloading') {
            st.localDownloading = true;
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
        if (d && d.text) { st.localGotText = true; clearLocalWatchdog(); }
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
        if (st.on) { stop(true); return; }
        // 字幕是 VIP 会员权益：会员直接开，非会员引导开通 VIP。
        // 端侧只是把算力放在手机上，并不改变「是否付费」这件事。
        if (isEntitled()) { startSubtitle(); return; }
        // 权益缓存可能刚过期（登录/开通后未刷新）：先刷新再判，避免误拦会员。
        loadStatus(function (ok) {
            if (ok) { startSubtitle(); return; }
            askPurchase();
        });
    }

    /** 按设备能力选择端侧或云端链路（调用前权益已校验通过）。 */
    function startSubtitle() {
        if (localSupported()) { toggleLocal(); return; }
        start();
    }

    function askPurchase() {
        // 字幕属于 VIP 权益：统一复用现有 VIP 开通引导（登录前置 / 微信扫码 / Apple IAP）。
        // 不弹任何「字幕单独购买」窗口。
        if (window.Entitlement && typeof window.Entitlement.showVipPrompt === 'function') {
            window.Entitlement.showVipPrompt();
            return;
        }
        toast(t('subtitleNeedVip', '字幕为 VIP 权益，请先开通 VIP'), 'info', 3000);
    }

    function start() {
        var station = currentStation();
        if (!station) return;
        st._subLastReported = 0;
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

        st.on = true;
        st.stationId = station.id;
        st.url = url;
        st.pending = [];
        st.shownSn = 0;
        st.shown = null;
        st.failures = 0;
        st.latestSn = 0;
        st.lastSn = 0;
        st.snOffset = 3;
        st.nativeEdgeMs = 0;
        st.startedAt = Date.now();
        st._subLastReported = 0;
        // HLS 低延迟：字幕开启时播放器贴近直播边缘（3→1 个分片），关闭字幕时恢复。
        // 代价：弱网抗抖动缓冲变浅（约 13s → 7s），换字幕延迟 19s → ~10s。
        if (isHls) applyHlsLowLatency(true);
        setBtnState(true);
        showOverlay(t('subtitleLoading', '字幕加载中…'), '');
        stopTimers();
        st.pollTimer = setInterval(poll, POLL_MS);
        st.tickTimer = setInterval(tick, TICK_MS);
        startVisWatch();
        // 云端字幕首字超时：30s 还没有任何一句上屏就停掉并提示，
        // 不再让用户对着「字幕加载中…」无限等待（如服务端 playlist_failed）。
        clearTimeout(_firstCaptionTimer);
        _firstCaptionTimer = setTimeout(function () {
            _firstCaptionTimer = 0;
            if (!st.on || st.localMode || st.shownSn) return;
            if (!isPlayingNow()) return;   // 暂停中不算失败
            stop(false);
            toast(t('subtitleServiceBusy', '字幕服务暂时不可用，稍后重试'), 'info', 3200);
        }, 30000);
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

    /** 字幕使用时长上报（30s 心跳增量版）：复用已有 user-behavior 埋点通道。
     *  只报「距上次上报之后新增的秒数」，管理台按天 SUM(durationSec) 即为使用总时长——
     *  不依赖「用户关闭字幕」，杀 App / 进后台 / 没关就退出的使用量不再丢。
     *  flush 时机：① tick 每 30s  ② 关闭字幕（stop/stopLocal 结算） ③ 进后台（onAppBackground）。 */
    function _reportSubtitleUse(flushAll) {
        if (!st.on || !st.startedAt) return;
        var total = Math.round((Date.now() - st.startedAt) / 1000);
        var inc = total - (st._subLastReported || 0);
        if (inc <= 0) return;
        st._subLastReported = flushAll ? total : total; // 心跳与 flush 都推进游标到 total
        try {
            var ev = window.trackBehavior && window.trackBehavior.event;
            if (ev) ev('subtitle_use', st.stationId, {
                durationSec: inc,
                stationId: st.stationId,
                localMode: !!st.localMode,
                heartbeat: !flushAll,
            });
        } catch (e) { /* fire-and-forget */ }
    }

    /** 原生桥 onAppBackground（MainActivity.onPause 调）：进后台前 flush 一次剩余增量 */
    window.BRSub = {
        onAppBackground: function () { _reportSubtitleUse(true); },
    };

    function stop(notify) {
        // 端侧字幕：走本地清理（停原生采集 + 清双行缓存）
        if (st.localMode) { stopLocal(notify); return; }
        _reportSubtitleUse();
        st.on = false;
        st.startedAt = 0;
        st._subLastReported = 0;
        st.lastSubReportAt = 0;
        stopTimers();
        stopVisWatch();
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
        if (_firstCaptionTimer) { clearTimeout(_firstCaptionTimer); _firstCaptionTimer = 0; }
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
                    var reason = (j && j.reason) || '';
                    // 额度用完：明确提示并停（永久性，重试无意义）
                    if (reason === 'daily_quota') {
                        stop(false);
                        toast(t('subtitleQuotaOut', '今日字幕额度已用完，明天再来'), 'info', 3500);
                        return;
                    }
                    // 永久性不支持（URL/域名/无分片）：该台确实出不了字幕
                    var permanent = /origin_not_allowed|missing_url|url_not_allowed|no_segments/.test(reason);
                    // 临时性失败（服务端拉流失败/内部错误）：多容忍几轮，提示服务不可用
                    var transient = /playlist_failed|internal|^timeout$/.test(reason);
                    st.unsupported = (st.unsupported || 0) + 1;
                    var limit = transient ? 12 : 3;   // 临时失败容忍 ~10s，永久失败 ~2.4s
                    if (st.unsupported >= limit) {
                        stop(false);
                        if (transient) {
                            toast(t('subtitleServiceBusy', '字幕服务暂时不可用，稍后重试'), 'info', 3200);
                        } else {
                            toast(t('subtitleUnsupported', '该电台暂不支持字幕'));
                        }
                    }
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
        // 字幕使用时长：每 30s 上报一次增量（心跳式；后台/关闭另有 flush，管理台 SUM 聚合）
        if (st.startedAt && Date.now() - (st.lastSubReportAt || 0) >= 30000) {
            st.lastSubReportAt = Date.now();
            _reportSubtitleUse(false);
        }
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
            // 原生播放器（iOS AVPlayer）没有 frag list，按 sn 反推出的当前段
            // 一样要丢陈旧字幕：Worker 固定返回边缘最近 4 段，全量上屏会先闪
            // 两三句旧话再跳到最新，表现就是「字幕慢一大截」。
            if (!f && c.sn < sn - 1) continue;
            st.shown = c;
            st.shownSn = c.sn;
            st.shownAt = Date.now();
            if (_firstCaptionTimer) { clearTimeout(_firstCaptionTimer); _firstCaptionTimer = 0; }
            showOverlay(c.translation, c.text);
        }
    }

    function isVip() {
        try { return !!(window.Entitlement && typeof window.Entitlement.isVip === 'function' && window.Entitlement.isVip()); }
        catch (e) { return false; }
    }

    /** 当前台是否支持字幕：HLS（.m3u8 + hls.js 实例）或 live（MP3/AAC 直连流，播放中即可）。
     *  2026-11-24：去掉直连流的白名单门槛——字幕已并入 VIP，白名单只会让用户
     *  点开新闻台却发现没字幕。 */
    function supportedStation() {
        var station = currentStation();
        if (!station) return false;
        var url = streamUrl(station);
        var isHls = /\.m3u8/i.test(url);
        if (isHls) {
            if (hlsPrefer(station) && !window.__BR._subtitleSwitching) return true;
            // 三种播放形态都算「可出字幕」：
            //   ① WebView 里 hls.js 在播（_hls）
            //   ② Android 原生 ExoPlayer（RadioPlayer 桥）
            //   ③ 兜底：音频元素确实在播（部分 WebView / iOS 原生 HLS 没有前两者）
            // 只认 ①② 会让「明明在响但 CC 不出现」——用户反馈过这个。
            return !!(hlsRef() || nativePlayer() || isPlayingNow());
        }
        // live 模式：直连流播放中即可（浏览器 audio 元素正在播）
        return isPlayingNow();
    }

    // 初始化：注入 UI；只在「正在播 HLS 台」时显示按钮，
    // 避免首页悬浮无意义按钮，也避免 MP3 台点了才发现不支持。
    function boot() {
        ensureUi();
        setBtnState(false);
        loadStatus();   // 预热会员状态，避免首次点 CC 时权益缓存仍是旧值
        setInterval(function () {
            ensureUi();  // 极简播放页是懒创建的：每次检查一次，出现后接管 UI
            var ok = supportedStation();
            var station = currentStation();
            if (st.on && !station) stop(false);
            var box = document.getElementById('plSubbox');
            // 字幕**只对英语台开放**（用户 2026-11-24 明确要求）：
            // 非英语台（中文/日韩等）整个字幕入口隐藏 —— 既不显示 CC 按钮，
            // 也不会出现任何字幕。原因：端侧 Whisper 只有英语词表，云端字幕
            // 目前也只做英语音源；展示一个点了没用的入口只会让人困惑。
            // 非会员也保留按钮：点 CC 会引导开通 VIP（字幕是 VIP 权益）。
            var englishStation = !!station && localSupportsStation(station);
            var localOk = localSupported() && englishStation;
            if (box) {
                box.hidden = !englishStation || !(localOk || ok || st.on);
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
        // iOS 原生播放器字幕提前量（ms，默认 3000）；真机微调可 setIosLeadMs(ms)
        setIosLeadMs: function (ms) { st.iosLeadMs = Math.max(0, Number(ms) || 0); return st.iosLeadMs; },
        getIosLeadMs: function () { return st.iosLeadMs || 0; },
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
        /** 开通 VIP 后刷新权益（外部调用，如扫码页开通成功时） */
        _reloadStatus: function (cb) {
            loadStatus(function (ok) { if (cb) cb(ok); });
        },
    };
})();
