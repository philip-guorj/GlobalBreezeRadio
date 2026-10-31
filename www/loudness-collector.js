/**
 * loudness-collector.js - 收听过程响度遥测与众包采集模块
 *
 * 核心设计：
 * 1. 零侵入、低开销：复用 audio-context.js 中的 analyserNode，每 2 秒轻量抽样一次；
 * 2. 强防噪：前 15 秒丢弃（防片头台标与缓冲），低于 -60dBFS 的静音段自动剔除（防播音停顿拉低均值）；
 * 3. 稳态聚合：连续收听满 30 秒以上，在切台、停止播放、页面离开或每满 3 分钟时自动上报；
 * 4. 驱动服务端正向飞轮：真实样本通过指数移动平均持续校准 gain_db，听的人越多，音量越准。
 */

'use strict';

(function () {
    // 常量配置
    const SAMPLE_INTERVAL_MS = 2000;    // 每 2 秒采样一次
    const START_GRACE_SEC = 15;         // 切台前 15 秒不计入样本（过滤前奏/广告台标/缓冲）
    const MIN_REPORT_DURATION_SEC = 30; // 有效收听满 30 秒才具备上报资格
    const PERIODIC_FLUSH_SEC = 180;     // 连续收听每满 3 分钟上报一次并阶段性重置
    const SILENCE_RMS_FLOOR = 0.001;    // 约 -60dBFS，低于此值的停顿/静音帧不计入均值

    let _timer = null;
    let _sessionStationId = null;
    let _sessionStartTime = 0;
    let _validSampleFrames = 0;
    let _sumSquares = 0;
    let _peakRms = 0;

    /**
     * 重置采集累加器
     */
    function _resetCollector() {
        _validSampleFrames = 0;
        _sumSquares = 0;
        _peakRms = 0;
        _sessionStartTime = Date.now();
    }

    /**
     * 结算当前采集段并发送遥测数据
     * @param {string} reason - 结算触发原因 ('interval' | 'switch' | 'stop' | 'unload')
     */
    function flushLoudnessTelemetry(reason) {
        if (!_sessionStationId || !_sessionStartTime) return;

        const totalElapsedSec = (Date.now() - _sessionStartTime) / 1000;
        // 扣除前 15 秒预热期
        const effectiveSec = Math.max(0, totalElapsedSec - START_GRACE_SEC);

        if (effectiveSec < MIN_REPORT_DURATION_SEC || _validSampleFrames < 10) {
            // 未达到最低有效收听门槛，丢弃
            if (reason === 'switch' || reason === 'stop') {
                _sessionStationId = null;
                _sessionStartTime = 0;
                _resetCollector();
            }
            return;
        }

        const effectiveRms = Math.sqrt(_sumSquares / _validSampleFrames);
        if (effectiveRms <= SILENCE_RMS_FLOOR) return;

        const meanDb = 20 * Math.log10(effectiveRms);
        const peakDb = _peakRms > 0 ? (20 * Math.log10(_peakRms)) : null;

        // 异常过滤：超出人耳正常收听范围的不报
        if (isNaN(meanDb) || meanDb < -60.0 || meanDb > 0.0) return;

        let deviceId = '';
        try {
            if (typeof window.getOrCreateDeviceId === 'function') {
                deviceId = window.getOrCreateDeviceId() || '';
            }
        } catch (e) {}

        const isApk = !!(window.Capacitor || (navigator.userAgent && /BreezeRadio|Capacitor/.test(navigator.userAgent)));
        const payload = {
            station_id: parseInt(_sessionStationId, 10),
            duration_sec: Math.round(effectiveSec),
            mean_db: Math.round(meanDb * 10) / 10,
            peak_db: peakDb != null ? (Math.round(peakDb * 10) / 10) : null,
            sample_count: _validSampleFrames,
            device_id: deviceId.substring(0, 64),
            client: isApk ? 'APK' : 'WEB'
        };

        const bodyStr = JSON.stringify(payload);
        // 与 entitlement._v2Base 同规则：v1 base → v2 base，避免出现 /api/v1/api/v2 双前缀 404
        const base = (typeof window.getApiUrl === 'function')
            ? window.getApiUrl('')
            : 'https://dev.breezeradio.com.cn/api/v1';
        const url = base.replace(/\/v1\/?$/, '/v2') + '/telemetry/loudness';

        try {
            if (navigator.sendBeacon && (reason === 'unload' || reason === 'switch')) {
                const blob = new Blob([bodyStr], { type: 'application/json' });
                navigator.sendBeacon(url, blob);
            } else if (typeof fetch === 'function') {
                fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: bodyStr,
                    keepalive: true
                }).catch(function () {});
            }
        } catch (e) {}

        // 定时刷新保留 sessionStationId 并开启新窗口；切台/停止则彻底清空
        if (reason === 'interval') {
            _resetCollector();
        } else {
            _sessionStationId = null;
            _sessionStartTime = 0;
            _resetCollector();
        }
    }

    /**
     * 单帧采样循环
     */
    function _tickSample() {
        const audio = document.getElementById('audioPlayer');
        if (!audio || audio.paused || audio.ended) return;

        if (typeof analyserNode === 'undefined' || !analyserNode || typeof timeDataArray === 'undefined' || !timeDataArray) {
            return;
        }

        // 尚在 15 秒缓冲过滤期内
        const elapsedSec = (Date.now() - _sessionStartTime) / 1000;
        if (elapsedSec < START_GRACE_SEC) return;

        // 周期性结算（每满 3 分钟）
        if (elapsedSec >= START_GRACE_SEC + PERIODIC_FLUSH_SEC) {
            flushLoudnessTelemetry('interval');
            return;
        }

        // 从 analyserNode 读取浮点时域数据（未施加增益的原始电平）
        analyserNode.getFloatTimeDomainData(timeDataArray);
        let sum = 0;
        let count = 0;
        let frameMax = 0;

        for (let i = 0; i < timeDataArray.length; i++) {
            const val = timeDataArray[i];
            if (isNaN(val)) continue;
            const absVal = Math.abs(val);
            if (absVal > frameMax) frameMax = absVal;
            sum += val * val;
            count++;
        }

        if (count === 0) return;
        const frameRms = Math.sqrt(sum / count);

        // 门限过滤：抛弃停顿与静音帧
        if (frameRms < SILENCE_RMS_FLOOR) return;

        _sumSquares += (frameRms * frameRms);
        _validSampleFrames++;
        if (frameMax > _peakRms) _peakRms = frameMax;
    }

    /**
     * 电台开始播放时调用
     * @param {object} station - 电台对象
     */
    function onStationPlay(station) {
        if (!station || !station.id) return;
        // 如果之前有正在采样的电台，先结算上一段
        if (_sessionStationId && _sessionStationId !== station.id) {
            flushLoudnessTelemetry('switch');
        }
        _sessionStationId = station.id;
        _resetCollector();

        if (!_timer) {
            _timer = setInterval(_tickSample, SAMPLE_INTERVAL_MS);
        }
    }

    /**
     * 电台停止播放时调用
     */
    function onStationStop() {
        if (_timer) {
            clearInterval(_timer);
            _timer = null;
        }
        flushLoudnessTelemetry('stop');
    }

    // 页面卸载或隐藏时安全保存
    if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', function () {
            flushLoudnessTelemetry('unload');
        });

        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'hidden') {
                flushLoudnessTelemetry('unload');
            }
        });
    }

    // 挂载到全局
    window.LoudnessCollector = {
        onPlay: onStationPlay,
        onStop: onStationStop,
        flush: flushLoudnessTelemetry
    };
})();
