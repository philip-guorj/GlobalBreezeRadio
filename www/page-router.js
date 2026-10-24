/**
 * page-router.js - 页面路由管理器
 * 管理主页/搜索(探索)/历史/我的 四个一级页面，以及下载管理页（从「我的」页进入）的切换
 */
(function() {
    'use strict';

    // 当前激活的页面
    var _currentPage = 'home';
    
    // 页面容器ID映射
    var PAGE_IDS = {
        home: 'pageHome',
        explore: 'pageExplore',
        recording: 'pageRecording',
        mine: 'pageMine',
        history: 'pageHistory'
    };

    // 底部导航按钮ID映射
    // （下载管理页已无一级 tab：从「我的」页进入，切换时不点亮任何底部按钮）
    var NAV_IDS = {
        home: 'navHome',
        explore: 'navSearch',
        history: 'navHistory',
        mine: 'navMine'
    };

    /**
     * 切换到指定页面
     * @param {string} page - 页面名称：home/explore/search/recording/mine/history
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
        // 分类标签栏仅在主页显示；收听历史已是底部一级 tab（pageHistory），不再借用顶部分类栏
        var isHome = (page === 'home');
        var stationsSection = document.getElementById('stationsSection');
        var categoryTabs = document.getElementById('categoryTabs');
        var pageHome = document.getElementById('pageHome');
        if (stationsSection) stationsSection.style.display = 'none'; // 旧列表始终隐藏，使用分类视图
        if (categoryTabs) categoryTabs.style.display = isHome ? '' : 'none';
        if (pageHome) pageHome.style.display = isHome ? '' : 'none';

        // 同步顶部分类标签高亮：主页高亮当前分类，其余页面维持原状
        if (categoryTabs && isHome && typeof window._syncCategoryTabs === 'function') {
            var curCat = (typeof window.getCurrentCategory === 'function') ? window.getCurrentCategory() : 'recommend';
            window._syncCategoryTabs(curCat || 'recommend');
        }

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
                // 新闻类语言偏好变更后回到首页：重建当前分类视图（推荐页数据由渲染层过滤）
                if (window._lpPrefsDirty) {
                    window._lpPrefsDirty = false;
                    try { if (typeof window._refreshCategoryPages === 'function') window._refreshCategoryPages(); } catch (e) {}
                    try { if (typeof _refreshCategoryPages === 'function') _refreshCategoryPages(); } catch (e) {}
                }
                // 主页：恢复电台列表滚动位置
                _restoreScrollPosition();
                break;
            case 'explore':
                // 搜索（探索）页：渲染筛选条件与结果区
                if (typeof window.renderExplorePage === 'function') {
                    window.renderExplorePage();
                }
                break;
            case 'recording':
                // 录音页：刷新录音列表
                if (typeof window.refreshRecordings === 'function') {
                    window.refreshRecordings();
                }
                break;
            case 'mine':
                // 我的页：刷新用户信息，并把各栏目重置为「默认收起」
                if (typeof window.refreshMinePage === 'function') {
                    window.refreshMinePage();
                }
                if (typeof window.mineCollapseAll === 'function') {
                    window.mineCollapseAll();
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
