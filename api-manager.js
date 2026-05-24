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
    async function apiFetch(url, options = {}, timeout = 15000) {
        let controller;
        let canAbort = typeof AbortController !== 'undefined';
        if (canAbort) {
            controller = new AbortController();
            options.signal = controller.signal;
        }

        let timeoutId;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                if (controller) { try { controller.abort(); } catch(e) {} }
                reject(new Error('Timeout'));
            }, timeout);
        });

        try {
            const response = await Promise.race([
                fetch(url, options),
                timeoutPromise
            ]);
            clearTimeout(timeoutId);
            return response;
        } catch (error) {
            clearTimeout(timeoutId);
            if (error.message === 'Timeout' || error.name === 'AbortError') {
                throw new Error(window.t('timeout'));
            }
            throw error;
        }
    }

    /**
     * 带超时的 fetch 封装（简化版，用于健康检查等场景）
     * @param {string} url - 请求 URL
     * @param {number} ms - 超时时间（ms）
     * @returns {Promise<Response>} fetch 响应
     */
    function fetchWithTimeout(url, ms) {
        const timeoutPromise = new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Timeout')), ms);
        });
        return Promise.race([fetch(url), timeoutPromise]);
    }

    // ============ 暴露到全局 ============
    window.getApiUrl = getApiUrl;
    window.apiFetch = apiFetch;
    window.fetchWithTimeout = fetchWithTimeout;

    // 暴露模块信息（供调试）
    window._apiManager = {
        getApiBaseUrl: () => API_BASE_URL
    };

    console.log('[api-manager.js] 已加载 | API地址:', API_BASE_URL);
})();
