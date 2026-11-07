/**
 * api-manager.js - API 请求管理模块
 * 连接腾讯云电台数据库 API
 * 使用 IIFE 模式，避免污染全局作用域
 */
(function() {
    'use strict';

    // ============ 配置 ============
    // 使用腾讯云服务器 API（已修复语言精确匹配）
    const API_BASE_URL = 'https://breezeradio.com.cn/api/v1';

    // ============ 公开接口 ============

    /**
     * 获取 API 基础 URL
     * @returns {string} API 基础 URL
     */
    function getApiUrl() {
        return API_BASE_URL;
    }

    /**
     * 封装 fetch 请求，支持超时
     * @param {string} url - 请求 URL
     * @param {Object} options - fetch 选项
     * @param {number} timeout - 超时时间（ms），默认 15000
     * @returns {Promise<Response>} fetch 响应
     */
    /**
     * 统一 fetch 封装（全项目唯一超时实现）
     * - 若调用方已传入 options.signal，则复用该 signal（不覆盖，支持外部中止）
     * - 超时抛出 name='TimeoutError' 的错误
     * - AbortError 原样透传（调用方可据此判断主动中止）
     * @param {string} url - 请求 URL
     * @param {Object} options - fetch 选项
     * @param {number} timeout - 超时时间（ms），默认 15000
     * @returns {Promise<Response>} fetch 响应
     */
    async function apiFetch(url, options = {}, timeout = 15000) {
        // 分版本源开关：iOS 包自动带上 safe=1，服务端直接不返回商业聚合源（蜻蜓/喜马拉雅/荔枝）
        try {
            if (window.SafeSources && typeof window.SafeSources.decorateUrl === 'function') {
                url = window.SafeSources.decorateUrl(url);
            }
        } catch (e) { /* 失败不影响请求 */ }

        // 未登录直购会员（App Store 5.1.1(v)）：设备级会员的请求带上 device_id，
        // 服务端据此解除游客免费额度限制 —— 否则已付款用户仍被当成游客限流。
        try {
            if (typeof url === 'string' && url.indexOf('/api/') !== -1
                && url.indexOf('device_id=') === -1
                && window.Entitlement
                && typeof window.Entitlement.isDeviceLevel === 'function'
                && window.Entitlement.isDeviceLevel()) {
                const dev = window.Entitlement.deviceId ? window.Entitlement.deviceId() : '';
                if (dev) url += (url.indexOf('?') === -1 ? '?' : '&') + 'device_id=' + encodeURIComponent(dev);
            }
        } catch (e) { /* 失败不影响正常请求 */ }

        let controller;
        let signal = options.signal;
        const canAbort = typeof AbortController !== 'undefined' && !signal;
        if (canAbort) {
            controller = new AbortController();
            signal = controller.signal;
        }

        const fetchOptions = Object.assign({}, options);
        if (signal) fetchOptions.signal = signal;

        let timeoutId;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                if (controller) { try { controller.abort(); } catch (e) {} }
                const err = new Error('Request timeout');
                err.name = 'TimeoutError';
                reject(err);
            }, timeout);
        });

        try {
            const response = await Promise.race([
                fetch(url, fetchOptions),
                timeoutPromise
            ]);
            clearTimeout(timeoutId);
            return response;
        } catch (error) {
            clearTimeout(timeoutId);
            if (error && error.name === 'AbortError') {
                throw error; // 主动中止，原样抛出
            }
            if (error && (error.name === 'TimeoutError' || error.message === 'Timeout')) {
                const err = new Error(window.t ? window.t('timeout') : 'Timeout');
                err.name = 'TimeoutError';
                throw err;
            }
            throw error;
        }
    }

    /**
     * 带超时的 fetch 封装（薄包装，委托 apiFetch）
     * @param {string} url - 请求 URL
     * @param {number} ms - 超时时间（ms）
     * @returns {Promise<Response>} fetch 响应
     */
    function fetchWithTimeout(url, ms) {
        return apiFetch(url, {}, ms);
    }

    // ============ 暴露到全局 ============
    window.getApiUrl = getApiUrl;
    window.apiFetch = apiFetch;
    window.fetchWithTimeout = fetchWithTimeout;

    /**
     * 带登录态的 AI 接口请求。
     * 服务端 /ai/semantic-search 的 VIP 判定只认 Authorization 头（entitlement.get_user_id_from_request）：
     * 裸 apiFetch 不带 token → 已登录 VIP 被当成匿名 → 门控平台 402 误弹购买引导。
     * 故统一在此附加 getAuthToken 的 Bearer 头；匿名/登出时不加（走原有匿名配额/门控逻辑）。
     * @param {string} url
     * @param {number} timeout
     * @returns {Promise<Response>}
     */
    window.authApiFetch = function (url, timeout) {
        var headers = {};
        try {
            var token = (typeof window.getAuthToken === 'function') ? window.getAuthToken() : null;
            if (token) headers['Authorization'] = 'Bearer ' + token;
        } catch (e) { /* 匿名不阻断 */ }
        return apiFetch(url, { headers: headers }, timeout || 30000);
    };

    // ============ 统一 HTML 转义（全项目唯一实现）============
    // regex 版是 DOM 版的超集（额外转义引号），对所有调用场景安全
    function _escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }
    window._escapeHtml = _escapeHtml;
    window.escapeHtml = _escapeHtml; // 兼容旧 alias

    // 暴露模块信息（供调试）
    window._apiManager = {
        getApiBaseUrl: () => API_BASE_URL
    };

    console.log('[api-manager.js] 已加载 | API地址:', API_BASE_URL);
})();
