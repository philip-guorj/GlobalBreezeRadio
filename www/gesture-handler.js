/**
 * BR Gesture Handler — 手势操作模块
 * 
 * 功能：
 * 1. 边缘滑动返回（关闭 overlay → 退出确认）
 * 2. Web Share API 支持
 */

// ============ 全局状态 ============
let touchStartX = 0;
let touchStartY = 0;
let isSwiping = false;
let isEdgeSwipe = false;
let edgeSwipeInProgress = false;
let _lastBackPressTime = 0;  // 上次按返回的时间戳（双击退出用）

// ============ 分类标签滑动切换 ============
const SWIPE_THRESHOLD = 40; // 最小滑动距离（px）

/**
 * 获取分类滑动顺序：动态跟随页面实际渲染的 tab 顺序，
 * 避免硬编码顺序与页面 tab 不一致导致滑不到某些分类。
 */
function getCategoryOrder() {
    var tabs = document.querySelectorAll('.category-tab');
    var order = [];
    for (var i = 0; i < tabs.length; i++) {
        var cat = tabs[i].getAttribute('data-category');
        // history 是独立页面（收听历史），不属于主页内的分类视图，不参与左右滑动切换
        if (cat && cat !== 'history') order.push(cat);
    }
    return order.length ? order : ['recommend', 'favorites', 'category'];
}

// ============ 下拉刷新状态 ============
let ptrActive = false;
let ptrDistance = 0;
let ptrThreshold = 80; // 触发刷新所需下拉距离
let ptrRefreshing = false;

// ============ 触摸事件处理 ============

/**
 * 检测元素是否在 DOM 中且可见（不依赖 offsetParent，因为 position:fixed 元素 offsetParent 为 null）
 * @param {Element} el
 * @returns {boolean}
 */
function isElementVisible(el) {
    if (!el || !document.body.contains(el)) return false;
    if (el.offsetParent !== null) return true;               // 普通定位元素
    if (el.offsetWidth > 0 || el.offsetHeight > 0) return true; // 有尺寸即可见
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    // position:fixed 元素 → 只要在 DOM 中且非 hidden 就认为可见
    return true;
}

/**
 * 检测是否有可见的 overlay
 * @returns {boolean}
 */
function hasVisibleOverlay() {
    const selectors = [
        '.br-auth-overlay.br-auth-visible',
        '.help-overlay',                   // 设置/帮助/关于/用户信息 使用此 class
        '.br-confirm-overlay',
        '.cache-picker-overlay',
        '.cache-manager-overlay',
        '[style*="display: flex"][class*="overlay"]',
        '[style*="display: block"][class*="overlay"]'
    ];
    
    for (const selector of selectors) {
        const elements = document.querySelectorAll(selector);
        if (elements.length > 0) {
            for (const el of elements) {
                if (isElementVisible(el)) return true;
            }
        }
    }
    
    return false;
}

/**
 * 检测并关闭最顶层的 overlay（使用元素检测而非函数存在性检测）
 * @returns {boolean} 是否成功关闭了 overlay
 */
function closeTopmostOverlay() {
    // 按 z-index 找到最顶层的 overlay 元素
    const allOverlayCandidates = document.querySelectorAll(
        '.help-overlay, .br-auth-overlay, .br-confirm-overlay, ' +
        '.cache-picker-overlay, .cache-manager-overlay, ' +
        '[class*="overlay"]'
    );
    
    let topOverlay = null;
    let maxZIndex = -1;
    
    for (const el of allOverlayCandidates) {
        if (!isElementVisible(el)) continue;
        const zIndex = parseInt(getComputedStyle(el).zIndex) || 0;
        // .help-overlay 里面的 help-panel 不是 overlay 本身，需要排除
        if (el.classList.contains('help-panel')) continue;
        if (zIndex > maxZIndex) {
            maxZIndex = zIndex;
            topOverlay = el;
        }
    }
    
    if (topOverlay) {
        // 如果有专门的关闭函数，优先调用
        if (topOverlay.classList.contains('br-auth-overlay')) {
            if (typeof window.closeLogin === 'function') {
                window.closeLogin();
            } else {
                topOverlay.classList.remove('br-auth-visible');
                topOverlay.classList.add('br-auth-fadeout');
                setTimeout(() => {
                    topOverlay.style.display = 'none';
                    topOverlay.classList.remove('br-auth-fadeout');
                }, 400);
            }
        } else if (topOverlay.classList.contains('help-overlay')) {
            // 设置/帮助/关于 都使用 help-overlay 类
            if (typeof window.closeSettings === 'function') {
                window.closeSettings();
            } else if (typeof window.closeHelpPanel === 'function') {
                window.closeHelpPanel();
            } else if (typeof window.closeAboutPanel === 'function') {
                window.closeAboutPanel();
            } else if (typeof window.closeUserProfile === 'function') {
                window.closeUserProfile();
            } else {
                topOverlay.remove();
            }
        } else {
            topOverlay.remove();
        }
        
        return true;
    }
    
    return false;
}


/**
 * 取消退出确认
 */
function dismissExitConfirm() {
    showExitConfirm = false;
    const confirmBox = document.getElementById('brExitConfirm');
    if (confirmBox) {
        confirmBox.style.opacity = '0';
        setTimeout(function() {
            if (confirmBox.parentNode) confirmBox.remove();
        }, 300);
    }
}


/**
 * 触摸开始事件
 */
function handleTouchStart(e) {
    if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        isSwiping = true;
        
        // 检测边缘滑动（从屏幕左右两侧边缘开始）
        const screenWidth = window.innerWidth;
        const edgeThreshold = 30;
        
        if (touchStartX < edgeThreshold || touchStartX > screenWidth - edgeThreshold) {
            isEdgeSwipe = true;
        } else {
            isEdgeSwipe = false;
        }
    }
}

/**
 * 触摸移动事件
 */
function handleTouchMove(e) {
    if (!isSwiping || e.touches.length !== 1) return;
    
    const touchX = e.touches[0].clientX;
    const touchY = e.touches[0].clientY;
    const deltaX = touchX - touchStartX;
    const deltaY = touchY - touchStartY;
    
    // ===== 下拉刷新（仅在页面顶部 + 主页或下载管理页） =====
    var scrollTop = window.pageYOffset || document.documentElement.scrollTop;
    var isHome = (typeof window.getCurrentPage === 'function' && window.getCurrentPage() === 'home');
    var isRecording = (typeof window.getCurrentPage === 'function' && window.getCurrentPage() === 'recording');
    if (!ptrRefreshing && (isHome || isRecording) && scrollTop === 0 && deltaY > 10 && Math.abs(deltaY) > Math.abs(deltaX)) {
        e.preventDefault();
        ptrActive = true;
        ptrDistance = deltaY;
        updatePtrUI();
        return;
    }
    if (ptrActive && deltaY > 0) {
        e.preventDefault();
        ptrDistance = deltaY;
        updatePtrUI();
        return;
    }

    // 处理边缘滑动返回（关闭 overlay → 关闭浮动页）
    if (isEdgeSwipe) {
        const absDeltaX = Math.abs(deltaX);
        
        // 从边缘向内滑动 > 30px，且横向滑动大于纵向滑动
        if (absDeltaX > 30 && absDeltaX > Math.abs(deltaY)) {
            if (e.preventDefault) e.preventDefault();
            
            edgeSwipeInProgress = true;
            setTimeout(function() { edgeSwipeInProgress = false; }, 500);
            
            // 关闭最顶层 overlay
            if (hasVisibleOverlay()) {
                closeTopmostOverlay();
            } else if (window.isStationPlayerOpen && window.isStationPlayerOpen()) {
                if (typeof window.closeStationPlayerPage === 'function')
                    window.closeStationPlayerPage();
            }
            
            touchStartX = touchX;
            touchStartY = touchY;
            isEdgeSwipe = false;
            return;
        }
    }
}

/**
 * 判断触摸是否在横向滚动容器内
 */
function isInsideHorizontalScroll(el) {
    while (el && el !== document.body) {
        if (el.classList && el.classList.contains('category-row-scroll')) {
            return true;
        }
        el = el.parentElement;
    }
    return false;
}

/**
 * 触摸结束事件
 */
function handleTouchEnd(e) {
    if (!isSwiping) { isEdgeSwipe = false; return; }
    isSwiping = false;
    isEdgeSwipe = false;

    // ===== 下拉刷新：松手触发 =====
    if (ptrActive) {
        ptrActive = false;
        if (ptrDistance >= ptrThreshold) {
            triggerPtrRefresh();
        } else {
            resetPtrUI();
        }
        return;
    }

    // 检测分类标签切换滑动（主页内分类 + 历史页）
    var isHome = (typeof window.getCurrentPage === 'function' && window.getCurrentPage() === 'home');
    var isHistory = (typeof window.getCurrentPage === 'function' && window.getCurrentPage() === 'history');
    if (!isHome && !isHistory) return;

    var touch = e.changedTouches[0];
    if (!touch) return;

    var deltaX = touch.clientX - touchStartX;
    var deltaY = touch.clientY - touchStartY;

    // 只处理水平滑动（横向距离 > 纵向距离 * 1.5）
    if (Math.abs(deltaX) < SWIPE_THRESHOLD || Math.abs(deltaX) < Math.abs(deltaY) * 1.5) return;

    // 跳过横向滚动容器内的滑动
    if (isInsideHorizontalScroll(e.target)) return;

    // 历史页 → 左滑返回主页
    if (isHistory && deltaX > 0) {
        if (typeof window.switchPage === 'function') {
            window.switchPage('home');
        }
        return;
    }

    // 主页 → 滑到分类切换或历史页
    if (isHome) {
        // 获取当前分类
        var currentCat = 'recommend';
        var activeTab = document.querySelector('.category-tab.active');
        if (activeTab) {
            currentCat = activeTab.getAttribute('data-category') || 'recommend';
        }

        var categoryOrder = getCategoryOrder();
        var currentIdx = categoryOrder.indexOf(currentCat);
        if (currentIdx === -1) return;

        var nextIdx;
        if (deltaX < 0) {
            nextIdx = Math.min(currentIdx + 1, categoryOrder.length - 1);
        } else {
            nextIdx = Math.max(currentIdx - 1, 0);
        }

        if (nextIdx !== currentIdx) {
            var nextCat = categoryOrder[nextIdx];
            var nextTab = document.querySelector('.category-tab[data-category="' + nextCat + '"]');
            if (nextTab && typeof window.switchCategory === 'function') {
                window.switchCategory(nextCat, nextTab);
            }
        }

        // 在最后一个分类时，继续向右滑动进入历史页
        if (deltaX < 0 && currentIdx === categoryOrder.length - 1) {
            if (typeof window.switchPage === 'function') {
                window.switchPage('history');
            }
        }
    }
}

// ============ 下拉刷新 UI ============

// 下拉刷新文案：走 i18n（英文界面下此前一直显示"下拉刷新/释放刷新/刷新中..."）
function _ptrT(key, fallback) {
    try {
        if (typeof window.t === 'function') {
            var s = window.t(key);
            if (s && s !== key) return s;
        }
    } catch (e) { /* ignore */ }
    return fallback;
}

function updatePtrUI() {
    var el = document.getElementById('ptrIndicator');
    if (!el) return;
    var text = '';
    if (ptrDistance >= ptrThreshold) {
        el.className = 'ptr-indicator release';
        text = _ptrT('ptrRelease', '释放刷新');
    } else if (ptrDistance > 10) {
        el.className = 'ptr-indicator pulling';
        text = _ptrT('ptrPull', '下拉刷新');
    }
    var textEl = el.querySelector('.ptr-text');
    if (textEl && text) textEl.textContent = text;
}

function resetPtrUI() {
    ptrDistance = 0;
    var el = document.getElementById('ptrIndicator');
    if (el) el.className = 'ptr-indicator';
}

function triggerPtrRefresh() {
    ptrRefreshing = true;
    var el = document.getElementById('ptrIndicator');
    if (el) { el.className = 'ptr-indicator refreshing'; var t = el.querySelector('.ptr-text'); if (t) t.textContent = _ptrT('ptrRefreshing', '刷新中...'); }

    // 根据当前页面调用不同的刷新函数
    var currentPage = (typeof window.getCurrentPage === 'function') ? window.getCurrentPage() : 'home';
    if (currentPage === 'recording') {
        // 下载管理页面：刷新下载列表
        if (typeof window.refreshRecordings === 'function') {
            window.refreshRecordings();
        }
    } else if (currentPage === 'history') {
        // 收听历史页：刷新历史列表
        if (typeof window.refreshHistoryPage === 'function') {
            window.refreshHistoryPage();
        }
    } else if (currentPage === 'home') {
        // 主页：重新渲染当前分类内容（使用 getCurrentCategory 而非查询 DOM，更可靠）
        if (typeof window.switchCategory === 'function') {
            var cat = (typeof window.getCurrentCategory === 'function' ? window.getCurrentCategory() : null) || 'recommend';
            var tab = document.querySelector('.category-tab[data-category="' + cat + '"]');
            window.switchCategory(cat, tab || null);
        }
    }

    // 延迟重置状态
    setTimeout(function() {
        ptrRefreshing = false;
        resetPtrUI();
    }, 600);
}

// ============ Web Share API 支持 ============

/**
 * 使用 Web Share API 分享
 * @param {object} station - 电台对象
 */
function shareStation(station) {
    if (!station) return;

    try { window.trackBehavior && window.trackBehavior.event('share', station.id || station.uuid, { channel: 'native' }); } catch(e) {}

    const shareData = {
        title: station.name || 'GlobalBreezeRadio',
        text: '分享一个很棒的电台给你：【' + (station.name || '未知电台') + '】',
        url: window.location.href
    };
    
    if (navigator.share) {
        navigator.share(shareData).catch(function(err) {
            console.log('[gesture-handler] 分享失败:', err);
        });
    } else {
        // 降级方案：复制链接到剪贴板
        if (navigator.clipboard) {
            navigator.clipboard.writeText(shareData.url).then(function() {
                if (window.showToast) {
                    window.showToast('链接已复制，去聊天粘贴分享吧', 'info', 3000);
                }
            });
        }
    }
}

// ============ 初始化 ============

function initGestures() {
    try {
        // 使用 passive: true 不干扰浏览器原生滚动
        document.addEventListener('touchstart', handleTouchStart, { passive: true });
        document.addEventListener('touchmove', handleTouchMove, { passive: true });
        document.addEventListener('touchend', handleTouchEnd, { passive: true });
    } catch(e) {
        console.error('[gesture-handler] initGestures error:', e.message);
    }
}

/**
 * 处理系统返回键/手势（由 MainActivity.onBackPressed 调用）
 * 优先级：overlay → 浮动页 → 非主页回主页 → 主页双击退出
 */
window.handleBackButton = function() {
    // 跳过：边缘滑动正在进行中（由 handleTouchMove 处理）
    if (edgeSwipeInProgress) {
        edgeSwipeInProgress = false;
        return;
    }
    
    // 1. 有可见 overlay → 关闭最顶层
    if (hasVisibleOverlay()) {
        closeTopmostOverlay();
        return;
    }
    
    // 2. 浮动播放页打开 → 关闭
    if (window.isStationPlayerOpen && window.isStationPlayerOpen()) {
        if (typeof window.closeStationPlayerPage === 'function') {
            window.closeStationPlayerPage();
            return;
        }
    }
    
    // 3. 非主页 → 回到主页
    var curPage = (typeof window.getCurrentPage === 'function') ? window.getCurrentPage() : 'home';
    if (curPage !== 'home') {
        if (typeof window.switchPage === 'function') {
            window.switchPage('home');
        }
        return;
    }
    
    // 4. 主页 → 双击退出（2 秒内按两次）
    var now = Date.now();
    if (now - _lastBackPressTime < 2000) {
        // 第二次按 → 退出
        if (typeof window.exitApp === 'function') {
            window.exitApp();
        } else {
            window.close();
        }
    } else {
        _lastBackPressTime = now;
        if (typeof window.showToast === 'function') {
            window.showToast('再按一次退出', 'info', 2000);
        }
    }
};

// ============ 导出接口 ============
window.initGestures = initGestures;
window.shareStation = shareStation;
window.handleBackButton = window.handleBackButton;
window.dismissExitConfirm = dismissExitConfirm;
