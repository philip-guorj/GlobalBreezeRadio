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
        mine: 'pageMine'
    };

    // 底部导航按钮ID映射
    // （2026-11-04 审核合规：下载管理页已随离线下载功能移除，不再有任何入口）
    var NAV_IDS = {
        home: 'navHome',
        explore: 'navSearch',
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
        // 分类标签栏仅在主页显示（推荐/收藏/历史均为首页内视图；2026-11-06 历史上移后无独立历史页）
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
     * 底部「主页」导航入口。
     * 推荐/收藏/历史都是首页内的子视图，底部“主页”不代表任何一个子视图；
     * 从收藏/历史等子视图点它应退回默认的推荐视图，否则页面停在原子视图、
     * 底栏却高亮“主页”，用户会以为返回失效。
     * 已在推荐视图时只做页面激活（保留滚动位置，不重渲染）。
     */
    window.goHome = function() {
        var cat = (typeof window.getCurrentCategory === 'function') ? window.getCurrentCategory() : 'recommend';
        if (cat && cat !== 'recommend' && typeof window.switchCategory === 'function') {
            window.switchCategory('recommend');
            return;
        }
        window.switchPage('home');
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
            case 'mine':
                // 我的页：刷新用户信息，并把各栏目重置为「默认收起」
                if (typeof window.refreshMinePage === 'function') {
                    window.refreshMinePage();
                }
                if (typeof window.mineCollapseAll === 'function') {
                    window.mineCollapseAll();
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
