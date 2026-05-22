/**
 * api-manager.js - API 请求管理模块
 * 封装 Radio Browser API 服务器切换和请求超时逻辑
 * 使用 IIFE 模式，避免污染全局作用域
 */
(function() {
    'use strict';

    // ============ 配置 ============
    const USE_PROXY = true;  // true = 走腾讯云代理，false = 直连 Radio Browser API
    const PROXY_BASE_URL = 'https://breezeradio.com.cn/api/radio-browser';

    // ============ 直连模式：服务器列表 ============
    const API_SERVERS = [
        'https://all.api.radio-browser.info/json',
        'https://de1.api.radio-browser.info/json',
        'https://fi1.api.radio-browser.info/json',
        'https://nl1.api.radio-browser.info/json'
    ];

    let currentApiServer = 0;

    // ============ 公开接口 ============

    /**
     * 获取当前 API 基础 URL
     * @returns {string} API 基础 URL（代理模式返回腾讯云地址，直连模式返回 Radio Browser API）
     */
    function getApiUrl() {
        if (USE_PROXY) {
            return PROXY_BASE_URL;
        }
        return API_SERVERS[currentApiServer];
    }

    /**
     * 切换到下一个 API 服务器（轮询，仅直连模式用）
     * @returns {string} 新的 API 基础 URL
     */
    function switchToNextServer() {
        currentApiServer = (currentApiServer + 1) % API_SERVERS.length;
        console.log('[api-manager] 切换到备用服务器:', API_SERVERS[currentApiServer]);
        return API_SERVERS[currentApiServer];
    }

    /**
     * 封装 fetch 请求，支持超时和自动切换服务器重试
     * 代理模式：直接请求腾讯云代理，失败不切换服务器
     * 直连模式：支持服务器切换重试
     * @param {string} url - 请求 URL
     * @param {Object} options - fetch 选项
     * @param {number} timeout - 超时时间（ms），默认 15000
     * @param {number} retryCount - 当前重试次数（内部使用）
     * @returns {Promise<Response>} fetch 响应
     */
    async function apiFetch(url, options = {}, timeout = 15000, retryCount = 0) {
        // 代理模式：直接请求，不切换服务器
        if (USE_PROXY) {
            console.log('[apiFetch] 代理模式，请求:', url);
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
                    throw new Error('代理服务器请求超时，请检查网络连接');
                }
                throw error;
            }
        }

        // 直连模式：支持服务器切换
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

            if (!response.ok && response.status >= 500 && retryCount < API_SERVERS.length) {
                const newBaseUrl = switchToNextServer();
                const pathAfterJson = url.replace(/^https?:\/\/[^\/]+\/json/, '');
                const newUrl = newBaseUrl + pathAfterJson;
                return await apiFetch(newUrl, options, timeout, retryCount + 1);
            }

            return response;
        } catch (error) {
            clearTimeout(timeoutId);

            if (retryCount < API_SERVERS.length) {
                const newBaseUrl = switchToNextServer();
                const pathAfterJson = url.replace(/^https?:\/\/[^\/]+\/json/, '');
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
        const timeoutPromise = new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Timeout')), ms);
        });
        return Promise.race([fetch(url), timeoutPromise]);
    }

    // ============ 暴露到全局 ============
    window.getApiUrl = getApiUrl;
    window.switchToNextServer = switchToNextServer;
    window.apiFetch = apiFetch;
    window.fetchWithTimeout = fetchWithTimeout;

    // 暴露模块信息（供调试）
    window._apiManager = {
        getServers: () => (USE_PROXY ? [PROXY_BASE_URL] : API_SERVERS),
        getCurrentIndex: () => (USE_PROXY ? -1 : currentApiServer),
        setCurrentIndex: (index) => { if (!USE_PROXY) currentApiServer = index; },
        isProxyMode: () => USE_PROXY
    };

    console.log('[api-manager.js] 已加载，代理模式:', USE_PROXY, '| API地址:', getApiUrl());
})();
