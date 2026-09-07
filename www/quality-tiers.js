/* ============================================================
 * 电台音质归一化分级（前端镜像）
 * ============================================================
 * 口径与 server/station_quality.py 完全一致，阈值常量相同。
 * 服务端权威实现见 quality_tier()；前端任何接口/内置数据
 * 未带 quality_tier 时用本函数现算（station 需含 codec/bitrate）。
 *
 * 档位：
 *   lossless → 徽章 LOSSLESS
 *   hq       → 徽章 HQ
 *   standard / low / unknown → 不显示徽章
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
        // 低码语音/弱网流：< 64kbps 一律 low（即使编码是 AAC 也不标 HQ）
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

    /** 档位 → 徽章文本（仅 lossless/hq 有，其余为空字符串） */
    function qualityBadgeLabel(tier) {
        if (tier === 'lossless') return 'LOSSLESS';
        if (tier === 'hq') return 'HQ';
        return '';
    }

    /**
     * 徽章 HTML（安全转义 text）。tier 非 hq/lossless 返回 ''。
     * @param {object} st
     * @param {object} opts { onDark:boolean } 深色底变体
     * @returns {string}
     */
    function qualityBadgeHTML(st, opts) {
        if (!st) return '';
        var tier = qualityTier(st);
        var label = qualityBadgeLabel(tier);
        if (!label) return '';
        var extra = (opts && opts.onDark) ? ' qb-on-dark' : '';
        var info = [];
        var codec = (st.codec && String(st.codec) !== 'UNKNOWN') ? String(st.codec) : '';
        var bit = (st.bitrate && st.bitrate > 0) ? st.bitrate + 'kbps' : '';
        if (codec) info.push(codec);
        if (bit) info.push(bit);
        var title = (info.join(' ') || label).replace(/"/g, '&quot;');
        return '<span class="qb qb-' + tier + extra + '" title="' + title + '">' + label + '</span>';
    }

    /** 刷新"正在播放"面板音质徽章（无参数时取当前播放台） */
    function refreshNowQualityBadge(st) {
        var el = document.getElementById('sppNowQb');
        if (!el) return;
        if (!st) {
            try {
                if (window.currentStationIndex >= 0 && window.stations && window.stations[window.currentStationIndex]) {
                    st = window.stations[window.currentStationIndex];
                }
            } catch (e) { st = null; }
        }
        el.innerHTML = st ? qualityBadgeHTML(st) : '';
    }

    window.qualityTier = qualityTier;
    window.qualityBadgeLabel = qualityBadgeLabel;
    window.qualityBadgeHTML = qualityBadgeHTML;
    window.refreshNowQualityBadge = refreshNowQualityBadge;
})();
