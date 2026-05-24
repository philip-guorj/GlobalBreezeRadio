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
    var slot1 = document.getElementById('langSlot1') || document.getElementById('bottomLangSlot1');
    var slot2 = document.getElementById('langSlot2') || document.getElementById('bottomLangSlot2');
    var allLangNames = {
        chinese: window.t('filterChinese'), english: window.t('filterEnglish'),
        japanese: window.t('langJapanese'), korean: window.t('langKorean'),
        french: window.t('langFrench'), german: window.t('langGerman'),
        russian: window.t('langRussian'), spanish: window.t('langSpanish'),
        portuguese: window.t('langPortuguese'), italian: window.t('langItalian'),
        dutch: window.t('langDutch'), arabic: window.t('langArabic'),
        hindi: window.t('langHindi'), thai: window.t('langThai'),
        vietnamese: window.t('langVietnamese')
    };
    var isActive = function(lang) {
        var btn = document.querySelector('.filter-btn[data-lang="' + lang + '"]');
        return btn && btn.classList.contains('active');
    };
    var makeBtn = function(lang) {
        var name = allLangNames[lang] || lang;
        var cls = 'filter-btn' + (isActive(lang) ? ' active' : '');
        return '<button class="' + cls + '" data-lang="' + lang + '" onclick="filterByLanguage(\'' + lang + '\', this)">' + name + '</button>';
    };
    if (slot1) slot1.innerHTML = makeBtn(visibleLanguages[0] || 'chinese');
    if (slot2) slot2.innerHTML = makeBtn(visibleLanguages[1] || 'english');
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
    // 同时支持顶部（已移除）和底部弹出菜单
    var menu = document.getElementById('filterOverflowMenu') || document.getElementById('bottomFilterOverflowMenu');
    var btn = document.getElementById('filterOverflowBtn') || document.getElementById('bottomFilterOverflowBtn');
    if (!menu) return;

    if (menu.classList.contains('show')) {
        menu.classList.remove('show');
    } else {
        if (btn) {
            var rect = btn.getBoundingClientRect();
            menu.style.left = rect.left + 'px';
            menu.style.top = (rect.bottom + 5) + 'px';
        }
        menu.classList.add('show');
    }
}

function closeFilterOverflow() {
    var menu = document.getElementById('filterOverflowMenu') || document.getElementById('bottomFilterOverflowMenu');
    if (menu) menu.classList.remove('show');
}

console.log('[ui-manager.js] 已加载');

// 补调 promoteLanguage：防止 station-manager.js 先加载时漏调
(function() {
    const activeBtn = document.querySelector('.filter-btn.active');
    if (activeBtn) {
        const lang = activeBtn.getAttribute('data-lang');
        if (lang && lang !== 'all' && lang !== 'favorites' && typeof promoteLanguage === 'function') {
            console.log('[ui-manager.js] 补调 promoteLanguage:', lang);
            promoteLanguage(lang);
        }
    }
})();
