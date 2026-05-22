/**
 * api-manager.js - API 请求管理模块
 * 封装 Radio Browser API 服务器切换和请求超时逻辑
 * 使用 IIFE 模式，避免污染全局作用域
 */
(function() {
    'use strict';

    // ============ 模块私有变量 ============
    const API_SERVERS = [
        'https://all.api.radio-browser.info/json',
        'https://de1.api.radio-browser.info/json',
        'https://fi1.api.radio-browser.info/json',
        'https://nl1.api.radio-browser.info/json'
    ];

    let currentApiServer = 0;

    // ============ 公开接口 ============

    /**
     * 获取当前 API 服务器的基础 URL
     * @returns {string} API 基础 URL
     */
    function getApiUrl() {
        return API_SERVERS[currentApiServer];
    }

    /**
     * 切换到下一个 API 服务器（轮询）
     * @returns {string} 新的 API 基础 URL
     */
    function switchToNextServer() {
        currentApiServer = (currentApiServer + 1) % API_SERVERS.length;
        console.log('[api-manager] 切换到备用服务器:', API_SERVERS[currentApiServer]);
        return API_SERVERS[currentApiServer];
    }

    /**
     * 封装 fetch 请求，支持超时和自动切换服务器重试
     * @param {string} url - 请求 URL
     * @param {Object} options - fetch 选项
     * @param {number} timeout - 超时时间（ms），默认 8000
     * @param {number} retryCount - 当前重试次数（内部使用）
     * @returns {Promise<Response>} fetch 响应
     */
    async function apiFetch(url, options = {}, timeout = 8000, retryCount = 0) {
        // 统一超时机制：Promise.race() 兼容所有环境
        let controller;
        let canAbort = typeof AbortController !== 'undefined';

        // AbortController 可用时挂到 signal（真正中止请求）
        if (canAbort) {
            controller = new AbortController();
            options.signal = controller.signal;
        }

        // 超时 Promise：无论 AbortController 是否可用，都保证不卡死
        let timeoutId;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                if (controller) {
                    try { controller.abort(); } catch(e) {}
                }
                reject(new Error('Timeout'));
            }, timeout);
        });

        try {
            const response = await Promise.race([
                fetch(url, options),
                timeoutPromise
            ]);

            clearTimeout(timeoutId);

            if (!response.ok && response.status >= 500 && retryCount < API_SERVERS.length) {
                const newBaseUrl = switchToNextServer();
                const pathAfterJson = url.replace(/^https?:\/\/[^/]+\/json/, '');
                const newUrl = newBaseUrl + pathAfterJson;
                return await apiFetch(newUrl, options, timeout, retryCount + 1);
            }

            return response;
        } catch (error) {
            clearTimeout(timeoutId);

            if (retryCount < API_SERVERS.length) {
                const newBaseUrl = switchToNextServer();
                const pathAfterJson = url.replace(/^https?:\/\/[^/]+\/json/, '');
                const newUrl = newBaseUrl + pathAfterJson;
                return await apiFetch(newUrl, options, timeout, retryCount + 1);
            }

            if (error.message === 'Timeout' || error.name === 'AbortError') {
                throw new Error('请求超时，请检查网络连接');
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
        // 通用超时：Promise.race() 兼容所有环境
        const timeoutPromise = new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Timeout')), ms);
        });
        return Promise.race([fetch(url), timeoutPromise]);
    }

    // ============ 暴露到全局 ============
    // station-manager 等模块需要调用这些函数
    window.getApiUrl = getApiUrl;
    window.switchToNextServer = switchToNextServer;
    window.apiFetch = apiFetch;
    window.fetchWithTimeout = fetchWithTimeout;

    // 暴露模块信息（供调试）
    window._apiManager = {
        getServers: () => API_SERVERS,
        getCurrentIndex: () => currentApiServer,
        setCurrentIndex: (index) => { currentApiServer = index; }
    };

    console.log('[api-manager.js] 已加载');

})();
