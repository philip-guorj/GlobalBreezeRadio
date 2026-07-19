// 配置文件：自动切换本地/云端代理
(function() {
    'use strict';
    
    // 配置项
    const CONFIG = {
        // 是否使用云端代理（部署APK时改为 true）
        useCloudProxy: true,
        
        // 云端代理服务器地址（部署后填写）
        cloudProxyUrl: 'https://breezeradio.com.cn/proxy/audio?url=',
        
        // 本地代理服务器地址
        localProxyUrl: 'http://localhost:3000/proxy/audio?url=',
        
        // 云端页面代理地址
        cloudPageProxyUrl: 'https://breezeradio.com.cn/proxy/page?url=',
        
        // 本地页面代理地址
        localPageProxyUrl: 'http://localhost:3000/proxy/page?url=',
        
        // 是否自动检测代理
        autoDetect: true
    };
    
    // 获取当前代理URL（音频流）
    function getProxyUrl() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudProxyUrl;
        }
        return CONFIG.localProxyUrl;
    }
    
    // 获取当前页面代理URL
    function getPageProxyUrl() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudPageProxyUrl;
        }
        return CONFIG.localPageProxyUrl;
    }
    
    // 自动检测代理服务器
    async function autoDetectProxy() {
        if (!CONFIG.autoDetect) {
            return CONFIG.useCloudProxy ? CONFIG.cloudProxyUrl : CONFIG.localProxyUrl;
        }
        
        try {
            // 检测本地代理
            const localHealthTimeout = new Promise((_, reject) => {
                setTimeout(() => reject(new Error('LocalProxyTimeout')), 2000);
            });
            const localResponse = await Promise.race([
                fetch('http://localhost:3000/health', { mode: 'cors' }),
                localHealthTimeout
            ]);
            if (localResponse.ok) {
                console.log('检测到本地代理服务器');
                return CONFIG.localProxyUrl;
            }
        } catch (e) {
            console.log('本地代理未启动');
        }
        
        // 检测云端代理
        if (CONFIG.cloudProxyUrl && CONFIG.cloudProxyUrl !== 'https://your-proxy-server.onrender.com/proxy/audio?url=') {
            try {
                const cloudHealthTimeout = new Promise((_, reject) => {
                    setTimeout(() => reject(new Error('CloudProxyTimeout')), 3000);
                });
                const cloudResponse = await Promise.race([
                    fetch(CONFIG.cloudProxyUrl.replace('/proxy/audio?url=', '/health'), {}),
                    cloudHealthTimeout
                ]);
                if (cloudResponse.ok) {
                    console.log('使用云端代理服务器');
                    return CONFIG.cloudProxyUrl;
                }
            } catch (e) {
                console.log('云端代理不可用');
            }
        }
        
        // 默认返回本地代理（会失败并显示错误提示）
        console.log('未检测到可用代理');
        return null;
    }
    
    // 重写 getAudioUrl 函数
    window.getAudioUrlWithProxy = async function(station) {
        const url = station.url_resolved || station.url || '';
        if (!url) return '';
        
        // 国内电台直连：识别所有中国电台，跳过新加坡代理
        var _isCN = station.countrycode === 'CN' || station.country === 'China';
        var _urlHasCn = /\.(cn|ifeng\.com|qtfm\.cn|goldfm\.cn|cri\.cn|cnr\.cn|radio\.cn|neusoft\.com)$/i.test(url)
            || /china|taiwan|hongkong/i.test(url);
        if (_isCN || _urlHasCn) {
            return url;
        }
        
        // 获取代理URL
        const proxyUrl = await autoDetectProxy();
        
        if (!proxyUrl) {
            console.error('没有可用的代理服务器');
            return url; // 尝试直连
        }
        
        return proxyUrl + encodeURIComponent(url);
    };
    
    // 获取页面代理 URL（用于 iframe 内嵌浏览）
    window.getPageProxyUrl = function() {
        if (CONFIG.useCloudProxy) {
            return CONFIG.cloudPageProxyUrl;
        }
        return CONFIG.localPageProxyUrl;
    };
    
    // 暴露配置与代理检测（供 station-manager 等复用，避免重复探测）
    window.RadioConfig = CONFIG;
    window.autoDetectProxy = autoDetectProxy;
})();
