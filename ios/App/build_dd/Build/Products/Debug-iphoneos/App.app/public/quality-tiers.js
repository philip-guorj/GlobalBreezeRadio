/* ============================================================
 * 电台音质归一化分级（前端镜像）
 * ============================================================
 * 口径与 server/station_quality.py 完全一致，阈值常量相同。
 * 用途：station-manager._buildTimeSegmentBar 用 qualityTier 判定
 * 是否为 HQ / LOSSLESS，从而给时间条（tz-bar）非高亮段染色。
 *
 * 档位：lossless / hq / standard / low / unknown
 *   仅 lossless、hq 参与特殊染色；其余档保持时间条默认色。
 */
(function() {
    'use strict';

    var VIDEO_HINTS = ['H.264', 'H264', 'AVC', 'FLV', 'WEBM', 'VP9', 'AV1', 'MP4', 'WMA', '3GP'];
    var AUDIO_ALIAS = [
        ['AAC+', 'AAC+'], ['AAC', 'AAC'], ['OPUS', 'OPUS'], ['FLAC', 'FLAC'],
        ['ALAC', 'ALAC'], ['WAV', 'WAV'], ['MP3', 'MP3'], ['MPEG', 'MP3'],
        ['OGG', 'OGG'], ['VORBIS', 'OGG']
    ];
    var LOSSLESS_CODECS = { FLAC: 1, WAV: 1, ALAC: 1 };
    var HQ_CODECS = { AAC: 1, 'AAC+': 1, OPUS: 1 };
    var BITRATE_LOSSLESS = 320;
    var BITRATE_HQ = 192;
    var BITRATE_STANDARD = 128;

    function hasVideoHint(codec) {
        if (!codec) return false;
        var c = String(codec).toUpperCase();
        for (var i = 0; i < VIDEO_HINTS.length; i++) {
            if (c.indexOf(VIDEO_HINTS[i]) !== -1) return true;
        }
        return false;
    }

    function audioCodec(codec) {
        if (!codec) return null;
        var c = String(codec).toUpperCase();
        if (hasVideoHint(c)) return null;
        for (var i = 0; i < AUDIO_ALIAS.length; i++) {
            if (c.indexOf(AUDIO_ALIAS[i][0]) !== -1) return AUDIO_ALIAS[i][1];
        }
        return null;
    }

    /**
     * 统一音质档位（与 server/station_quality.quality_tier 一致）
     * @param {object} st 至少含 codec / bitrate 字段
     * @returns {string} lossless|hq|standard|low|unknown
     */
    function qualityTier(st) {
        if (!st) return 'unknown';
        var codec = st.codec;
        if (hasVideoHint(codec)) return 'unknown';
        var bitrate = (typeof st.bitrate === 'number') ? st.bitrate : parseInt(st.bitrate, 10);
        if (isNaN(bitrate)) bitrate = null;
        // 低码语音/弱网流：< 64kbps 一律 low（即使编码是 AAC 也不判 HQ）
        if (bitrate !== null && bitrate > 0 && bitrate < 64) return 'low';
        if (bitrate !== null && bitrate >= BITRATE_LOSSLESS) return 'lossless';
        var canon = audioCodec(codec);
        if (canon && LOSSLESS_CODECS[canon]) return 'lossless';
        if (canon && HQ_CODECS[canon]) return 'hq';
        if (bitrate !== null && bitrate >= BITRATE_HQ) return 'hq';
        if (bitrate !== null && bitrate >= BITRATE_STANDARD) return 'standard';
        if (bitrate !== null && bitrate > 0) return 'low';
        return 'unknown';
    }

    /** 浮动播放页：电台名后高音质徽章（HQ / LL），仅高/无损显示 */
    function renderHqBadge(st) {
        var el = document.getElementById('sppHqBadge');
        if (!el) return;
        var tier = st ? qualityTier(st) : '';
        var txt = tier === 'lossless' ? 'LL' : (tier === 'hq' ? 'HQ' : '');
        if (!txt) {
            el.hidden = true;
            el.textContent = '';
            el.className = 'spp-hqbadge';
            return;
        }
        el.hidden = false;
        el.textContent = txt;
        el.className = 'spp-hqbadge ' + (tier === 'lossless' ? 'lossless' : 'hq');
    }

    window.qualityTier = qualityTier;
    window.renderHqBadge = renderHqBadge;
})();
