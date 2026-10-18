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
