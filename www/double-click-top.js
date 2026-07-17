// ============ 双击回顶功能 ============
(function() {
    'use strict';

    // 检查是否应该忽略双击事件
    function shouldIgnoreDoubleClick(target) {
        var tagName = target.tagName.toLowerCase();
        var ignoreTags = ['input', 'textarea', 'button', 'select', 'a'];
        if (ignoreTags.indexOf(tagName) !== -1) return true;

        // 检查是否在可编辑元素内
        if (target.isContentEditable) return true;

        // 检查是否有 data-no-dblclick 属性
        if (target.hasAttribute('data-no-dblclick')) return true;

        // 检查是否在 filter-overflow-menu 内（避免与菜单冲突）
        if (target.closest('.filter-overflow-menu')) return true;

        // 检查是否在电台列表内（避免干扰双击切换收藏）
        if (target.closest('.station-item, #stationListContainer, #favoritesList')) return true;

        return false;
    }

    // 滚动到顶部
    function scrollToTop() {
        // 优先滚动虚拟滚动容器（如果存在）
        var vsWrapper = document.getElementById('virtualScrollWrapper');
        if (vsWrapper) {
            vsWrapper.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        // 视觉反馈：图标轻微动画
        var icon = document.getElementById('playIcon');
        if (icon) {
            icon.style.transform = 'perspective(300px) translateZ(20px)';
            setTimeout(function() {
                icon.style.transform = '';
            }, 300);
        }
    }

    // 添加双击事件监听器
    document.addEventListener('dblclick', function(event) {
        // 检查是否应该忽略此次双击
        if (shouldIgnoreDoubleClick(event.target)) return;

        // 检查是否在 app-container 内
        var appContainer = document.querySelector('.app-container');
        if (appContainer && !appContainer.contains(event.target)) return;

        // 执行回顶
        scrollToTop();
    });

    console.log('✅ 双击回顶功能已启用（原生 dblclick 事件）');
})();
