/**
 * BR Settings Panel — 设置面板模块
 * 动态创建/销毁 overlay DOM，所有文本通过 window.t() 获取翻译
 * 功能：音量稳定、AI 搜索的开关及免费次数管理
 */
(function() {
    'use strict';

    var overlay = null;

    // ============ 次数管理（localStorage） ============

    function getCount(key) {
        try { return parseInt(localStorage.getItem(key)) || 0; } catch(e) { return 0; }
    }
    function setCount(key, val) {
        try { localStorage.setItem(key, val); } catch(e) {}
    }

    // AI 搜索：免费 10 次
    var AI_KEY = 'radioAISearchCount';
    var AI_FREE = 10;
    function getAIRemaining() { return Math.max(0, AI_FREE - getCount(AI_KEY)); }
    function useAI() { setCount(AI_KEY, getCount(AI_KEY) + 1); }

    // ============ 开关状态 ============

    function getSetting(key, def) {
        var v = localStorage.getItem(key);
        return v !== null ? v === 'true' : def;
    }
    function setSetting(key, val) {
        localStorage.setItem(key, val ? 'true' : 'false');
    }

    // 音量稳定开关
    window.isVolumeStabilized = function() { return getSetting('radioVolumeStabilization', true); };
    // AI 搜索开关
    window.isAISearchEnabled = function() { return getSetting('radioAISearch', true); };

    // ============ 外部接口：AI 搜索次数校验 ============

    /**
     * 检查能否使用 AI 搜索，能则扣减次数返回 true
     * 不能则返回 false（此时调用方应降级到模糊搜索）
     */
    window.checkAndUseAISearch = function() {
        if (!getSetting('radioAISearch', true)) return false;
        var remaining = getAIRemaining();
        if (remaining > 0) {
            useAI();
            return true;
        }
        return false;
    };

    /**
     * 获取 AI 搜索剩余次数
     */
    window.getAISearchRemaining = function() {
        return getAIRemaining();
    };

    // ============ 面板构建 ============

    window.showSettings = function() {
        if (overlay) { closeSettings(); return; }
        console.log('[BR] Settings panel opened');

        overlay = document.createElement('div');
        overlay.className = 'help-overlay';
        overlay.onclick = function(e) {
            if (e.target === overlay) closeSettings();
        };

        var _t = window.t || function(k) { return k; };
        var panel = document.createElement('div');
        panel.className = 'help-panel';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.setAttribute('aria-label', _t('settingsClose'));
        closeBtn.onclick = closeSettings;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _t('settingsTitle');

        // 设置条目列表
        var list = document.createElement('div');
        list.className = 'help-list';

        // 1. 音量稳定 // 原第2项，已移除字幕翻译
          list.appendChild(buildToggleItem(_t, 'settingsVolStab', '🔊', 'settingsVolStabDesc',
            'radioVolumeStabilization', true, function(checked) {
                window.isStabilized = checked;
                if (!checked) {
                    // 关闭：保存 JS 增益状态，停止定时器（注意：不调用 resetVolumeGain，因为它会重新启用 AGC）
                    if (typeof saveGainState === 'function') saveGainState();
                    if (typeof stopStabilization === 'function') stopStabilization();
                    // 手动重置 JS 侧变量
                    if (typeof smoothedGain !== 'undefined') smoothedGain = 1.0;
                    if (typeof _gainInitialized !== 'undefined') _gainInitialized = false;
                    if (typeof _useFixedGain !== 'undefined') _useFixedGain = false;
                    // 关键：关闭 GainAudioProcessor 的 AGC，让音频原始透传
                    var vol = window.savedVolume != null ? window.savedVolume : 1.0;
                    var _vars = { isUsingExoPlayer: window.isUsingExoPlayer || false };
                    if (_vars.isUsingExoPlayer && window.RadioPlayer) {
                        if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(false);
                        window.RadioPlayer.setVolume(vol);
                    } else if (typeof gainNode !== 'undefined' && gainNode && typeof audioContext !== 'undefined' && audioContext) {
                        gainNode.gain.setValueAtTime(vol, audioContext.currentTime);
                    }
                } else {
                    // 开启：恢复 AGC（有 gain_db 时 restoreStationGain 通过 setGainDb 自动切回固定增益模式）
                    var _vars = { isUsingExoPlayer: window.isUsingExoPlayer || false };
                    if (_vars.isUsingExoPlayer && window.RadioPlayer) {
                        if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(true);
                    }
                    var restored = typeof restoreStationGain === 'function' && restoreStationGain();
                    if (!restored && typeof smoothedGain !== 'undefined') {
                        smoothedGain = 1.0;
                    }
                    if (typeof startStabilization === 'function') startStabilization();
                }
            }));

        // 2. AI 搜索
        list.appendChild(buildToggleItem(_t, 'settingsAISearch', '🤖', 'settingsAISearchDesc',
            'radioAISearch', true, function() {
                var remaining = getAIRemaining();
                var el = document.getElementById('settingsAIHint');
                if (el) el.textContent = remaining > 0
                    ? _t('settingsAISearchFree').replace('{0}', remaining)
                    : _t('settingsAISearchOff');
                // 同步更新页面底部 AI 搜索按钮状态
                if (typeof window.updateAISearchButtonState === 'function') {
                    window.updateAISearchButtonState();
                }
            }));

        // 4. 使用帮助（点击打开子面板）
        list.appendChild(buildHelpItem(_t));

        // 5. 下载安卓 App（直接下载）
        list.appendChild(buildDownloadApkItem(_t));

        // 6. 关于（点击打开子面板）
        list.appendChild(buildAboutItem(_t));

        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(list);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
    };

    window.closeSettings = function() {
        if (overlay) {
            console.log('[BR] Settings panel closed');
            overlay.remove();
            overlay = null;
        }
    };

    // ============ 使用帮助面板 ============

    var helpOverlay = null;

    window.showHelpPanel = function() {
        if (helpOverlay) { closeHelpPanel(); return; }
        console.log('[BR] Help panel opened from settings');

        helpOverlay = document.createElement('div');
        helpOverlay.className = 'help-overlay';
        helpOverlay.onclick = function(e) {
            if (e.target === helpOverlay) closeHelpPanel();
        };

        var _t = window.t || function(k) { return k; };
        var panel = document.createElement('div');
        panel.className = 'help-panel';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.setAttribute('aria-label', _t('helpClose'));
        closeBtn.onclick = closeHelpPanel;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _t('helpTitle');

        // 帮助条目列表
        var list = document.createElement('div');
        list.className = 'help-list';

        var items = [
            { icon: '▶️', text: _t('helpPlay') },
            { icon: '⭐', text: _t('helpFavorite') },
            { icon: '🔍', text: _t('helpSearch') },
            { icon: '💾', text: _t('helpCache') },
            { icon: '📋', text: _t('helpViewToggle') },
            { icon: '🌐', text: _t('helpLanguage') }
        ];

        for (var i = 0; i < items.length; i++) {
            var item = document.createElement('div');
            item.className = 'help-item';
            var iconSpan = document.createElement('span');
            iconSpan.className = 'help-item-icon';
            iconSpan.textContent = items[i].icon;
            var textSpan = document.createElement('span');
            textSpan.className = 'help-item-text';
            textSpan.textContent = items[i].text;
            item.appendChild(iconSpan);
            item.appendChild(textSpan);
            list.appendChild(item);
        }

        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(list);
        helpOverlay.appendChild(panel);
        document.body.appendChild(helpOverlay);
    };

    window.closeHelpPanel = function() {
        if (helpOverlay) {
            helpOverlay.remove();
            helpOverlay = null;
        }
    };

    // ============ 关于面板 ============

    var aboutOverlay = null;

    window.showAboutPanel = function() {
        if (aboutOverlay) { closeAboutPanel(); return; }
        console.log('[BR] About panel opened');

        aboutOverlay = document.createElement('div');
        aboutOverlay.className = 'help-overlay';
        aboutOverlay.onclick = function(e) {
            if (e.target === aboutOverlay) closeAboutPanel();
        };

        var _t = window.t || function(k) { return k; };
        var panel = document.createElement('div');
        panel.className = 'help-panel';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = closeAboutPanel;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _t('aboutTitle');

        // 内容区域
        var content = document.createElement('div');
        content.className = 'help-list';

        // 描述
        var descItem = document.createElement('div');
        descItem.className = 'help-item';
        descItem.innerHTML = '<span class="help-item-icon">📻</span>'
            + '<span class="help-item-text" style="color:#94a3b8;font-size:13px;">'
            + _t('aboutDesc') + '</span>';
        content.appendChild(descItem);

        // 版本
        var verItem = document.createElement('div');
        verItem.className = 'help-item';
        var version = document.querySelector('meta[name="version"]');
        var verStr = version ? version.getAttribute('content') : '3.2.55';
        verItem.innerHTML = '<span class="help-item-icon">🏷️</span>'
            + '<span class="help-item-text">'
            + _t('aboutVersion').replace('{0}', verStr) + '</span>';
        content.appendChild(verItem);

        // 反馈
        var fbItem = document.createElement('div');
        fbItem.className = 'help-item';
        fbItem.innerHTML = '<span class="help-item-icon">💬</span>'
            + '<span class="help-item-text">'
            + '<div style="color:#cbd5e1;font-size:14px;font-weight:600;">' + _t('aboutFeedback') + '</div>'
            + '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">' + _t('aboutFeedbackDesc') + '</div>'
            + '<div style="color:#60a5fa;font-size:13px;margin-top:4px;">' + _t('aboutEmail') + '</div>'
            + '</span>';
        content.appendChild(fbItem);

        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(content);
        aboutOverlay.appendChild(panel);
        document.body.appendChild(aboutOverlay);
    };

    window.closeAboutPanel = function() {
        if (aboutOverlay) {
            aboutOverlay.remove();
            aboutOverlay = null;
        }
    };

    // ============ 工具函数 ============

    /**
     * 构建一个可点击的"使用帮助"选项行
     */
    function buildHelpItem(_t) {
        var item = document.createElement('div');
        item.className = 'settings-item';
        item.style.cursor = 'pointer';
        item.onclick = function() { window.showHelpPanel(); };

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = '❓';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('helpTitle');

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('settingsHelpDesc');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        item.appendChild(left);

        // 右侧箭头
        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
        arrow.textContent = '\u203A';
        item.appendChild(arrow);

        return item;
    }

    /**
     * 构建"下载安卓 App"选项行
     */
    function buildDownloadApkItem(_t) {
        var item = document.createElement('a');
        item.className = 'settings-item';
        item.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.06);gap:12px;text-decoration:none;color:inherit;';
        item.href = '\u5bf0\u5b87\u542c\u98ce.apk';
        item.download = '';

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('aboutDownloadApk');
        labelSpan.style.color = '#22c55e';

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('settingsApkDesc');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(textGroup);
        item.appendChild(left);

        // 右侧箭头
        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
        arrow.textContent = '\u203A';
        item.appendChild(arrow);

        return item;
    }

    /**
     * 构建一个可点击的"关于"选项行
     */
    function buildAboutItem(_t) {
        var item = document.createElement('div');
        item.className = 'settings-item';
        item.style.cursor = 'pointer';
        item.onclick = function() { window.showAboutPanel(); };

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = 'ℹ️';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('settingsAbout');

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('aboutVersion').replace('{0}',
            (document.querySelector('meta[name="version"]') || {}).getAttribute
                ? document.querySelector('meta[name="version"]').getAttribute('content')
                : '3.2.55');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        item.appendChild(left);

        // 右侧箭头
        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
        arrow.textContent = '›';
        item.appendChild(arrow);

        return item;
    }

    /**
     * 构建一个带开关的选项行
     */
    function buildToggleItem(_t, labelKey, icon, descKey, storageKey, defaultValue, onChange) {
        var item = document.createElement('div');
        item.className = 'settings-item';

        // 左侧：图标 + 文本
        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = icon;

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t(labelKey);

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t(descKey);

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        item.appendChild(left);

        // 右侧：开关 + 提示
        var right = document.createElement('div');
        right.className = 'settings-item-right';

        var hintSpan = document.createElement('div');
        hintSpan.className = 'settings-item-hint';
        hintSpan.id = 'settings' + storageKey.replace('radio', '') + 'Hint';
        // 初始提示内容
        if (storageKey === 'radioAISearch') {
            var r2 = getAIRemaining();
            hintSpan.textContent = r2 > 0
                ? _t('settingsAISearchFree').replace('{0}', r2)
                : _t('settingsAISearchOff');
        }

        right.appendChild(hintSpan);

        // 开关
        var toggleLabel = document.createElement('label');
        toggleLabel.className = 'br-toggle';

        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = getSetting(storageKey, defaultValue);
        checkbox.onchange = function() {
            setSetting(storageKey, this.checked);
            if (onChange) onChange(this.checked);
        };

        var slider = document.createElement('span');
        slider.className = 'br-toggle-slider';

        toggleLabel.appendChild(checkbox);
        toggleLabel.appendChild(slider);
        right.appendChild(toggleLabel);

        item.appendChild(right);
        return item;
    }

})();
