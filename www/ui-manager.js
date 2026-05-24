/**
 * ui-manager.js - UI 管理模块
 * 筛选菜单、语言按钮排序等 UI 交互
 * 必须在 station-manager.js 之后加载（依赖 filterByLanguage）
 */

'use strict';

// ============ 语言按钮（已合并到溢出菜单，保留空函数兼容调用）============

// 不再需要动态语言槽，initLanguageButtons 保留为空函数兼容调用
function initLanguageButtons() {
    // 已无动态语言槽，所有语言选项统一在底部 overflow 菜单中
}

// 动态语言槽已从 DOM 移除，renderLanguageSlots 为空函数
function renderLanguageSlots() {
    // 已无动态语言槽
}

// 所有语言选项统一在底部溢出菜单中，不再需要 promoteLanguage
function promoteLanguage(lang) {
    // 已无动态语言槽
}

// ============ 切换底部筛选按钮溢出菜单 ============

function toggleFilterOverflow() {
    var menu = document.getElementById('bottomFilterOverflowMenu');
    if (!menu) return;
    menu.classList.toggle('show');
}

function closeFilterOverflow() {
    var menu = document.getElementById('bottomFilterOverflowMenu');
    if (menu) menu.classList.remove('show');
}

console.log('[ui-manager.js] 已加载');
