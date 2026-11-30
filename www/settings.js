/**
 * BR Settings 模块 — 设置状态与相关面板
 * 提供 localStorage 开关读写（音量稳定 / AI 搜索 / 自动播放）、
 * 关于与隐私面板、App 版本检查与热更新，以及定时关闭（睡眠定时）功能。
 * 注：原「设置面板」overlay 已废弃移除，「我的」页为显式入口。
 */
(function() {
    'use strict';

    // ============ 开关状态 ============

    function getSetting(key, def) {
        var v = localStorage.getItem(key);
        return v !== null ? v === 'true' : def;
    }
    function setSetting(key, val) {
        localStorage.setItem(key, val ? 'true' : 'false');
    }

    // 暴露到全局：供“我的”页音量稳定开关等读取/持久化。
    // 之前未暴露导致 window.getSetting/window.setSetting 为 undefined，VIP 下开关卡死在开启态且关闭无法持久化。
    window.getSetting = getSetting;
    window.setSetting = setSetting;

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

    // ============ 关于面板 ============

    var aboutOverlay = null;

    window.showAboutPanel = function() {
        // isConnected 自愈：closeTopmostOverlay（边缘滑动）现在直接 remove 命中的元素，
        // 这里若只判 aboutOverlay 非空，会误以为面板还开着而不重建
        if (aboutOverlay && aboutOverlay.isConnected) { closeAboutPanel(); return; }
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

    // 兼容别名：index.html「我的」页的「关于」卡片调用的是 window.openAboutPanel
    window.openAboutPanel = window.showAboutPanel;

    // ============ 电台来源推荐 ============
    // 「我的」页「关于与支持」组入口 → 弹出来源面板。
    // 定位：解决用户「免费电台从哪找」的问题；同时把自家官网（寰宇听风）作为
    // 官方源置顶推荐，其余为免费公开来源。点击统一走平台感知的 openExternal
    // （Capacitor/Android 原生/iOS/Web 全分支），不裸用 window.open。
    var sourcesOverlay = null;

    // 各来源定义（官方源在首位）。url 为空表示该条不可跳转（纯说明）。
    // nameKey/descKey/openKey 与 i18n-manager.js 词条严格对应，逐条显式给出，避免拼写漂移。
    var SOURCES = [
        { key: 'breeze',   icon: '📻', official: true, url: 'https://radiolist.ccbreeze.cloud/',
          nameKey: 'srcBreezeName', descKey: 'srcBreezeDesc', openKey: 'srcBreezeOpen' },
        { key: 'rb',       icon: '🌐', url: 'https://www.radio-browser.info/',
          nameKey: 'srcRadioBrowserName', descKey: 'srcRadioBrowserDesc', openKey: 'srcVisitOpen' },
        { key: 'radios',   icon: '📡', url: 'https://www.radios.com/',
          nameKey: 'srcRadiosName', descKey: 'srcRadiosDesc', openKey: 'srcVisitOpen' },
        { key: 'myradio',  icon: '📡', url: 'https://www.myradio.com/',
          nameKey: 'srcMyRadioName', descKey: 'srcMyRadioDesc', openKey: 'srcVisitOpen' },
        { key: 'wiki',     icon: '📖', url: 'https://en.wikipedia.org/wiki/Category:Radio_stations',
          nameKey: 'srcWikipediaName', descKey: 'srcWikipediaDesc', openKey: 'srcVisitOpen' }
    ];

    function _srcText(key, def) {
        var _t = window.t || function (k) { return k; };
        var v = _t(key);
        return (v && v !== key) ? v : def;
    }

    // 平台感知的外链打开：优先复用 openPrivacyPolicy（它已处理所有端），
    // 退化兜底再走 window.open（纯 Web）。
    function openExternal(url) {
        if (!url) return;
        if (typeof window.openPrivacyPolicy === 'function') {
            window.openPrivacyPolicy(url);
            return;
        }
        try { window.open(url, '_blank'); } catch (e) {}
    }

    window.showSourcesPanel = function() {
        if (sourcesOverlay && sourcesOverlay.isConnected) { closeSourcesPanel(); return; }
        console.log('[BR] Station sources panel opened');

        sourcesOverlay = document.createElement('div');
        sourcesOverlay.className = 'help-overlay';
        sourcesOverlay.onclick = function(e) {
            if (e.target === sourcesOverlay) closeSourcesPanel();
        };

        var panel = document.createElement('div');
        panel.className = 'help-panel';

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = closeSourcesPanel;

        // 标题
        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _srcText('sourcesPanelTitle', '电台来源');
        panel.appendChild(closeBtn);
        panel.appendChild(title);

        // 描述
        var desc = document.createElement('div');
        desc.className = 'help-item';
        desc.innerHTML = '<span class="help-item-icon">💡</span>'
            + '<span class="help-item-text" style="color:#94a3b8;font-size:13px;">'
            + _srcText('sourcesPanelDesc', '想找更多免费电台？以下是可靠的全球电台列表来源，点击可直接跳转：')
            + '</span>';
        panel.appendChild(desc);

        // 来源列表
        var list = document.createElement('div');
        list.className = 'help-list';

        for (var i = 0; i < SOURCES.length; i++) {
            var s = SOURCES[i];
            var official = !!s.official;

            var name = _srcText(s.nameKey, official ? '寰宇听风（官方）' : (s.url || ''));
            var d = _srcText(s.descKey, '');
            var openLabel = _srcText(s.openKey, '打开');

            var row = document.createElement('div');
            row.className = 'help-item';
            row.style.cursor = s.url ? 'pointer' : 'default';

            // 官方源徽标
            var badge = official
                ? '<span style="display:inline-block;font-size:11px;color:#0f172a;background:#f0764f;padding:1px 7px;border-radius:9999px;margin-left:6px;vertical-align:middle;font-weight:600;">官方</span>'
                : '';
            var nameText = name || s.url;

            row.innerHTML =
                '<span class="help-item-icon">' + s.icon + '</span>'
                + '<span class="help-item-text">'
                + '<div style="color:#f0f4f8;font-size:14px;font-weight:600;overflow-wrap:anywhere;">' + nameText + badge + '</div>'
                + (d ? '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">' + d + '</div>' : '')
                + (s.url ? '<div style="color:#f0764f;font-size:13px;margin-top:3px;">' + openLabel + ' ›</div>' : '')
                + '</span>';

            if (s.url) {
                (function (url) {
                    row.onclick = function () { openExternal(url); };
                })(s.url);
            }

            list.appendChild(row);
        }

        panel.appendChild(list);
        sourcesOverlay.appendChild(panel);
        document.body.appendChild(sourcesOverlay);
    };

    window.closeSourcesPanel = function() {
        if (sourcesOverlay) {
            sourcesOverlay.remove();
            sourcesOverlay = null;
        }
    };

    // ============ 本地电台库（下载全量 / 状态 / 清除）============
    // 「本地数据库为主」方案的 UI 层。底层存储是 window.LocalDB（local-db.js，IndexedDB）。
    // 下载源：www/stations_full.json(.gz)，静态服务（dev-server / nginx gzip_static）。
    // 全量开放、无需会员、离线可用。
    // 可用 window.BR_LOCALDB_URL 覆盖下载地址（CDN / 自定义）。

    var localDbOverlay = null;

    function _localdbText(key, def) {
        var _t = window.t || function (k) { return k; };
        var v = _t(key);
        return (v && v !== key) ? v : def;
    }

    // 当前应下载的数据源：已购全库 → stations_full.json；未购 → 免费层 stations_free.json。
    // LIBRARY_PRICING.isPurchased() 由 radiolist-store.js 维护（放权后 markPurchased）。
    function _localDbTier() {
        try {
            if (window.LIBRARY_PRICING && window.LIBRARY_PRICING.isPurchased && window.LIBRARY_PRICING.isPurchased()) {
                return 'full';
            }
        } catch (e) { /* ignore */ }
        return 'free';
    }

    function _resolveLocalDbUrl() {
        if (window.BR_LOCALDB_URL) return window.BR_LOCALDB_URL; // 调试/覆盖
        var tier = _localDbTier();
        var base = tier === 'full' ? 'stations_full.json' : 'stations_free.json';
        // Capacitor 原生壳：用绝对 origin 拼，避免 file:// 相对路径歧义
        try {
            if (window.location && window.location.origin &&
                /^(https?:|capacitor:|capacitor-file:)$/.test(window.location.protocol.replace(':', ''))) {
                return window.location.origin + '/' + base;
            }
        } catch (e) { /* ignore */ }
        return base;
    }

    // 读本地库状态 → 刷新面板 UI（若面板开着）
    function refreshLocalDbPanel() {
        if (!localDbOverlay || !localDbOverlay.isConnected) return;
        var L = window.LocalDB;
        var statusEl = localDbOverlay.querySelector('[data-lb=status]');
        var actEl = localDbOverlay.querySelector('[data-lb=action]');
        if (!L || !L.isAvailable) {
            if (statusEl) statusEl.textContent = _localdbText('localDbUnsupported', '当前环境不支持本地数据库（老 WebView / 隐私模式）');
            if (actEl) { actEl.style.display = 'none'; }
            return;
        }
        L.getMeta().then(function (m) {
            if (!localDbOverlay || !localDbOverlay.isConnected) return;
            if (statusEl) {
                if (m && m.state === 'ready' && (m.count || 0) > 0) {
                    var when = (m.updated_at) ? String(m.updated_at).slice(0, 10) : '';
                    var readyKey = (m.tier === 'full') ? 'localDbTierFull' : 'localDbTierFree';
                    var readyDef = (m.tier === 'full') ? '本地库已就绪（全量）：{0} 个电台' : '本地库已就绪（免费层）：{0} 个电台';
                    statusEl.textContent = _localdbText(readyKey, readyDef)
                        .replace('{0}', String(m.count)) + (when ? '（' + when + '）' : '');
                } else {
                    statusEl.textContent = _localdbText('localDbNotDownloaded', '尚未下载本地电台库');
                }
            }
            if (actEl) actEl.style.display = '';
        }).catch(function () { /* ignore */ });
    }

    window.showLocalDbPanel = function() {
        if (localDbOverlay && localDbOverlay.isConnected) { closeLocalDbPanel(); return; }
        console.log('[BR] Local DB panel opened');

        localDbOverlay = document.createElement('div');
        localDbOverlay.className = 'help-overlay';
        localDbOverlay.onclick = function(e) {
            if (e.target === localDbOverlay) closeLocalDbPanel();
        };

        var panel = document.createElement('div');
        panel.className = 'help-panel';

        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = closeLocalDbPanel;

        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _localdbText('localDbTitle', '本地电台库');
        panel.appendChild(closeBtn);
        panel.appendChild(title);

        var list = document.createElement('div');
        list.className = 'help-list';

        // 说明
        var desc = document.createElement('div');
        desc.className = 'help-item';
        desc.innerHTML = '<span class="help-item-icon">💾</span>'
            + '<span class="help-item-text" style="color:#94a3b8;font-size:13px;">'
            + _localdbText('localDbDesc', '下载全量电台到手机本地，离线也能收听，无需会员。')
            + '</span>';
        list.appendChild(desc);

        // 状态行
        var statusRow = document.createElement('div');
        statusRow.className = 'help-item';
        statusRow.innerHTML = '<span class="help-item-icon">📊</span>'
            + '<span class="help-item-text"><span data-lb="status" style="color:#cbd5e1;font-size:13px;">…</span></span>';
        list.appendChild(statusRow);

        // 按钮区
        var actRow = document.createElement('div');
        actRow.className = 'help-item';
        var _tier = _localDbTier();
        var _dlLabel = (_tier === 'full')
            ? _localdbText('localDbDownloadFull', '下载全量电台库（已购）')
            : _localdbText('localDbDownloadFree', '下载免费电台库（{0} 台）').replace('{0}', String(window.LIBRARY_PRICING ? window.LIBRARY_PRICING.freeTierCount : 99));
        actRow.innerHTML = '<span class="help-item-icon">⬇️</span>'
            + '<span class="help-item-text" data-lb="action" style="display:flex;flex-direction:column;gap:8px;width:100%;align-items:stretch;">'
            +   '<button data-lb="dl" style="width:100%;padding:10px;background:#f0764f;color:#0f172a;border:none;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;">'
            +     _dlLabel + '</button>'
            +   '<button data-lb="upgrade" style="display:none;width:100%;padding:8px;background:none;border:1px solid rgba(240,118,79,.5);color:#f0764f;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;">'
            +     _localdbText('localDbUpgrade', '🔓 已购？解锁全量电台库') + '</button>'
            +   '<div data-lb="progress" style="display:none;text-align:center;">'
            +     '<div data-lb="progress-text" style="color:#f0764f;font-size:12px;"></div>'
            +     '<div style="height:4px;background:rgba(255,255,255,.12);border-radius:2px;overflow:hidden;margin-top:6px;">'
            +       '<div data-lb="progress-bar" style="height:100%;width:0;background:#f0764f;transition:width .2s;"></div></div></div>'
            +   '<button data-lb="clear" style="width:100%;padding:8px;background:none;color:#94a3b8;border:1px solid rgba(255,255,255,.15);border-radius:10px;font-size:13px;cursor:pointer;">'
            +     _localdbText('localDbClear', '清除本地库') + '</button>'
            + '</span>';
        list.appendChild(actRow);

        panel.appendChild(list);
        localDbOverlay.appendChild(panel);
        document.body.appendChild(localDbOverlay);

        // 绑定下载 / 清除
        var dlBtn = localDbOverlay.querySelector('[data-lb="dl"]');
        var clearBtn = localDbOverlay.querySelector('[data-lb="clear"]');
        var progressWrap = localDbOverlay.querySelector('[data-lb="progress"]');
        var progressText = localDbOverlay.querySelector('[data-lb="progress-text"]');
        var progressBar = localDbOverlay.querySelector('[data-lb="progress-bar"]');
        var upgradeBtn = localDbOverlay.querySelector('[data-lb="upgrade"]');
        // 未购时显示「解锁全量」入口，点击进商店面板走放权流程
        if (upgradeBtn && _localDbTier() !== 'full') upgradeBtn.style.display = '';
        if (upgradeBtn) {
            upgradeBtn.onclick = function () {
                closeLocalDbPanel();
                if (window.showStorePanel) window.showStorePanel();
            };
        }

        dlBtn.addEventListener('click', function () {
            var L = window.LocalDB;
            if (!L || !L.isAvailable()) {
                if (window.showToast) window.showToast(_localdbText('localDbUnsupported', '当前环境不支持本地数据库'), 'warning', 3000);
                return;
            }
            dlBtn.disabled = true;
            dlBtn.style.opacity = '.6';
            if (progressWrap) progressWrap.style.display = '';
            var _dlTier = _localDbTier();
            if (progressText) progressText.textContent = _localdbText('localDbDownloading', '正在下载并写入本地库…');
            if (progressBar) progressBar.style.width = '0%';

            var url = _resolveLocalDbUrl();
            L.downloadFromUrl(url, {
                onProgress: function (p) {
                    if (!progressText) return;
                    if (p.stage === 'download') {
                        if (p.total) progressBar.style.width = '12%';
                        progressText.textContent = (_dlTier === 'full')
                            ? _localdbText('localDbDownloadingFull', '正在下载全量电台…')
                            : _localdbText('localDbDownloadingFree', '正在下载免费电台库…');
                    } else if (p.stage === 'import') {
                        var pct = p.total ? Math.round(p.loaded / p.total * 88) : 12;
                        progressBar.style.width = (12 + pct) + '%';
                        progressText.textContent = _localdbText('localDbImporting', '正在写入本地库 {0}%').replace('{0}', String(pct));
                    }
                }
            }).then(function (res) {
                if (progressText) progressText.textContent = _localdbText('localDbDone', '已就绪：{0} 个电台').replace('{0}', String(res.imported));
                if (progressBar) progressBar.style.width = '100%';
                // 记下本次下载的 tier，供状态行区分「免费层 / 全库」
                L.getMeta().then(function (m) {
                    if (m) { m.tier = _dlTier; return L.setMeta(m); }
                }).catch(function () {});
                if (window.showToast) window.showToast(_localdbText('localDbDoneShort', '本地库已就绪'), 'success', 2500);
                setTimeout(function () { refreshLocalDbPanel(); }, 300);
            }).catch(function (err) {
                console.warn('[LocalDB] 下载失败:', err);
                if (progressText) progressText.textContent = _localdbText('localDbFail', '下载失败：' + (err.message || err));
                if (window.showToast) window.showToast(_localdbText('localDbFail', '下载失败'), 'error', 3000);
            }).finally(function () {
                dlBtn.disabled = false;
                dlBtn.style.opacity = '';
            });
        });

        clearBtn.addEventListener('click', function () {
            var L = window.LocalDB;
            if (!L || !L.isAvailable()) return;
            var doClear = function () {
                L.clear().then(function () {
                    if (window.showToast) window.showToast(_localdbText('localDbCleared', '本地库已清除'), 'info', 2000);
                    setTimeout(function () { refreshLocalDbPanel(); }, 200);
                }).catch(function (e) { console.warn('[LocalDB] clear 失败:', e); });
            };
            if (window.confirm) {
                if (window.confirm(_localdbText('localDbClearConfirm', '确定清除本地电台库？（不影响收藏）'))) doClear();
            } else doClear();
        });

        refreshLocalDbPanel();
    };

    window.closeLocalDbPanel = function() {
        if (localDbOverlay) {
            localDbOverlay.remove();
            localDbOverlay = null;
        }
    };

    /**
     * 放权钩子：商店面板确认购买后调用（radiolist-store.js 的 onLibraryPurchased）。
     * 此时 LIBRARY_PRICING.isPurchased()=true → _resolveLocalDbUrl 自动指向全库，
     * 直接下载全量进本地库，并 toast 提示。
     */
    window.onLibraryPurchased = function() {
        var L = window.LocalDB;
        if (!L || !L.isAvailable()) return;
        // 已下过全库就不用重复下
        L.getMeta().then(function (m) {
            if (m && m.state === 'ready' && m.tier === 'full') return;
            var url = _resolveLocalDbUrl();
            L.downloadFromUrl(url, {
                onProgress: function () {}
            }).then(function (res) {
                if (window.showToast) window.showToast(_localdbText('localDbTierFull', '全量电台库已就绪：{0} 个电台').replace('{0}', String(res.imported)), 'success', 3500);
            }).catch(function () {
                if (window.showToast) window.showToast(_localdbText('localDbDownloadFull', '全量下载失败，可稍后在「本地电台库」重试'), 'warning', 3500);
            });
        }).catch(function () {});
    };

    // ============ 隐私政策 ============

    // 在线地址，须与 App Store Connect 的「隐私政策 URL」保持一致：<https://breezeradio.com.cn/privacy/>
    // 仓库内另有离线副本 releases/Google Play/privacy_policy.html
    if (!window.BR_PRIVACY_URL) {
        window.BR_PRIVACY_URL = 'https://breezeradio.com.cn/privacy/';
    }

    // 用户协议（EULA）：与隐私政策同一套平台分支打开逻辑；
    // 页面为 App 内静态页（www/user-agreement.html），线上地址与 App Store
    // Connect 元数据可填 <https://breezeradio.com.cn/user-agreement.html>
    if (!window.BR_EULA_URL) {
        window.BR_EULA_URL = 'https://breezeradio.com.cn/user-agreement.html';
    }
    window.openUserAgreement = function() {
        window.openPrivacyPolicy(window.BR_EULA_URL);
    };

    /**
     * 打开法律条款页（统一入口：先打开用户协议）
     */
    window.openLegalPages = function() {
        if (window.openUserAgreement) window.openUserAgreement();
    };

    /**
     * 打开隐私政策页面。
     *
     * 各平台对外链的处理通路不同，按平台分支（不要用 window.open 的返回值判断成败，
     * 原因见下方注释）：
     *   1. Capacitor Browser 插件：装了就在 App 内弹出，优先走这条
     *   2. Android 原生壳：Capacitor 的 BridgeWebChromeClient 未实现 onCreateWindow()，
     *      window.open 直接返回 null 且无任何跳转（静默失败）；必须用 location.href，
     *      这样才会触发 BridgeWebViewClient.shouldOverrideUrlLoading -> bridge.launchIntent，
     *      由系统浏览器打开
     *   3. iOS：Capacitor 的 WebViewDelegationHandler 实现了 WKUIDelegate 的
     *      createWebViewWith，内部直接调 UIApplication.shared.open(url)，
     *      所以 window.open(url, '_blank') 会交给系统浏览器（Safari）
     *   4. Web/PWA：普通 window.open 新标签页
     *
     * ⚠️ iOS 上第 3 条的 createWebViewWith 返回 nil，因此 window.open 的返回值必然是
     *    null。若拿返回值做「失败则 location.href 兜底」，会误把 App 自身导航走。
     */
    window.openPrivacyPolicy = function(url) {
        var target = url || window.BR_PRIVACY_URL;
        if (!target) return;

        try {
            var _b = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
            if (_b && typeof _b.open === 'function') {
                _b.open({ url: target });
                return;
            }
        } catch (e) { /* 无插件，降级到平台分支 */ }

        if (window.RadioPlayer) {          // Android 原生壳
            window.location.href = target;
            return;
        }

        window.open(target, '_blank');     // iOS / Web
    };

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
     * 更新通道域名（app-version.json / 热更 zip / APK 下载的 host）。
     * - 原生桥 RadioPlayer.getUpdateHost() 按构建注入：生产构建=生产域，
     *   沙箱构建（-PBR_UPDATE_HOST）=dev 域 → 各端 APP 只比对自己域的清单/产物；
     * - 旧 APK 无此桥 / 浏览器环境 → 回退生产域名（生产 APK 是真实用户主体；
     *   旧沙箱 APK 会看到生产清单，可能多提示一次"下载 APK"，属测试设备可接受）。
     * 历史事故（2026-10-31）：此处 4 处写死 dev 域，生产端误比沙箱清单
     * apkCode(1191>1179)，弹出假的"请选择更新方式"，两个选项又都是沙箱产物。
     */
    window.getUpdateHost = function() {
        try {
            if (window.RadioPlayer && typeof window.RadioPlayer.getUpdateHost === 'function') {
                var h = String(window.RadioPlayer.getUpdateHost() || '');
                if (/^https:\/\/[a-z0-9.-]+/i.test(h)) return h.replace(/\/+$/, '');
            }
        } catch (e) { /* 桥异常 → 回退 */ }
        return 'https://breezeradio.com.cn';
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
     *   needHot：服务器提供热更包、当前 JS（meta code）落后，且本版未声明
     *     minApkCode 强制装包（或设备已装够新的 APK）→ 可仅热更免安装。
     * 行为约定（2026-11-25 加固）：清单 minApkCode>0 且 native 低于它时，
     *   说明本版含原生改动、必须装 APK，needHot 恒为 false —— 热更只覆盖 www，
     *   强推热更会留下"热更完仍提示有更新"的半残态（5.31.12 / 1762 事故同源）。
     *   服务端侧配套：含原生改动的清单 zipUrl=null（publish_apk.py /
     *   build_sandbox_apk.py），两端互为兜底，任一侧漏配都不会自动下热更包。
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
        var forceApk = minApk > 0 && native < minApk;
        r.needApk = (apkCode > native) || forceApk;
        // needHot：有热更包且当前 JS（meta code）落后于服务器。
        // meta >= server（HTML 已是最新/超前）时一律 false：重下同版 zip 没有新内容，
        // 也补不了 native < server 的差距（那是 needApk 的事）——否则"陈旧标记重试"
        // 会反复重下同一版 zip 并循环弹"重启更新"（2026-11-07 沙箱 1337 设备实锤）。
        r.needHot = meta < server && !!data.zipUrl && !forceApk;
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
            if (descEl) { descEl.style.display = 'block'; descEl.textContent = txt; descEl.style.opacity = ''; }
            if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
            _setMineHotBar((typeof pct === 'number' && pct >= 0) ? pct : 0, true);
            _setSettingsDlDesc(txt);
        };
        window._onHotUpdateState = function(state) {
            var descEl = document.getElementById('mineUpdateRowDesc');
            var statusEl = document.getElementById('mineUpdateStatus');
            if (state === 'unzip') {
                var _u = (_ht('settingsHotDlUnzip') || '📦 解压中，请稍候...');
                if (descEl) { descEl.style.display = 'block'; descEl.textContent = _u; }
                _setMineHotBar(100, true);
                _setSettingsDlDesc(_u);
            } else if (state === 'done') {
                var _done = (_ht('settingsHotDlDone') || '✅ 下载完成，重启后生效');
                if (window._brHotRetryReset) window._brHotRetryReset(); // 成功即重置自动补发计数
                // 记录完成时间戳：mine 页重进后靠它显示"完成待重启"而非误导为"下载中"
                try { localStorage.setItem('_autoHotDoneTs', String(Date.now())); } catch (e) {}
                var _mc = document.getElementById('mineUpdateChoices');
                if (_mc) { _mc.style.display = 'none'; _mc.innerHTML = ''; }
                if (descEl) { descEl.style.display = 'block'; descEl.textContent = _done; }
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
     * - 仅当 needHot 时执行；needHot 已排除「minApkCode 强制装包且 native 未达标」；
     * - 调用原生 downloadUpdate 后由 UpdateManager 完成下载→校验→
     *   serverBasePath 写入→弹窗"重启更新"；
     * - 幂等：同一版本只自动触发一次；浏览器/无桥环境自动跳过。
     */
    window._brAutoHotUpdate = function() {
        // Play 合规版：不自更新，更新统一走 Google Play
        if (window.BR_PLAY_BUILD) return;
        try {
            var u = window._appUpdate;
            if (!u || !u.zipUrl) return;
            if (!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function')) return;
            var _res = window.resolveAppUpdate ? window.resolveAppUpdate(u) : null;
            // needHot=true 才自动热更。强制装包版（本版含原生改动）由 resolveAppUpdate
            // 把 needHot 置 false，直接走「下载新 APK」，避免热更完 native 仍落后的半残态；
            // 常规新版 APK（apkCode>native）+ 纯前端热更仍可并行，先热更保证功能可用。
            if (!_res || !_res.needHot) return;
            var code = parseInt(u.versionCode, 10) || 0;
            if (!code || window._brHotTriggered(code)) return;
            window._brMarkHot(code);
            window.RadioPlayer.downloadUpdate(window.getUpdateHost() + u.zipUrl, code, u.versionName || '');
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
        return fetch(window.getUpdateHost() + '/app-version.json?v=' + Date.now(), { cache: 'no-store' })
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
    // 别名：供 HTML 中 onclick="window.checkForUpdate()" 调用
    window.checkForUpdate = window.checkForAppUpdate;

    // iOS 专用：跳转到 App Store 更新
    window.openAppStore = function() {
        var url = window.BR_IOS_STORE_URL || 'https://apps.apple.com/app/breezeradio/id123456789';
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
            window.Capacitor.Plugins.Browser.open({ url: url });
        } else {
            window.open(url, '_blank');
        }
    };

    // 网页版（非原生容器）：下载安卓 APK —— 面向还没安装 App 的新用户。
    // 从 app-version.json 取最新 apkUrl（带 ?v= 版本号，避免 CF 缓存旧包），
    // 失败时回退到固定地址。用隐藏 <a download> 同源下载，页面不跳转。
    window.downloadAndroidApk = function() {
        var fallback = '/breezeradio.apk?v=' + (window.CURRENT_APP_VER || '');
        function _go(url) {
            try {
                var a = document.createElement('a');
                a.href = url;
                a.setAttribute('download', '');
                a.rel = 'noopener';
                a.style.display = 'none';
                document.body.appendChild(a);
                a.click();
                setTimeout(function() { if (a.parentNode) a.parentNode.removeChild(a); }, 0);
            } catch (e) {
                window.location.href = url;
            }
        }
        fetch('/app-version.json?_=' + Date.now(), { cache: 'no-store' })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(d) {
                var u = (d && d.apkUrl) ? String(d.apkUrl) : fallback;
                if (u.indexOf('/') !== 0 && u.indexOf('http') !== 0) u = fallback;
                _go(u);
            })
            .catch(function() { _go(fallback); });
    };

    // ============ 定时关闭功能 ============
    // 1592：状态机已抽到 sleep-timer.js（与极简页共用同一份状态）。
    // 本文件只保留两件事：① 轮盘选时长的 UI；② 把状态渲染到徽标 / 迷你条。
    // 任何「设/取消/到点」逻辑都不再写在这里。

    var timerOverlay = null;

    /**
     * 显示定时关闭选择面板（沿用原下载面板样式）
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
     * 开始倒计时 —— 兼容入口。
     * 1592：真正的状态机已上移到 sleep-timer.js，这里只做转发，
     * 保留函数名是因为 showTimerPicker 与历史调用仍以 startTimer 触发。
     */
    window.startTimer = function(durationMs) {
        if (window.SleepTimer) window.SleepTimer.setMs(durationMs);
    };

    /**
     * 清除倒计时 —— 兼容入口，同上。
     */
    window.clearTimer = function() {
        if (window.SleepTimer) window.SleepTimer.cancel();
    };

    /**
     * 把统一状态渲染到三处界面：浮动徽标 / 迷你条时钟按钮 / 设置面板状态行。
     * 由 SleepTimer.onChange 每秒回调；本函数只读状态、不改状态。
     */
    function renderTimerUI(remainingMs) {
        var badge = document.getElementById('timerBadge');
        var badgeTime = document.getElementById('timerBadgeTime');
        var statusEl = document.getElementById('settingsTimerStatus');
        var miniBtn = document.getElementById('sppMiniTimerBtn');
        var miniText = document.getElementById('sppMiniTimerText');
        var isZh = document.documentElement.lang === 'zh-CN';

        if (!remainingMs || remainingMs <= 0) {
            if (badge) badge.classList.add('hidden');
            if (statusEl) statusEl.textContent = '';
            if (miniBtn) miniBtn.classList.remove('active');
            if (miniText) miniText.textContent = '';
            return;
        }

        var seconds = Math.ceil(remainingMs / 1000);
        var minutes = Math.floor(seconds / 60);
        var secs = seconds % 60;
        var timeStr = minutes + ':' + (secs < 10 ? '0' : '') + secs;
        var suffix = isZh ? ' 后停止' : ' to stop';

        // 浮动徽标
        if (badge) {
            if (badgeTime) badgeTime.textContent = timeStr;
            badge.classList.remove('hidden');
            badge.title = (window.t ? window.t('settingsTimer', '定时关闭') : '定时关闭') + ': ' + timeStr + suffix;
        }
        // 设置面板状态行
        if (statusEl) statusEl.textContent = timeStr + suffix;
        // 迷你播放条：显示剩余时间并高亮
        if (miniBtn) miniBtn.classList.add('active');
        if (miniText) miniText.textContent = timeStr;
    }

    if (window.SleepTimer) window.SleepTimer.onChange(renderTimerUI);

    /**
     * 处理底部定时按钮点击：倒计时中 → 取消；未倒计时 → 打开时长选择面板
     */
    window.handleTimerBtnClick = function() {
        if (window.SleepTimer && window.SleepTimer.isActive()) {
            window.SleepTimer.cancel();
        } else {
            window.showTimerPicker();
        }
    };

    // 原生侧到点回调入口（保留兼容；统一模块内部自带 _firing 去重）
    window.PlayerCore = window.PlayerCore || {};
    window.PlayerCore.onSleepTimerFired = function() {
        if (window.SleepTimer) window.SleepTimer.fire();
    };

    // ===== iOS 适配：检测平台并显示 App Store 按钮 =====
    (function() {
        var _isIOS = (function() {
            try {
                if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
                    return String(window.Capacitor.getPlatform()).toLowerCase() === 'ios';
                }
            } catch (e) { /* ignore */ }
            return /iP(hone|ad|od)/i.test(navigator.userAgent || '');
        })();
        var _isNativeContainer = !(typeof window.brIsNativeContainer === 'function'
            ? !window.brIsNativeContainer()
            : !!(window.Capacitor && window.RadioPlayer));
        // 仅 iOS 原生 APP 显示「前往 App Store 更新」并隐藏应用内更新（App Store 审核要求）；
        // 安卓原生走应用内「检查更新」（安卓无商店上架，应用内下载 APK 是唯一更新通路）；
        // 网页访客额外提供「下载安卓 App（APK）」入口，面向尚未安装的新用户。
        if (!_isNativeContainer) {
            // 纯血鸿蒙 NEXT（OpenHarmony / ArkWeb）：不能安装 APK，也不该再显示 APK 下载，
            // 否则用户点了必然失败。改为提供 PWA「添加到桌面」入口。
            var _isHarmonyNext = /OpenHarmony|ArkWeb|OHOS|HarmonyOS[\s/]?[5-9]\b/i.test(navigator.userAgent || '');
            var _installAct = document.getElementById('mineInstallHintAction');
            if (_installAct && _isHarmonyNext) {
                var _apkAct = document.getElementById('mineApkRowAction');
                if (_apkAct) _apkAct.style.display = 'none';
                _installAct.textContent = (window.t || function (x) { return x; })('mineInstallAction');
                if (_installAct.textContent === 'mineInstallAction') _installAct.textContent = '添加到桌面';
                _installAct.style.display = '';
                return;
            }
            // 网页端：iOS 浏览器装不了 APK，保持原样（卡片一行无动作）；其它浏览器把
            // APK 下载入口并入标题行右侧（一行化），并收起应用内「检查更新」。
            // 独立的「下载安卓 App（APK）」下行已不再显示（入口即标题行动作）。
            if (!_isIOS) {
                var _apkAct = document.getElementById('mineApkRowAction');
                if (_apkAct) _apkAct.style.display = '';
                var _chkBtn = document.getElementById('mineAboutUpdateBtn');
                if (_chkBtn) _chkBtn.style.display = 'none';
                var _updateDesc = document.getElementById('mineUpdateRowDesc');
                if (_updateDesc) _updateDesc.style.display = 'none';
            }
            return;
        }
        if (!_isIOS) return;             // 安卓原生：App Store 按钮不显示，保留检查更新入口
        var _btn = document.getElementById('mineAboutAppStoreBtn');
        if (_btn) _btn.style.display = 'block';
        // 隐藏普通「检查更新」按钮（App Store 不允许应用内更新入口）
        var _checkBtn = document.getElementById('mineAboutUpdateBtn');
        if (_checkBtn) _checkBtn.style.display = 'none';
    })();

})();


