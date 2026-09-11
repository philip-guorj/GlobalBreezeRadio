/**
 * page-router.js - 页面路由管理器
 * 管理主页/搜索/录音/我的/收听历史 五个主要页面的切换
 */
(function() {
    'use strict';

    // 当前激活的页面
    var _currentPage = 'home';
    
    // 页面容器ID映射
    var PAGE_IDS = {
        home: 'pageHome',
        search: 'pageSearch',
        recording: 'pageRecording',
        mine: 'pageMine',
        history: 'pageHistory'
    };

    // 底部导航按钮ID映射
    var NAV_IDS = {
        home: 'navHome',
        search: 'navSearch',
        recording: 'navRecording',
        mine: 'navMine',
        history: 'navHistory'
    };

    /**
     * 切换到指定页面
     * @param {string} page - 页面名称：home/search/recording/mine/history
     */
    window.switchPage = function(page) {
        if (!PAGE_IDS[page]) {
            console.warn('[page-router] 未知页面:', page);
            return;
        }

        // 隐藏所有页面
        Object.keys(PAGE_IDS).forEach(function(key) {
            var el = document.getElementById(PAGE_IDS[key]);
            if (el) el.classList.remove('active');
        });

        // 取消所有导航按钮激活状态
        Object.keys(NAV_IDS).forEach(function(key) {
            var btn = document.getElementById(NAV_IDS[key]);
            if (btn) btn.classList.remove('active');
        });

        // 激活目标页面
        var targetPage = document.getElementById(PAGE_IDS[page]);
        if (targetPage) targetPage.classList.add('active');

        // 激活对应导航按钮
        var targetBtn = document.getElementById(NAV_IDS[page]);
        if (targetBtn) targetBtn.classList.add('active');

        _currentPage = page;

        // 行为埋点 P0：四大页面视图进入（home/search/recording/mine）
        try {
            if (window.trackBehavior && window.trackBehavior.event) {
                window.trackBehavior.event('enter_' + page);
            }
        } catch (e) {}

        // 切换时控制页面元素的可见性
        // 仅在主页时显示分类标签和分类内容，其他页面隐藏
        var isHome = (page === 'home');
        var stationsSection = document.getElementById('stationsSection');
        var categoryTabs = document.getElementById('categoryTabs');
        var pageHome = document.getElementById('pageHome');
        if (stationsSection) stationsSection.style.display = 'none'; // 旧列表始终隐藏，使用分类视图
        if (categoryTabs) categoryTabs.style.display = isHome ? '' : 'none';
        if (pageHome) pageHome.style.display = isHome ? '' : 'none';

        // 页面切换回调
        _onPageSwitch(page);

        console.log('[page-router] 切换到:', page);
    };

    /**
     * 获取当前页面
     * @returns {string}
     */
    window.getCurrentPage = function() {
        return _currentPage;
    };

    /**
     * 页面切换回调
     * @param {string} page - 新页面
     */
    function _onPageSwitch(page) {
        switch (page) {
            case 'home':
                // 主页：恢复电台列表滚动位置
                _restoreScrollPosition();
                break;
            case 'search':
                // 搜索页：聚焦搜索框
                setTimeout(function() {
                    var input = document.getElementById('searchPageInput');
                    if (input) {
                        // 预填搜索词（从发现频道跳转过来时）
                        if (window._pendingSearchQuery) {
                            input.value = window._pendingSearchQuery;
                            window._pendingSearchQuery = null;
                            // 触发搜索
                            if (typeof window.searchPageStations === 'function') {
                                window.searchPageStations(true);
                            }
                        }
                        input.focus();
                        input.setSelectionRange(input.value.length, input.value.length);
                    }
                }, 150);
                break;
            case 'recording':
                // 录音页：刷新录音列表
                if (typeof window.refreshRecordings === 'function') {
                    window.refreshRecordings();
                }
                break;
            case 'mine':
                // 我的页：刷新用户信息
                if (typeof window.refreshMinePage === 'function') {
                    window.refreshMinePage();
                }
                break;
            case 'history':
                // 收听历史页：刷新近一周收听记录
                if (typeof window.refreshHistoryPage === 'function') {
                    window.refreshHistoryPage();
                }
                break;
        }
    }

    /**
     * 保存主页滚动位置
     */
    var _homeScrollPos = 0;
    function _saveScrollPosition() {
        if (_currentPage === 'home') {
            _homeScrollPos = window.pageYOffset || document.documentElement.scrollTop;
        }
    }

    /**
     * 恢复主页滚动位置
     */
    function _restoreScrollPosition() {
        if (_homeScrollPos > 0) {
            setTimeout(function() {
                window.scrollTo(0, _homeScrollPos);
            }, 50);
        }
    }

    // 初始化页面路由
    window.initPageRouter = function() {
        // 默认显示主页
        window.switchPage('home');

        // 监听滚动位置保存
        window.addEventListener('scroll', _saveScrollPosition);
    };

    console.log('[page-router] 模块加载完成');
})();
