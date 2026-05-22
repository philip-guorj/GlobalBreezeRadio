/**
 * ui-manager.js - UI 管理模块
 * 筛选菜单、语言按钮排序等 UI 交互
 * 必须在 station-manager.js 之后加载（依赖 filterByLanguage）
 */

'use strict';

// ============ 语言按钮自动排序 ============
let visibleLanguages = ['chinese', 'english'];  // 默认显示中文和英文

function initLanguageButtons() {
    var saved = localStorage.getItem('visibleLanguages');
    if (saved) {
        try { visibleLanguages = JSON.parse(saved); } catch(e) {}
    }
    renderLanguageSlots();
}

function renderLanguageSlots() {
    var slot1 = document.getElementById('langSlot1');
    var slot2 = document.getElementById('langSlot2');
    var allLangNames = {
        chinese:'中文', english:'英文', japanese:'日语', korean:'韩语', french:'法语',
        german:'德语', russian:'俄语', spanish:'西班牙语', portuguese:'葡萄牙语',
        italian:'意大利语', dutch:'荷兰语', arabic:'阿拉伯语', hindi:'印地语',
        thai:'泰语', vietnamese:'越南语'
    };
    var isActive = function(lang) {
        var btn = document.querySelector('.filter-btn[data-lang="' + lang + '"]');
        return btn && btn.classList.contains('active');
    };
    if (slot1) {
        var l1 = visibleLanguages[0] || 'chinese';
        slot1.innerHTML = '<button class="filter-btn' + (isActive(l1) ? ' active' : '') + '" data-lang="' + l1 + '" onclick="filterByLanguage(\'' + l1 + '\', this)">' + allLangNames[l1] + '</button>';
    }
    if (slot2) {
        var l2 = visibleLanguages[1] || 'english';
        slot2.innerHTML = '<button class="filter-btn' + (isActive(l2) ? ' active' : '') + '" data-lang="' + l2 + '" onclick="filterByLanguage(\'' + l2 + '\', this)">' + allLangNames[l2] + '</button>';
    }
}

function promoteLanguage(lang) {
    if (lang === 'all' || lang === 'favorites') return;
    visibleLanguages = visibleLanguages.filter(function(l) { return l !== lang; });
    visibleLanguages.unshift(lang);
    visibleLanguages = visibleLanguages.slice(0, 2);
    localStorage.setItem('visibleLanguages', JSON.stringify(visibleLanguages));
    renderLanguageSlots();
}

// ============ 切换筛选按钮溢出菜单 ============

function toggleFilterOverflow() {
    const menu = document.getElementById('filterOverflowMenu');
    const btn = document.getElementById('filterOverflowBtn');
    if (!menu || !btn) return;

    if (menu.classList.contains('show')) {
        menu.classList.remove('show');
    } else {
        const rect = btn.getBoundingClientRect();
        let left = rect.left;
        let top = rect.bottom + 5;

        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
        menu.classList.add('show');
    }
}

function closeFilterOverflow() {
    const menu = document.getElementById('filterOverflowMenu');
    if (menu) {
        menu.classList.remove('show');
    }
}

console.log('[ui-manager.js] 已加载');
