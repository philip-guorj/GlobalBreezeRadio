/**
 * BR Gesture Handler — 手势操作模块
 * 
 * 功能：
 * 1. 左右滑动切换页面（收藏/推荐/语言）
 * 2. 左滑显示下载按钮
 * 3. 上滑刷新电台列表
 * 4. 双指缩放切换视图
 * 5. 边缘滑动返回（关闭 overlay → 退出确认）
 * 6. Web Share API 支持
 */

// ============ 全局状态 ============
let currentPage = 'recommend'; // 'favorites' | 'recommend' | 'language'
let touchStartX = 0;
let touchStartY = 0;
let touchStartTime = 0;
let isSwiping = false;
let pinchStartDistance = 0;
let pinchStartScale = 1;
let currentViewMode = 'list'; // 'list' | 'card'
let viewScale = 1;
let lastPinchTime = 0;
let isEdgeSwipe = false;
let edgeSwipeDirection = 0; // -1: 从左侧向右, 1: 从右侧向左
let overlayCloseCount = 0; // 已关闭的 overlay 数量
let showExitConfirm = false; // 是否显示退出确认框
let exitConfirmTimer = null; // 退出确认框定时器
let edgeSwipeInProgress = false; // 边缘滑动进行中，防止 handleBackButton 重复处理

// ============ 页面切换 ============

/**
 * 切换到指定页面
 * @param {'favorites'|'recommend'|'language'} page
 */
function switchToPage(page) {
    const validPages = ['favorites', 'recommend', 'language'];
    if (!validPages.includes(page)) return;
    
    const prevPage = currentPage;
    currentPage = page;
    
    // 触发页面切换事件
    if (window.eventBus) {
        window.eventBus.emit('page-switched', { from: prevPage, to: page });
    }
    
    // 获取页面元素
    const favoritesSection = document.getElementById('favoritesSection');
    const stationList = document.getElementById('stationList');
    
    // 隐藏所有页面
    if (favoritesSection) favoritesSection.style.display = 'none';
    if (stationList) stationList.style.display = 'none';
    
    // 显示目标页面
    switch(page) {
        case 'favorites':
            if (favoritesSection) {
                favoritesSection.style.display = '';
                if (typeof window.displayFavorites === 'function') {
                    window.displayFavorites();
                }
            }
            break;
        case 'recommend':
            if (stationList) {
                stationList.style.display = '';
            }
            break;
        case 'language':
            // 语言筛选复用 stationList，通过 filterByLanguage 显示
            if (stationList) {
                stationList.style.display = '';
                if (typeof window.filterByLanguage === 'function') {
                    window.filterByLanguage('all');
                }
            }
            break;
    }
}

// ============ 触摸事件处理 ============

/**
 * 计算两点之间的距离
 */
function getDistance(touch1, touch2) {
    const dx = touch1.clientX - touch2.clientX;
    const dy = touch1.clientY - touch2.clientY;
    return Math.sqrt(dx * dx + dy * dy);
}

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
        '.filter-overflow-menu.show',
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
        console.log('[gesture-handler] 关闭顶层 overlay:', topOverlay.className, 'z-index:', maxZIndex);
        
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
        
        overlayCloseCount++;
        return true;
    }
    
    return false;
}

/**
 * 显示退出确认框（纯内联样式，不依赖 CSS class 动画，确保 WebView 可见）
 */
function showExitConfirmDialog() {
    if (showExitConfirm) return;
    showExitConfirm = true;
    
    // 创建确认框
    let confirmBox = document.getElementById('brExitConfirm');
    if (!confirmBox) {
        confirmBox = document.createElement('div');
        confirmBox.id = 'brExitConfirm';
        confirmBox.className = 'br-confirm-overlay';
        // 覆盖 CSS 类中的 animation/display，使用纯内联控制
        confirmBox.style.cssText = 'position: fixed; top: 0; left: 0; width: 100%; height: 100%; z-index: 999999; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 0.3s ease;';
        confirmBox.innerHTML = [
            '<div class="auth-particles" id="exitParticles"></div>',
            '<div id="exitCard" style="position:relative;z-index:1;width:100%;max-width:340px;margin:0 16px;background:linear-gradient(145deg,#0f1e37,#08142d);border-radius:20px;padding:24px 20px 20px;box-shadow:0 12px 60px rgba(0,0,0,0.5);border:1px solid rgba(75,127,179,0.2);text-align:center;opacity:1;">',
                '<div style="font-size:28px;margin-bottom:16px;">📻</div>',
                '<h2 style="font-size:22px;font-weight:600;color:#f1f5f9;margin-bottom:10px;">' + (window.t ? window.t('exitConfirmTitle') : '不听了？') + '</h2>',
                '<p style="font-size:14px;color:#94a3b8;margin-bottom:20px;">' + (window.t ? window.t('exitConfirmDesc') : '再次滑动退出寰宇听风') + '</p>',
                '<div style="font-size:12px;color:#64748b;">' + (window.t ? window.t('exitConfirmHint') : '滑动确认退出') + '</div>',
                '<button id="exitContinueBtn" style="margin-top:20px;padding:12px 40px;background:linear-gradient(135deg,#4b7fb3,#60a5fa);color:#fff;border:none;border-radius:10px;font-size:16px;font-weight:600;cursor:pointer;box-shadow:0 4px 12px rgba(75,127,179,0.3);">继续听</button>',
            '</div>'
        ].join('');
        document.body.appendChild(confirmBox);
        
        // "继续听"按钮点击事件
        var continueBtn = document.getElementById('exitContinueBtn');
        if (continueBtn) {
            continueBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                dismissExitConfirm();
            });
        }
        
        // 双 RAF 确保下一帧才触发渐变，WebView 可靠显示
        requestAnimationFrame(function() {
            requestAnimationFrame(function() {
                confirmBox.style.opacity = '1';
            });
        });
        
        // 点击 overlay 背景自身取消退出
        confirmBox.addEventListener('click', function(e) {
            if (e.target === confirmBox) {
                dismissExitConfirm();
            }
        });
        
        // 粒子效果（从简）
        const container = document.getElementById('exitParticles');
        if (container && container.children.length === 0) {
            const count = Math.min(24, Math.floor(window.innerWidth / 30));
            for (let i = 0; i < count; i++) {
                const dot = document.createElement('div');
                dot.className = 'auth-particle';
                var s = (Math.random() * 3 + 1).toFixed(1);
                dot.style.cssText = 'left:' + (Math.random() * 100).toFixed(0) + '%;top:' + (Math.random() * 100).toFixed(0) + '%;width:' + s + 'px;height:' + s + 'px;animation-delay:' + (Math.random() * 8).toFixed(1) + 's;animation-duration:' + (4 + Math.random() * 6).toFixed(1) + 's;opacity:' + (0.2 + Math.random() * 0.5).toFixed(2);
                container.appendChild(dot);
            }
        }
    }
    
    // 不覆盖 touchStartX/touchStartY —— 让 handleTouchStart 正确记录实际触摸位置
}

/**
 * 退出确认框触摸开始
 */
function handleExitConfirmStart(e) {
    if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
    }
}

/**
 * 退出确认框触摸移动
 */
function handleExitConfirmMove(e) {
    if (!showExitConfirm || e.touches.length !== 1) return;
    
    const touchX = e.touches[0].clientX;
    const deltaX = Math.abs(touchX - touchStartX);
    
    // 横向滑动 > 50px 确认退出
    if (deltaX > 50) {
        e.preventDefault();
        confirmExitApp();
    }
}

/**
 * 退出确认框触摸结束
 */
function handleExitConfirmEnd() {
    // 重置状态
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
 * 确认退出 APP
 */
function confirmExitApp() {
    showExitConfirm = false;
    
    // 移除确认框
    const confirmBox = document.getElementById('brExitConfirm');
    if (confirmBox) {
        confirmBox.style.opacity = '0';
        setTimeout(function() {
            if (confirmBox.parentNode) confirmBox.remove();
        }, 300);
    }
    
    // 调用退出 API
    if (typeof window.exitApp === 'function') {
        window.exitApp();
    } else {
        // 兜底：尝试关闭窗口（对 Web 有效）
        window.close();
    }
}

/**
 * 触摸开始事件
 */
function handleTouchStart(e) {
    console.log('[gesture-handler] touchstart 触发, x:', e.touches[0]?.clientX, 'y:', e.touches[0]?.clientY, 'target:', e.target?.tagName);
    if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
        isSwiping = true;
        
        // 检测边缘滑动（从屏幕左右两侧边缘开始）
        const screenWidth = window.innerWidth;
        const edgeThreshold = 50; // 放宽边缘检测范围
        
        if (touchStartX < edgeThreshold) {
            // 从左侧边缘向内滑动
            isEdgeSwipe = true;
            edgeSwipeDirection = 1; // 向右
            console.log('[gesture-handler] 检测到左侧边缘滑动起始:', touchStartX, screenWidth);
        } else if (touchStartX > screenWidth - edgeThreshold) {
            // 从右侧边缘向内滑动
            isEdgeSwipe = true;
            edgeSwipeDirection = -1; // 向左
            console.log('[gesture-handler] 检测到右侧边缘滑动起始:', touchStartX, screenWidth);
        } else {
            isEdgeSwipe = false;
            edgeSwipeDirection = 0;
        }
    } else if (e.touches.length === 2) {
        // 双指缩放
        pinchStartDistance = getDistance(e.touches[0], e.touches[1]);
        pinchStartScale = viewScale || 1;
    }
}

/**
 * 触摸移动事件
 */
function handleTouchMove(e) {
    console.log('[gesture-handler] touchmove 触发, x:', e.touches[0]?.clientX, 'isEdgeSwipe:', isEdgeSwipe, 'isSwiping:', isSwiping);
    if (!isSwiping || e.touches.length !== 1) return;
    
    const touchX = e.touches[0].clientX;
    const touchY = e.touches[0].clientY;
    const deltaX = touchX - touchStartX;
    const deltaY = touchY - touchStartY;
    const deltaTime = Date.now() - touchStartTime;
    
    // 处理退出确认框的滑动检测
    if (showExitConfirm) {
        const absDeltaX = Math.abs(deltaX);
        
        // 横向滑动 > 50px 确认退出
        if (absDeltaX > 50) {
            e.preventDefault();
            confirmExitApp();
        }
        return;
    }
    
    // 处理边缘滑动返回（从左右两侧边缘向内滑动）
    // 必须在页面切换逻辑之前检测，优先级更高
    if (isEdgeSwipe) {
        const absDeltaX = Math.abs(deltaX);
        
        console.log('[gesture-handler] 边缘滑动检测:', {
            deltaX,
            deltaY,
            absDeltaX,
            isEdgeSwipe,
            touchStartX,
            touchX
        });
        
        // 从边缘向内滑动 > 30px，且横向滑动大于纵向滑动
        if (absDeltaX > 30 && absDeltaX > Math.abs(deltaY)) {
            console.log('[gesture-handler] 触发边缘滑动！');
            if (e.preventDefault) {
                e.preventDefault();
            }
            
            // 标记边缘滑动进行中，防止 onBackPressed→handleBackButton 重复处理
            edgeSwipeInProgress = true;
            setTimeout(function() { edgeSwipeInProgress = false; }, 500);
            
            // 检查是否有可见的 overlay
            if (hasVisibleOverlay()) {
                console.log('[gesture-handler] 检测到可见 overlay，关闭它');
                // 关闭最顶层的 overlay
                if (!closeTopmostOverlay()) {
                    // 如果关闭失败，显示退出确认框
                    console.log('[gesture-handler] 关闭 overlay 失败，显示退出确认框');
                    showExitConfirmDialog();
                }
            } else {
                // 没有 overlay，显示退出确认框
                console.log('[gesture-handler] 没有可见 overlay，显示退出确认框');
                showExitConfirmDialog();
            }
            
            // 重置触摸起点到当前位置，防止同一次手势的后续 touchmove 立即触发退出确认
            touchStartX = touchX;
            touchStartY = touchY;
            
            isEdgeSwipe = false;
            return; // 立即返回，不再执行页面切换逻辑
        }
    }
    
    // 处理页面切换（水平滑动）- 仅在非边缘滑动时触发
    if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 50 && !isEdgeSwipe) {
        if (e.preventDefault) {
            e.preventDefault();
        }
        
        // 根据滑动方向切换页面
        if (deltaX < 0 && currentPage !== 'language') {
            // 左滑 - 切换到下一页
            if (currentPage === 'favorites') {
                switchToPage('recommend');
            } else if (currentPage === 'recommend') {
                switchToPage('language');
            }
        } else if (deltaX > 0 && currentPage !== 'favorites') {
            // 右滑 - 切换到上一页
            if (currentPage === 'language') {
                switchToPage('recommend');
            } else if (currentPage === 'recommend') {
                switchToPage('favorites');
            }
        }
        
        // 重置起始位置
        touchStartX = touchX;
    }
    
    // 处理下拉刷新（垂直滑动）
    if (deltaY > 100 && touchStartY < 100 && currentPage === 'recommend') {
        if (e.preventDefault) {
            e.preventDefault();
        }
        // 触发刷新
        if (typeof window.loadStations === 'function') {
            window.loadStations();
        }
        touchStartY = touchY;
    }
}

/**
 * 触摸结束事件
 */
function handleTouchEnd(e) {
    isSwiping = false;
    isEdgeSwipe = false;
    edgeSwipeDirection = 0;
}

// ============ 电台卡片手势 ============

/**
 * 为电台卡片添加手势支持
 */
function addCardGestures(card, index, isFav = false) {
    let cardStartX = 0;
    let cardStartY = 0;
    let isCardSwiping = false;
    
    card.addEventListener('touchstart', function(e) {
        if (e.touches.length === 1) {
            cardStartX = e.touches[0].clientX;
            cardStartY = e.touches[0].clientY;
            isCardSwiping = true;
        }
    });
    
    card.addEventListener('touchmove', function(e) {
        if (!isCardSwiping || e.touches.length !== 1) return;
        
        const touchX = e.touches[0].clientX;
        const touchY = e.touches[0].clientY;
        const deltaX = touchX - cardStartX;
        const deltaY = touchY - cardStartY;
        
        // 左滑显示下载按钮
        if (deltaX < -30 && Math.abs(deltaX) > Math.abs(deltaY)) {
            e.preventDefault();
            card.classList.add('swiped');
        }
    });
    
    card.addEventListener('touchend', function(e) {
        isCardSwiping = false;
    });
}

// ============ Web Share API 支持 ============

/**
 * 使用 Web Share API 分享
 * @param {object} station - 电台对象
 */
function shareStation(station) {
    if (!station) return;
    
    const shareData = {
        title: station.name || 'BreezeRadio',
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
    console.log('[gesture-handler] initGestures() 被调用');
    try {
        // 添加触摸事件监听
        document.addEventListener('touchstart', handleTouchStart, { passive: false });
        document.addEventListener('touchmove', handleTouchMove, { passive: false });
        document.addEventListener('touchend', handleTouchEnd);
        
        // 初始化显示推荐页面
        switchToPage('recommend');
        
        // 为电台卡片添加手势支持
        const stationItems = document.querySelectorAll('.station-item');
        stationItems.forEach(function(card, index) {
            addCardGestures(card, index);
        });
        
        console.log('[gesture-handler] 已初始化');
    } catch(e) {
        console.error('[gesture-handler] initGestures error:', e.message);
    }
}

/**
 * 处理系统返回键/手势（由 MainActivity.onBackPressed 调用）
 * - 已显示退出确认框 → 直接退出
 * - 有可见 overlay → 关闭最顶层
 * - 无 overlay → 显示退出确认框
 */
window.handleBackButton = function() {
    console.log('[gesture-handler] handleBackButton 被触发');
    
    // 跳过：边缘滑动正在进行中（由 handleTouchMove 处理）
    if (edgeSwipeInProgress) {
        console.log('[gesture-handler] handleBackButton 跳过（边缘滑动进行中）');
        edgeSwipeInProgress = false;
        return;
    }
    
    if (showExitConfirm) {
        // 已显示退出确认框，再次返回 → 直接退出
        confirmExitApp();
        return;
    }
    
    if (hasVisibleOverlay()) {
        // 有 overlay → 关闭最顶层
        closeTopmostOverlay();
        return;
    }
    
    // 无 overlay → 显示退出确认框
    console.log('[gesture-handler] 无 overlay，显示退出确认框');
    showExitConfirmDialog();
};

// ============ 导出接口 ============
window.switchToPage = switchToPage;
window.initGestures = initGestures;
window.shareStation = shareStation;
window.handleBackButton = window.handleBackButton;
window.dismissExitConfirm = dismissExitConfirm;
