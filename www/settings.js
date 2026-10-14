/**
 * BR Settings Panel — 设置面板模块
 * 动态创建/销毁 overlay DOM，所有文本通过 window.t() 获取翻译
 * 功能：音量稳定、AI 搜索的开关及免费次数管理
 */
(function() {
    'use strict';

    var overlay = null;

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
    // AI 搜索开关（无次数限制）
    window.isAISearchEnabled = function() { return getSetting('radioAISearch', true); };
    // 自动播放开关
    window.isAutoPlayEnabled = function() { return getSetting('radioAutoPlay', true); };

    // ============ 外部接口：AI 搜索（无限制） ============

    /**
     * 检查能否使用 AI 搜索（仅检查开关状态，无次数限制）
     */
    window.checkAndUseAISearch = function() {
        return getSetting('radioAISearch', true);
    };

    /**
     * 获取 AI 搜索剩余次数（已取消限制，始终返回 99）
     */
    window.getAISearchRemaining = function() {
        return 99;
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

        try {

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

        // 1. 账号信息卡片（最顶端）
        buildAccountCard(list, _t);

        // 2. 我的收听
        buildMyListeningSection(list, _t);

        // 3. 同步收藏夹
        buildSyncSection(list, _t);

        // 3.2. 定时关闭（入口移入设置面板）
        (function() {
            var timerItem = document.createElement('div');
            timerItem.className = 'settings-item';
            timerItem.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;';

            var left = document.createElement('div');
            left.className = 'settings-item-left';

            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '\u23F1';

            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';

            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('settingsTimer');

            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            descSpan.textContent = _t('settingsTimerDesc');

            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            timerItem.appendChild(left);

            var statusSpan = document.createElement('span');
            statusSpan.id = 'settingsTimerStatus';
            statusSpan.style.cssText = 'color:#ff6b35;font-size:13px;flex-shrink:0;margin-right:6px;font-weight:600;';
            statusSpan.textContent = '';
            timerItem.appendChild(statusSpan);

            var arrow = document.createElement('span');
            arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
            arrow.textContent = '\u203A';
            timerItem.appendChild(arrow);

            timerItem.onclick = function() {
                if (typeof window.handleTimerBtnClick === 'function') window.handleTimerBtnClick();
                updateTimerButtonDisplay();
            };

            list.appendChild(timerItem);
            updateTimerButtonDisplay();
        });

        // 3.5. 视图切换（放在收藏同步下方）
        (function() {
            var viewModeKey = 'radioViewMode';
            var getViewMode = function() {
                var v = localStorage.getItem(viewModeKey);
                return v || 'list';  // 默认列表视图（卡片视图关闭）
            };
            var currentMode = getViewMode();
            
            var item = document.createElement('div');
            item.className = 'settings-item';
            
            var left = document.createElement('div');
            left.className = 'settings-item-left';
            
            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '📋';
            
            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';
            
            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('settingsViewToggle');
            
            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            descSpan.textContent = _t('settingsViewToggleDesc');
            
            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            item.appendChild(left);
            
            var right = document.createElement('div');
            right.className = 'settings-item-right';
            
            var toggleLabel = document.createElement('label');
            toggleLabel.className = 'br-toggle';
            
            var checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.setAttribute('aria-label', _t('settingsViewToggle'));
            checkbox.checked = (currentMode === 'card');
            
            checkbox.onchange = function() {
                localStorage.setItem(viewModeKey, this.checked ? 'card' : 'list');
                if (typeof window.setViewMode === 'function') {
                    window.setViewMode(this.checked ? 'card' : 'list');
                }
            };
            
            var slider = document.createElement('span');
            slider.className = 'br-toggle-slider';
            
            toggleLabel.appendChild(checkbox);
            toggleLabel.appendChild(slider);
            right.appendChild(toggleLabel);
            
            item.appendChild(right);
            list.appendChild(item);
        })();

        // 3.6. 界面语言（中文 / English）—— 显式入口
        //     历史行为：界面语言被电台筛选反向驱动（选 chinese → 中文，选其它语种 → 英文），
        //     表现为"听英文台界面就变英文"。现改为仅由本入口显式控制，与电台筛选彻底解绑
        //     （index.html 的 filterByLanguage 包装已移除 setLanguage 调用，
        //      station-data.js 的 language-changed 监听也不再改写电台筛选语言）。
        (function() {
            var item = document.createElement('div');
            item.className = 'settings-item';

            var left = document.createElement('div');
            left.className = 'settings-item-left';

            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '\uD83C\uDF10';

            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';

            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('settingsUiLanguage');

            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            descSpan.textContent = _t('settingsUiLanguageDesc');

            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            item.appendChild(left);

            var right = document.createElement('div');
            right.className = 'settings-item-right';
            right.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';

            var _curLang = (typeof window.getLanguage === 'function') ? window.getLanguage() : 'zh';

            function _mkLangBtn(code, text) {
                var b = document.createElement('button');
                b.type = 'button';
                b.textContent = text;
                var active = (code === _curLang);
                b.style.cssText = 'padding:4px 10px;border-radius:8px;font-size:13px;line-height:1.2;cursor:pointer;transition:all .15s ease;'
                    + (active
                        ? 'background:var(--primary,#d5432f);color:#fff;border:1px solid var(--primary,#d5432f);font-weight:600;'
                        : 'background:transparent;color:var(--gray-600,#64748b);border:1px solid var(--gray-300,#cbd5e1);');
                b.onclick = function() {
                    var nowLang = (typeof window.getLanguage === 'function') ? window.getLanguage() : 'zh';
                    if (code === nowLang) return;
                    if (typeof window.setLanguage === 'function') {
                        window.setLanguage(code);   // 内部已写入 localStorage['radioLanguage']
                    } else {
                        try { localStorage.setItem('radioLanguage', code); } catch (e) {}
                    }
                    // 重建面板：让所有条目文案立即跟随新语言
                    if (typeof window.closeSettings === 'function') window.closeSettings();
                    setTimeout(function() {
                        if (typeof window.showSettings === 'function') window.showSettings();
                    }, 80);
                    if (typeof window.showToast === 'function') {
                        window.showToast(code === 'zh'
                            ? (window.t ? window.t('settingsUiLanguageToastZh') : '已切换为中文')
                            : (window.t ? window.t('settingsUiLanguageToastEn') : '已切换为 English'), 1800);
                    }
                };
                return b;
            }

            right.appendChild(_mkLangBtn('zh', '中文'));
            right.appendChild(_mkLangBtn('en', 'English'));
            item.appendChild(right);
            list.appendChild(item);
        })();

        // 4. 音量稳定
        list.appendChild(buildToggleItem(_t, 'settingsVolStab', '🔊', 'settingsVolStabDesc',
            'radioVolumeStabilization', true, function(checked) {
                window.isStabilized = checked;
                if (!checked) {
                    if (typeof saveGainState === 'function') saveGainState();
                    if (typeof stopStabilization === 'function') stopStabilization();
                    if (typeof smoothedGain !== 'undefined') smoothedGain = 1.0;
                    if (typeof _gainInitialized !== 'undefined') _gainInitialized = false;
                    if (typeof _useFixedGain !== 'undefined') _useFixedGain = false;
                    var vol = window.savedVolume != null ? window.savedVolume : 1.0;
                    var _vars = { isUsingExoPlayer: window.isUsingExoPlayer || false };
                    if (_vars.isUsingExoPlayer && window.RadioPlayer) {
                        if (window.RadioPlayer.enableAGC) window.RadioPlayer.enableAGC(false);
                        window.RadioPlayer.setVolume(vol);
                    } else if (typeof gainNode !== 'undefined' && gainNode && typeof audioContext !== 'undefined' && audioContext) {
                        gainNode.gain.setValueAtTime(vol, audioContext.currentTime);
                    }
                } else {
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

        // 5. AI 搜索开关（无次数限制）
        var aiToggleItem = buildToggleItem(_t, 'settingsAISearch', '🤖', 'settingsAISearchDesc',
            'radioAISearch', true, function(checked) {
                // 开关状态变化时更新底部按钮状态
                if (typeof window.updateAISearchButtonState === 'function') {
                    window.updateAISearchButtonState();
                }
            });
        // 更新提示文字
        var aiHint = aiToggleItem.querySelector('#settingsAISearchHint');
        if (aiHint) {
            aiHint.textContent = '';
        }
        list.appendChild(aiToggleItem);

        // 6. 自动播放开关
        list.appendChild(buildToggleItem(_t, 'settingsAutoPlay', '▶️', 'settingsAutoPlayDesc',
            'radioAutoPlay', true, null));

        // 7. 省流量模式开关（弱网优化）
        list.appendChild(buildToggleItem(_t, 'settingsDataSaver', '📶', 'settingsDataSaverDesc',
            'radioDataSaver', false, function(checked) {
                if (typeof window.setDataSaver === 'function') window.setDataSaver(checked);
            }));

        // 7.1 地区设置（手动指定国家/省份，纠正代理/IP 导致的"附近电台"错判）
        (function() {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;';

            var left = document.createElement('div');
            left.className = 'settings-item-left';

            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '📍';

            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';

            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('settingsRegion');

            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            descSpan.textContent = _t('settingsRegionDesc');

            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            item.appendChild(left);

            var right = document.createElement('div');
            right.className = 'settings-item-right';
            var curSpan = document.createElement('span');
            curSpan.style.cssText = 'font-size:12px;color:#9aa0a6;text-align:right;';
            curSpan.textContent = (window.UserLocation && typeof window.UserLocation.describe === 'function')
                ? window.UserLocation.describe()
                : '';
            right.appendChild(curSpan);
            item.appendChild(right);

            item.onclick = function() {
                if (typeof window.showRegionPicker === 'function') window.showRegionPicker();
            };
            list.appendChild(item);
        })();

        // 7. 缓存管理（移到设置面板）
        (function() {
            var cacheItem = document.createElement('div');
            cacheItem.className = 'settings-item';
            cacheItem.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;';
            cacheItem.onclick = function() {
                window.closeSettings();
                setTimeout(function() {
                    if (typeof window.switchPage === 'function') window.switchPage('recording');
                }, 200);
            };

            var left = document.createElement('div');
            left.className = 'settings-item-left';

            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '⬇️';

            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';

            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('cacheManager') || '缓存管理';

            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            descSpan.textContent = _t('cacheManagerSub') ? _t('cacheManagerSub').replace('{0}', '') : '管理已下载的电台音频';

            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            cacheItem.appendChild(left);

            var arrow = document.createElement('span');
            arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
            arrow.textContent = '\u203A';
            cacheItem.appendChild(arrow);

            list.appendChild(cacheItem);
        })();

        // 5.5. 检查更新（放在缓存和下载之间）
        (function() {
            // iOS 原生 APP（Capacitor 容器）：Apple 不允许应用内自更新入口，隐藏「检查更新」
            // 判定必须用 brIsNativeContainer()：RadioPlayer 仅 Android 注入，用它判定会让 iOS 失效
            var _isIOSApp = brNativePlatform() === 'ios' && (typeof window.brIsNativeContainer === 'function'
                ? window.brIsNativeContainer()
                : !!(window.Capacitor && window.RadioPlayer));
            if (_isIOSApp) return;
            var checkItem = document.createElement('div');
            checkItem.className = 'settings-item';
            checkItem.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;';

            var left = document.createElement('div');
            left.className = 'settings-item-left';

            var iconSpan = document.createElement('span');
            iconSpan.className = 'settings-item-icon';
            iconSpan.textContent = '🔄';

            var textGroup = document.createElement('div');
            textGroup.className = 'settings-item-text';

            var labelSpan = document.createElement('div');
            labelSpan.className = 'settings-item-label';
            labelSpan.textContent = _t('settingsCheckUpdate');

            var descSpan = document.createElement('div');
            descSpan.className = 'settings-item-desc';
            // 显示当前版本号
            var _metaVer = document.querySelector('meta[name="version"]');
            var _curVer = _metaVer ? _metaVer.getAttribute('content') : '';
            descSpan.id = 'settingsCheckUpdateDesc';
            descSpan.textContent = _t('settingsCheckUpdateDesc') + ' (' + (_t('aboutVersion') || 'v{0}').replace('{0}', _curVer) + ')';

            textGroup.appendChild(labelSpan);
            textGroup.appendChild(descSpan);
            left.appendChild(iconSpan);
            left.appendChild(textGroup);
            checkItem.appendChild(left);

            var rightSpan = document.createElement('span');
            rightSpan.id = 'settingsCheckUpdateStatus';
            rightSpan.style.cssText = 'color:#64748b;font-size:13px;flex-shrink:0;margin-right:4px;';
            rightSpan.textContent = '';
            checkItem.appendChild(rightSpan);

            var arrow = document.createElement('span');
            arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
            arrow.textContent = '\u203A';
            checkItem.appendChild(arrow);

            var checking = false;
            checkItem.onclick = function() {
                if (checking) return;
                // 用户主动检查更新：清除幂等标记，允许重新触发热更下载
                // （此前自动触发若失败会残留 localStorage 标记，导致后续重试永远被拦）
                if (window._brClearHotMark) window._brClearHotMark();
                checking = true;
                var statusEl = document.getElementById('settingsCheckUpdateStatus');
                var descEl = document.getElementById('settingsCheckUpdateDesc');
                if (statusEl) { statusEl.textContent = _t('settingsCheckUpdateChecking'); statusEl.style.color = '#f0764f'; }
                if (descEl) descEl.style.opacity = '0.5';

                window.checkForAppUpdate().then(function(result) {
                    checking = false;
                    if (descEl) descEl.style.opacity = '';
                    if (result.error) {
                        if (statusEl) { statusEl.textContent = _t('settingsCheckUpdateError'); statusEl.style.color = '#ef4444'; }
                        return;
                    }
                    if (result.hasUpdate) {
                        window._appUpdate = result.data;
                        var _upRes = window.resolveAppUpdate ? window.resolveAppUpdate(result.data) : null;
                        if (_upRes && _upRes.needApk) {
                            // APK 有新版 → 引导用户下载安装（不自动热更）
                            if (statusEl) { statusEl.textContent = (_t('settingsApkNeedUpdate') || '📲 发现新版 v{0}，请点下方下载安装').replace('{0}', result.data.versionName); statusEl.style.color = '#22c55e'; }
                        } else {
                            // 仅 JS 热更 → 自动下载，重启即生效（无需用户操作）
                            if (statusEl) { statusEl.textContent = (_t('settingsHotAutoRestart') || '🔥 v{0} 热更下载中，重启后生效').replace('{0}', result.data.versionName); statusEl.style.color = '#22c55e'; }
                            if (window._brAutoHotUpdate) window._brAutoHotUpdate();
                        }
                        // 更新下载按钮的版本提示
                        var dlDesc = document.getElementById('settingsDownloadApkDesc');
                        if (dlDesc) {
                            var _metaVer = document.querySelector('meta[name="version"]');
                            var _curVer = _metaVer ? _metaVer.getAttribute('content') : '';
                            dlDesc.textContent = '\u2728 ' + (_t('aboutVersion') || 'Version {0}').replace('{0}', _curVer) + ' \u2192 v' + result.data.versionName;
                        }
                    } else {
                        if (statusEl) { statusEl.textContent = _t('settingsCheckUpdateUpToDate'); statusEl.style.color = '#22c55e'; }
                    }
                }).catch(function() {
                    checking = false;
                    if (descEl) descEl.style.opacity = '';
                    var statusEl = document.getElementById('settingsCheckUpdateStatus');
                    if (statusEl) { statusEl.textContent = _t('settingsCheckUpdateError'); statusEl.style.color = '#ef4444'; }
                });
            };

            list.appendChild(checkItem);
        })();

        // 6. 下载/更新 App：按平台分流
        //    Android → APK 可直接下载；iOS 无 APK 通道（Apple 签名机制），跳 App Store
        //    iOS 原生 APP（Capacitor 容器）整体隐藏：App Store 不允许应用内自更新/下载入口，
        //    且原生 App 本身即最新渠道，无需该入口。Web 端（含 iOS Safari）仍保留 App Store 链接。
        var _isIOSNativeApp = brNativePlatform() === 'ios' && (typeof window.brIsNativeContainer === 'function'
            ? window.brIsNativeContainer()
            : !!(window.Capacitor && window.RadioPlayer));
        if (_isIOSNativeApp) {
            // iOS 原生 APP：隐藏「下载/更新 App」
        } else if (brNativePlatform() === 'ios') {
            list.appendChild(buildIosStoreItem(_t));
        } else {
            list.appendChild(buildDownloadApkItem(_t));
        }

        // 6.5. 电台登记（放在关于上方）
        var registerItem = document.createElement('div');
        registerItem.className = 'settings-item';
        registerItem.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:10px 0;';
        registerItem.onclick = function() {
            window.closeSettings();
            setTimeout(function() {
                window.location.href = 'station-register.html';
            }, 200);
        };
        var regLeft = document.createElement('div');
        regLeft.className = 'settings-item-left';
        var regIconSpan = document.createElement('span');
        regIconSpan.className = 'settings-item-icon';
        regIconSpan.textContent = '📝';
        var regTextGroup = document.createElement('div');
        regTextGroup.className = 'settings-item-text';
        var regLabelSpan = document.createElement('div');
        regLabelSpan.className = 'settings-item-label';
        regLabelSpan.textContent = _t('stationRegister');
        var regDescSpan = document.createElement('div');
        regDescSpan.className = 'settings-item-desc';
        regDescSpan.textContent = _t('stationRegisterDesc');
        regTextGroup.appendChild(regLabelSpan);
        regTextGroup.appendChild(regDescSpan);
        regLeft.appendChild(regIconSpan);
        regLeft.appendChild(regTextGroup);
        registerItem.appendChild(regLeft);
        var regArrow = document.createElement('span');
        regArrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;';
        regArrow.textContent = '\u203A';
        registerItem.appendChild(regArrow);
        list.appendChild(registerItem);

        // 7. 使用帮助（展开式）
        buildHelpSection(list, _t);

        // 8. 关于（展开式）
        buildAboutSection(list, _t);
    } catch(e) {
        console.error('[BR] Settings build error:', e);
        try {
            var _errs = JSON.parse(localStorage.getItem('br_errors') || '[]');
            _errs.push({msg: 'SettingsError: ' + (e.message || String(e)), stack: e.stack || '', time: Date.now()});
            if (_errs.length > 50) _errs = _errs.slice(-50);
            localStorage.setItem('br_errors', JSON.stringify(_errs));
        } catch(e2) {}
        // 即使构建出错也附加 overlay，确保能关闭，同时显示错误详情供诊断
        if (list) {
            var _errMsg = (e && e.message) || String(e);
            var errorMsg = document.createElement('div');
            errorMsg.style.cssText = 'padding:20px;text-align:center;color:#ef4444;font-size:14px;line-height:1.6;';
            errorMsg.textContent = 'Setting error: ' + _errMsg;
            list.appendChild(errorMsg);
            // 显示完整堆栈（折叠）
            if (e && e.stack) {
                var stackMsg = document.createElement('div');
                stackMsg.style.cssText = 'margin-top:8px;padding:8px;background:rgba(239,68,68,0.1);border-radius:6px;color:#fca5a5;font-size:11px;font-family:monospace;word-break:break-all;text-align:left;max-height:200px;overflow-y:auto;';
                stackMsg.textContent = e.stack;
                list.appendChild(stackMsg);
            }
        }
    }

        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(list);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        // 更新账号卡片
        updateAccountCardUI(_t);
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
            { icon: '👆', text: _t('helpDoubleTap') },
            { icon: '⭐', text: _t('helpFavorite') },
            { icon: '🔍', text: _t('helpSearch') },
            { icon: '⬇️', text: _t('helpCache') },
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
        var verStr = version ? version.getAttribute('content') : '3.9.0';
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
            + '<div style="color:#f0764f;font-size:13px;margin-top:4px;">' + _t('aboutEmail') + '</div>'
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
     * 构建"使用帮助"展开式（inline，不再弹子面板）
     */
    function buildHelpSection(list, _t) {
        var helpExpanded = false;

        // 可点击的标题行
        var header = document.createElement('div');
        header.className = 'settings-item';
        header.style.cursor = 'pointer';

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
        header.appendChild(left);

        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;transition:transform 0.2s;';
        arrow.textContent = '\u25b8';
        header.appendChild(arrow);
        list.appendChild(header);

        // 可展开内容
        var body = document.createElement('div');
        body.style.cssText = 'max-height:0;overflow:hidden;transition:max-height 0.3s ease;';
        var bodyContent = document.createElement('div');
        bodyContent.style.cssText = 'padding:8px 0 12px;';

        var helpItems = [
            { icon: '▶️', text: _t('helpPlay') },
            { icon: '☝️', text: _t('helpDoubleTap') },
            { icon: '⭐', text: _t('helpFavorite') },
            { icon: '🔍', text: _t('helpSearch') },
            { icon: '⬇️', text: _t('helpCache') },
            { icon: '📋', text: _t('helpViewToggle') },
            { icon: '🌐', text: _t('helpLanguage') }
        ];
        helpItems.forEach(function(item) {
            var row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 0;font-size:13px;color:#cbd5e1;';
            row.innerHTML = '<span style="font-size:16px;">' + item.icon + '</span><span>' + item.text + '</span>';
            bodyContent.appendChild(row);
        });

        body.appendChild(bodyContent);
        list.appendChild(body);

        header.onclick = function() {
            helpExpanded = !helpExpanded;
            arrow.textContent = helpExpanded ? '\u25be' : '\u25b8';
            body.style.maxHeight = helpExpanded ? '500px' : '0';
        };
    }

    // ============ APP 更新检查 ============

    /**
     * 获取运行中 APK 的原生 versionCode：
     * - 新版 APK（含 getAppVersionCode 桥）返回真实原生版本号 —— 热更 zip 只提升
     *   index.html 的 meta 版本，不影响 APK versionCode，因此它是判断"是否需要
     *   下载新版 APK"的可靠依据；
     * - 老版本 APK / 浏览器无该桥时回退到 meta app-version-code（index.html 的
     *   code 与 APK 构建版本同步，未热更时近似等于 APK 版本）。
     */
    window.getNativeAppVersionCode = function() {
        try {
            if (window.RadioPlayer && typeof window.RadioPlayer.getAppVersionCode === 'function') {
                var c = window.RadioPlayer.getAppVersionCode();
                if (c && c > 0) return c;
            }
        } catch (e) { /* 忽略桥异常 */ }
        var m = document.querySelector('meta[name="app-version-code"]');
        return m ? (parseInt(m.getAttribute('content'), 10) || 0) : 0;
    };

    /**
     * 取线上 APK 的真实 code。优先级：
     *   1) 清单显式字段 apkCode（发布脚本写入，与 apkUrl?v= 同源，最可靠）
     *   2) apkUrl 的 ?v= 参数
     *   3) versionCode 兜底
     * 为什么要有 1)：2026-09-27 曾发生线上清单被本地静态副本覆盖的事故，隐式解析
     * apkUrl 一旦被写坏（缺 ?v= 或指向旧包）就会静默误判"无需更新 APK"，
     * 导致客户端拿到与内置 www 不一致的状态。显式字段让发布脚本能自证一致。
     */
    window.getApkCode = function(data) {
        if (!data) return 0;
        var sv = data.versionCode ? (parseInt(data.versionCode, 10) || 0) : 0;
        if (data.apkCode) {
            var ec = parseInt(data.apkCode, 10) || 0;
            if (ec > 0) return ec;
        }
        if (!data.apkUrl) return sv;
        var m = String(data.apkUrl).match(/[?&]v=(\d+)/);
        return m ? (parseInt(m[1], 10) || 0) : sv;
    };

    /**
     * 解析服务器 app-version.json，output 两档更新：
     *   needApk：必须下载/安装新版 APK。两个来源任一命中：
     *     a) apkUrl?v= / apkCode 的线上 APK 比当前安装 APK 新（apkCode > native）；
     *     b) 清单声明 minApkCode（本版含原生改动，native 低于它就必须装包）
     *        —— 例：客户端停留在 824，本版 830 改了原生 Java，即使它已热更到 829
     *        的 JS，也必须装 830 的 APK 才能拿到原生修复。
     *   needHot：服务器提供热更包、当前 JS（meta code）落后、且**无需装新版 APK**
     *     → 可仅热更免安装（zip 只覆盖 www，原生改动不在其中）。
     * 行为约定：needHot 恒不含 needApk 为真的情况 —— 需要装包时热更救不了原生，
     * 强推热更会留下"热更完仍提示有更新"的半残态（5.31.12 事故同源）。
     */
    window.resolveAppUpdate = function(data) {
        var r = { hasUpdate: false, needApk: false, needHot: false, nativeCode: 0, apkCode: 0, serverCode: 0, minApkCode: 0 };
        if (!data || !data.versionCode) return r;
        var server = parseInt(data.versionCode, 10) || 0;
        var native = window.getNativeAppVersionCode();
        var apkCode = window.getApkCode(data);
        var minApk = parseInt(data.minApkCode, 10) || 0;
        var m = document.querySelector('meta[name="app-version-code"]');
        var meta = m ? (parseInt(m.getAttribute('content'), 10) || 0) : 0;
        r.serverCode = server;
        r.nativeCode = native;
        r.apkCode = apkCode;
        r.minApkCode = minApk;
        r.needApk = (apkCode > native) || (minApk > 0 && native < minApk);
        r.needHot = !!data.zipUrl && server > meta && !r.needApk;
        r.hasUpdate = r.needApk || r.needHot;
        return r;
    };

    /** 该版本是否已触发过热更下载（幂等，避免重复下载/重复弹窗） */
    window._brHotTriggered = function(code) {
        try { return localStorage.getItem('_autoHotCode') === String(code); } catch (e) { return false; }
    };
    window._brMarkHot = function(code) {
        try { localStorage.setItem('_autoHotCode', String(code)); } catch (e) {}
        // 记录发起时间戳，供"陈旧标记重试"判定（_autoHotCode 仍存纯 code，兼容旧版判断）
        try { localStorage.setItem('_autoHotTs', String(Date.now())); } catch (e) {}
    };
    /** 清除热更幂等标记：用户手动触发检查/下载前调用，保证重试不被幂等拦截 */
    window._brClearHotMark = function() {
        try { localStorage.removeItem('_autoHotCode'); } catch (e) {}
        try { localStorage.removeItem('_autoHotTs'); } catch (e) {}
    };
    /**
     * 下载失败后的自动补发（弱网自愈）：
     * - 最多自动补发 2 次（_brHotRetryCount），超限后交由用户手动重试，避免无限刷流量；
     * - 60s 后触发，若期间已手动重试成功（_autoHotCode 重新标记）则 _brAutoHotUpdate 幂等跳过；
     * - 下载成功（done）时需调用 _brHotRetryReset() 清零计数，下一轮失败可再次自动补发。
     */
    window._brHotRetryReset = function() {
        try { localStorage.removeItem('_brHotRetryCount'); } catch (e) {}
    };
    window._brScheduleHotRetry = function() {
        try {
            var n = parseInt(localStorage.getItem('_brHotRetryCount') || '0', 10) || 0;
            if (n >= 2) return; // 已达自动补发上限，改由用户手动重试
            localStorage.setItem('_brHotRetryCount', String(n + 1));
            setTimeout(function() {
                // 若等待期内用户已手动重试（45s 内刷新过发起时间戳），跳过补发避免并发下载
                try {
                    var ts = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                    if (ts && (Date.now() - ts) < 45000) return;
                } catch (e) {}
                if (window._brAutoHotUpdate) window._brAutoHotUpdate();
            }, 60000);
        } catch (e) { /* 自动补发失败不影响手动重试 */ }
    };

    // ============ 热更下载进度全局回调（兜底注册） ============
    // 原生 UpdateManager 下载 zip 期间经桥推送 window._onHotUpdateProgress /
    // _onHotUpdateState。"我的"页 refreshMinePage 内也会注册同名单回调（覆盖本
    // 兜底，逻辑等价且额外管理 mine 行状态）；本兜底保证：用户在设置面板直接
    // 触发下载、或从未进入"我的"页时，也有实时百分比反馈。
    if (!window._onHotUpdateProgress) {
        // 惰性取 t：i18n-manager.js 可能在 settings.js 之后加载，避免翻译键被冻结为 raw key
        var _ht = function(k) { return (window.t || function(x) { return x; })(k); };
        var _hotKB = function(kb) {
            if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
            return Math.max(0, kb) + ' KB';
        };
        var _hotProgText = function(pct, loadedKB, totalKB) {
            var _ver = (window._appUpdate && window._appUpdate.versionName) ? ('v' + window._appUpdate.versionName + ' ') : '';
            var _pctNum = (typeof pct === 'number' && pct >= 0) ? pct : -1;
            var _suffix = totalKB > 0
                ? ((_pctNum >= 0 ? _pctNum + '%' : '') + ' (' + _hotKB(loadedKB) + '/' + _hotKB(totalKB) + ')').trim()
                : (_pctNum >= 0 ? _pctNum + '%' : _hotKB(loadedKB));
            return (_ht('settingsHotDlProgress') || '⬇ 热更下载中 {0}').replace('{0}', _ver + _suffix).trim();
        };
        var _setMineHotBar = function(pct, visible) {
            var wrap = document.getElementById('mineHotBarWrap');
            if (!wrap) return;
            wrap.style.display = visible ? 'flex' : 'none';
            if (!visible) return;
            var fill = document.getElementById('mineHotBarFill');
            var pctEl = document.getElementById('mineHotPct');
            var p = Math.max(0, Math.min(100, pct));
            if (fill) fill.style.width = p + '%';
            if (pctEl) pctEl.textContent = p + '%';
        };
        var _setSettingsDlDesc = function(text) {
            var el = document.getElementById('settingsDownloadApkDesc');
            if (el) el.textContent = text;
        };
        window._onHotUpdateProgress = function(pct, loadedKB, totalKB) {
            var txt = _hotProgText(pct, loadedKB, totalKB);
            var descEl = document.getElementById('mineUpdateRowDesc');
            var statusEl = document.getElementById('mineUpdateStatus');
            if (descEl) { descEl.textContent = txt; descEl.style.opacity = ''; }
            if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
            _setMineHotBar((typeof pct === 'number' && pct >= 0) ? pct : 0, true);
            _setSettingsDlDesc(txt);
        };
        window._onHotUpdateState = function(state) {
            var descEl = document.getElementById('mineUpdateRowDesc');
            var statusEl = document.getElementById('mineUpdateStatus');
            if (state === 'unzip') {
                var _u = (_ht('settingsHotDlUnzip') || '📦 解压中，请稍候...');
                if (descEl) descEl.textContent = _u;
                _setMineHotBar(100, true);
                _setSettingsDlDesc(_u);
            } else if (state === 'done') {
                var _done = (_ht('settingsHotDlDone') || '✅ 下载完成，重启后生效');
                if (window._brHotRetryReset) window._brHotRetryReset(); // 成功即重置自动补发计数
                // 记录完成时间戳：mine 页重进后靠它显示"完成待重启"而非误导为"下载中"
                try { localStorage.setItem('_autoHotDoneTs', String(Date.now())); } catch (e) {}
                var _mc = document.getElementById('mineUpdateChoices');
                if (_mc) { _mc.style.display = 'none'; _mc.innerHTML = ''; }
                if (descEl) descEl.textContent = _done;
                if (statusEl) { statusEl.textContent = (_ht('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', window._appUpdate ? window._appUpdate.versionName : ''); statusEl.style.color = '#22c55e'; }
                _setMineHotBar(100, false);
                _setSettingsDlDesc(_done);
                var _chip = document.getElementById('settingsCheckUpdateStatus');
                if (_chip) { _chip.textContent = _done; _chip.style.color = '#22c55e'; }
            } else if (state === 'error') {
                var _err = (_ht('settingsHotDlError') || '下载失败，点此重试');
                if (descEl) { descEl.textContent = _err; descEl.style.opacity = ''; }
                if (statusEl) { statusEl.textContent = (_ht('mineUpdateFailed') || '检查失败'); statusEl.style.color = '#ef4444'; }
                _setMineHotBar(0, false);
                _setSettingsDlDesc(_err);
                // 失败后清除幂等标记并自动补发一次：避免"失败→标记残留→永远无法再次更新"死锁
                if (window._brClearHotMark) window._brClearHotMark();
                if (window._brScheduleHotRetry) window._brScheduleHotRetry();
                var _chip = document.getElementById('settingsCheckUpdateStatus');
                if (_chip) { _chip.textContent = (_ht('settingsCheckUpdateError') || '检查失败'); _chip.style.color = '#ef4444'; }
                var _cd = document.getElementById('settingsCheckUpdateDesc');
                if (_cd) _cd.style.opacity = '';
            }
        };
    }

    /**
     * 纯 JS 热更自动下载（热更无需用户操作）：
     * - 仅当 needHot 且不需要下载新版 APK 时执行；
     * - 调用原生 downloadUpdate 后由 UpdateManager 完成下载→校验→
     *   serverBasePath 写入→弹窗"重启更新"；
     * - 幂等：同一版本只自动触发一次；浏览器/无桥环境自动跳过。
     */
    window._brAutoHotUpdate = function() {
        try {
            var u = window._appUpdate;
            if (!u || !u.zipUrl) return;
            if (!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function')) return;
            var _res = window.resolveAppUpdate ? window.resolveAppUpdate(u) : null;
            if (!_res || !_res.needHot || _res.needApk) return; // 需装新 APK 时不做热更
            var code = parseInt(u.versionCode, 10) || 0;
            if (!code || window._brHotTriggered(code)) return;
            window._brMarkHot(code);
            window.RadioPlayer.downloadUpdate('https://breezeradio.com.cn' + u.zipUrl, code, u.versionName || '');
        } catch (e) { /* 忽略，失败可稍后手动触发 */ }
    };

    // 启动兜底：index.html 的自动检查是异步 fetch，稍等片刻再触发自动热更（慢网多试一次）
    setTimeout(function() { if (window._brAutoHotUpdate) window._brAutoHotUpdate(); }, 2000);
    setTimeout(function() { if (window._brAutoHotUpdate) window._brAutoHotUpdate(); }, 6000);

    /**
     * 手动检查 APP 更新（对比 app-version.json 与原生 APK 版本），并更新 window._appUpdate
     * 返回 Promise<{hasUpdate: boolean, data: object|null}>
     */
    window.checkForAppUpdate = function() {
        var _nativeCode = window.getNativeAppVersionCode();
        if (!_nativeCode) {
            return Promise.resolve({ hasUpdate: false, data: null });
        }
        return fetch('https://breezeradio.com.cn/app-version.json?v=' + Date.now(), { cache: 'no-store' })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(data) {
                var _res = (data && data.versionCode && typeof window.resolveAppUpdate === 'function')
                    ? window.resolveAppUpdate(data) : null;
                if (_res && _res.hasUpdate) {
                    window._appUpdate = data;
                    return { hasUpdate: true, data: data };
                }
                return { hasUpdate: false, data: null };
            })
            .catch(function() {
                return { hasUpdate: false, data: null, error: true };
            });
    };



    /**
     * iOS 分发说明：
     * Apple 的签名机制决定了 .ipa 无法像安卓 APK 那样从网站直接下载安装，
     * 只能走 App Store（正式）或 TestFlight（公测）。iOS 原生也没有
     * RadioPlayer.downloadUpdate（该项目仅 Android UpdateManager 有实现），
     * 所以 iOS 端此处只提供跳转入口。
     *
     * 链接优先级：服务端清单 app-version.json 的 iosStoreUrl
     *             → window.BR_IOS_STORE_URL → 内置兜底
     * 走清单的好处：换商店链接/切 TestFlight 不必重新发版。
     */
    // App Store 链接（Apple ID 6821964048，应用 GlobalBreezeRadio / 寰宇听风）
    var IOS_STORE_FALLBACK = 'https://apps.apple.com/cn/app/id6821964048';

    /** 当前运行平台：ios / android / web */
    function brNativePlatform() {
        try {
            if (window.Entitlement && typeof window.Entitlement.platform === 'function') {
                var _p = String(window.Entitlement.platform() || '').toLowerCase();
                if (_p) return _p;
            }
            if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
                var _c = String(window.Capacitor.getPlatform() || '').toLowerCase();
                if (_c) return _c;
            }
        } catch (e) { /* ignore */ }
        var _ua = (navigator.userAgent || '').toLowerCase();
        if (/iphone|ipad|ipod/.test(_ua)) return 'ios';
        if (/android/.test(_ua)) return 'android';
        return 'web';
    }

    function resolveIosStoreUrl() {
        try {
            var _u = window._appUpdate;
            if (_u && _u.iosStoreUrl) return _u.iosStoreUrl;
        } catch (e) { /* ignore */ }
        return window.BR_IOS_STORE_URL || IOS_STORE_FALLBACK;
    }

    /** 构建 iOS「在 App Store 中打开」选项行 */
    function buildIosStoreItem(_t) {
        var item = document.createElement('div');
        item.className = 'settings-item settings-item-ios';
        item.style.cssText = 'cursor:pointer;text-decoration:none;color:inherit;';
        item.onclick = function() {
            var _url = resolveIosStoreUrl();
            try {
                var _b = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
                if (_b && typeof _b.open === 'function') {
                    _b.open({ url: _url });
                    return;
                }
            } catch (e) { /* 降级到 window.open */ }
            window.open(_url, '_system');
        };

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('aboutDownloadIos') || '在 App Store 中打开';
        labelSpan.style.color = '#22c55e';
        labelSpan.style.fontSize = '15px';

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('settingsIosStoreDesc')
            || 'iOS 不支持从网站直接安装，请前往 App Store 下载或更新';

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(textGroup);
        item.appendChild(left);
        return item;
    }

    /**
     * 构建"下载安卓 App"选项行
     */
    function buildDownloadApkItem(_t) {
        var _bridge = !!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function');
        var item = document.createElement('div');
        item.className = 'settings-item settings-item-apk';
        item.style.cssText = 'cursor:pointer;text-decoration:none;color:inherit;';
        item.onclick = function() {
            var _dlDesc = document.getElementById('settingsDownloadApkDesc');
            var _startHot = function(_upd) {
                // 硬门禁：需装新版 APK（含原生更新）时禁用热更，与 resolveAppUpdate 语义一致，
                // 避免"热更完仍提示有更新"的半残态
                var _rGate = (_upd && typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_upd) : null;
                if (_rGate && _rGate.needApk) return false;
                if (_upd && _upd.zipUrl && _bridge) {
                    var _zipFull = 'https://breezeradio.com.cn' + _upd.zipUrl;
                    try {
                        window.RadioPlayer.downloadUpdate(_zipFull, parseInt(_upd.versionCode, 10) || 0, _upd.versionName || '');
                        if (_dlDesc) _dlDesc.textContent = '\u2B07 ' + (_t('settingsHotUpdateDownloading') || '后台下载中，完成后将提示重启更新...');
                        return true;
                    } catch (e) { /* 桥调用异常则降级 APK 下载 */ }
                }
                return false;
            };
            // 下载 APK 安装包。返回 true 表示已交由原生 DownloadManager 后台下载。
            // 注意：Android WebView 下 window.open(url, '_system') 必然静默失败——
            // Capacitor 的 BridgeWebChromeClient 未实现 onCreateWindow()，且 WebSettings
            // 从未开启 setSupportMultipleWindows，window.open 直接返回 null 且无任何跳转。
            // 因此改走两条通路：
            //   ① 原生下载桥 RadioPlayer.download → RadioService.downloadFile → DownloadManager，
            //      APP 内后台下载，通知栏可见进度，下载完点击通知进系统安装器；
            //   ② 降级：<a> 导航触发 BridgeWebViewClient.shouldOverrideUrlLoading →
            //      Bridge.launchIntent，非本站 host 会用 Intent.ACTION_VIEW 打开系统浏览器。
            //      切勿加 download 属性：那会绕过 shouldOverrideUrlLoading 走 WebView 自身的
            //      下载分支，而项目未注册 DownloadListener，同样毫无反应。
            var _openApk = function(_upd) {
                var _url = (_upd && _upd.apkUrl) || '/breezeradio.apk';
                var _fullUrl = 'https://breezeradio.com.cn' + _url;
                var _vn = (_upd && _upd.versionName) ? _upd.versionName : '';
                // 文件名保持纯 ASCII：DownloadManager 内部用 Uri.withAppendedPath 拼接
                // subPath，非 ASCII 段在部分 ROM 上会被 percent-encode（文件名乱码）
                // 甚至创建失败，而 @JavascriptInterface 的 Java 异常不会回传 JS，
                // 失败完全静默。故统一用 ASCII 文件名。
                var _fname = 'breezeradio' + (_vn ? '-' + _vn : '') + '.apk';
                if (window.RadioPlayer && typeof window.RadioPlayer.download === 'function') {
                    try {
                        window.RadioPlayer.download(_fullUrl, _fname);
                        return true;
                    } catch (e) { /* 桥调用异常 → 降级外部浏览器 */ }
                }
                var _a = document.createElement('a');
                _a.href = _fullUrl;
                _a.rel = 'noopener';
                _a.style.display = 'none';
                document.body.appendChild(_a);
                _a.click();
                setTimeout(function() { if (_a.parentNode) _a.parentNode.removeChild(_a); }, 0);
                return false;
            };
            function _doApk(_u) {
                var _vtag = (_u && _u.versionName) ? (' v' + _u.versionName) : '';
                var _native = _openApk(_u);
                if (_dlDesc) {
                    _dlDesc.textContent = '\u2B07 ' + (_native
                        ? ('正在后台下载' + _vtag + '，完成后请在通知栏点击安装')
                        : ('正在打开浏览器下载' + _vtag + '...'));
                }
            }
            // 先清理历史遗留的选项按钮（旧版本渲染产物）
            var _oldChips = textGroup.querySelector('._brUpdateChips');
            if (_oldChips) _oldChips.parentNode.removeChild(_oldChips);
            // 分流：APK 有新版 → 只下载新版 APK（不热更）；仅 JS 热更 → 自动热更；无更新 → 下载当前 APK
            function _go(_u) {
                if (!_u) { _doApk(null); return; }
                var _res = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_u) : null;
                if (_res && _res.needApk) { _doApk(_u); return; }
                if (_res && _res.needHot && _bridge) {
                    // 用户主动点击"下载" → 清除幂等标记并总是重新发起（自动触发失败不阻塞手动重试）
                    if (window._brClearHotMark) window._brClearHotMark();
                    if (!_startHot(_u)) {
                        _doApk(_u);
                    }
                    return;
                }
                _doApk(_u);
            }
            // 已缓存的更新信息 → 直接分流
            if (window._appUpdate) { _go(window._appUpdate); return; }
            if (_bridge) {
                // 原生桥可用但尚无更新信息 → 先检测一次
                window.checkForAppUpdate().then(function(result) {
                    if (result && result.hasUpdate) { _go(result.data); return; }
                    _doApk(result && result.data);
                }).catch(function() {
                    _doApk(null);
                });
            } else {
                _doApk(window._appUpdate);
            }
        };

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('aboutDownloadApk');
        labelSpan.style.color = '#22c55e';
        labelSpan.style.fontSize = '15px';

        var update = window._appUpdate;
        var descText;
        var _metaVer = document.querySelector('meta[name="version"]');
        var _curVer = _metaVer ? _metaVer.getAttribute('content') : '';
        var _updInfo = (update && typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(update) : null;
        var _apkReady = !!(_updInfo && _updInfo.needApk);
        if (_apkReady) {
            descText = '\uD83D\uDCF2 ' + (_t('settingsApkNewReady') || '发现新版 v{0}（含原生更新），点此下载').replace('{0}', update.versionName);
        } else if (!_bridge && update && update.versionName) {
            // 网页浏览器用户（无原生桥）：明确引导直接下载安卓安装包
            descText = '\uD83D\uDCE5 ' + (_t('settingsApkWebDownload') || '安卓手机点此下载安装包（最新 v{0}）').replace('{0}', update.versionName);
        } else if (update && update.versionName) {
            descText = '\u2728 ' + (_t('aboutVersion') || 'Version {0}').replace('{0}', _curVer) + ' \u2192 v' + update.versionName;
        } else {
            descText = _t('settingsApkDesc');
        }

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.id = 'settingsDownloadApkDesc';
        descSpan.textContent = descText;

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(textGroup);
        item.appendChild(left);

        // 右侧箭头
        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#22c55e;font-size:18px;flex-shrink:0;font-weight:700;';
        arrow.textContent = '\u203A';
        item.appendChild(arrow);

        return item;
    }

    /**
     * 构建"关于"展开式（inline 下拉，不再弹子面板）
     */
    function buildAboutSection(list, _t) {
        var aboutExpanded = false;

        // 可点击的标题行
        var header = document.createElement('div');
        header.className = 'settings-item';
        header.style.cursor = 'pointer';

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = '\u2139\uFE0F';  // ℹ️

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('aboutTitle');

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('aboutDesc');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        header.appendChild(left);

        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;transition:transform 0.2s;';
        arrow.textContent = '\u25b8';
        header.appendChild(arrow);
        list.appendChild(header);

        // 可展开内容
        var body = document.createElement('div');
        body.style.cssText = 'max-height:0;overflow:hidden;transition:max-height 0.3s ease;';
        var bodyContent = document.createElement('div');
        bodyContent.style.cssText = 'padding:8px 0 12px;';

        // 版本
        var version = document.querySelector('meta[name="version"]');
        var verStr = version ? version.getAttribute('content') : '3.9.0';
        var verRow = document.createElement('div');
        verRow.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 0;font-size:13px;color:#cbd5e1;';
        verRow.innerHTML = '<span style="font-size:16px;">🏷️</span><span>' + _t('aboutVersion').replace('{0}', verStr) + '</span>';
        bodyContent.appendChild(verRow);

        // 应用简介
        var descRow = document.createElement('div');
        descRow.style.cssText = 'padding:8px 0;font-size:12px;color:#94a3b8;line-height:1.6;';
        descRow.innerHTML = '<div style="margin-bottom:8px;">' + _t('aboutDescFull') + '</div>'
            + '<div style="margin-bottom:6px;font-weight:600;color:#cbd5e1;">' + _t('aboutFeaturesTitle') + '</div>'
            + '<div style="padding-left:12px;margin-bottom:8px;">'
            + '• ' + _t('aboutFeature1') + '<br>'
            + '• ' + _t('aboutFeature2') + '<br>'
            + '• ' + _t('aboutFeature3') + '<br>'
            + '• ' + _t('aboutFeature4') + '<br>'
            + '• ' + _t('aboutFeature5') + '<br>'
            + '• ' + _t('aboutFeature6') + '<br>'
            + '• ' + _t('aboutFeature7')
            + '</div>'
            + '<div style="margin-bottom:6px;font-weight:600;color:#cbd5e1;">' + _t('aboutUITitle') + '</div>'
            + '<div style="padding-left:12px;margin-bottom:8px;">'
            + '• ' + _t('aboutUI1') + '<br>'
            + '• ' + _t('aboutUI2') + '<br>'
            + '• ' + _t('aboutUI3') + '<br>'
            + '• ' + _t('aboutUI4')
            + '</div>'
            + '<div style="margin-bottom:6px;font-weight:600;color:#cbd5e1;">' + _t('aboutReliabilityTitle') + '</div>'
            + '<div style="padding-left:12px;">'
            + '• ' + _t('aboutReliability1') + '<br>'
            + '• ' + _t('aboutReliability2') + '<br>'
            + '• ' + _t('aboutReliability3')
            + '</div>';
        bodyContent.appendChild(descRow);

        // 反馈
        var fbRow = document.createElement('div');
        fbRow.style.cssText = 'display:flex;align-items:flex-start;gap:10px;padding:6px 0;font-size:13px;color:#cbd5e1;';
        fbRow.innerHTML = '<span style="font-size:16px;flex-shrink:0;">💬</span>'
            + '<span><div style="font-weight:600;">' + _t('aboutFeedback') + '</div>'
            + '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">' + _t('aboutFeedbackDesc') + '</div>'
            + '<div style="color:#f0764f;font-size:13px;margin-top:4px;">' + _t('aboutEmail') + '</div></span>';
        bodyContent.appendChild(fbRow);

        body.appendChild(bodyContent);
        list.appendChild(body);

        // 点击标题切换展开/收起
        header.onclick = function() {
            aboutExpanded = !aboutExpanded;
            arrow.textContent = aboutExpanded ? '\u25be' : '\u25b8';
            body.style.maxHeight = aboutExpanded ? '800px' : '0';
            body.style.overflowY = aboutExpanded ? 'auto' : 'hidden';
        };
    }

    /**
     * 构建账号信息卡片（邮箱、昵称可修改、最早登录/上次登录日期、退出登录）
     */
    function buildAccountCard(list, _t) {
        var card = document.createElement('div');
        card.id = 'settingsAccountCard';
        card.style.cssText = 'background:rgba(255,255,255,0.04);border-radius:12px;padding:14px;margin:0 0 8px;';

        var loggedIn = window.isLoggedIn && window.isLoggedIn();
        if (loggedIn) {
            var info = window.getUserInfo ? window.getUserInfo() : null;
            var name = info ? info.name : '';
            var email = info ? info.email : '';

            // 头像行
            var avatarRow = document.createElement('div');
            avatarRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;';
            avatarRow.innerHTML = '<span style="font-size:32px;">👤</span>';
            // 退出按钮
            var logoutBtn = document.createElement('button');
            logoutBtn.textContent = _t('settingsAccountLogout');
            logoutBtn.style.cssText = 'padding:4px 12px;font-size:12px;border-radius:8px;background:rgba(239,68,68,0.2);color:#ef4444;border:1px solid rgba(239,68,68,0.3);cursor:pointer;';
            logoutBtn.onclick = function() { if (window.logout) window.logout(); };
            avatarRow.appendChild(logoutBtn);
            card.appendChild(avatarRow);

            // 邮箱行
            var emailRow = document.createElement('div');
            emailRow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:#cbd5e1;';
            emailRow.innerHTML = '<span style="flex-shrink:0;">✉️</span><span id="settingsAccountEmail" style="word-break:break-all;">' + escapeHtml(email) + '</span>';
            card.appendChild(emailRow);

            // 昵称行（可编辑）
            var nickRow = document.createElement('div');
            nickRow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:#cbd5e1;';
            nickRow.innerHTML = '<span style="flex-shrink:0;">👤</span>'
                + '<span style="color:#94a3b8;flex-shrink:0;">' + _t('settingsAccountNickname') + ':</span>'
                + '<span id="settingsNicknameText" style="color:#e2e8f0;">' + escapeHtml(name) + '</span>'
                + '<button id="settingsNicknameEditBtn" style="padding:2px 8px;font-size:11px;border-radius:6px;background:rgba(240,118,79,0.15);color:#f0764f;border:none;cursor:pointer;margin-left:auto;">' + _t('settingsNicknameEdit') + '</button>';
            card.appendChild(nickRow);

            // 日期行
            var createdStr = _formatDate(info ? info.createdAt : null, _t);
            var lastStr = _formatDate(info ? info.lastLoginAt : null, _t);
            var dateRow = document.createElement('div');
            dateRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;padding:3px 0;font-size:12px;color:#94a3b8;';
            dateRow.innerHTML = '<span>📅 ' + _t('settingsAccountFirstLogin') + ': ' + createdStr + '</span>'
                + '<span>📅 ' + _t('settingsAccountLastLogin') + ': ' + lastStr + '</span>';
            card.appendChild(dateRow);

            // 昵称编辑逻辑
            var isEditing = false;
            var nickText = document.getElementById.bind(null, 'settingsNicknameText');
            var editBtn = card.querySelector('#settingsNicknameEditBtn');
            if (editBtn) {
                editBtn.onclick = function() {
                    if (isEditing) return;
                    isEditing = true;
                    var currentName = info ? info.name : '';
                    var input = document.createElement('input');
                    input.type = 'text';
                    input.id = 'settingsNicknameInput';
                    input.setAttribute('aria-label', _t('settingsNickname') || '昵称');
                    input.setAttribute('autocomplete', 'nickname');
                    input.value = currentName;
                    input.maxLength = 30;
                    input.style.cssText = 'width:120px;padding:2px 6px;font-size:13px;border-radius:6px;background:rgba(255,255,255,0.08);color:#e2e8f0;border:1px solid rgba(240,118,79,0.4);';
                    input.placeholder = _t('settingsNicknamePlaceholder');
                    // 替换昵称文本
                    var nt = document.getElementById('settingsNicknameText');
                    if (nt) { nt.style.display = 'none'; nt.parentNode.insertBefore(input, nt.nextSibling); }
                    editBtn.textContent = _t('settingsNicknameSave');
                    editBtn.style.background = 'rgba(34,197,94,0.15)';
                    editBtn.style.color = '#22c55e';

                    var doneEditing = function(save) {
                        if (save && window.updateNickname) {
                            var val = input.value.trim();
                            if (val && val !== currentName) {
                                editBtn.disabled = true;
                                editBtn.textContent = '...';
                                window.updateNickname(val).then(function() {
                                    if (info) info.name = val;
                                    var nt = document.getElementById('settingsNicknameText');
                                    if (nt) nt.textContent = escapeHtml(val);
                                    _cleanup();
                                    window.showToast(_t('settingsNicknameSaved'), 'success', 2000);
                                }).catch(function() {
                                    _cleanup();
                                    window.showToast(_t('settingsNicknameSaveError'), 'error', 2000);
                                });
                                return;
                            }
                        }
                        _cleanup();
                    };
                    var _cleanup = function() {
                        isEditing = false;
                        var nt = document.getElementById('settingsNicknameText');
                        if (nt) nt.style.display = '';
                        var inp = document.getElementById('settingsNicknameInput');
                        if (inp) inp.remove();
                        editBtn.textContent = _t('settingsNicknameEdit');
                        editBtn.style.background = 'rgba(240,118,79,0.15)';
                        editBtn.style.color = '#f0764f';
                        editBtn.disabled = false;
                    };
                    editBtn.onclick = function() { doneEditing(true); };
                    input.onkeydown = function(e) {
                        if (e.key === 'Enter') doneEditing(true);
                        if (e.key === 'Escape') doneEditing(false);
                    };
                    setTimeout(function() { input.focus(); input.select(); }, 50);
                };
            }
        } else {
            // 未登录 — 显示简洁登录提示
            card.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;">'
                + '<span style="font-size:28px;">👤</span>'
                + '<span style="flex:1;font-size:13px;color:#94a3b8;">' + _t('settingsNoAccount') + '</span>'
                + '<button id="settingsLoginBtnCard" style="padding:6px 14px;font-size:13px;font-weight:600;border-radius:8px;background:#d5432f;color:#fff;border:none;cursor:pointer;">'
                + _t('settingsAccountLogin') + '</button></div>';
            card.querySelector('#settingsLoginBtnCard').onclick = function() {
                if (window.showLogin) window.showLogin();
            };
        }

        list.appendChild(card);
    }

    /**
     * 格式化日期显示
     */
    function _formatDate(dateStr, _t) {
        if (!dateStr) return _t('settingsNoAccount');
        try {
            var d = new Date(dateStr);
            if (isNaN(d.getTime())) return dateStr;
            var y = d.getFullYear();
            var m = String(d.getMonth() + 1).padStart(2, '0');
            var day = String(d.getDate()).padStart(2, '0');
            return y + '-' + m + '-' + day;
        } catch(e) {
            return dateStr;
        }
    }

    /**
     * 更新账号卡片 UI（外部调用，如登录/退出后）
     */
    function updateAccountCardUI(_t) {
        // 卡片本身是动态构建的，重新打开设置即可刷新
        // 但更新内联文本元素
        var card = document.getElementById('settingsAccountCard');
        if (!card) return;
        // 最简单的刷新方式：关闭再打开（但不实际做，等下次 open）
        // 实际场景：用户点击设置时重新构建
    }

    // ============ 用户信息卡片 ============

    var profileOverlay = null;

    window.showUserProfile = function() {
        if (profileOverlay) { closeUserProfile(); return; }

        var _t = window.t || function(k) { return k; };
        var userInfo = window.getUserInfo ? window.getUserInfo() : null;

        profileOverlay = document.createElement('div');
        profileOverlay.className = 'help-overlay';
        profileOverlay.onclick = function(e) {
            if (e.target === profileOverlay) closeUserProfile();
        };

        var panel = document.createElement('div');
        panel.className = 'help-panel';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = closeUserProfile;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _t('settingsAccount');

        // 内容
        var content = document.createElement('div');
        content.className = 'help-list';

        // 头像占位 + 名称
        var avatarItem = document.createElement('div');
        avatarItem.style.cssText = 'text-align:center;padding:8px 0 16px;';
        avatarItem.innerHTML = '<div style="font-size:48px;margin-bottom:8px;">👤</div>'
            + '<div style="font-size:16px;font-weight:600;color:#fff;">'
            + (userInfo ? userInfo.name : '') + '</div>'
            + '<div style="font-size:12px;color:#94a3b8;margin-top:4px;">'
            + (userInfo ? userInfo.email : '') + '</div>';
        content.appendChild(avatarItem);

        // 登录信息
        var infoItem = document.createElement('div');
        infoItem.className = 'help-item';
        infoItem.innerHTML = '<span class="help-item-icon">🆔</span>'
            + '<span class="help-item-text" style="color:#cbd5e1;font-size:13px;">'
            + _t('authLoggedInAs') + '</span>';
        content.appendChild(infoItem);

        // （同步收藏夹已移至设置面板主页面）

        // 退出登录按钮
        var logoutItem = document.createElement('div');
        logoutItem.style.cssText = 'margin-top:12px;';
        var logoutBtn = document.createElement('button');
        logoutBtn.className = 'auth-account-btn logout';
        logoutBtn.style.cssText = 'width:100%;padding:10px;font-size:14px;';
        logoutBtn.textContent = _t('settingsAccountLogout');
        logoutBtn.onclick = function() {
            closeUserProfile();
            if (window.logout) window.logout();
        };
        logoutItem.appendChild(logoutBtn);
        content.appendChild(logoutItem);

        panel.appendChild(closeBtn);
        panel.appendChild(title);
        panel.appendChild(content);
        profileOverlay.appendChild(panel);
        document.body.appendChild(profileOverlay);
    };

    window.closeUserProfile = function() {
        if (profileOverlay) {
            profileOverlay.remove();
            profileOverlay = null;
        }
    };

    // 监听登录/退出事件以通知设置面板刷新（打开时重建）
    document.addEventListener('DOMContentLoaded', function() {
        if (window.eventBus) {
            window.eventBus.on('user-login', function() {
                // 设置面板打开时自动在下次打开重建
            });
            window.eventBus.on('user-skip-login', function() {});
        }
    });

    // 暴露外部刷新接口
    window.updateAccountUI = function() { /* 设置面板下次打开时自动刷新 */ };

    // ============ 我的收听加载 ============

    function loadTopStationsView(container, _t) {
        // 检查登录状态
        var loggedIn = window.isLoggedIn && window.isLoggedIn();
        if (!loggedIn) {
            container.innerHTML = '<div style="text-align:center;font-size:12px;color:#94a3b8;padding:12px 0;">' + _t('settingsLoginRequired') + '</div>';
            return;
        }
        container.innerHTML = '<div style="text-align:center;font-size:12px;color:#64748b;padding:12px 0;">' + _t('historyLoading') + '</div>';
        if (!window.fetchTopStations) {
            container.innerHTML = '<div style="text-align:center;font-size:12px;color:#ef4444;padding:12px 0;">' + _t('historyLoadError') + '</div>';
            return;
        }
        // 'total'：本列表展示「累计收听 {0}」+ 相对进度条，排序必须是全时段累计降序
        // （服务端默认按「常听」衰减权重返回，与显示口径不一致）。
        window.fetchTopStations(5, 'total').then(function(resp) {
            var data = resp && resp.data ? resp.data : [];
            // 兜底重排（老服务端未支持 mode 时仍按累计时长排）；必须在算 maxDuration 之前，
            // 因为进度条基准取的就是 data[0].total_duration
            if (Array.isArray(data) && data.length > 1) {
                data.sort(function(a, b) {
                    return (Number(b && b.total_duration) || 0) - (Number(a && a.total_duration) || 0);
                });
            }
            if (!data.length) {
                container.innerHTML = '<div style="text-align:center;font-size:12px;color:#64748b;padding:24px 0;">' + _t('historyNoData') + '</div>';
                return;
            }
            var maxDuration = data[0].total_duration || 1;
            var html = '<div style="max-height:330px;overflow-y:auto;">';

            data.forEach(function(s, idx) {
                var stationName = s.station_name || _t('unknownStation');
                var duration = s.total_duration || 0;

                // 格式化累计时长
                var durationStr = '';
                if (duration >= 3600) {
                    durationStr = Math.floor(duration / 3600) + 'h ' + Math.floor((duration % 3600) / 60) + 'm';
                } else if (duration >= 60) {
                    durationStr = Math.floor(duration / 60) + 'm ' + (duration % 60) + 's';
                } else {
                    durationStr = duration + 's';
                }

                // 走统一 favicon 渲染：CF 挑战/挂起源自动回退 app-icon.png（原实现仅 display:none 会留空白）
                var favicon = s.favicon
                    ? window._faviconImgTag(s.favicon, '', '', 'width:24px;height:24px;border-radius:50%;object-fit:cover;flex-shrink:0;')
                    : '📻';

                var barPct = Math.round((duration / maxDuration) * 100);
                var rankBadge = ['🥇','🥈','🥉','4️⃣','5️⃣'][idx] || (idx + 1);

                // 用 encodeURIComponent 安全转义，避免 HTML 属性注入
                var encUrl = s.url_resolved ? encodeURIComponent(s.url_resolved) : '';
                var encName = encodeURIComponent(stationName);
                var encFavicon = s.favicon ? encodeURIComponent(s.favicon) : '';
                var stationId = s.station_id || '';
                var onClick = encUrl
                    ? 'window.playStationByUrl(decodeURIComponent(\'' + encUrl + '\'),decodeURIComponent(\'' + encName + '\'),decodeURIComponent(\'' + encFavicon + '\'),\'' + (String(stationId).replace(/'/g,"\\'")) + '\')'
                    : '';

                html += '<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);cursor:pointer;" onclick="' + onClick + '">'
                    + '<div style="font-size:16px;flex-shrink:0;width:30px;text-align:center;">' + rankBadge + '</div>'
                    + '<div style="font-size:18px;flex-shrink:0;width:28px;text-align:center;">' + favicon + '</div>'
                    + '<div style="flex:1;min-width:0;">'
                    + '<div style="font-size:13px;font-weight:500;color:#e2e8f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + stationName + '</div>'
                    + '<div style="display:flex;align-items:center;gap:6px;margin-top:3px;">'
                    + '<div style="flex:1;height:6px;background:rgba(255,255,255,0.1);border-radius:3px;overflow:hidden;">'
                    + '<div style="height:100%;width:' + barPct + '%;background:linear-gradient(90deg,#d5432f,#f0764f);border-radius:3px;transition:width 0.5s ease;"></div>'
                    + '</div>'
                    + '<div style="font-size:10px;color:#94a3b8;white-space:nowrap;flex-shrink:0;">' + _t('historyTotalDuration').replace('{0}', durationStr) + '</div>'
                    + '</div>'
                    + '</div>'
                    + '</div>';
            });

            html += '</div>';
            container.innerHTML = html;
        }).catch(function(e) {
            var errMsg = (e && (e.detail || e.message || e.error)) || _t('historyLoadError');
            container.innerHTML = '<div style="text-align:center;font-size:12px;color:#ef4444;padding:12px 0;">' + errMsg + '</div>';
        });
    }

    // ============ 同步收藏夹（设置面板内置，展开式） ============

    function buildSyncSection(list, _t) {
        var syncExpanded = false;
        var syncModeKey = 'brSyncMode';
        var getSyncMode = function() {
            try { var m = localStorage.getItem(syncModeKey); if (m) return m; } catch(e) {}
            return 'both';
        };
        var saveSyncMode = function(mode) {
            try { localStorage.setItem(syncModeKey, mode); } catch(e) {}
        };
        var currentSyncMode = getSyncMode();

        // 可点击的标题行
        var header = document.createElement('div');
        header.className = 'settings-item';
        header.style.cursor = 'pointer';

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = '☁️';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('settingsSyncFav');

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('authSyncDesc');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        header.appendChild(left);

        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;transition:transform 0.2s;';
        arrow.textContent = '\u25b8';
        header.appendChild(arrow);
        list.appendChild(header);

        // 可展开内容（默认折叠）
        var body = document.createElement('div');
        body.style.cssText = 'max-height:0;overflow:hidden;transition:max-height 0.3s ease;';
        var bodyContent = document.createElement('div');
        bodyContent.style.cssText = 'padding:8px 0 12px;';

        // 模式选择标题
        var modeLabel = document.createElement('div');
        modeLabel.style.cssText = 'font-size:12px;color:#94a3b8;margin-bottom:6px;';
        modeLabel.textContent = _t('settingsSyncModeTitle');
        bodyContent.appendChild(modeLabel);

        // 三个模式选项卡（同排，只能选一个）
        var modes = [
            { key: 'upload', label: _t('settingsSyncModeUpload'), desc: _t('settingsSyncModeUploadDesc') },
            { key: 'download', label: _t('settingsSyncModeDownload'), desc: _t('settingsSyncModeDownloadDesc') },
            { key: 'both', label: _t('settingsSyncModeBoth'), desc: _t('settingsSyncModeBothDesc') },
        ];
        var modeTabs = {};
        var tabContainer = document.createElement('div');
        tabContainer.style.cssText = 'display:flex;border-bottom:1px solid rgba(255,255,255,0.08);margin-bottom:8px;';
        modes.forEach(function(m) {
            var active = m.key === currentSyncMode;
            var tab = document.createElement('button');
            tab.style.cssText = 'flex:1;padding:8px 4px;font-size:12px;border:none;border-bottom:2px solid ' + (active ? '#f0764f' : 'transparent') + ';background:transparent;color:' + (active ? '#f0764f' : '#64748b') + ';cursor:pointer;text-align:center;line-height:1.3;transition:color 0.15s,border-color 0.15s;';
            tab.textContent = m.label;
            tab.title = m.desc;
            tab.onclick = function() {
                currentSyncMode = m.key;
                saveSyncMode(m.key);
                modes.forEach(function(m2) {
                    var t = modeTabs[m2.key];
                    if (t) {
                        var act = m2.key === currentSyncMode;
                        t.style.borderBottomColor = act ? '#f0764f' : 'transparent';
                        t.style.color = act ? '#f0764f' : '#64748b';
                    }
                });
            };
            modeTabs[m.key] = tab;
            tabContainer.appendChild(tab);
        });
        bodyContent.appendChild(tabContainer);

        // 同步状态文字
        var syncStatus = document.createElement('div');
        syncStatus.id = 'settingsSyncStatus';
        syncStatus.style.cssText = 'text-align:center;font-size:12px;color:#64748b;margin-bottom:4px;min-height:18px;';
        syncStatus.textContent = '';
        bodyContent.appendChild(syncStatus);

        body.appendChild(bodyContent);
        list.appendChild(body);

        // 点击标题 = 展开体 + 执行同步（内联提示，不弹窗）
        header.onclick = function() {
            // 先展开 body 让状态文字可见
            if (!syncExpanded) {
                syncExpanded = true;
                arrow.textContent = '\u25be';
                body.style.maxHeight = '280px';
            }
            var status = document.getElementById('settingsSyncStatus');
            // 检查登录状态
            var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
            if (!loggedIn) {
                if (status) status.textContent = _t('settingsLoginRequired');
                return;
            }
            // 检查同步函数是否存在
            if (typeof window.syncFavorites !== 'function') {
                if (status) status.textContent = '同步功能暂不可用，请刷新页面重试';
                return;
            }
            if (status) status.textContent = _t('settingsSyncFavProgress');
            window.syncFavorites(currentSyncMode).then(function(result) {
                var parts = [];
                if (result.uploaded > 0) parts.push(_t('settingsSyncFavUploaded').replace('{0}', result.uploaded));
                if (result.merged > 0) parts.push(_t('settingsSyncFavMerged').replace('{0}', result.merged));
                if (result.downloaded > 0 && result.merged === 0) parts.push(_t('settingsSyncFavUpToDate'));
                if (parts.length === 0) parts.push(_t('settingsSyncFavUpToDate'));
                var summary = parts.join('\u3001');
                if (status) status.textContent = summary;
            }).catch(function(err) {
                console.error('[settings] 同步失败:', err);
                if (status) status.textContent = _t('settingsSyncFavError') + (err && (err.detail || err.message) ? ': ' + (err.detail || err.message) : '');
            });
        };
        // 点击箭头 = 展开/收起选项卡
        arrow.onclick = function(e) {
            e.stopPropagation();
            syncExpanded = !syncExpanded;
            arrow.textContent = syncExpanded ? '\u25be' : '\u25b8';
            body.style.maxHeight = syncExpanded ? '280px' : '0';
        };
    }

    // ============ 我的收听（设置面板内置，展开式） ============

    function buildMyListeningSection(list, _t) {
        var sectionCollapsed = true;
        var sectionLoaded = false;

        var header = document.createElement('div');
        header.className = 'settings-item';
        header.style.cursor = 'pointer';

        var left = document.createElement('div');
        left.className = 'settings-item-left';

        var iconSpan = document.createElement('span');
        iconSpan.className = 'settings-item-icon';
        iconSpan.textContent = '📋';

        var textGroup = document.createElement('div');
        textGroup.className = 'settings-item-text';

        var labelSpan = document.createElement('div');
        labelSpan.className = 'settings-item-label';
        labelSpan.textContent = _t('historyTitle');

        var descSpan = document.createElement('div');
        descSpan.className = 'settings-item-desc';
        descSpan.textContent = _t('historySubtitle');

        textGroup.appendChild(labelSpan);
        textGroup.appendChild(descSpan);
        left.appendChild(iconSpan);
        left.appendChild(textGroup);
        header.appendChild(left);

        var arrow = document.createElement('span');
        arrow.style.cssText = 'color:#64748b;font-size:16px;flex-shrink:0;transition:transform 0.2s;';
        arrow.textContent = '\u25b8';
        header.appendChild(arrow);
        list.appendChild(header);

        var body = document.createElement('div');
        body.style.cssText = 'max-height:0;overflow-y:auto;transition:max-height 0.3s ease;';
        var contentDiv = document.createElement('div');
        contentDiv.id = 'settingsMyListeningContent';
        contentDiv.style.cssText = 'padding-top:8px;';
        body.appendChild(contentDiv);
        list.appendChild(body);

        header.onclick = function() {
            sectionCollapsed = !sectionCollapsed;
            arrow.textContent = sectionCollapsed ? '\u25b8' : '\u25be';
            body.style.maxHeight = sectionCollapsed ? '0' : '400px';
            if (!sectionCollapsed && !sectionLoaded) {
                sectionLoaded = true;
                loadTopStationsView(contentDiv, _t);
            }
        };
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
            hintSpan.textContent = '';
        }

        right.appendChild(hintSpan);

        // 开关
        var toggleLabel = document.createElement('label');
        toggleLabel.className = 'br-toggle';

        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.setAttribute('aria-label', _t(labelKey));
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

    /**
     * HTML 转义（优先委托全局 window._escapeHtml，兜底自包含正则实现）
     * 兜底防止 api-manager.js 加载异常导致 window._escapeHtml 未定义
     */
    function escapeHtml(str) {
        if (typeof window._escapeHtml === 'function') {
            return window._escapeHtml(str);
        }
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * 构建 AI 本地模型配置子面板（展开式，位于 AI 搜索开关下方）
     */
    var AILOCAL_STORAGE = {
        endpoint: 'radioAILocalEndpoint',
        key: 'radioAILocalKey',
        verified: 'radioAILocalVerified',
    };

    // ============ 定时关闭功能 ============

    var timerOverlay = null;
    var timerCountdown = null;  // 倒计时定时器
    var timerRemaining = 0;     // 剩余秒数
    var timerStartTime = 0;     // 倒计时开始时间戳
    var timerSelectedDuration = 0;
    var _timerDone = false;     // 定时关闭是否已触发（防原生/JS 双触发重复执行）

    /**
     * 显示定时关闭选择面板（参考 showCachePicker 样式）
     */
    window.showTimerPicker = function() {
        if (timerOverlay) timerOverlay.remove();

        var t = window.t || function(k) { return k; };

        // 定时选项数据
        var timerOpts = [
            { ms: 15 * 60 * 1000,  key: 'timer15' },   // 15 分钟
            { ms: 30 * 60 * 1000,  key: 'timer30' },   // 30 分钟
            { ms: 45 * 60 * 1000,  key: 'timer45' },   // 45 分钟
            { ms: 60 * 60 * 1000,  key: 'timer60' },   // 60 分钟
        ];
        var selectedDuration = timerOpts[1].ms;

        // 构建轮盘选项 HTML
        var itemsHtml = '';
        timerOpts.forEach(function(o, i) {
            var label = t(o.key);
            var num = label.match(/\d+/)[0] || label;
            var unit = label.replace(num, '').trim();
            itemsHtml += '<div class="wheel-item" data-duration="' + o.ms + '">'
                + '<span class="wheel-number">' + num + '</span>'
                + '<span class="wheel-unit">' + unit + '</span>'
                + '</div>';
        });

        timerOverlay = document.createElement('div');
        timerOverlay.className = 'cache-picker-overlay';
        timerOverlay.onclick = (e) => { if (e.target === timerOverlay) timerOverlay.remove(); };

        timerOverlay.innerHTML = '\
            <div class="cache-picker">\
                <h3>' + t('selectTimer') + '</h3>\
                <button class="wheel-arrow wheel-arrow-up">▲</button>\
                <div class="wheel-viewport">\
                    <div class="wheel-overlay-top"></div>\
                    <div class="wheel-overlay-bottom"></div>\
                    <div class="wheel-track">' + itemsHtml + '</div>\
                </div>\
                <button class="wheel-arrow wheel-arrow-down">▼</button>\
                <button class="cache-confirm-btn">' + t('startTimer') + '</button>\
                <button class="cache-cancel-btn">' + t('cancel') + '</button>\
            </div>\
        ';
        document.body.appendChild(timerOverlay);

        // 滚轮选择逻辑
        var viewport = timerOverlay.querySelector('.wheel-viewport');
        var track = timerOverlay.querySelector('.wheel-track');
        var items = timerOverlay.querySelectorAll('.wheel-item');

        function getItemCenter(el) {
            return el.offsetTop + el.offsetHeight / 2;
        }

        function selectFromScroll(forceCenter) {
            var vpCenter = viewport.scrollTop + viewport.clientHeight / 2;
            var best = items[0];
            var bestDist = Infinity;
            items.forEach(function(el) {
                var d = Math.abs(getItemCenter(el) - vpCenter);
                if (d < bestDist) { bestDist = d; best = el; }
            });
            items.forEach(function(el) { el.classList.remove('center'); });
            best.classList.add('center');
            selectedDuration = parseInt(best.dataset.duration);

            if (forceCenter) {
                var targetScroll = best.offsetTop + best.offsetHeight/2 - viewport.clientHeight/2;
                targetScroll = Math.max(0, Math.min(targetScroll, viewport.scrollHeight - viewport.clientHeight));
                viewport.scrollTo({ top: targetScroll, behavior: 'smooth' });
            }
        }

        items.forEach(function(el) {
            el.onclick = function() { selectFromScroll(true); };
        });

        var scrollTimer = null;
        viewport.addEventListener('scroll', function() {
            if (scrollTimer) clearTimeout(scrollTimer);
            scrollTimer = setTimeout(function() { selectFromScroll(false); }, 30);
        });

        // 默认选中 30 分钟（索引 1）
        setTimeout(function() {
            items.forEach(function(el) { el.classList.remove('center'); });
            items[1].classList.add('center');
            selectedDuration = parseInt(items[1].dataset.duration);
            var targetScroll = items[1].offsetTop + items[1].offsetHeight / 2 - viewport.clientHeight / 2;
            targetScroll = Math.max(0, Math.min(targetScroll, viewport.scrollHeight - viewport.clientHeight));
            viewport.scrollTo({ top: targetScroll, behavior: 'smooth' });
        }, 50);

        // 上下箭头切换
        function getCurrentIdx() {
            var vpCenter = viewport.scrollTop + viewport.clientHeight / 2;
            var bestIdx = 0, bestDist = Infinity;
            items.forEach(function(el, i) {
                var d = Math.abs((el.offsetTop + el.offsetHeight / 2) - vpCenter);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
            });
            return bestIdx;
        }
        function scrollToIdx(idx) {
            if (idx < 0 || idx >= items.length) return;
            var el = items[idx];
            var target = el.offsetTop + el.offsetHeight / 2 - viewport.clientHeight / 2;
            target = Math.max(0, Math.min(target, viewport.scrollHeight - viewport.clientHeight));
            viewport.scrollTo({ top: target, behavior: 'smooth' });
        }
        timerOverlay.querySelector('.wheel-arrow-up').onclick = function(e) {
            e.stopPropagation();
            var cur = getCurrentIdx();
            if (cur > 0) scrollToIdx(cur - 1);
        };
        timerOverlay.querySelector('.wheel-arrow-down').onclick = function(e) {
            e.stopPropagation();
            var cur = getCurrentIdx();
            if (cur < items.length - 1) scrollToIdx(cur + 1);
        };

        // 确认按钮
        timerOverlay.querySelector('.cache-confirm-btn').onclick = function() {
            timerOverlay.remove();
            startTimer(selectedDuration);
        };
        timerOverlay.querySelector('.cache-cancel-btn').onclick = function() {
            timerOverlay.remove();
        };
    };

    /**
     * 开始倒计时
     */
    window.startTimer = function(durationMs) {
        // 清除之前的计时器
        if (timerCountdown) {
            clearInterval(timerCountdown);
            timerCountdown = null;
        }

        timerRemaining = durationMs;
        timerSelectedDuration = durationMs;
        timerStartTime = Date.now();
        _timerDone = false;

        // 更新底部按钮显示倒计时
        updateTimerButtonDisplay();

        // 监听音频 timeupdate 事件（熄屏时也生效）
        _startTimerAudioCheck();

        // 原生侧兜底定时关闭：WebView 熄屏后 JS 定时器被挂起，必须由常驻前台音频服务触发真正停止。
        // 仅当原生桥支持时调用，不支持（网页端）则退回纯 JS 倒计时。
        if (window.RadioPlayer && typeof window.RadioPlayer.setSleepTimer === 'function') {
            window.RadioPlayer.setSleepTimer(Math.ceil(durationMs / 1000));
        }

        // 每 3 秒检查一次实际经过的时间（比每秒更省电）
        timerCountdown = setInterval(function() {
            var elapsed = Date.now() - timerStartTime;
            timerRemaining = Math.max(0, durationMs - elapsed);
            updateTimerButtonDisplay();
            
            if (timerRemaining <= 0) {
                clearInterval(timerCountdown);
                timerCountdown = null;
                _stopTimerAudioCheck();
                onTimerComplete();
            }
        }, 3000);
    };

    // 页面恢复可见时立即检查倒计时（解决熄屏/后台后定时器暂停的问题）
    document.addEventListener('visibilitychange', function() {
        if (!document.hidden && timerCountdown && timerRemaining > 0) {
            _checkTimerElapsed();
        }
    });

    // 利用 audio timeupdate 事件在熄屏时保持倒计时（浏览器为维持音频流会定期触发）
    var _timerAudioCheck = null;
    function _startTimerAudioCheck() {
        _stopTimerAudioCheck();
        var audio = document.getElementById('audioPlayer');
        if (!audio) return;
        _timerAudioCheck = function() {
            if (timerCountdown && timerRemaining > 0) {
                _checkTimerElapsed();
            }
        };
        audio.addEventListener('timeupdate', _timerAudioCheck);
    }
    function _stopTimerAudioCheck() {
        if (_timerAudioCheck) {
            var audio = document.getElementById('audioPlayer');
            if (audio) audio.removeEventListener('timeupdate', _timerAudioCheck);
            _timerAudioCheck = null;
        }
    }

    function _checkTimerElapsed() {
        var elapsed = Date.now() - timerStartTime;
        if (elapsed >= timerSelectedDuration) {
            if (timerCountdown) { clearInterval(timerCountdown); timerCountdown = null; }
            timerRemaining = 0;
            _stopTimerAudioCheck();
            onTimerComplete();
        } else {
            timerRemaining = timerSelectedDuration - elapsed;
            updateTimerButtonDisplay();
        }
    }

    /**
     * 更新倒计时显示（浮动徽标 + 设置面板状态）
     */
    function updateTimerButtonDisplay() {
        var badge = document.getElementById('timerBadge');
        var badgeTime = document.getElementById('timerBadgeTime');
        var statusEl = document.getElementById('settingsTimerStatus');
        var isZh = document.documentElement.lang === 'zh-CN';
        
        if (timerRemaining <= 0) {
            if (badge) badge.classList.add('hidden');
            if (statusEl) statusEl.textContent = '';
            return;
        }
        
        var seconds = Math.ceil(timerRemaining / 1000);
        var minutes = Math.floor(seconds / 60);
        var secs = seconds % 60;
        var timeStr = minutes + ':' + (secs < 10 ? '0' : '') + secs;
        var suffix = isZh ? ' 后停止' : ' to stop';
        
        // 浮动徽标
        if (badge) {
            if (badgeTime) badgeTime.textContent = timeStr;
            badge.classList.remove('hidden');
            badge.title = (window.t ? window.t('settingsTimer') : '定时') + ': ' + timeStr + suffix;
        }
        // 设置面板状态
        if (statusEl) statusEl.textContent = timeStr + suffix;
    }

    /**
     * 清除倒计时
     */
    window.clearTimer = function() {
        if (timerCountdown) {
            clearInterval(timerCountdown);
            timerCountdown = null;
        }
        _stopTimerAudioCheck();
        timerRemaining = 0;
        timerSelectedDuration = 0;
        _timerDone = false;
        // 取消原生侧兜底定时关闭
        if (window.RadioPlayer && typeof window.RadioPlayer.cancelSleepTimer === 'function') {
            window.RadioPlayer.cancelSleepTimer();
        }
        updateTimerButtonDisplay();
    };

    /**
     * 定时完成，停止播放
     */
    function onTimerComplete() {
        if (_timerDone) return;   // 原生(后台)与 JS(前台)可能各触发一次，去重
        _timerDone = true;
        var t = window.t || function(k) { return k; };
        
        // 显示提示
        if (typeof window.showToast === 'function') {
            window.showToast(t('timerTriggered') || '定时关闭已触发，播放已停止', 'info', 4000);
        }
        
        // 隐藏浮动徽标与状态
        updateTimerButtonDisplay();

        // 停止播放
        if (typeof window.stopPlayback === 'function') {
            window.stopPlayback();
        } else if (typeof window.RadioPlayer !== 'undefined' && window.RadioPlayer) {
            if (window.RadioPlayer.stop) {
                window.RadioPlayer.stop();
            }
        }
        
        // 退出 APP
        setTimeout(function() {
            if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
                window.Capacitor.Plugins.App.closeApp();
            } else {
                // Web 环境下关闭当前标签页
                window.close();
            }
        }, 500);
    }

    /**
     * 处理底部定时按钮点击
     * 如果在倒计时中，点击取消定时；否则打开选择面板
     */
    window.handleTimerBtnClick = function() {
        if (timerRemaining > 0) {
            // 正在倒计时，点击取消
            window.clearTimer();
        } else {
            // 没有倒计时，打开选择面板
            window.showTimerPicker();
        }
    };

    // 原生定时关闭触发回调入口：原生侧（后台前台音频服务）已真正停止播放，
    // 此处负责刷新 UI/提示；onTimerComplete 自带去重，重复调用安全。
    window.PlayerCore = window.PlayerCore || {};
    window.PlayerCore.onSleepTimerFired = onTimerComplete;

})();


