    // ============ 我的页功能 ============
    /**
     * 更新"收听历史"标题行右侧的总时长显示
     * 本地累计 + 云端累计合并显示（本地为匿名时期累计，云端为登录后 /me/stats 服务端累计）
     */
    function _updateListenStatsSpan(statsSpan, data) {
        if (!statsSpan) return;
        var localSec = (typeof window.getLocalListenTotalSec === 'function' ? (window.getLocalListenTotalSec() || 0) : 0);
        var cloudSec = (data && data.total_listen_duration != null) ? (data.total_listen_duration || 0) : 0;
        var totalHours = (localSec + cloudSec) / 3600;
        if (totalHours > 0) {
            statsSpan.textContent = (window.brT
                ? window.brT('mineListenedHours', '累计收听{0}小时').replace('{0}', totalHours.toFixed(1))
                : '累计收听' + totalHours.toFixed(1) + '小时');
        } else {
            // 已登录但 data 为 null（如 token 过期）：保持上次显示，不覆盖为空
            var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
            if (loggedIn && statsSpan.textContent && statsSpan.textContent.indexOf('累计收听') === 0) {
                return;
            }
            statsSpan.textContent = '';
        }
    }

    /** 每 5 分钟刷新收听总时长（登录拉接口 / 匿名读本地），全局常驻 */
    function _refreshListenStats() {
        var statsSpan = document.getElementById('mineListeningStats');
        if (!statsSpan) return;
        var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
        if (!loggedIn) {
            _updateListenStatsSpan(statsSpan, null);
            return;
        }
        // 走 authGetV2：token 过期返回 401 时由 _handleAuthError 清除 token 并重新登录，
        // 避免静默显示空（此时退化为本地累计时长）
        window.authGetV2('/me/stats')
            .then(function(resp) {
                if (resp && resp.data) _updateListenStatsSpan(statsSpan, resp.data);
            })
            .catch(function() {});
    }
    setInterval(_refreshListenStats, 5 * 60 * 1000);

    // 邀请码窗口限制：仅在会员到期前 N 日内可用（充值订阅/Apple IAP 不受此限制）。
    // 返回不可用原因文案，可用时返回 ''。
    function _inviteBlockMessage() {
        if (window.Entitlement && typeof window.Entitlement.inviteBlockMessage === 'function') {
            return window.Entitlement.inviteBlockMessage() || '';
        }
        return '';
    }

    /** 按当前资格刷新弹窗内输入/按钮状态。返回不可用文案（可用时 ''）。 */
    function _syncInviteModalState() {
        var blk = _inviteBlockMessage();
        var ii = document.getElementById('mineInviteInput');
        var ib = document.getElementById('mineInviteBtn');
        var is = document.getElementById('mineInviteStatus');
        if (ii) {
            ii.disabled = !!blk;
            ii.style.opacity = blk ? '0.6' : '';
            if (blk) ii.placeholder = blk;
        }
        if (ib) {
            ib.disabled = !!blk;
            ib.style.opacity = blk ? '0.45' : '';
            ib.style.cursor = blk ? 'not-allowed' : 'pointer';
        }
        if (is) { is.style.color = blk ? '#999' : '#e4393c'; is.textContent = blk || ''; }
        return blk;
    }

    /** 窗口外点击「邀请码输入」时的提示（不可用时 toast，可用时才开弹窗）。 */
    window.notifyInviteBlocked = function () {
        var msg = _inviteBlockMessage();
        if (!msg) { if (window.openInviteModal) window.openInviteModal(); return; }
    };

    // 邀请码录入弹窗：点击「邀请码输入」按钮唤起，录入后时长累加至 VIP
    window.openInviteModal = function () {
        var existing = document.getElementById('brInviteModal');
        if (existing) {
            existing.style.display = 'flex';
            var _blk0 = _syncInviteModalState();
            var fi0 = document.getElementById('mineInviteInput');
            if (fi0 && !_blk0) fi0.focus();
            return;
        }
        var overlay = document.createElement('div');
        overlay.id = 'brInviteModal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;z-index:9999;';
        overlay.onclick = function (e) { if (e.target === overlay) overlay.style.display = 'none'; };
        overlay.innerHTML =
            '<div style="background:#fff;border-radius:16px;padding:20px;width:86%;max-width:340px;box-shadow:0 8px 30px rgba(0,0,0,.25);">'
            + '<div style="font-size:16px;font-weight:600;margin-bottom:4px;color:#1a1a1a;">' + (window.brT ? window.brT('mineInviteInputTitle', '🎟 邀请码输入') : '🎟 邀请码输入') + '</div>'
            + '<div style="font-size:12px;color:#888;margin-bottom:12px;">' + (window.brT ? window.brT('mineInviteInputHint', '输入邀请码，VIP 时长将累加') : '输入邀请码，VIP 时长将累加') + '</div>'
            // 来源说明（中性表述：官方免费发放、无需付费，用于审核定性）
            + '<div style="font-size:12px;color:#a0a0a6;line-height:1.5;margin:-6px 0 12px;">' + (window.brT ? window.brT('mineInviteSourceNote', '邀请码由官方免费发放（活动奖励或客服赠予），无需付费。') : '邀请码由官方免费发放（活动奖励或客服赠予），无需付费。') + '</div>'
            + '<input id="mineInviteInput" type="text" maxlength="32" placeholder="' + (window.brT ? window.brT('mineInvitePlaceholder', '输入邀请码') : '输入邀请码') + '" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d9d9e3;border-radius:10px;font-size:15px;outline:none;text-align:center;letter-spacing:1px;">'
            + '<div id="mineInviteStatus" style="font-size:12px;color:#e4393c;min-height:16px;margin-top:6px;"></div>'
            + '<div style="display:flex;gap:8px;margin-top:8px;">'
            + '<button type="button" onclick="document.getElementById(\'brInviteModal\').style.display=\'none\'" style="flex:1;padding:10px;border:1px solid #d9d9e3;background:#f5f5f7;border-radius:10px;font-size:14px;cursor:pointer;">' + (window.brT ? window.brT('cancel', '取消') : '取消') + '</button>'
            + '<button id="mineInviteBtn" type="button" onclick="mineRedeemInvite()" style="flex:1;padding:10px;background:var(--primary);color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;">' + (window.brT ? window.brT('mineInviteRedeem', '兑换') : '兑换') + '</button>'
            + '</div>'
            + '</div>';
        document.body.appendChild(overlay);
        var _blk = _syncInviteModalState();
        var fi = document.getElementById('mineInviteInput');
        if (fi && !_blk) fi.focus();
    };

    /**
     * 刷新我的页面
     */
    window.refreshMinePage = function() {
        var _t = window.t || function(k) { return k; };
        var _mt = function(k, fb) {
            try { var s = (typeof window.t === 'function') ? window.t(k) : null; if (s && s !== k) return s; } catch (e) {}
            return fb;
        };


        // ======== 1. 账号信息 ========
        var accountInfo = document.getElementById('mineAccountInfo');
        if (accountInfo) {
            var loggedIn = window.isLoggedIn && window.isLoggedIn();
            if (loggedIn) {
                var userInfo = window.getUserInfo ? window.getUserInfo() : null;
                var name = userInfo ? (userInfo.name || _mt('mineAccountUser', '用户')) : _mt('mineAccountUser', '用户');
                var email = userInfo ? (userInfo.email || '') : '';
                var createdStr = _formatDate(userInfo ? userInfo.createdAt : null);
                var lastStr = _formatDate(userInfo ? userInfo.lastLoginAt : null);
                // VIP 剩余日数 + 提前 1 周续订提醒
                var _vipLabel = '<span style="color:var(--gray-500);">' + _mt('mineAccountFree', '普通用户') + '</span>';
                var _vipReminder = '';
                var _trialBanner = '';
                if (window.Entitlement && window.Entitlement.isVip()) {
                    var _isTrial = !!(window.Entitlement.isTrial && window.Entitlement.isTrial());
                    var _exp = (typeof window.Entitlement.getVipExpire === 'function')
                        ? window.Entitlement.getVipExpire() : null;
                    if (_exp) {
                        var _remainMs = _exp - Date.now();
                        var _remainDays = Math.ceil(_remainMs / 86400000);
                        var _d = new Date(_exp);
                        var _p2 = function (n) { return (n < 10 ? '0' : '') + n; };
                        var _dateStr = _d.getFullYear() + '-' + _p2(_d.getMonth() + 1) + '-' + _p2(_d.getDate());
                        if (_isTrial) {
                            // 7天免费体验：显示「体验中」而非「会员」，避免用户误解为正式会员；
                            // 剩余 ≤48h 时出「升级正式会员」banner。
                            _vipLabel = '<span style="color:#f0764f;font-weight:600;">'
                                + _mt('mineAccountTrialUntil', '🎁 VIP 体验中 · {0} 到期').replace('{0}', _dateStr) + '</span>';
                            if (_remainMs <= 2 * 86400000) {
                                var _remT = Math.max(0, _remainDays);
                                _trialBanner = '<div onclick="if(window.Entitlement&&window.Entitlement.showVipPrompt)window.Entitlement.showVipPrompt(\'升级会员\');" '
                                    + 'style="margin:10px 0 4px;padding:10px 12px;background:rgba(255,149,0,.14);border:1px solid rgba(255,149,0,.4);border-radius:10px;font-size:12px;color:#8a5a00;line-height:1.5;cursor:pointer;">'
                                    + _mt('trialExpireBanner', '🎁 VIP 体验还剩 {0} 天，升级正式会员畅享全部权益 →').replace('{0}', _remT)
                                    + '</div>';
                            }
                        } else if (_remainDays > 0) {
                            // 显示具体到期日期（服务端 /api/v2/me/entitlement 返回 expires_at）
                            _vipLabel = '<span style="color:#d5432f;font-weight:600;">' + _mt('mineAccountVipUntil', 'VIP 会员 · {0} 到期').replace('{0}', _dateStr) + '</span>';
                        } else {
                            _vipLabel = '<span style="color:#d5432f;font-weight:600;">' + _mt('mineAccountVipExpired', 'VIP 会员 · 已过期') + '</span>';
                        }
                        // 非 trial 会员：提前 1 周（含已过期）提醒续订，点击直接唤起开通引导
                        if (!_isTrial && _remainMs <= 7 * 86400000) {
                            _vipReminder = '<div onclick="if(window.Entitlement&&window.Entitlement.showVipPrompt)window.Entitlement.showVipPrompt();" '
                                + 'style="cursor:pointer;padding:2px 0 3px 22px;font-size:12px;color:#f0764f;line-height:1.4;">'
                                + ( _remainMs > 0
                                    ? _mt('mineVipRenewSoon', '⚠️ 会员还剩 {0} 天到期，点此续费').replace('{0}', _remainDays)
                                    : _mt('mineVipRenewExpired', '⚠️ 会员已过期，点此续费以继续使用 VIP 权益') )
                                + '</div>';
                        }
                    } else {
                        // 会员但没有到期时间 = 永久会员（服务端 vip_permanent / expires_at=null）
                        _vipLabel = '<span style="color:#d5432f;font-weight:600;">' + _mt('mineAccountVipPermanent', 'VIP 会员 · 永久') + '</span>';
                    }
                }
                accountInfo.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">'
                    + '<span style="font-size:24px;">👤</span>'
                    + '<button onclick="window.logout&&window.logout()" style="padding:4px 12px;font-size:12px;border-radius:8px;background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);cursor:pointer;">' + _mt('mineAccountLogout', '退出登录') + '</button>'
                    + '</div>'
                    + _trialBanner
                    + '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:var(--gray-600);">'
                    + '<span>✉️</span><span>' + _escapeHtml(email) + '</span></div>'
                    + '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:var(--gray-600);">'
                    + '<span>👤</span><span style="color:var(--gray-500);">' + _mt('mineAccountNicknameLabel', '昵称:') + '</span><span style="color:var(--gray-700);">' + _escapeHtml(name) + '</span></div>'
                    + '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:13px;color:var(--gray-600);">'
                    + '<span>⭐</span><span style="color:var(--gray-500);">' + _mt('mineAccountMemberLabel', '会员:') + '</span>'
                    + _vipLabel
                    + '</div>'
                    + '<div style="display:flex;flex-wrap:wrap;gap:8px;padding:6px 0 2px;">'
                    // 充值订阅入口：非 iOS 端（Android + Web）均显示微信扫码开通；iOS 走 App Store IAP
                    + (window.VipWechat && window.VipWechat.isSupported && window.VipWechat.isSupported()
                        ? '<button type="button" onclick="if(window.VipWechat)window.VipWechat.open();" '
                          + 'style="padding:8px 14px;background:var(--ios-blue,#007aff);color:#fff;border:0;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;">'
                          + _mt('mineSubscribeBtn', '充值订阅') + '</button>'
                        : '')
                    // 邀请码已下线：VIP 走「注册 7 天试用」+「后台按邮箱延期」，App 内不再展示邀请码输入
                    // 自助注销账号（App Store 5.1.1(v)：有账号就必须能删；删的是云端数据，须双确认）
                    + '<button type="button" onclick="if(window.deleteAccount)window.deleteAccount();" '
                      + 'style="padding:8px 14px;background:#fff;color:#ef4444;border:1px solid rgba(239,68,68,0.4);border-radius:10px;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;">'
                      + _mt('mineAccountDeleteBtn', '注销账号') + '</button>'
                    + '</div>'
                    + _vipReminder
                    + '<div style="display:flex;flex-wrap:wrap;gap:8px;padding:3px 0;font-size:12px;color:var(--gray-500);">'
                    + '<span>' + _mt('mineAccountFirstLogin', '📅 首次登录: ') + createdStr + '</span>'
                    + '<span>' + _mt('mineAccountLastLogin', '📅 上次登录: ') + lastStr + '</span></div>'
            } else {
                accountInfo.innerHTML = '<div style="text-align:center;padding:8px 0;">'
                    + '<div style="font-size:14px;color:var(--gray-500);margin-bottom:10px;">' + _mt('mineAccountGuest', '未登录') + '</div>'
                    + '<button onclick="window.showLogin&&window.showLogin()" style="padding:8px 24px;background:var(--primary);color:#fff;border:none;border-radius:10px;cursor:pointer;font-size:14px;">' + _mt('mineAccountLoginBtn', '登录 / 注册') + '</button>'
                    + '</div>';
            }
        }

        // ======== 2.5 音量稳定（VIP 权益） ========
        // 现在作为「播放设置」组里的一个子项，直接展示开关，不再单独折叠。
        function renderVolStabCard() {
            var card = document.getElementById('mineVolStabCard');
            if (!card) return;
            var isVip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip());
            var enabled = isVip && (window.getSetting ? !!window.getSetting('radioVolumeStabilization', true) : true);
            card.removeAttribute('data-mine-collapse');
            card.style.cursor = '';
            card.onclick = null;
            if (isVip) {
                card.innerHTML =
                    '<div class="mine-sub-head">🔊 ' + _mt('mineVolStabTitle', '音量稳定') + '</div>'
                    + '<div class="mine-sub-body" id="mineVolStabBody">'
                    + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">'
                    + '<div style="font-size:12px;color:var(--gray-500);line-height:1.5;">' + _mt('mineVolStabDesc', '自动平衡不同电台音量，听感一致') + '</div>'
                    + '<label class="br-toggle" style="flex-shrink:0;"><input type="checkbox" id="mineVolStabToggle" ' + (enabled ? 'checked' : '') + '><span class="br-toggle-slider"></span></label>'
                    + '</div>'
                    + '</div>';
                var cb = document.getElementById('mineVolStabToggle');
                if (cb) {
                    cb.onchange = function() {
                        try { if (window.setSetting) window.setSetting('radioVolumeStabilization', this.checked); } catch (e) {}
                        if (window.applyVolumeStabilization) window.applyVolumeStabilization();
                        if (window.refreshMineSummaries) { try { window.refreshMineSummaries(); } catch (e) {} }
                    };
                }
            } else {
                card.innerHTML =
                    '<div class="mine-sub-head">🔊 ' + _mt('mineVolStabTitle', '音量稳定')
                    + '<span class="mine-vip-badge">VIP 🔒</span></div>'
                    + '<div class="mine-sub-body" id="mineVolStabBody">'
                    + '<div id="mineVolStabUnlock" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;color:var(--gray-500);line-height:1.5;">'
                    + '<span>' + _mt('mineVolStabLocked', '开通 VIP 解锁自动音量平衡') + '</span>'
                    + '<span style="color:var(--gray-400);font-size:16px;">›</span>'
                    + '</div>'
                    + '</div>';
                var unlock = document.getElementById('mineVolStabUnlock');
                if (unlock) {
                    unlock.onclick = function() {
                        if (window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip()) {
                            renderVolStabCard();
                        } else if (window.Entitlement && window.Entitlement.showVipPrompt) {
                            window.Entitlement.showVipPrompt('音量稳定');
                        }
                    };
                }
            }
        }
        renderVolStabCard();
        // 会员状态（登录 / VIP 刷新）就绪后重渲染卡片，避免一直停在锁定态
        if (!window.__volStabBound) {
            window.__volStabBound = true;
            window.addEventListener('br:entitlement-changed', function () { try { if (window.applyVolumeStabilization) window.applyVolumeStabilization(); renderVolStabCard(); } catch (e) {} });
            window.addEventListener('br:auth-changed', function () { try { if (window.applyVolumeStabilization) window.applyVolumeStabilization(); renderVolStabCard(); } catch (e) {} });
        }

        // ======== 3. 同步收藏夹（「收藏与下载」组内子项） ========
        (function() {
            var statusEl = document.getElementById('mineSyncStatus');
            var tabsEl = document.getElementById('mineSyncModeTabs');
            if (!tabsEl || !statusEl) return;

            var syncModeKey = 'brSyncMode';
            var getSyncMode = function() {
                try { var m = localStorage.getItem(syncModeKey); if (m) return m; } catch(e) {}
                return 'both';
            };
            var currentSyncMode = getSyncMode();

            // 构建模式选项卡
            var modes = [
                { key: 'upload', label: _mt('syncModeUpload', '上传'), desc: _mt('syncModeUploadDesc', '本地上传至云端') },
                { key: 'download', label: _mt('syncModeDownload', '下载'), desc: _mt('syncModeDownloadDesc', '云端下载至本地') },
                { key: 'both', label: _mt('syncModeBoth', '双向'), desc: _mt('syncModeBothDesc', '双向合并同步') },
            ];
            var modeTabs = {};
            if (tabsEl) {
                tabsEl.innerHTML = '<div style="font-size:12px;color:var(--gray-500);margin-bottom:6px;">' + _mt('syncModeTitle', '同步模式') + '</div>'
                    + '<div id="mineSyncModeTabContainer" style="display:flex;border-bottom:1px solid rgba(0,0,0,0.08);margin-bottom:8px;"></div>';
                var tabContainer = document.getElementById('mineSyncModeTabContainer');
                modes.forEach(function(m) {
                    var active = m.key === currentSyncMode;
                    var tab = document.createElement('button');
                    tab.style.cssText = 'flex:1;padding:8px 4px;font-size:12px;border:none;border-bottom:2px solid ' + (active ? 'var(--primary)' : 'transparent') + ';background:transparent;color:' + (active ? 'var(--primary)' : 'var(--gray-500)') + ';cursor:pointer;text-align:center;line-height:1.3;transition:color 0.15s,border-color 0.15s;';
                    tab.textContent = m.label;
                    tab.title = m.desc;
                    tab.onclick = function() {
                        currentSyncMode = m.key;
                        try { localStorage.setItem(syncModeKey, currentSyncMode); } catch(e) {}
                        modes.forEach(function(m2) {
                            var t = modeTabs[m2.key];
                            if (t) {
                                var act = m2.key === currentSyncMode;
                                t.style.borderBottomColor = act ? 'var(--primary)' : 'transparent';
                                t.style.color = act ? 'var(--primary)' : 'var(--gray-500)';
                            }
                        });
                    };
                    modeTabs[m.key] = tab;
                    tabContainer.appendChild(tab);
                });
            }

            // 标题的展开/收起统一由「我的页栏目折叠」处理（见文件末尾）
        })();

        // ======== 4. 收听历史（累计时长 Top 10） ========
        // 折叠交互由「我的页栏目折叠」统一处理；这里只负责首次展开时的懒加载。
        (function() {
            var content = document.getElementById('mineListeningContent');
            if (!content) return;
            var loaded = false;
            window._mineLoadListening = function() {
                if (loaded) return;
                loaded = true;
                content.innerHTML = '<div style="text-align:center;font-size:13px;color:var(--gray-400);padding:16px 0;">'
                    + (window.brT ? window.brT('loadingFilter', '加载中...') : '加载中...') + '</div>';
                _loadListeningStats(content);
            };
        })();

        /** 按累计收听时长降序（纯数值比较，杜绝字符串/权重口径导致的错序） */
        function _sortByTotalDuration(list) {
            if (!Array.isArray(list) || list.length < 2) return list;
            list.sort(function(a, b) {
                return (Number(b && b.total_duration) || 0) - (Number(a && a.total_duration) || 0);
            });
            return list;
        }

        function _loadListeningStats(content) {
            // 优先使用服务端聚合接口，降级到客户端聚合
            var promise;
            if (typeof window.fetchTopStations === 'function' && window.isLoggedIn()) {
                // 'total'：本卡片展示的是「累计收听时长」，排序必须是全时段累计降序。
                // 服务端默认是「常听」衰减权重口径，与显示口径不一致会出现
                // 11h37m 排在 89h48m 之前；且 decay 段取满名额时 total 段不查，
                // 近一年之外的大时长台不会返回，前端重排也补不回来。
                promise = window.fetchTopStations(10, 'total').then(function(resp) {
                    return (resp && resp.data) ? resp.data : (Array.isArray(resp) ? resp : []);
                }).catch(function() { return []; });
            } else {
                // 未登录：拉取本地+服务端历史，客户端聚合
                promise = (typeof window.fetchListeningHistory === 'function'
                    ? window.fetchListeningHistory(200, 0)
                    : Promise.resolve([])
                ).then(function(resp) {
                    var list = resp && resp.data ? resp.data : (Array.isArray(resp) ? resp : []);
                    return _aggregateStations(list, 10);
                });
            }

            promise.then(function(topStations) {
                // 兜底重排：服务端尚未支持 mode 参数时返回的仍是「常听」衰减顺序，
                // 这里按累计时长降序再排一次，保证「显示什么就按什么排」。
                _sortByTotalDuration(topStations);
                if (!topStations || !topStations.length) {
                    content.innerHTML = '<div style="text-align:center;font-size:13px;color:var(--gray-500);padding:24px 0;">'
                        + (window.brT ? window.brT('historyNoData', '暂无收听记录') : '暂无收听记录') + '</div>';
                    return;
                }
                _renderTopStations(content, topStations);
            }).catch(function() {
                content.innerHTML = '<div style="text-align:center;font-size:13px;color:#ef4444;padding:16px 0;">'
                    + (window.brT ? window.brT('historyLoadError', '加载失败') : '加载失败') + '</div>';
            });
        }

        // 暴露给全局，用于登录后刷新
        window._refreshListeningStats = function() {
            var content = document.getElementById('mineListeningContent');
            if (content) {
                _loadListeningStats(content);
            }
        };

        /** 客户端聚合：按 station_id 合并累计时长，取前 N */
        function _aggregateStations(list, topN) {
            var map = {};
            list.forEach(function(r) {
                var sid = String(r.station_id || '');
                if (!sid) return;
                if (!map[sid]) {
                    map[sid] = {
                        station_id: sid,
                        station_name: r.station_name || '',
                        total_duration: 0,
                        favicon: r.favicon || '',
                        url: r.url || r.url_resolved || '',
                    };
                }
                map[sid].total_duration += (r.duration || 0);
                // 优先用有名字的记录
                if (!map[sid].station_name && r.station_name) map[sid].station_name = r.station_name;
                if (!map[sid].favicon && r.favicon) map[sid].favicon = r.favicon;
            });
            var arr = Object.values(map);
            arr.sort(function(a, b) { return b.total_duration - a.total_duration; });
            return arr.slice(0, topN);
        }

        /** 渲染 Top 电台列表 */
        function _renderTopStations(content, list) {
            var html = '<div style="max-height:370px;overflow-y:auto;">';
            list.forEach(function(r, idx) {
                var name = r.station_name || r.name || '未知电台';
                var duration = r.total_duration || r.duration || 0;
                var durationStr = _fmtDuration(duration);
                // 走统一 favicon 渲染：CF 挑战/挂起源自动回退 app-icon.png（原实现仅 display:none 会留空白）
                var favicon = r.favicon
                    ? window._faviconImgTag(r.favicon, '', '', 'width:24px;height:24px;border-radius:50%;object-fit:cover;flex-shrink:0;', r)
                    : '<span style="font-size:18px;flex-shrink:0;">📻</span>';
                var rUrl = r.url || r.url_resolved || '';
                var onClick = rUrl
                    ? 'window.playStationByUrl(decodeURIComponent(\'' + encodeURIComponent(rUrl) + '\'),decodeURIComponent(\'' + encodeURIComponent(name) + '\'),decodeURIComponent(\'' + encodeURIComponent(r.favicon || '') + '\'),\'' + (String(r.station_id || '').replace(/'/g,"\\'")) + '\')'
                    : '';
                var rankBadge = idx < 3
                    ? '<span style="font-weight:700;color:' + ['#f59e0b','#94a3b8','#cd7f32'][idx] + ';margin-right:6px;">' + (idx+1) + '</span>'
                    : '<span style="color:var(--gray-400);margin-right:6px;font-size:12px;">' + (idx+1) + '</span>';

                html += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid rgba(0,0,0,0.05);' + (rUrl?'cursor:pointer;':'') + '" onclick="' + onClick + '">'
                    + rankBadge
                    + favicon
                    + '<div style="flex:1;min-width:0;">'
                    + '<div style="font-size:13px;font-weight:500;color:var(--gray-700);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + name + '</div>'
                    + '</div>'
                    + '<div style="font-size:12px;font-weight:600;color:var(--primary);flex-shrink:0;">' + durationStr + '</div>'
                    + '</div>';
            });
            html += '</div>';
            content.innerHTML = html;
        }

        /** 格式化时长 */
        function _fmtDuration(seconds) {
            if (seconds >= 3600) {
                var h = Math.floor(seconds / 3600);
                var m = Math.floor((seconds % 3600) / 60);
                return h + 'h ' + (m > 0 ? m + 'm' : '');
            } else if (seconds >= 60) {
                return Math.floor(seconds / 60) + 'm';
            }
            return seconds + 's';
        }

        // ======== 5. 定时关闭（已移到迷你播放栏，见 mine-page.js / settings.js）========
        // ======== 5.5 自动播放（开关 + 模式选择 + 开机电台选择弹层） ========
        (function() {
            var apInfo = document.getElementById('mineAutoPlayInfo');
            if (!apInfo) return;
            var _t = window.t || function(k) { return k; };
            var mode = localStorage.getItem('radioAutoPlayMode') || 'default';
            var customUuid = localStorage.getItem('radioAutoPlayCustomUuid') || '';

            function _customName() {
                if (!customUuid) return _t('apCustomNone');
                var favs = [];
                try { favs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch (e) {}
                for (var i = 0; i < favs.length; i++) {
                    var fu = favs[i].station_uuid || favs[i].station_id || favs[i].id || '';
                    if (String(fu) === customUuid) return favs[i].name || _t('apCustomNone');
                }
                return _t('apCustomNone');
            }

            apInfo.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">'
                + '<div style="font-size:12px;color:var(--gray-500);line-height:1.5;">' + _t('settingsAutoPlayDesc') + '</div>'
                + '<label class="br-toggle" style="flex-shrink:0;">'
                + '<input type="checkbox" id="mineAutoPlayToggle">'
                + '<span class="br-toggle-slider"></span>'
                + '</label>'
                + '</div>'
                + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding-top:10px;border-top:1px solid rgba(120,120,128,.15);">'
                + '<div style="font-size:12px;color:var(--gray-500);line-height:1.5;">' + _t('settingsAutoPlayMode') + '</div>'
                + '<select id="mineAutoPlayModeSel" style="max-width:60%;font-size:12px;padding:5px 8px;border-radius:8px;border:1px solid var(--gray-300);background:transparent;color:inherit;outline:none;">'
                + '<option value="default"' + (mode === 'default' ? ' selected' : '') + '>' + _t('apModeDefault') + '</option>'
                + '<option value="last"' + (mode === 'last' ? ' selected' : '') + '>' + _t('apModeLast') + '</option>'
                + '<option value="custom"' + (mode === 'custom' ? ' selected' : '') + '>' + _t('apModeCustom') + '</option>'
                + '</select>'
                + '</div>'
                + (mode === 'custom'
                    ? '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;">'
                    +   '<div style="font-size:12px;color:var(--gray-500);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'
                    +     '<span style="color:var(--gray-400);">' + _t('apCustomNow') + '：</span><b style="color:inherit;">' + _escapeHtml(_customName()) + '</b>'
                    +   '</div>'
                    +   '<button id="mineAutoPlayPickBtn" style="flex-shrink:0;font-size:11px;padding:4px 10px;border-radius:8px;border:1px solid var(--primary);background:transparent;color:var(--primary);cursor:pointer;">' + (customUuid ? _t('apChange') : _t('apCustomPick')) + '</button>'
                    + '</div>'
                    : '')
                + '';

            var apToggle = document.getElementById('mineAutoPlayToggle');
            if (apToggle) {
                var apVal = localStorage.getItem('radioAutoPlay');
                apToggle.checked = apVal !== null ? apVal === 'true' : true;
                apToggle.onchange = function() {
                    localStorage.setItem('radioAutoPlay', this.checked ? 'true' : 'false');
                };
            }
            var modeSel = document.getElementById('mineAutoPlayModeSel');
            if (modeSel) {
                modeSel.onchange = function() {
                    localStorage.setItem('radioAutoPlayMode', this.value);
                    // 切到 custom 且无已选 → 立即弹层；若用户没选就关掉，回退默认模式
                    // （否则「自定义」但无台会静默退化成语言兜底，用户不知情）
                    if (this.value === 'custom' && !localStorage.getItem('radioAutoPlayCustomUuid')) {
                        _openPickOverlay(function onDismiss() {
                            if (localStorage.getItem('radioAutoPlayCustomUuid')) return;
                            if (localStorage.getItem('radioAutoPlayMode') !== 'custom') return;
                            localStorage.setItem('radioAutoPlayMode', 'default');
                            if (window.refreshMinePage) window.refreshMinePage();
                        });
                    }
                    // 重新渲染「我的」页让 custom 行显隐
                    if (window.refreshMinePage) window.refreshMinePage();
                };
            }
            var pickBtn = document.getElementById('mineAutoPlayPickBtn');
            if (pickBtn) pickBtn.onclick = function() { _openPickOverlay(); };

            // ===== 选台弹层：全量收藏 + 搜索框 =====
            function _openPickOverlay(onDismiss) {
                var favs = [];
                try { favs = JSON.parse(localStorage.getItem('radioFavorites') || '[]'); } catch (e) {}
                var overlay = document.createElement('div');
                overlay.className = 'ap-pick-overlay';
                var _picked = false;
                var _closed = false;
                var _t2 = window.t || function(k) { return k; };
                var listHtml = '<div class="ap-pick-list" style="max-height:260px;overflow-y:auto;margin-top:10px;"></div>';
                overlay.innerHTML =
                    '<div class="ap-pick-modal">'
                    + '<div class="ap-pick-title">' + _t2('apCustomPick') + '</div>'
                    + '<input class="ap-pick-search" type="search" placeholder="' + _t2('apSearchPlaceholder') + '" autocomplete="off" style="width:100%;box-sizing:border-box;font-size:14px;padding:8px 12px;border-radius:8px;border:1px solid var(--gray-300);outline:none;">'
                    + (favs.length ? listHtml : '<div style="margin-top:14px;font-size:13px;color:var(--gray-400);text-align:center;">' + _t2('apNoFav') + '</div>')
                    + '</div>';
                document.body.appendChild(overlay);
                function close() {
                    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                    if (_closed) return;
                    _closed = true;
                    if (!_picked && typeof onDismiss === 'function') {
                        try { onDismiss(); } catch (e) {}
                    }
                }
                overlay.onclick = function(e) { if (e.target === overlay) close(); };
                var search = overlay.querySelector('.ap-pick-search');
                var listEl = overlay.querySelector('.ap-pick-list');

                function renderItems(filter) {
                    if (!listEl) return;
                    var kw = (filter || '').trim().toLowerCase();
                    var items = favs;
                    if (kw) items = favs.filter(function(f) {
                        return (f.name || '').toLowerCase().indexOf(kw) !== -1
                            || (f.country || '').toLowerCase().indexOf(kw) !== -1
                            || (f.language || '').toLowerCase().indexOf(kw) !== -1;
                    });
                    listEl.innerHTML = items.map(function(f) {
                        var u = String(f.station_uuid || f.station_id || f.id || '');
                        var sel = (u === customUuid) ? ' ap-selected' : '';
                        var icon = f.favicon && f.favicon !== 'null' ? ('<img src="' + _escapeHtml(f.favicon) + '" style="width:28px;height:28px;border-radius:50%;object-fit:cover;" onerror="this.style.display=\'none\'">') : '<div style="width:28px;height:28px;border-radius:50%;background:var(--gray-200);"></div>';
                        return '<button class="ap-pick-item' + sel + '" data-uuid="' + _escapeHtml(u) + '" data-name="' + _escapeHtml(f.name || '') + '">'
                            + icon
                            + '<span class="ap-pick-name">' + _escapeHtml(f.name || '—') + '</span>'
                            + '<span class="ap-pick-meta">' + _escapeHtml((f.countrycode || f.country || '')) + '</span>'
                            + (u === customUuid ? '<span class="ap-pick-check">✓</span>' : '')
                            + '</button>';
                    }).join('');
                    listEl.querySelectorAll('.ap-pick-item').forEach(function(btn) {
                        btn.onclick = function() {
                            var u = this.getAttribute('data-uuid');
                            var n = this.getAttribute('data-name');
                            localStorage.setItem('radioAutoPlayCustomUuid', u);
                            // 桌面小部件：把设置的"默认台"完整信息同步给原生（无播放记录时 Widget 播它）
                            try {
                                if (window.RadioPlayer && window.RadioPlayer.saveWidgetDefault) {
                                    var _f = null;
                                    for (var _fi = 0; _fi < favs.length; _fi++) {
                                        var _fu = String(favs[_fi].station_uuid || favs[_fi].station_id || favs[_fi].id || '');
                                        if (_fu === u) { _f = favs[_fi]; break; }
                                    }
                                    if (_f) {
                                        var _fRaw = _f.url_resolved || _f.url || '';
                                        var _fHls = /\.m3u8(\?|$)/i.test(_fRaw)
                                            || String(_f.stream_type || '').toLowerCase() === 'hls';
                                        window.RadioPlayer.saveWidgetDefault(JSON.stringify({
                                            uuid: u,
                                            name: _f.name || n || '',
                                            url: _fRaw,
                                            icon: (_f.favicon && _f.favicon !== 'null') ? _f.favicon : '',
                                            id: String(_f.id || u),
                                            delay: _f.delay_ms || -1,
                                            codec: _fHls ? 'HLS' : (_f.codec || _f.stream_type || ''),
                                            auth: (window.getAuthToken ? window.getAuthToken() : '')
                                        }));
                                    }
                                }
                            } catch (e) {}
                            _picked = true;
                            close();
                            if (window.refreshMinePage) window.refreshMinePage();
                        };
                    });
                }
                renderItems('');
                if (search) {
                    search.oninput = function() { renderItems(this.value); };
                    setTimeout(function() { try { search.focus(); } catch (e) {} }, 80);
                }
            }
        })();

        // ======== 5.6 界面语言（中文 / English） ========
        // 设置面板（settings.js 的 showSettings）已无调用入口，显式入口放在「我的」页。
        // 界面语言只切换文案，与电台筛选语言互不影响（见 index.html 的 filterByLanguage
        // 包装与 station-data.js 的 language-changed 监听，两处联动均已解绑）。
        (function() {
            var langBody = document.getElementById('mineLanguageBody');
            if (!langBody) return;

            function _curLang() {
                return (typeof window.getLanguage === 'function') ? window.getLanguage() : 'zh';
            }
            function _syncButtons() {
                var cur = _curLang();
                var btns = langBody.querySelectorAll('.mine-lang-btn');
                for (var i = 0; i < btns.length; i++) {
                    var on = btns[i].getAttribute('data-lang') === cur;
                    btns[i].classList.toggle('selected', on);
                    btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
                }
                var desc = document.getElementById('mineLanguageDesc');
                if (desc && typeof window.t === 'function') {
                    desc.textContent = window.t('mineLanguageDesc') || desc.textContent;
                }
            }

            window.setUiLanguage = function(code) {
                code = (code === 'en') ? 'en' : 'zh';
                if (code === _curLang()) return;
                if (typeof window.setLanguage === 'function') {
                    window.setLanguage(code);   // 内部写入 localStorage['radioLanguage'] 并广播 language-changed
                } else {
                    try { localStorage.setItem('radioLanguage', code); } catch (e) {}
                }
                _syncButtons();
                // 重渲染「我的」页：账号 / 音量稳定 / 同步等卡片文案由 innerHTML 烘焙，
                // 不在 applyTranslations 的静态元素清单内，切语言后必须整页重渲染，
                // 否则卡片停留在旧语言（与收听历史页 language-changed 重渲染同一套路）。
                if (typeof window.refreshMinePage === 'function') {
                    try { window.refreshMinePage(); } catch (e) {}
                }
            };

            // 其它入口触发语言变化时同步按钮态
            if (window.eventBus && typeof window.eventBus.on === 'function') {
                window.eventBus.on('language-changed', _syncButtons);
            }
            _syncButtons();
        })();

        // 兜底：确保系统自动播放开关函数始终可用（settings.js 为隐藏入口面板）
        if (typeof window.isAutoPlayEnabled !== 'function') {
            window.isAutoPlayEnabled = function() {
                var v = localStorage.getItem('radioAutoPlay');
                return v !== null ? v === 'true' : true;
            };
        }

        // ======== 6. 版本更新（查更新 + 自动下载 + 安装/下载APK） ========
        (function() {
            var row = document.getElementById('mineAboutUpdateBtn');
            var statusEl = document.getElementById('mineUpdateStatus');
            var descEl = document.getElementById('mineUpdateRowDesc');
            if (!row) return;

            var _t = window.t || function(k) { return k; };
            var checking = false;
            var _apkUrl = '/breezeradio.apk?v=' + (window.CURRENT_APP_VER || '4.4.17');

            // —— 网页访客分支（无 Capacitor 原生容器 = 普通浏览器访问网站）——
            // 网页用户没有"已安装 App"概念，这张「版本更新」卡对它们语义应为
            // 「下载安卓 App 安装包」：整行点击直接下载最新 APK，不走 App 内的
            // 检查/热更流程；APK（含 Capacitor）内保持原有逻辑完全不变。
            // 原生容器判定统一走 brIsNativeContainer()：RadioPlayer 是 Android 专有桥接，
            // iOS 上不存在，旧的 `window.Capacitor && window.RadioPlayer` 会把 iOS App 误判为网页访客。
            var _isWebGuest = !(typeof window.brIsNativeContainer === 'function'
                ? window.brIsNativeContainer()
                : !!(window.Capacitor && window.RadioPlayer));
            var _guestBusy = false;
            var _isIOS = (function () {
                try {
                    if (window.Capacitor && typeof window.Capacitor.getPlatform === 'function') {
                        return String(window.Capacitor.getPlatform()).toLowerCase() === 'ios';
                    }
                } catch (e) { /* ignore */ }
                return /iP(hone|ad|od)/i.test(navigator.userAgent || '');
            })();
            // iOS 原生 APP（Capacitor 容器）：Apple 不允许应用内自更新/版本更新入口，
            // 直接隐藏整张「版本更新」卡并跳过点击绑定，避免 App Store 审核被拒。
            if (!_isWebGuest && _isIOS) {
                var _updCard = document.getElementById('mineUpdateCard');
                if (_updCard) _updCard.style.display = 'none';
                return;
            }

            // 网页端下载地址：优先线上 app-version.json 的 apkUrl（确保最新正式包）
            function _guestMetaUrl(_m) {
                var _url = (_m && _m.apkUrl) || _apkUrl;
                return window.getUpdateHost() + _url;
            }
            // 拉取线上元信息并缓存（成功后 window._appUpdate 供后续直接复用）
            function _guestFetchMeta() {
                if (window._appUpdate && window._appUpdate.apkUrl) {
                    return Promise.resolve(window._appUpdate);
                }
                return fetch(window.getUpdateHost() + '/app-version.json?v=' + Date.now(), { cache: 'no-store' })
                    .then(function(r) { return r.ok ? r.json() : null; })
                    .catch(function() { return null; })
                    .then(function(_d) {
                        if (_d && _d.apkUrl) window._appUpdate = _d;
                        return _d;
                    });
            }
            // 触发系统下载：隐藏 <a download> 同源下载，页面不跳转、不弹窗拦截
            function _guestStartDl(_d) {
                var _a = document.createElement('a');
                _a.href = _guestMetaUrl(_d);
                _a.setAttribute('download', '');
                _a.style.display = 'none';
                document.body.appendChild(_a);
                _a.click();
                document.body.removeChild(_a);
            }
            // 网页端本卡渲染：主标题 + 副文案均改为下载引导（已知版本时带「最新 vX」）
            var _mainEl = document.getElementById('mineUpdateMain');
            function _renderWebGuestView() {
                if (_mainEl) {
                    _mainEl.textContent = (_t('aboutDownloadApk') || '📲 下载安卓 App');
                    _mainEl.style.color = '#22c55e';
                }
                if (!descEl) return;
                var _vn = (window._appUpdate && window._appUpdate.versionName) ? window._appUpdate.versionName : '';
                if (_vn) {
                    descEl.textContent = (_t('mineUpdateApkDlNew') || '📲 下载安卓安装包（最新 v{0}）').replace('{0}', _vn);
                } else {
                    descEl.textContent = (_t('mineUpdateApkDl') || '📲 点击下载安卓 App 安装包');
                }
                descEl.style.opacity = '';
                if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
            }
            // 网页端点击：拉取最新版本 → 直接下载 APK
            function _webGuestDownload() {
                if (_guestBusy) return;
                if (_isIOS) {
                    return;
                }
                _guestBusy = true;
                if (statusEl) { statusEl.textContent = (_t('mineUpdateApkWait') || '正在获取最新版本...'); statusEl.style.color = '#f0764f'; }
                _guestFetchMeta().then(function(_d) {
                    _guestBusy = false;
                    _renderWebGuestView();
                    _guestStartDl(_d);
                });
            }

            // 幂等标记是否已"陈旧"：距上次发起热更超 3 分钟仍未见结果（下载中 done/error 均会
            // 很快回调），视为下载已失败/进程已结束，允许点击重试；无时间戳的老标记也视为陈旧。
            function _markStale() {
                try {
                    var ts = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                    if (!ts) return true;
                    return (Date.now() - ts) > 180000;
                } catch (e) { return true; }
            }
            // 热更是否已下载完成、仅差重启：done 回调记录完成时间戳（5 分钟内且晚于发起时间戳），
            // 用于切页/再点卡时把"下载完成待重启"与"仍在下载中"区分开，避免误导文案。
            function _hotDonePending(_code) {
                try {
                    if (!(window._brHotTriggered && window._brHotTriggered(_code))) return false;
                    var _doneTs = parseInt(localStorage.getItem('_autoHotDoneTs') || '0', 10) || 0;
                    var _startTs = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                    return !!_doneTs && _doneTs >= _startTs && (Date.now() - _doneTs) < 300000;
                } catch (e) { return false; }
            }

            // _upd 可选：显式传入某份服务器元信息（如"已是最新"时用最近一次检测结果）；
            // 缺省回退 window._appUpdate，再回退内置 _apkUrl（带当前版本号），保证永远有可用地址
            function _getFullApkUrl(_upd) {
                var _src = _upd || window._appUpdate;
                if (_src && _src.apkUrl) {
                    return window.getUpdateHost() + _src.apkUrl;
                }
                return window.getUpdateHost() + _apkUrl;
            }

            // 原生热更桥是否可用（仅 APK 内存在，浏览器/旧版 APK 为 false）
            function _bridgeOk() {
                return !!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function');
            }
            // 尝试热更新：返回 true 表示已启动后台热更下载
            function _tryHot(_upd) {
                if (!_upd || !_upd.zipUrl || !_bridgeOk()) return false;
                try {
                    window.RadioPlayer.downloadUpdate(window.getUpdateHost() + _upd.zipUrl, parseInt(_upd.versionCode, 10) || 0, _upd.versionName || '');
                    return true;
                } catch (e) { return false; }
            }
            function _markHot(_upd) {
                if (statusEl) {
                    statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _upd.versionName);
                    statusEl.style.color = '#22c55e';
                }
                if (descEl) descEl.textContent = _t('settingsHotUpdateDownloading') || '后台下载中，完成后将提示重启更新...';
            }
            // 启动热更并临时锁定点击（防连点；8 秒后解锁允许失败重试）
            function _startHotFlow(_upd) {
                if (!_tryHot(_upd)) return false;
                checking = true;
                _markHot(_upd);
                setTimeout(function() { checking = false; }, 8000);
                return true;
            }
            // 下载 APK 安装包。window.open(url, '_system') 在 Capacitor WebView 下必然
            // 静默失败（BridgeWebChromeClient 未实现 onCreateWindow + 未开启
            // setSupportMultipleWindows，window.open 返回 null 且无跳转）。
            // 故优先走原生下载桥（DownloadManager，通知栏可见进度），
            // 无桥时用 <a> 导航触发 Bridge.launchIntent 打开系统浏览器；
            // 切勿加 download 属性，否则会绕过 shouldOverrideUrlLoading。
            function _openApk(_upd) {
                var _u = _upd || window._appUpdate;
                var _fullUrl = _getFullApkUrl(_upd);
                var _vn = (_u && _u.versionName) ? _u.versionName : (window.CURRENT_APP_VER || '');
                // 文件名保持纯 ASCII（DownloadManager 对非 ASCII subPath 的
                // percent-encode 行为跨 ROM 不一致，且失败静默不可观测）
                var _fname = 'breezeradio' + (_vn ? '-' + _vn : '') + '.apk';
                if (window.RadioPlayer && typeof window.RadioPlayer.download === 'function') {
                    try {
                        window.RadioPlayer.download(_fullUrl, _fname);
                        return;
                    } catch (e) { /* 桥调用异常 → 降级外部浏览器 */ }
                }
                var _a = document.createElement('a');
                _a.href = _fullUrl;
                _a.rel = 'noopener';
                _a.style.display = 'none';
                document.body.appendChild(_a);
                _a.click();
                setTimeout(function() { if (_a.parentNode) _a.parentNode.removeChild(_a); }, 0);
            }

            // ===== 卡内"更新方式选择"按钮（App 内检测到新版 APK 时渲染） =====
            function _hideChoices() {
                var _c = document.getElementById('mineUpdateChoices');
                if (_c) { _c.style.display = 'none'; _c.innerHTML = ''; }
            }
            // 组装单个选项行并绑定点击（不传播到整行 onclick，避免重复触发）
            function _mkChoice(_emoji, _title, _desc, _color, _fn) {
                var _r = document.createElement('div');
                _r.style.cssText = 'display:flex;align-items:center;gap:10px;padding:9px 12px;margin-top:8px;'
                    + 'border-radius:10px;cursor:pointer;border:1px solid ' + _color + '55;background:' + _color + '14;';
                var _e = document.createElement('span');
                _e.textContent = _emoji;
                _e.style.fontSize = '16px';
                var _m = document.createElement('div');
                _m.style.cssText = 'flex:1;min-width:0;';
                var _t = document.createElement('div');
                _t.textContent = _title;
                _t.style.cssText = 'font-size:13px;font-weight:600;color:' + _color + ';line-height:1.3;';
                var _d = document.createElement('div');
                _d.textContent = _desc;
                _d.style.cssText = 'font-size:11px;color:var(--gray-500);margin-top:2px;line-height:1.35;';
                _m.appendChild(_t);
                _m.appendChild(_d);
                var _ar = document.createElement('span');
                _ar.textContent = '\u203A';
                _ar.style.cssText = 'color:' + _color + ';font-size:18px;flex-shrink:0;font-weight:700;';
                _r.appendChild(_e);
                _r.appendChild(_m);
                _r.appendChild(_ar);
                _r.onclick = function(ev) {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    if (_fn) _fn();
                };
                return _r;
            }
            // 用户点选"热更新"：清残留标记 → 发下载；若已下载中或热更不可用则引导 APK
            function _pickHot(_data) {
                var _code = parseInt(_data.versionCode, 10) || 0;
                if (window._brHotTriggered && window._brHotTriggered(_code) && !_markStale()) {
                    if (descEl) descEl.textContent = (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                    _hideChoices(); // 下载已在进行中（如设置面板刚触发过）→ 收起选择按钮，进度条接管
                    return;
                }
                if (window._brClearHotMark) window._brClearHotMark();
                if (_startHotFlow(_data)) {
                    if (window._brMarkHot) window._brMarkHot(_code);
                    _hideChoices(); // 下载中隐藏选项，进度条接管
                } else {
                    _hideChoices();
                    _doApkChoose(_data);
                }
            }
            // 用户点选"下载新 APK"：隐藏选项 → 系统浏览器下载完整安装包
            function _doApkChoose(_data) {
                _hideChoices();
                if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                if (descEl) descEl.textContent = (_t('mineUpdateDownloading') || '正在下载 v{0}...').replace('{0}', _data.versionName);
                _openApk(_data);
            }
            /**
             * 卡内渲染更新方式选择：
             * - 服务器确有新版 APK（needApk）→ 必显示「下载新 APK」；
             *   若本地 JS 同时可热更（needHot）→ 追加「热更新」第二选项，用户按需选择
             * - 仅 JS 热更（needHot 且无新版 APK）→ 不渲染（沿用自动热更，不打扰用户）
             */
            function _renderChoices(_data, _updInfo) {
                if (_isWebGuest) return; // 网页端整卡即下载 APK，不出选项
                var _c = document.getElementById('mineUpdateChoices');
                if (!_c || !_data) return;
                if (!_updInfo) {
                    _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_data) : null;
                }
                var _ver = _data.versionName || '';
                var _needApk = !!(_updInfo && _updInfo.needApk);
                // 热更作为第二选项：needHot 由 resolveAppUpdate 计算（强制装包版恒为 false）
                var _needHot = !!(_updInfo && _updInfo.needHot) && _bridgeOk() && !!_data.zipUrl;
                _c.innerHTML = '';
                if (_needApk) {
                    _c.appendChild(_mkChoice('\uD83D\uDCF2',
                        (_t('mineUpdateOptionApk') || '下载新 APK') + (_ver ? ' v' + _ver : ''),
                        _t('mineUpdateOptionApkDesc') || '完整安装包（含原生更新），下载后安装',
                        '#22c55e',
                        function() { _doApkChoose(_data); }));
                }
                if (_needHot) {
                    _c.appendChild(_mkChoice('\uD83D\uDD25',
                        (_t('mineUpdateOptionHot') || '热更新（免安装）') + (_ver ? ' v' + _ver : ''),
                        _t('mineUpdateOptionHotDesc') || '下载新版前端资源，完成后自动重启生效',
                        '#f59e0b',
                        function() { _pickHot(_data); }));
                }
                _c.style.display = (_needApk || _needHot) ? 'block' : 'none';
            }
            /**
             * "已是最新"时的常驻兜底入口：重新下载安装包（覆盖安装）。
             * 背景：APK 已是最新版时 needApk/needHot 均为 false，此前直接 _hideChoices()，
             * 导致「下载 APK」入口整卡消失——用户换机重装、误删安装包后无法自助获取安装包，
             * 且看起来像"下载功能坏了"。此处改为常驻一项，使入口永不消失。
             * 元信息比已装 APK 旧（陈旧清单）时不用它，避免展示/下载到更老的包。
             */
            function _renderReDownload(_data) {
                if (_isWebGuest) return; // 网页端整卡即下载入口，无需选项
                var _c = document.getElementById('mineUpdateChoices');
                if (!_c) return;
                var _code = (_data && _data.versionCode) ? (parseInt(_data.versionCode, 10) || 0) : 0;
                var _native = (typeof window.getNativeAppVersionCode === 'function') ? window.getNativeAppVersionCode() : 0;
                var _safe = (_code && _native && _code >= _native) ? _data : null;
                var _vn = _safe ? String(_safe.versionName || '') : String(window.CURRENT_APP_VER || '');
                _c.innerHTML = '';
                _c.appendChild(_mkChoice('\uD83D\uDCF2',
                    (_t('mineUpdateReDownload') || '重新下载安装包') + (_vn ? ' v' + _vn : ''),
                    _t('mineUpdateReDownloadDesc') || '当前已是最新，可重新下载覆盖安装',
                    '#64748b',
                    function() { _openApk(_safe); }));
                _c.style.display = 'block';
            }

            // 网页访客：本卡从启动起即呈现「下载安卓 App」引导（静默预取最新版本号）
            if (_isWebGuest) {
                _renderWebGuestView();
                _guestFetchMeta().then(function(_d) {
                    if (_d) _renderWebGuestView();
                });
            } else if (window._appUpdate && statusEl) {
                // 切页回来后恢复更新状态（并补一次自动热更）
                var _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(window._appUpdate) : null;
                var _needApk = !!(_updInfo && _updInfo.needApk);
                var _needHot = !!(_updInfo && _updInfo.needHot);
                // 无可用更新时状态应显示"已是最新"，不能一律显示"新版本 vX"（会与副文案自相矛盾）
                var _rv = ((window._appUpdate && window._appUpdate.versionName) || window.CURRENT_APP_VER || '');
                statusEl.textContent = (_needApk || _needHot)
                    ? (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', window._appUpdate.versionName)
                    : ((_t('mineUpdateLatest') || '已是最新版本') + (_rv ? ' v' + _rv : ''));
                statusEl.style.color = '#22c55e';
                if (descEl) {
                    if (_needApk) {
                        // 用户此前已选热更且仍在下载中 → 保持进度提示，不重复渲染选项
                        var _hotBusy = !!(window._brHotTriggered && window._brHotTriggered(window._appUpdate.versionCode)) && !_markStale();
                        if (_hotBusy) {
                            // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                            var _doneCode = parseInt(window._appUpdate.versionCode, 10) || 0;
                            descEl.textContent = _hotDonePending(_doneCode)
                                ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                                : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                            _hideChoices();
                        } else {
                            // 服务器确有新版 APK → 卡内给出「下载新 APK / 热更新」选择
                            descEl.textContent = (_t('mineUpdateNeedChoose') || '发现新版 v{0}，请选择更新方式').replace('{0}', window._appUpdate.versionName);
                            _renderChoices(window._appUpdate, _updInfo);
                        }
                    } else if (_needHot) {
                        descEl.textContent = (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                    } else {
                        descEl.textContent = (_t('mineInstallClick') || '点击检查新版本');
                        _renderReDownload(window._appUpdate);
                    }
                }
                // 有热更就自动下载；强制装包版由 resolveAppUpdate 把 needHot 置 false，
                // needApk=true 时用户可在卡内手动选「下载新 APK」
                if (_needHot && window._brAutoHotUpdate) {
                    window._brAutoHotUpdate();
                }
            }

            // 检查结果分流：APK 有新版 → 只引导下载新版 APK（不热更）；仅 JS 热更 → 自动热更
            function _applyUpdate(_data) {
                var _updInfo = (typeof window.resolveAppUpdate === 'function') ? window.resolveAppUpdate(_data) : null;
                if (!_updInfo) {
                    checking = false;
                    if (statusEl) { statusEl.textContent = _t('mineUpdateLatest') || '已是最新版本'; statusEl.style.color = '#22c55e'; }
                    if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                    _renderReDownload(_data);
                    return;
                }
                if (_updInfo.needApk) {
                    // 服务器确有新版 APK：不再自动打开下载，改为在卡内渲染
                    // 「下载新 APK / 热更新」选项由用户按需选择（热更可用时才显示第二项）
                    checking = false;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                    // 用户此前已选热更且仍在下载中 → 保持进度提示，不重复渲染选项
                    var _hotBusy = !!(window._brHotTriggered && window._brHotTriggered(_data.versionCode)) && !_markStale();
                    if (_hotBusy) {
                        // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                        if (descEl) descEl.textContent = _hotDonePending(parseInt(_data.versionCode, 10) || 0)
                            ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                            : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                        _hideChoices();
                        return;
                    }
                    if (descEl) descEl.textContent = (_t('mineUpdateNeedChoose') || '发现新版 v{0}，请选择更新方式').replace('{0}', _data.versionName);
                    _renderChoices(_data, _updInfo);
                    return;
                }
                if (_updInfo.needHot) {
                    // 纯 JS 热更（无新版 APK）：沿用自动热更，隐藏可能残留的选项按钮
                    _hideChoices();
                    // 已自动触发过：90s 内视为下载中 → 提示等待；超时无果视为失败残留标记 → 清标重试
                    // （此前失败残留标记会令此处永远提示"下载中"，点击无反应 = 更新死锁）
                    var _wasTriggered = !!(window._brHotTriggered && window._brHotTriggered(_data.versionCode));
                    if (_wasTriggered && !_markStale()) {
                        checking = false;
                        if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                        // 若 done 已回调（完成待重启）→ 显示完成文案，避免误导为"下载中"
                        if (descEl) descEl.textContent = _hotDonePending(parseInt(_data.versionCode, 10) || 0)
                            ? (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效')
                            : (_t('settingsHotAutoRestart') || '🔥 热更下载中，完成后弹窗提示重启');
                        return;
                    }
                    if (_wasTriggered) {
                        if (window._brClearHotMark) window._brClearHotMark(); // 陈旧失败标记 → 放行重试
                    }
                    if (_startHotFlow(_data)) {
                        if (window._brMarkHot) window._brMarkHot(_data.versionCode);
                        return; // _startHotFlow 已置状态并锁定 8 秒防重复触发
                    }
                    // 热更不可用（无桥/无 zip）→ 降级下载 APK
                    checking = false;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', _data.versionName); statusEl.style.color = '#22c55e'; }
                    if (descEl) descEl.textContent = (_t('mineInstallNewVer') || '📲 安装新版本 v{0}').replace('{0}', _data.versionName);
                    _openApk();
                    return;
                }
                // 无可用更新 → 保留常驻「重新下载安装包」入口（入口不因无更新而消失）
                checking = false;
                var _latestVer = ((_data && _data.versionName) || window.CURRENT_APP_VER || '');
                if (statusEl) { statusEl.textContent = ((_t('mineUpdateLatest') || '已是最新版本') + (_latestVer ? ' v' + _latestVer : '')); statusEl.style.color = '#22c55e'; }
                if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                _renderReDownload(_data);
            }

            row.onclick = function() {
                // 网页访客：整行 = 下载安卓 App（不走 App 内检查/热更流程）
                if (_isWebGuest) { _webGuestDownload(); return; }
                if (checking) return;
                // 已有更新信息 → 直接分流处理（无需重新拉取）
                if (window._appUpdate) { _applyUpdate(window._appUpdate); return; }
                checking = true;
                if (statusEl) { statusEl.textContent = _t('mineUpdateChecking') || '正在检查...'; statusEl.style.color = '#f0764f'; }
                if (descEl) descEl.style.opacity = '0.5';

                if (typeof window.checkForAppUpdate === 'function') {
                    window.checkForAppUpdate().then(function(result) {
                        if (result.error) {
                            checking = false;
                            _hideChoices();
                            if (descEl) descEl.style.opacity = '';
                            if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                            return;
                        }
                        if (result.hasUpdate) {
                            window._appUpdate = result.data;
                            _applyUpdate(result.data);
                            return;
                        }
                        checking = false;
                        var _latestVer = ((result.data && result.data.versionName) || window.CURRENT_APP_VER || '');
                        if (statusEl) { statusEl.textContent = ((_t('mineUpdateLatest') || '已是最新版本') + (_latestVer ? ' v' + _latestVer : '')); statusEl.style.color = '#22c55e'; }
                        if (descEl) { descEl.textContent = (_t('mineInstallClick') || '点击检查新版本'); descEl.style.opacity = ''; }
                        _renderReDownload(result.data);
                    }).catch(function() {
                        checking = false;
                        _hideChoices();
                        if (descEl) descEl.style.opacity = '';
                        if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                    });
                } else {
                    checking = false;
                    _hideChoices();
                    if (descEl) descEl.style.opacity = '';
                    if (statusEl) { statusEl.textContent = _t('mineUpdateFailed') || '检查失败'; statusEl.style.color = '#ef4444'; }
                }
            };

            // ====== 热更下载进度反馈（原生 UpdateManager 经桥回调，mine 卡 + 设置面板同步） ======
            function _fmtKB(kb) {
                if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
                return Math.max(0, kb) + ' KB';
            }
            function _setMineHotBar(pct, visible) {
                var wrap = document.getElementById('mineHotBarWrap');
                if (!wrap) return;
                wrap.style.display = visible ? 'flex' : 'none';
                if (!visible) return;
                var fill = document.getElementById('mineHotBarFill');
                var pctEl = document.getElementById('mineHotPct');
                var p = Math.max(0, Math.min(100, pct));
                if (fill) fill.style.width = p + '%';
                if (pctEl) pctEl.textContent = p + '%';
            }
            // 设置面板若打开，同步更新其下载/检查行
            function _syncSettingsDl(text) {
                var el = document.getElementById('settingsDownloadApkDesc');
                if (el) el.textContent = text;
            }
            window._onHotUpdateProgress = function(pct, loadedKB, totalKB) {
                var _ver = (window._appUpdate && window._appUpdate.versionName) ? ('v' + window._appUpdate.versionName + ' ') : '';
                var _pctNum = (typeof pct === 'number' && pct >= 0) ? pct : -1;
                var _suffix = totalKB > 0
                    ? ((_pctNum >= 0 ? _pctNum + '%' : '') + ' (' + _fmtKB(loadedKB) + '/' + _fmtKB(totalKB) + ')').trim()
                    : (_pctNum >= 0 ? _pctNum + '%' : _fmtKB(loadedKB));
                var _txt = (_t('settingsHotDlProgress') || '⬇ 热更下载中 {0}').replace('{0}', _ver + _suffix).trim();
                if (descEl) { descEl.textContent = _txt; descEl.style.opacity = ''; }
                if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
                _setMineHotBar(_pctNum >= 0 ? _pctNum : 0, true);
                _syncSettingsDl(_txt);
            };
            window._onHotUpdateState = function(state) {
                if (state === 'unzip') {
                    var _u = (_t('settingsHotDlUnzip') || '📦 解压中，请稍候...');
                    if (descEl) descEl.textContent = _u;
                    _setMineHotBar(100, true);
                    _syncSettingsDl(_u);
                } else if (state === 'done') {
                    var _done = (_t('settingsHotDlDone') || '✅ 下载完成，重启后生效');
                    if (window._brHotRetryReset) window._brHotRetryReset(); // 成功即重置自动补发计数
                    try { localStorage.setItem('_autoHotDoneTs', String(Date.now())); } catch (e) {}
                    if (descEl) descEl.textContent = _done;
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateNewVer') || '新版本 v{0}').replace('{0}', window._appUpdate ? window._appUpdate.versionName : ''); statusEl.style.color = '#22c55e'; }
                    _setMineHotBar(100, false);
                    _hideChoices(); // 下载完成重启即生效，不再需要选择按钮
                    _syncSettingsDl(_done);
                    var _chip = document.getElementById('settingsCheckUpdateStatus');
                    if (_chip) { _chip.textContent = _done; _chip.style.color = '#22c55e'; }
                } else if (state === 'error') {
                    var _err = (_t('settingsHotDlError') || '下载失败，点此重试');
                    if (descEl) { descEl.textContent = _err; descEl.style.opacity = ''; }
                    if (statusEl) { statusEl.textContent = (_t('mineUpdateFailed') || '检查失败'); statusEl.style.color = '#ef4444'; }
                    _setMineHotBar(0, false);
                    _syncSettingsDl(_err);
                    // 清除幂等标记：失败后允许自动/手动重试（否则残留标记 → 更新永久死锁）
                    if (window._brClearHotMark) window._brClearHotMark();
                    checking = false; // 解锁，允许用户立即重试
                    var _chip = document.getElementById('settingsCheckUpdateStatus');
                    if (_chip) { _chip.textContent = (_t('settingsCheckUpdateError') || '检查失败'); _chip.style.color = '#ef4444'; }
                    var _cd = document.getElementById('settingsCheckUpdateDesc');
                    if (_cd) _cd.style.opacity = '';
                    // 60s 后自动补发一次（弱网自愈；有计数上限，超过后交回用户手动重试）
                    if (window._brScheduleHotRetry) window._brScheduleHotRetry();
                    // 若服务器同时提供新版 APK，失败后恢复选项供用户改选「下载新 APK」
                    if (window._appUpdate && !_isWebGuest) _renderChoices(window._appUpdate);
                }
            };
        })();

        // ======== 8. 加载统计信息（本地收藏数 + 收听总时长） ========
        (function() {
            function _loadStats() {
                // 本地收藏数
                var localCount = 0;
                try {
                    var favStr = localStorage.getItem('radioFavorites');
                    if (favStr) {
                        var favArr = JSON.parse(favStr);
                        localCount = Array.isArray(favArr) ? favArr.length : 0;
                    }
                } catch(e) {}

                // 标题后显示本地统计
                var syncTitle = document.getElementById('mineSyncTitle');
                if (syncTitle) {
                    var oldSpan = document.getElementById('mineSyncStats');
                    if (oldSpan) oldSpan.remove();
                    var span = document.createElement('span');
                    span.id = 'mineSyncStats';
                    span.style.cssText = 'font-size:11px;color:var(--gray-400);margin-left:4px;font-weight:400;';
                    span.textContent = (window.brT
                        ? window.brT('mineLocalStat', '本地: {0}台').replace('{0}', localCount)
                        : '本地: ' + localCount + '台');
                    syncTitle.parentNode.insertBefore(span, syncTitle.nextSibling);
                }

                // 云端统计（带5分钟缓存）
                var cacheKey = 'brStatsCache';
                var cached = null;
                try {
                    var c = localStorage.getItem(cacheKey);
                    if (c) {
                        var parsed = JSON.parse(c);
                        if (parsed && parsed._ts && Date.now() - parsed._ts < 300000) {
                            cached = parsed.data;
                        }
                    }
                } catch(e) {}
                // 如果已登录但缓存是未登录时的数据，清除缓存
                var token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : '';
                if (token && cached && cached.found === false) {
                    try { localStorage.removeItem(cacheKey); } catch(e) {}
                    cached = null;
                }
                if (cached) {
                    _updateStatsUI(cached, localCount);
                    return;
                }

                if (!token) {
                    _updateStatsUI(null, localCount);
                    return;
                }
                // 走 authGetV2：token 过期返回 401 时由 _handleAuthError 清除 token 并重新登录，
                // catch 后回退到本地累计时长，避免误显示空
                window.authGetV2('/me/stats').then(function(resp) {
                    if (resp && resp.found && resp.data) {
                        try {
                            localStorage.setItem(cacheKey, JSON.stringify({ _ts: Date.now(), data: resp.data }));
                        } catch(e) {}
                        _updateStatsUI(resp.data, localCount);
                    } else {
                        _updateStatsUI(null, localCount);
                    }
                }).catch(function() {
                    _updateStatsUI(null, localCount);
                });
            }

            function _updateStatsUI(data, localCount) {
                // 同步收藏夹：云端数
                var syncTitle = document.getElementById('mineSyncTitle');
                if (syncTitle) {
                    var span = document.getElementById('mineSyncStats') || (function() {
                        var s = document.createElement('span');
                        s.id = 'mineSyncStats';
                        s.style.cssText = 'font-size:12px;color:var(--gray-600);margin-left:4px;font-weight:400;';
                        syncTitle.parentNode.insertBefore(s, syncTitle.nextSibling);
                        return s;
                    })();
                    var cloudStr = (data && data.current_favorites_count != null) ? data.current_favorites_count : '--';
                    span.textContent = '📱' + localCount + ' ☁️' + cloudStr;
                }

                // 收听历史：总时长（标题行右端）
                var statsSpan = document.getElementById('mineListeningStats');
                if (!statsSpan) {
                    var syncStats = document.getElementById('mineSyncStats');
                    if (syncStats) {
                        statsSpan = document.createElement('span');
                        statsSpan.id = 'mineListeningStats';
                        statsSpan.style.cssText = 'font-size:12px;color:var(--gray-600);margin-left:8px;font-weight:400;';
                        syncStats.parentNode.insertBefore(statsSpan, syncStats.nextSibling);
                    }
                }

                _updateListenStatsSpan(statsSpan, data);
            }

            _loadStats();
        })();
    };

    /**
     * 同步收藏夹（我的页面）
     */
    window.mineSyncFavorites = function() {
        var _t = window.t || function(k) { return k; };
        var loggedIn = typeof window.isLoggedIn === 'function' && window.isLoggedIn();
        var statusEl = document.getElementById('mineSyncStatus');
        if (!loggedIn) {
            if (statusEl) statusEl.textContent = _t('mineSyncLoginFirst') || '请先登录';
            return;
        }
        if (typeof window.syncFavorites !== 'function') {
            if (statusEl) statusEl.textContent = _t('mineSyncUnavailable') || '同步功能暂不可用';
            return;
        }
        var syncModeKey = 'brSyncMode';
        var mode = 'both';
        try { var m = localStorage.getItem(syncModeKey); if (m) mode = m; } catch(e) {}
        if (statusEl) statusEl.textContent = _t('mineSyncInProgress') || '同步中...';
        window.syncFavorites(mode).then(function(result) {
            var parts = [];
            if (result.uploaded > 0) parts.push((_t('mineSyncUploaded') || '上传 {0} 个').replace('{0}', result.uploaded));
            if (result.merged > 0) parts.push((_t('mineSyncMerged') || '合并 {0} 个').replace('{0}', result.merged));
            if (result.downloaded > 0 && result.merged === 0) parts.push(_t('mineSyncUpToDate') || '已是最新');
            if (parts.length === 0) parts.push(_t('mineSyncUpToDate') || '已是最新');
            // 分组同步结果（与收藏同一轮触发）
            var gs = (window.FavGroups && window.FavGroups.getGroups) ? window.FavGroups.getGroups() : [];
            if (gs.length) {
                var pending = (window.FavGroupsSync && window.FavGroupsSync.pendingCount)
                    ? window.FavGroupsSync.pendingCount() : 0;
                parts.push((_t('fgSyncGroups') || '分组') + ' ' + gs.length +
                    (pending ? '（' + (_t('fgSyncPending') || '待同步') + '）' : ''));
            }
            if (statusEl) statusEl.textContent = parts.join('、');
        }).catch(function(err) {
            console.error('[sync] 同步收藏失败:', err);
            var vip = window.FavGroupsSync && window.FavGroupsSync.isVipBlocked && window.FavGroupsSync.isVipBlocked();
            if (statusEl) statusEl.textContent = vip
                ? (_t('fgSyncVip') || '分组云同步为会员功能')
                : (_t('mineSyncFailed') || '同步失败');
        });
    };

    /**
     * 格式化日期辅助函数
     */
    function _formatDate(ts) {
        if (!ts) return '未知';
        var d = new Date(ts);
        if (isNaN(d.getTime())) return '未知';
        return d.getFullYear() + '/' + (d.getMonth()+1) + '/' + d.getDate();
    }

    /**
     * HTML 转义辅助
     */
    function _escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }

    /**
     * 序列化电台对象为 data-station 属性值（内嵌完整 JSON，播放/收藏路径同源，杜绝瘦对象）。
     * 只转义 & " < > —— 浏览器解析 HTML 属性时会自动解码实体，getAttribute 拿回原始 JSON。
     */
    function _stationDataAttr(st) {
        if (!st) return '';
        try {
            return JSON.stringify(st)
                .replace(/&/g, '&amp;')
                .replace(/"/g, '&quot;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
        } catch (e) { return ''; }
    }

    /** 从卡片内嵌的 data-station JSON 还原完整电台对象；无/损坏返回 null */
    function _stationFromDataAttr(item) {
        if (!item || !item.getAttribute) return null;
        var raw = item.getAttribute('data-station');
        if (!raw) return null;
        try {
            var st = JSON.parse(raw);
            return (st && typeof st === 'object' && (st.url || st.url_resolved)) ? st : null;
        } catch (e) { return null; }
    }
    window._stationDataAttr = _stationDataAttr;
    window._stationFromDataAttr = _stationFromDataAttr;
    window._buildStationCard = _buildStationCard;
    window._renderFavoritesPage = _renderFavoritesPage;

    // ============ 帮助指南 ============
    window.showHelpGuide = function() {
        // 如果已有弹窗，移除重建（确保语言最新）
        var existing = document.getElementById('helpGuideOverlay');
        if (existing) { existing.remove(); }

        var _t = window.t || function(k) { return k; };
        var overlay = document.createElement('div');
        overlay.id = 'helpGuideOverlay';
        overlay.className = 'help-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;';
        overlay.onclick = function(e) { if (e.target === overlay) overlay.style.display = 'none'; };
        var box = document.createElement('div');
        box.style.cssText = 'background:var(--gray-100);border-radius:12px;width:88%;max-width:520px;max-height:85vh;overflow-y:auto;padding:20px 24px;position:relative;';
        // 左右边缘滑动关闭（附着在 box 上，检测触摸起始位置在边缘）
        (function() {
            var startX = 0, startY = 0, scrollTop = 0;
            box.addEventListener('touchstart', function(e) {
                startX = e.touches[0].clientX;
                startY = e.touches[0].clientY;
                scrollTop = box.scrollTop;
            }, {passive: true});
            box.addEventListener('touchend', function(e) {
                var dx = e.changedTouches[0].clientX - startX;
                var dy = e.changedTouches[0].clientY - startY;
                // 仅在触摸起点在边缘 50px 内且横向滑动为主时触发
                if (startX < 50 || startX > window.innerWidth - 50) {
                    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                        overlay.style.display = 'none';
                    }
                }
            }, {passive: true});
        })();
        var close = document.createElement('button');
        close.textContent = '✕';
        close.style.cssText = 'position:sticky;top:0;float:right;border:none;background:none;font-size:16px;cursor:pointer;color:var(--gray-500);';
        close.onclick = function() { overlay.style.display = 'none'; };
        var content = document.createElement('div');
        content.style.cssText = 'font-size:14px;line-height:1.7;color:var(--gray-700);';
        // 使用 i18n 翻译构建内容（章节配置数组驱动；新增/调整条目只需改 i18n key + 此数组）
        var HELP_SECTIONS = [
            { sec: 'helpSec1', qs: [1, 2] },
            { sec: 'helpSec2', qs: [3, 4, 5, 6, 7, 8, 9] },
            { sec: 'helpSec3', qs: [10, 11, 12, 13, 14, 15, 16] },
            { sec: 'helpSec4', qs: [17, 18, 19] },
            { sec: 'helpSec5', qs: [20, 21, 22, 23, 28, 52] },
            { sec: 'helpSec6', qs: [24, 25, 26, 27, 34, 53] },
            { sec: 'helpSec7', qs: [29, 35, 36, 37, 51] },
            { sec: 'helpSec8', qs: [30, 31, 32, 33] },
            { sec: 'helpSec9', qs: [38, 39, 40, 41, 42, 50] },
            { sec: 'helpSec10', qs: [43, 44, '44b', 45, 46, 47, 48, 49] }
        ];
        // 1596：开通方式随平台不同，必须按平台选答案键——
        // iOS 走 App Store 订阅；Play 版走 Google Play 订阅；Android（非 Play）/Web 走微信扫码。
        // 若单一静态文案在 iOS 上写出站外支付路径，等于把「如何绕开 App Store 付费」写进 App 内，
        // 属 3.1.1 审核高风险。
        var _helpPlat = 'web';
        try {
            if (window.Entitlement && typeof window.Entitlement.platform === 'function') {
                _helpPlat = window.Entitlement.platform() || 'web';
            }
        } catch (e) { /* ignore */ }
        var _HELP_ANS_KEY = {
            39: window.BR_PLAY_BUILD ? 'helpA39Play' : (_helpPlat === 'ios' ? 'helpA39Ios' : 'helpA39Default')
        };
        function q(n) {
            var question = _t('helpQ' + n) || ('Q' + n);
            var answer = _t(_HELP_ANS_KEY[n] || ('helpA' + n)) || '';
            return '<p style="color:var(--gray-700);white-space:pre-line;">'
                 + '<b>' + question + '</b><br>' + answer + '</p>';
        }
        var html = '<h2 style="margin-top:0;font-size:16px;color:var(--gray-700);">'
            + (_t('helpGuideTitle') || '使用指南') + '</h2>'
            + '<p style="font-size:13px;color:var(--gray-600);margin-bottom:16px;">'
            + (_t('helpGuideSubtitle') || '电台也体检，越听越舒服') + '</p>'
            + '<hr style="border:none;border-top:1px solid var(--gray-300);">';
        HELP_SECTIONS.forEach(function(s) {
            html += '<h3 style="color:var(--gray-700);font-size:15px;margin:16px 0 6px;">' + (_t(s.sec) || '') + '</h3>';
            s.qs.forEach(function(i) { html += q(i); });
        });
        html += '<p style="font-size:11px;color:var(--gray-500);text-align:center;margin-top:20px;">'
            + (_t('helpUpdated') || '更新日期：2026-12-08') + '</p>';
        content.innerHTML = html;
        box.appendChild(close);
        box.appendChild(content);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
    };

    // ============ 暗色模式设置 ============

    var DARK_MODE_KEY = 'brDarkModePreference'; // system | light | dark
    var COLOR_THEME_KEY = 'brColorTheme'; // default | tianbi | zhusha | zhuqing | qiuxiang | xuance
    var FONT_SCALE_KEY = 'brFontScale'; // '0.9' | '1' | '1.1' | '1.2' | '1.3'
    // 文字大小五档预设（用户自选，免费，无 VIP 门控）
    var FONT_SCALE_PRESETS = [
        { key: 'fsPresetS',  v: 0.9 },
        { key: 'fsPresetM',  v: 1.0 },
        { key: 'fsPresetL',  v: 1.15 },
        { key: 'fsPresetXL', v: 1.3 },
    ];

    // 各主题配色映射（primary, primaryDark, primaryLight, primaryLightest）
    var COLOR_THEMES = {
        default:  { primary: '#b0472f', primaryDark: '#8f3722', primaryLight: '#d9806d', primaryLightest: '#f3d8d1', rgb: '176,71,47' },
        tianbi:   { primary: '#7cb9a8', primaryDark: '#4a8776', primaryLight: '#aeebda', primaryLightest: '#ccfff8', rgb: '124,185,168' },
        zhusha:   { primary: '#c23a2b', primaryDark: '#900800', primaryLight: '#f46c5d', primaryLightest: '#ff8a7b', rgb: '194,58,43' },
        zhuqing:  { primary: '#5b8c72', primaryDark: '#295a40', primaryLight: '#8dbea4', primaryLightest: '#abdcc2', rgb: '91,140,114' },
        qiuxiang: { primary: '#b8860b', primaryDark: '#865400', primaryLight: '#eab83d', primaryLightest: '#ffd65b', rgb: '184,134,11' },
        xuance:   { primary: '#1a1a2e', primaryDark: '#000000', primaryLight: '#4c4c60', primaryLightest: '#6a6a7e', rgb: '26,26,46' },
        trust:    { primary: '#2563eb', primaryDark: '#1d4ed8', primaryLight: '#60a5fa', primaryLightest: '#dbeafe', rgb: '37,99,235' },
        klein:    { primary: '#002FA7', primaryDark: '#001a5c', primaryLight: '#3366cc', primaryLightest: '#b3ccff', rgb: '0,47,167' },
        electric: { primary: '#0ea5e9', primaryDark: '#0369a1', primaryLight: '#7dd3fc', primaryLightest: '#e0f2fe', rgb: '14,165,233' },
        royal:    { primary: '#2563eb', primaryDark: '#1e3a8a', primaryLight: '#93c5fd', primaryLightest: '#dbeafe', rgb: '37,99,235' },
    };

    // 主题色 VIP 权益：品牌红(default) 免费，其余古典色 / 蓝系为会员专属
    var PREMIUM_THEMES = {
        tianbi: true, zhusha: true, zhuqing: true, qiuxiang: true, xuance: true,
        trust: true, klein: true, electric: true, royal: true
    };
    function _isThemePremium(theme) { return !!PREMIUM_THEMES[theme]; }
    // 当前用户能否使用某主题：免费色人人可用；付费色需会员或门控关闭
    function _canUseTheme(theme) {
        if (!_isThemePremium(theme)) return true;
        if (!window.Entitlement) return true;
        return window.Entitlement.isVip() || !window.Entitlement.isEnforced();
    }

    // VIP 用户的默认主题色：仅在「我的 → 配色方案」里从未显式选过（无存储）时生效。
    // 边界：
    //   - 显式选择永远优先 —— setColorTheme 连 default 也会写入存储，故「存过 = 选过」；
    //   - VIP 过期/注销 → _canUseTheme('qiuxiang') 失败 → 自动回落品牌红，无需清理存储；
    //   - VIP 状态晚到（启动后异步拉到）→ br:entitlement-changed / _onDomReady 会重算着色；
    //     首帧可能先看到品牌红、VIP 判定回来后变为秋香（属预期，不阻塞首绘）。
    var COLOR_THEME_VIP_DEFAULT = 'qiuxiang';

    window.getColorTheme = function() {
        var stored = localStorage.getItem(COLOR_THEME_KEY);
        var t = stored;
        if (!t || !COLOR_THEMES[t]) {
            // 未选择 / 存储值失效 → 兜底默认：VIP 秋香，非 VIP 品牌红（门控关闭时 _canUseTheme 全放行，行为不变）
            var vip = false;
            try { vip = !!(window.Entitlement && window.Entitlement.isVip && window.Entitlement.isVip()); } catch (e) {}
            t = vip ? COLOR_THEME_VIP_DEFAULT : 'default';
        }
        // 免费用户（门控开启时）不得保留付费主题，回退默认，避免越权显示
        if (!_canUseTheme(t)) return 'default';
        return t;
    };

    window.setColorTheme = function(theme) {
        if (!COLOR_THEMES[theme]) return;
        // 主题色 VIP 门控：免费用户（门控开启时）点击付费色 → 弹升级引导，不切换
        if (!_canUseTheme(theme)) {
            if (typeof window.Entitlement.showVipPrompt === 'function') {
                window.Entitlement.showVipPrompt('主题颜色');
            }
            return;
        }
        localStorage.setItem(COLOR_THEME_KEY, theme);
        _applyColorTheme();
        _updateColorThemeButtons(theme);
    };

    // 计算主题色 primary 之上的对比色（WCAG 相对亮度）：亮度高→深色文字/线，低→白色
    // 返回 { solid: 文字色, soft: 发丝线/描边用低透明同色 }
    function _onPrimaryColor(hex) {
        var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex));
        var ch = m && [1, 2, 3].map(function (i) {
            var v = parseInt(m[i], 16) / 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        var lum = ch ? 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2] : 0;
        return lum > 0.30
            ? { solid: '#241a12', soft: 'rgba(36, 26, 18, 0.18)' }
            : { solid: '#ffffff', soft: 'rgba(255, 255, 255, 0.18)' };
    }
    function _applyColorTheme() {
        var theme = window.getColorTheme();
        var c = COLOR_THEMES[theme] || COLOR_THEMES['default'];
        var root = document.documentElement;
        root.style.setProperty('--primary', c.primary);
        root.style.setProperty('--primary-dark', c.primaryDark);
        root.style.setProperty('--primary-light', c.primaryLight);
        root.style.setProperty('--primary-lightest', c.primaryLightest);
        root.style.setProperty('--primary-rgb', c.rgb);
        // 主题色之上的自动对比色（亮/暗顶栏文字 + 发丝线）：按 primary 亮度选深/浅
        var _onPrimary = _onPrimaryColor(c.primary);
        root.style.setProperty('--on-primary', _onPrimary.solid);
        root.style.setProperty('--on-primary-soft', _onPrimary.soft);
        // 动态切换 meta theme-color
        var metaTheme = document.getElementById('metaThemeColor');
        if (metaTheme) {
            var isDark = document.documentElement.classList.contains('br-dark-mode');
            metaTheme.setAttribute('content', isDark ? '#0f0d0b' : c.primary);
        }
        // 更新 playing 状态的 accent 色（硬编码的 rgba 也需要跟着变）
        var playingGrads = document.querySelectorAll('.station-item.playing, .station-list.card-view .station-item.playing');
        for (var i = 0; i < playingGrads.length; i++) {
            playingGrads[i].style.background = 'linear-gradient(135deg, rgba(' + c.rgb + ',0.08), rgba(' + c.rgb + ',0.03))';
            playingGrads[i].style.borderColor = c.primary;
            playingGrads[i].style.boxShadow = '0 2px 8px rgba(' + c.rgb + ',0.15)';
        }
    }

    // ============ 用户自选文字大小（字号档位） ============
    // 实现：--font-* 全部定义为 calc(基准 * var(--font-scale))，这里只改 --font-scale 一个变量，
    // 全站 274 处 var(--font-*) 引用即时生效；档位持久化到 localStorage(brFontScale)。
    window.getFontSizeScale = function() {
        /* 2026-11-07 P1：未选档位默认 1.0（用户拍板；此前 0.75 是主要廉价感来源之一） */
        var v = parseFloat(localStorage.getItem(FONT_SCALE_KEY) || '1.0');
        if (isNaN(v) || v < 0.9 || v > 1.3) v = 1.0;
        return v;
    };

    window.setFontSizeScale = function(scale) {
        try { localStorage.setItem(FONT_SCALE_KEY, String(scale)); } catch (e) {}
        _applyFontSizeScale();
        _updateFontSizeButtons(scale);
        var t = window.t || function(k) { return k; };
    };

    function _applyFontSizeScale() {
        var scale = window.getFontSizeScale();
        document.documentElement.style.setProperty('--font-scale', String(scale));
        document.documentElement.setAttribute('data-font-scale', String(scale));
        document.documentElement.classList.toggle('br-font-large', scale >= 1.15);
    }

    function _updateFontSizeButtons(scale) {
        var items = document.querySelectorAll('.fs-preset-btn');
        for (var i = 0; i < items.length; i++) {
            items[i].classList.toggle('selected', parseFloat(items[i].getAttribute('data-scale')) === scale);
        }
    }

    // 「我的」页卡片内容：五档按钮（卡片骨架在 index.html，id mineFontSizeCard）
    function _renderFontSizeCard() {
        var body = document.getElementById('mineFontSizeBody');
        if (!body) return;
        var t = window.t || function(k) { return k; };
        var cur = window.getFontSizeScale();
        var buttons = '';
        for (var i = 0; i < FONT_SCALE_PRESETS.length; i++) {
            var p = FONT_SCALE_PRESETS[i];
            var sel = p.v === cur ? ' selected' : '';
            buttons += '<button class="fs-preset-btn' + sel + '" data-scale="' + p.v + '" type="button">'
                     + Math.round(p.v * 100) + '%</button>';
        }
        body.innerHTML =
            '<div style="font-size:var(--font-12);color:var(--gray-500);margin-bottom:8px;">' + _escapeHtml(t('mineFontSizeDesc') || '') + '</div>'
            + '<div class="fs-preset-row">' + buttons + '</div>';
        var btns = body.querySelectorAll('.fs-preset-btn');
        for (var j = 0; j < btns.length; j++) {
            btns[j].onclick = function() {
                window.setFontSizeScale(parseFloat(this.getAttribute('data-scale')));
            };
        }
    }

    function _updateColorThemeButtons(theme) {
        var items = document.querySelectorAll('.color-theme-item');
        for (var i = 0; i < items.length; i++) {
            items[i].classList.toggle('selected', items[i].getAttribute('data-theme') === theme);
        }
        _syncThemeVisibility();
    }

    var CORE_THEMES = { 'default': 1, tianbi: 1, qiuxiang: 1, xuance: 1 };
    function _syncThemeVisibility() {
        var grid = document.getElementById('colorThemeGrid');
        if (!grid) return;
        var selected = grid.querySelector('.color-theme-item.selected');
        var selectedTheme = selected ? selected.getAttribute('data-theme') : 'default';
        var expanded = grid.getAttribute('data-expanded') === '1' || !CORE_THEMES[selectedTheme];
        var items = grid.querySelectorAll('.color-theme-item');
        for (var i = 0; i < items.length; i++) {
            var on = expanded || CORE_THEMES[items[i].getAttribute('data-theme')];
            items[i].style.display = on ? '' : 'none';
        }
        var btn = document.getElementById('moreThemesBtn');
        if (btn) btn.textContent = expanded ? ((window.t && window.t('lessThemes')) || '收起主题') : ((window.t && window.t('moreThemes')) || '更多主题');
    }
    // 语言切换 → 重渲染外观区两处「烘焙进 innerHTML / 静态 HTML」的文案（2026-12-08）：
    //   1) #moreThemesBtn：文案由 _syncThemeVisibility() 写死为切换瞬间的语言，
    //      只在主题变更时重算，切语言不触发 → 英文下仍显示「更多主题」；
    //   2) #mineFontSizeBody 的说明行：由 _renderFontSizeCard() 用 mineFontSizeDesc 生成，
    //      只在页面初始化时渲染一次 → 英文下仍显示「选取界面文字大小…」。
    // 两处键在 en 段齐全（moreThemes / lessThemes / mineFontSizeDesc），缺的是刷新时机。
    if (window.eventBus && typeof window.eventBus.on === 'function') {
        window.eventBus.on('language-changed', function () {
            _syncThemeVisibility();
            _renderFontSizeCard();
        });
    }
    window._toggleMoreThemes = function () {
        var grid = document.getElementById('colorThemeGrid');
        if (!grid) return;
        grid.setAttribute('data-expanded', grid.getAttribute('data-expanded') === '1' ? '0' : '1');
        _syncThemeVisibility();
    };

    // 依据会员状态刷新主题色网格的 VIP 锁标（免费 + 门控开启 → 付费色加锁）
    function _refreshThemeLocks() {
        var items = document.querySelectorAll('.color-theme-item');
        for (var i = 0; i < items.length; i++) {
            var th = items[i].getAttribute('data-theme');
            var locked = !_canUseTheme(th);
            items[i].classList.toggle('theme-locked', !!locked);
            var badge = items[i].querySelector('.theme-lock-badge');
            if (locked && !badge) {
                badge = document.createElement('span');
                badge.className = 'theme-lock-badge';
                badge.textContent = 'VIP 🔒';
                items[i].appendChild(badge);
            } else if (!locked && badge) {
                badge.remove();
            }
        }
    }

    window.getDarkModePreference = function() {
        return localStorage.getItem(DARK_MODE_KEY) || 'system';
    };

    window.setDarkModePreference = function(mode) {
        localStorage.setItem(DARK_MODE_KEY, mode);
        _applyDarkMode();
        _updateThemeButtons(mode);
    };

    function _applyDarkMode() {
        var mode = window.getDarkModePreference();
        var isDark = false;
        if (mode === 'dark') {
            isDark = true;
        } else if (mode === 'light') {
            isDark = false;
        } else {
            // system: 跟随系统
            isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        }

        if (isDark) {
            document.documentElement.classList.add('br-dark-mode');
            document.documentElement.classList.remove('br-light-mode');
        } else {
            document.documentElement.classList.add('br-light-mode');
            document.documentElement.classList.remove('br-dark-mode');
        }
        document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
        // 动态切换 theme-color（浏览器顶部状态栏/地址栏颜色）
        var metaTheme = document.getElementById('metaThemeColor');
        if (metaTheme) {
            var ct = window.getColorTheme();
            var tc = COLOR_THEMES[ct] || COLOR_THEMES['default'];
            metaTheme.setAttribute('content', isDark ? '#0f0d0b' : tc.primary);
        }
        _updateThemeButtons(mode);
        // 强制横排（绕过SW CSS缓存）
        var opts = document.getElementById('mineThemeOptions');
        if (opts && opts.style.flexDirection !== 'row') {
            opts.style.flexDirection = 'row';
        }
        // 应用颜色主题
        _applyColorTheme();
    }

    function _updateThemeButtons(mode) {
        var radios = document.querySelectorAll('input[name="themeMode"]');
        for (var i = 0; i < radios.length; i++) {
            radios[i].checked = (radios[i].value === mode);
        }
    }

    // 监听系统主题变化
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function() {
        if (window.getDarkModePreference() === 'system') {
            _applyDarkMode();
        }
    });

    // 页面加载时初始化
    (function() {
        _applyDarkMode();
        _applyColorTheme();
        _updateColorThemeButtons(window.getColorTheme());
        _refreshThemeLocks();
        // 强制配色方案选项横排（绕过SW缓存）
        var opts = document.getElementById('mineThemeOptions');
        if (opts) opts.style.flexDirection = 'row';
        // 用户自选文字大小：读档位写 --font-scale，再渲染卡片按钮选中态
        _applyFontSizeScale();
        _renderFontSizeCard();
    })();
    // 紧凑视图：自选卡片一档缩小（「我的」→外观）
    // 2026-11-19：默认开启。仅当用户显式关闭（存 '0'）时才关；未设置或旧值为 '1' 均视为开。
    window.isCompactView = function(){ return localStorage.getItem('bCompactView') !== '0'; };
    window._setCompactView = function(on){
        try { localStorage.setItem('bCompactView', on ? '1' : '0'); } catch(e) {}
        _applyCompactView();
    };
    function _applyCompactView(){
        var on = (localStorage.getItem('bCompactView') !== '0'); // 默认开，仅显式 '0' 关
        document.documentElement.classList.toggle('br-compact', on);
        var tgl = document.getElementById('mineCompactToggle');
        if(tgl) tgl.checked = (on === true);
        var t = window.t || function(k){ return k; };
        document.getElementById('mineCompactCardTitle').textContent = t('mineCompactTitle','紧凑视图');
        document.getElementById('mineCompactDesc').textContent = t('mineCompactDesc','首页/探索/相似电台卡片缩小一档，一屏看更多台');
        var v = document.getElementById('mineCompactValue');
        if(v) v.textContent = on ? t('mineCompactOn','开') : t('mineCompactOff','关');
    }
    function _initCompact(){
        var el = document.getElementById('mineCompactToggle');
        if(el) el.addEventListener('change', function(){ window._setCompactView(this.checked); });
        _applyCompactView();
    }
    if(document.readyState === 'complete') _initCompact();
    else window.addEventListener('DOMContentLoaded', _initCompact);

    // 会员状态变化

    // 会员状态变化（登录 / 购买 / 定时刷新）后：刷新锁标并依门控重算当前主题
    window.addEventListener('br:entitlement-changed', function () {
        _refreshThemeLocks();
        _applyColorTheme();
        _updateColorThemeButtons(window.getColorTheme());
    });

    // 就绪后再刷新一次锁标：本文件（defer）先于 entitlement.js（defer，位于其后）执行，
    // 初始化那一刻 window.Entitlement 尚未定义，_canUseTheme() 会把付费色一律判为可用
    // → 锁标全部缺失。不能只靠 br:entitlement-changed 兜底：该事件仅在 vip 翻转时派发，
    // 若首次 /me/entitlement 请求失败（_apply 未被调用）就永远不会到来。
    // defer 脚本按序执行完才轮到 DOMContentLoaded，故此刻 Entitlement 必然已就绪。
    function _onDomReady(fn) {
        // ⚠️ 不能用 readyState === 'loading' 判定：defer 脚本执行时解析已完成，
        //    readyState 已是 'interactive'（此时 DOMContentLoaded 尚未触发），
        //    会把「还没就绪」误判成「已就绪」而立即执行 —— 而排在后面的 entitlement.js
        //    此刻还没跑。只有 'complete' 才代表真的已经错过 DOMContentLoaded。
        if (document.readyState === 'complete') fn();
        else document.addEventListener('DOMContentLoaded', fn);
    }
    _onDomReady(function () {
        _refreshThemeLocks();
        _updateColorThemeButtons(window.getColorTheme());
    });

    // ============ 卡片 contextmenu ============
    // 2026-11-07（1358/1359）：长按动作及其功能整体移除（用户指定）。
    // 触屏长按期间触发的 contextmenu 一律不响应（含详情气泡）；
    // 详情信息只保留「桌面右键（无触摸前序）→ 玻璃气泡」这一入口。
    var _cardTouchActive = false;
    var _cardTouchClearTimer = null;
    window._cardTouchActive = function() { return _cardTouchActive; }; // 供 station-media.js 的右键气泡共用门槛
    // 注意事件时序：iOS 长按是 touchcancel → contextmenu（cancel 先到）。
    // 若 cancel 立即清标志，contextmenu 会误判为桌面右键。
    // 规则：touchend 立即清；touchcancel 存活 1s（长按的 contextmenu 只可能紧跟其后）。
    document.addEventListener('touchstart', function() {
        _cardTouchActive = true;
        if (_cardTouchClearTimer) { clearTimeout(_cardTouchClearTimer); _cardTouchClearTimer = null; }
    }, { passive: true, capture: true });
    document.addEventListener('touchend', function() {
        _cardTouchActive = false;
        if (_cardTouchClearTimer) { clearTimeout(_cardTouchClearTimer); _cardTouchClearTimer = null; }
    }, { passive: true, capture: true });
    document.addEventListener('touchcancel', function() {
        if (_cardTouchClearTimer) clearTimeout(_cardTouchClearTimer);
        _cardTouchClearTimer = setTimeout(function() {
            _cardTouchActive = false;
            _cardTouchClearTimer = null;
        }, 1000);
    }, { passive: true, capture: true });
    document.addEventListener('contextmenu', function(e) {
        if (_cardTouchActive) return; // 长按派发的 contextmenu：不拦不弹
        var t = e.target;
        var item = (t && typeof t.closest === 'function')
            ? t.closest('.station-item, .station-card, .recommend-card, .ranking-card, .category-card, .category-all-item, .search-result-item')
            : null;
        if (item && item.hasAttribute('data-station') && typeof window._showStationDetailTip === 'function') {
            e.preventDefault();
            window._showStationDetailTip(item, e.clientX || 0, e.clientY || 0);
        }
    }, { passive: false });

    // ============ 我的页：栏目折叠（进入页面默认全部收起） ============
    (function () {
        var _mineTitleSeq = 0;
        // 取直接子元素（不用 :scope，兼容旧 WebView）
        function directChild(el, cls) {
            if (!el || !el.children) return null;
            for (var i = 0; i < el.children.length; i++) {
                if (el.children[i].classList && el.children[i].classList.contains(cls)) return el.children[i];
            }
            return null;
        }
        function isCollapsed(card) { return card.getAttribute('data-mine-collapsed') !== '0'; }

        function setState(card, expanded, instant) {
            var title = directChild(card, 'mine-card-title');
            var body = directChild(card, 'mine-card-body');
            var arrow = title ? title.querySelector('.mine-card-arrow') : null;
            card.setAttribute('data-mine-collapsed', expanded ? '0' : '1');
            if (title) {
                if (!title.id) title.id = 'mineTitle' + (++_mineTitleSeq);
                title.setAttribute('role', 'button');
                title.setAttribute('tabindex', '0');
                title.setAttribute('aria-expanded', expanded ? 'true' : 'false');
                if (body) {
                    if (!body.id) body.id = 'mineBody' + _mineTitleSeq;
                    title.setAttribute('aria-controls', body.id);
                    body.setAttribute('aria-hidden', expanded ? 'false' : 'true');
                    if (expanded) body.removeAttribute('inert'); else body.setAttribute('inert', '');
                }
            }
            if (arrow) arrow.classList.toggle('open', expanded);
            if (!body) return;
            // 注意：overflow:hidden 的裁剪边界是 padding box，单靠 max-height:0 会从
            // 底部内边距里漏出内容第一行；所以收起时把 padding-bottom 一并归零。
            body.style.overflow = 'hidden';
            body.style.transition = instant ? 'none' : 'max-height .3s ease, padding-bottom .3s ease';
            clearTimeout(body._mineExpandTimer);
            if (expanded) {
                body.style.paddingBottom = '';                       // 恢复 .mine-card-body 的底部内边距
                body.style.maxHeight = body.scrollHeight + 'px';
                // 内容可能异步变化（如收听历史懒加载），过渡结束后放开高度限制
                body._mineExpandTimer = setTimeout(function () {
                    if (card.getAttribute('data-mine-collapsed') === '0') body.style.maxHeight = 'none';
                }, 360);
            } else {
                if (getComputedStyle(body).maxHeight === 'none') {
                    body.style.maxHeight = body.scrollHeight + 'px';
                    void body.offsetHeight;                          // 强制回流，保证从当前高度平滑收起
                }
                body.style.maxHeight = '0';
                body.style.paddingBottom = '0';
            }
        }

        function bind(card) {
            var title = directChild(card, 'mine-card-title');
            var body = directChild(card, 'mine-card-body');
            if (!title || !body) return;
            title.classList.add('mine-card-clickable');
            if (!title.querySelector('.mine-card-arrow')) {
                var a = document.createElement('span');
                a.className = 'mine-card-arrow';
                a.textContent = '▸';
                title.appendChild(a);
            }
            if (title.getAttribute('data-mine-bound') === '1') return;
            title.setAttribute('data-mine-bound', '1');
            title.addEventListener('click', function (e) {
                if (e.target && e.target.closest && e.target.closest('#mineUpdateActions')) return;
                var willExpand = isCollapsed(card);
                // 手风琴：展开本卡片前先收起其他所有已展开的卡片
                if (willExpand) {
                    var allCards = document.querySelectorAll('#pageMine .mine-card[data-mine-collapse]');
                    for (var i = 0; i < allCards.length; i++) {
                        if (allCards[i] !== card && !isCollapsed(allCards[i])) {
                            setState(allCards[i], false, true);
                        }
                    }
                }
                setState(card, willExpand);
                if (willExpand) {
                    // data-mine-lazy 指定的全局函数在每次展开时回调（函数自身去重）
                    var lazy = card.getAttribute('data-mine-lazy');
                    if (lazy) { try { if (typeof window[lazy] === 'function') window[lazy](card); } catch (e) {} }
                }
            });
            title.addEventListener('keydown', function (e) {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                title.click();
            });
        }

        function applyAll() {
            var cards = document.querySelectorAll('#pageMine .mine-card[data-mine-collapse]');
            for (var i = 0; i < cards.length; i++) {
                bind(cards[i]);
                setState(cards[i], !isCollapsed(cards[i]));
            }
        }

        // 供动态重建（音量稳定卡片）后重新绑定
        window._mineCollapseApply = applyAll;
        // 「我的」一级只保留 5 行：账号 + 语言 / 收听 / 外观 / 数据与关于。
        // 原卡片与 ID 全部保留，移入可键盘操作的 details 分组，避免把设置项全铺在首屏。
        function _hubText(k, fb) {
            try { return (window.t && window.t(k)) || fb; } catch (e) { return fb; }
        }
        function setupMineHub() {
            var page = document.getElementById('pageMine');
            var account = document.getElementById('mineAccountCard');
            if (!page || !account || document.getElementById('mineHubLanguage')) return;
            var defs = [
                { id: 'mineHubLanguage', title: 'mineHubLanguage', sub: 'mineHubLanguageSub', cards: ['mineAudibleLangCard', 'mineLanguageCard'] },
                { id: 'mineHubAppearance', title: 'mineHubAppearance', sub: 'mineHubAppearanceSub', cards: ['mineThemeCard', 'mineFontSizeCard', 'mineCompactCard', 'mineFoldAxisCard', 'mineAddWidgetCard'] },
                { id: 'mineHubListen', title: 'mineHubListen', sub: 'mineHubListenSub', cards: ['mineListenModeCard', 'mineGroupPlayCard', 'mineListeningCard'] },
                { id: 'mineHubData', title: 'mineHubData', sub: 'mineHubDataSub', cards: ['mineGroupDataCard', 'mineRegisterCard', 'mineUpdateCard', 'mineGroupAboutCard'] }
            ];
            var anchor = account;
            for (var i = 0; i < defs.length; i++) {
                var def = defs[i];
                var d = document.createElement('details');
                d.className = 'mine-hub';
                d.id = def.id;
                var s = document.createElement('summary');
                s.className = 'mine-hub-summary';
                s.setAttribute('data-title-key', def.title);
                s.setAttribute('data-sub-key', def.sub);
                s.innerHTML = '<span class="mine-hub-title">' + _hubText(def.title, def.title) + '</span><span class="mine-hub-sub">' + _hubText(def.sub, '') + '</span>';
                var body = document.createElement('div');
                body.className = 'mine-hub-body';
                for (var c = 0; c < def.cards.length; c++) {
                    var card = document.getElementById(def.cards[c]);
                    if (card) body.appendChild(card);
                }
                d.appendChild(s);
                d.appendChild(body);
                anchor.parentNode.insertBefore(d, anchor.nextSibling);
                anchor = d;
                d.addEventListener('toggle', function () {
                    if (!this.open) return;
                    var all = page.querySelectorAll('.mine-hub[open]');
                    for (var j = 0; j < all.length; j++) if (all[j] !== this) all[j].open = false;
                });
            }
            // 运行状态作为一级卡片直接显示，不折叠、不藏进「数据与关于」。
            var diag = document.getElementById('mineServerStatus');
            if (diag) {
                var statusCard = document.createElement('div');
                statusCard.className = 'mine-card mine-status-card';
                statusCard.id = 'mineRunningStatusCard';
                statusCard.innerHTML = '<div class="mine-card-title">'
                    + '<span class="mine-card-ico" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg></span>'
                    + '<span class="mine-status-title" data-title-key="mineRunningStatus">' + _hubText('mineRunningStatus', '运行状态') + '</span>'
                    + '</div><div class="mine-card-body"></div>';
                statusCard.querySelector('.mine-card-body').appendChild(diag);
                anchor.parentNode.insertBefore(statusCard, anchor.nextSibling);
            }
            var oldCommon = document.getElementById('mineGroupCommon');
            var oldMore = document.getElementById('mineGroupMore');
            if (oldCommon) oldCommon.style.display = 'none';
            if (oldMore) oldMore.style.display = 'none';
            // 语言切换后刷新栏目标题/副标。i18n-manager 的广播走 window.eventBus，
            // 不是 DOM 事件，原来只挂 addEventListener 永远收不到 → 切语言后栏目标题卡在旧语言。
            function _refreshHubTitles() {
                var sums = document.querySelectorAll('#pageMine .mine-hub-summary');
                for (var k = 0; k < sums.length; k++) {
                    var a = sums[k].querySelector('.mine-hub-title'), b = sums[k].querySelector('.mine-hub-sub');
                    if (a) a.textContent = _hubText(sums[k].getAttribute('data-title-key'), a.textContent);
                    if (b) b.textContent = _hubText(sums[k].getAttribute('data-sub-key'), b.textContent);
                }
                var statusTitle = document.querySelector('#mineRunningStatusCard .mine-status-title');
                if (statusTitle) statusTitle.textContent = _hubText('mineRunningStatus', '运行状态');
            }
            window._mineHubRefreshTitles = _refreshHubTitles;
            window.addEventListener('language-changed', _refreshHubTitles);
            if (window.eventBus && typeof window.eventBus.on === 'function') {
                window.eventBus.on('language-changed', _refreshHubTitles);
            }

            // 紧凑视图卡文案由 i18n-manager.applyTranslations 随语言刷新（单一真源），此处不再重复挂监听
        }
        // 进入「我的」页时把所有栏目重置为收起
        window.mineCollapseAll = function () {
            var cards = document.querySelectorAll('#pageMine .mine-card[data-mine-collapse]');
            for (var i = 0; i < cards.length; i++) { setState(cards[i], false, true); }
            var hubs = document.querySelectorAll('#pageMine .mine-hub[open]');
            for (var h = 0; h < hubs.length; h++) hubs[h].open = false;
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () { applyAll(); setupMineHub(); });
        } else {
            applyAll();
            setupMineHub();
        }
    })();

    // ======== 「关于」卡：手动检查更新（丰富反馈 + 按需下载，取代旧「版本更新」卡） ========
    // 反馈语义：已是最新版 / 有新 APK（直接下）/ 有新热更（原生直接热更；浏览器提示刷新）。
    // 点哪儿下哪儿，不再像旧卡那样弹"选择更新方式"。
    (function() {
        // Play 合规版：隐藏「版本更新」卡（应用内更新会违反 Play 自更新政策）
        if (window.BR_PLAY_BUILD) {
            var _updCardPlay = document.getElementById('mineUpdateCard');
            if (_updCardPlay) _updCardPlay.style.display = 'none';
            return;
        }
        var _t = function(k, fb) { return (window.t || function(x) { return x; })(k) || fb || k; };
        var _busy = false;
        // getUpdateHost 由 settings.js 定义（晚于本文件执行）：加载期立即调用会抛
        // TypeError 阻断本 IIFE，导致下方 handler（新台登记/检查更新）全部未注册。
        // 改为点击时才解析；桥不可用时回退生产域（与 settings.js 逻辑一致）。
        function _UPD_HOST() {
            return (typeof window.getUpdateHost === 'function') ? window.getUpdateHost() : 'https://breezeradio.com.cn';
        }

        function _btn() { return document.getElementById('mineAboutUpdateBtn'); }
        function _setBtn(txt, color) {
            var b = _btn();
            if (!b) return;
            b.textContent = txt;
            b.style.color = color || 'var(--primary,#2563eb)';
        }
        function _resetBtn() {
            _setBtn(_t('checkUpdate', '检查更新'), '');
        }
        function _isNative() {
            return (typeof window.brIsNativeContainer === 'function') ? window.brIsNativeContainer()
                : !!(window.Capacitor && window.RadioPlayer);
        }
        // 原生热更桥（仅 Android APK 内存在）
        function _hotBridgeOk() {
            return !!(window.RadioPlayer && typeof window.RadioPlayer.downloadUpdate === 'function');
        }
        function _metaCode() {
            var m = document.querySelector('meta[name="app-version-code"]');
            return m ? (parseInt(m.getAttribute('content'), 10) || 0) : 0;
        }
        function _markStale() {
            try {
                var ts = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                if (!ts) return true;
                return (Date.now() - ts) > 180000; // 3 分钟无果 → 视为陈旧失败标记
            } catch (e) { return true; }
        }
        // 下载 APK：原生桥走 DownloadManager（通知栏可见进度）；浏览器 <a download>
        var _apkBusyTs = 0; // APK 下载防抖：60 秒内不重复触发（DownloadManager 会叠加同名任务）
        function _startApk(data) {
            var _now = Date.now();
            if (_now - _apkBusyTs < 60000) return false;
            _apkBusyTs = _now;
            var _url = (data && data.apkUrl) ? (_UPD_HOST() + data.apkUrl) : (_UPD_HOST() + '/breezeradio.apk?v=' + (window.CURRENT_APP_VER || ''));
            if (!_url) return;
            var _vn = (data && data.versionName) ? data.versionName : (window.CURRENT_APP_VER || '');
            if (window.RadioPlayer && typeof window.RadioPlayer.download === 'function') {
                try {
                    // 文件名保持纯 ASCII（DownloadManager 对非 ASCII subPath 编码跨 ROM 不一致）
                    window.RadioPlayer.download(_url, 'breezeradio' + (_vn ? '-' + _vn : '') + '.apk');
                    return;
                } catch (e) { /* 桥异常 → 降级 <a> */ }
            }
            var _a = document.createElement('a');
            _a.href = _url;
            if (!_isNative()) _a.setAttribute('download', '');
            _a.rel = 'noopener';
            _a.style.display = 'none';
            document.body.appendChild(_a);
            _a.click();
            setTimeout(function() { if (_a.parentNode) _a.parentNode.removeChild(_a); }, 0);
        }
        // 热更进度直接反馈在按钮文字上（覆盖 settings.js 兜底；原生 UpdateManager
        // 完成后仍会自行弹「重启更新」对话框，双保险提示）
        function _registerHotProgress() {
            var _cold = function(k, fb) { return (window.t || function(x) { return x; })(k) || fb || k; };
            function _fmtKB(kb) {
                return kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : Math.max(0, kb) + ' KB';
            }
            window._onHotUpdateProgress = function(pct, loadedKB, totalKB) {
                var _pct = (typeof pct === 'number' && pct >= 0) ? pct : -1;
                var suffix = totalKB > 0
                    ? ((_pct >= 0 ? _pct + '% ' : '') + '(' + _fmtKB(loadedKB) + '/' + _fmtKB(totalKB) + ')')
                    : (_pct >= 0 ? _pct + '%' : _fmtKB(loadedKB));
                _setBtn((_cold('settingsHotDlProgress', '⬇ 热更下载中 {0}').replace('{0}', suffix)), '#f59e0b');
            };
            window._onHotUpdateState = function(state) {
                if (state === 'unzip') {
                    _setBtn(_cold('settingsHotDlUnzip', '📦 解压中，请稍候...'), '#f59e0b');
                } else if (state === 'done') {
                    if (window._brHotRetryReset) window._brHotRetryReset();
                    try { localStorage.setItem('_autoHotDoneTs', String(Date.now())); } catch (e) {}
                    var _done = _cold('settingsHotDlDone', '✅ 下载完成，重启后生效');
                    _setBtn(_done, '#22c55e');
                } else if (state === 'error') {
                    if (window._brClearHotMark) window._brClearHotMark(); // 失败清标记，允许重试
                    if (window._brScheduleHotRetry) window._brScheduleHotRetry(); // 弱网自愈自动补发
                    _resetBtn();
                }
            };
        }
        if (_hotBridgeOk()) _registerHotProgress();

        // 新台登记（添加电台）：跳独立页；播放态由 index.html 离开时自动保存、返回时恢复
        window.mineOpenStationRegister = function() {
            try { location.href = 'station-register.html'; } catch (e) { /* ignore */ }
        };

        window.mineCheckForUpdate = function() {
            var b = _btn();
            if (!b || _busy) return;
            if (typeof window.checkForAppUpdate !== 'function') return;
            _busy = true;
            _setBtn(_t('mineUpdBtnChecking', '检查更新中...'), '#f0764f');
            window.checkForAppUpdate().then(function(res) {
                _busy = false;
                if (!res || res.error) {
                    _resetBtn();
                    return;
                }
                var data = res.data;
                var upd = (data && window.resolveAppUpdate) ? window.resolveAppUpdate(data) : null;
                var _vn = (data && data.versionName) ? data.versionName : (window.CURRENT_APP_VER || '');
                if (!data || !upd) {
                    // 无更新（checkForAppUpdate 对"已是最新"不回传 data）→ 用本地版本提示
                    _resetBtn();
                    return;
                }
                if (upd.needApk) {
                    // 服务器有更新的 APK（或有 minApkCode 原生改动）→ 直接下载安装包
                    _startApk(data);
                    _setBtn(_t('mineUpdApkDlHint', '📲 APK 下载中，完成后请安装'), '#f59e0b');
                    return;
                }
                if (upd.needHot) {
                    if (!_hotBridgeOk()) {
                        // 浏览器网页：没有热更桥，站点本身重载即拿到新版
                        _resetBtn();
                        return;
                    }
                    var _code = parseInt(data.versionCode, 10) || 0;
                    if (window._brHotTriggered && window._brHotTriggered(_code)) {
                        if (!_markStale()) {
                            // 正在热更中（或已完成待重启）→ 提示等待，不重复下载
                            var _doneTs = parseInt(localStorage.getItem('_autoHotDoneTs') || '0', 10) || 0;
                            var _startTs = parseInt(localStorage.getItem('_autoHotTs') || '0', 10) || 0;
                            if (_doneTs >= _startTs && (Date.now() - _doneTs) < 300000) {
                                _setBtn(_coldHotDoneHint(), '#22c55e');
                            } else {
                                _setBtn(_t('mineUpdHotBusy', '热更下载中，完成后将弹窗提示重启'), '#f59e0b');
                            }
                            return;
                        }
                        if (window._brClearHotMark) window._brClearHotMark(); // 陈旧失败标记 → 放行重试
                    }
                    try {
                        window.RadioPlayer.downloadUpdate(_UPD_HOST() + data.zipUrl, _code, _vn);
                        if (window._brMarkHot) window._brMarkHot(_code);
                        _setBtn(_t('mineUpdHotBusy', '热更下载中，完成后将弹窗提示重启'), '#f59e0b');
                    } catch (e) {
                        if (window._brClearHotMark) window._brClearHotMark();
                        _resetBtn();
                    }
                    return;
                }
                _resetBtn();
            }).catch(function() {
                _busy = false;
                _resetBtn();
            });
        };
        function _coldHotDoneHint() {
            return (window.t || function(x) { return x; })('settingsHotDlDone') || '✅ 下载完成，重启后生效';
        }

        // 「版本更新」一行化：body 默认 CSS 隐藏（#mineUpdateCard .mine-card-body{display:none}）。
        // 当任一子元素被设为内联可见（热更进度 desc / App Store 按钮 / 网页访客 APK 行）
        // 时加 .mine-body-on 撑开；全部隐藏时收起。只认内联 display 态（与页面当前是否
        // 可见无关，切页返回后状态不丢）；旧版 section 6 只写 textContent 不动 display，
        // 正文保持收起，其反馈由本段新系统的按钮文字 + toast 承担。
        (function () {
            var _uc = document.getElementById('mineUpdateCard');
            var _ub = _uc ? _uc.querySelector('.mine-card-body') : null;
            if (!_ub || typeof MutationObserver === 'undefined') return;
            function _syncBody() {
                var any = false;
                for (var i = 0; i < _ub.children.length; i++) {
                    if (_ub.children[i].style.display !== 'none') { any = true; break; }
                }
                _ub.classList.toggle('mine-body-on', any);
            }
            _syncBody();
            new MutationObserver(_syncBody).observe(_ub, {
                childList: true, subtree: true, attributes: true,
                attributeFilter: ['style', 'class', 'hidden']
            });
        })();
    })();

    console.log('[station-manager.js] 分类/搜索/我的页功能已注册');
