/**
 * radiolist-store.js — 寰宇听风电台库商店（购买页）
 *
 * 定位：C 端"电台信息按量/买断"的购买入口。radiolist 网站 = BR 数据库前台，
 * 本面板展示电台库规格、计价规则、下单方式。
 *
 * 计价模型（与用户确认的最终版）：
 *   - 整库一口价 ¥99 买断全库（不按台累加）
 *   - 探索分类卡 / 自定义搜索子集：按中选台数计价（普通1分/台 + 高清无损2分/台），
 *     总价向下取整到整数元
 *   - 免费层：99 台热门电台永久免费进本地库
 *   - 不走 IAP，走网站个人收款码 + 「下单→付款凭证→后台放权」
 *
 * 全库真实占比（2026-11-30 由 station_quality.quality_tier 在服务器统计 is_active 全量）：
 *   总数 62,984 / 高清(lossless+hq) 18,233 / 普通(standard+low+unknown) 44,751
 *   电台每日体检入库，数字会漂移；刷新方法见 LIBRARY_PRICING._refreshNote。
 *
 * 暴露：
 *   window.showStorePanel() / window.closeStorePanel()
 *   window.storePrice(opts)            计价助手（供探索页/搜索页调）
 *   window.LIBRARY_PRICING             数据对象（价格/占比/免费层，前端复用）
 */
(function () {
    'use strict';

    // ==================== 数据对象（购买页 & 前端计价共用） ====================
    // 占比数字为「快照」，来源见文件头注释；如需刷新跑：
    //   cd 项目根 && python3 - <<PY   （调 station_quality.quality_tier 统计 is_active）
    var LIBRARY_PRICING = {
        // 整库一口价（元）
        bundlePriceYuan: 99,
        // 按量单价（分/台）
        pricePerStdFen: 1,   // 普通（standard/low/unknown）
        pricePerHiqFen: 2,   // 高清无损（lossless/hq）
        // 免费层（台）
        freeTierCount: 99,
        // 全库规格（2026-11-30 快照）
        lib: {
            total: 62984,
            hiq: 18233,     // lossless + hq
            std: 44751,     // standard + low + unknown
            breakdown: { lossless: 3192, hq: 15041, standard: 17520, low: 6159, unknown: 21072 },
            snapshotDate: '2026-11-30'
        },
        // 下单配置（个人收款码）：qr 为收款码图片 URL，note 为说明文案。
        // 缺省时面板提示「收款码待配置」。后端放权流程复用 vip_payment_proofs。
        // qr 用相对路径（web / Capacitor 均以 www/ 为根服务），中间已贴寰宇听风图标。
        // note 里数字硬编码（全库快照 62,984，2026-11-30）：因 pay 在对象字面量内，
        // 不能引用尚未初始化完成的 LIBRARY_PRICING 自身。快照刷新时一并改 lib.total。
        pay: {
            qr: 'assets/wechat-pay-qrcode.png',
            note: '¥99 买断整库（62,984 台）。扫上方收款码支付，付款后点「上传付款凭证」，审核通过后自动解锁本地全库。'
        },
        // 已购买标记（localStorage），后台放权成功后置 true
        isPurchased: function () {
            try { return localStorage.getItem('br_lib_purchased') === '1'; } catch (e) { return false; }
        },
        markPurchased: function () {
            try { localStorage.setItem('br_lib_purchased', '1'); } catch (e) {}
        }
    };
    window.LIBRARY_PRICING = LIBRARY_PRICING;

    // ==================== 计价助手 ====================
    /**
     * 按量计价（探索分类 / 搜索子集）。
     * 输入两种形式：
     *   { std, hiq }            显式普通数 + 高清数
     *   { count, hiqCount }     总数 + 其中高清数（普通数 = count - hiqCount）
     * 规则：总价 = std*1分 + hiq*2分；yuan = floor(fen/100)（向下取整到整数元）。
     * @returns {{fen:number, yuan:number, label:string, note:string}}
     */
    window.storePrice = function (o) {
        o = o || {};
        var std, hiq;
        if (o.std != null || o.hiq != null) {
            // 显式拆分：普通数 + 高清数
            std = Math.max(0, Math.floor(o.std || 0));
            hiq = Math.max(0, Math.floor(o.hiq || 0));
        } else {
            // 只给总数：count 为台数总数，hiqCount 为其中高清数（缺省 0），
            // 普通数 = count - hiqCount。保守：没给拆分时全按普通（unknown 也归普通）。
            var total = Math.max(0, Math.floor(o.count || 0));
            var hiqN = Math.max(0, Math.floor(o.hiqCount || 0));
            hiq = Math.min(hiqN, total);
            std = total - hiq;
        }
        var fen = std * LIBRARY_PRICING.pricePerStdFen + hiq * LIBRARY_PRICING.pricePerHiqFen;
        var yuan = Math.floor(fen / 100); // 向下取整到整数元
        var p = window.t || function (k) { return k; };
        return {
            fen: fen,
            yuan: yuan,
            label: yuan > 0 ? ('¥' + yuan) : p('libstoreZero', '免费（不足 1 元）'),
            note: p('libstoreRoundDown', '按 {0} 台计，向下取整到整数元').replace('{0}', String(std + hiq))
        };
    };

    // 整库「按量单买」参考价（用于展示买断省多少）
    window.storeBundleByVolume = function () {
        var L = LIBRARY_PRICING.lib;
        var fen = L.std * LIBRARY_PRICING.pricePerStdFen + L.hiq * LIBRARY_PRICING.pricePerHiqFen;
        return Math.floor(fen / 100); // 全库按量 ≈ ¥812
    };

    // ==================== 面板 ====================
    var storeOverlay = null;

    function _tx(key, def) {
        var t = window.t || function (k) { return k; };
        var v = t(key);
        return (v && v !== key) ? v : def;
    }

    function _fmt(n) { return (n == null) ? '—' : Number(n).toLocaleString('en-US'); }

    window.showStorePanel = function () {
        if (storeOverlay && storeOverlay.isConnected) { window.closeStorePanel(); return; }
        console.log('[BR] Store panel opened');

        var P = LIBRARY_PRICING;
        var L = P.lib;
        var byVol = window.storeBundleByVolume();
        var savePct = byVol > 0 ? Math.max(0, Math.round((1 - P.bundlePriceYuan / byVol) * 100)) : 0;

        storeOverlay = document.createElement('div');
        storeOverlay.className = 'help-overlay';
        storeOverlay.onclick = function (e) { if (e.target === storeOverlay) window.closeStorePanel(); };

        var panel = document.createElement('div');
        panel.className = 'help-panel';

        var closeBtn = document.createElement('button');
        closeBtn.className = 'help-close-btn';
        closeBtn.textContent = '\u2715';
        closeBtn.onclick = function () { window.closeStorePanel(); };

        var title = document.createElement('h2');
        title.className = 'help-title';
        title.textContent = _tx('libstoreTitle', '电台库商店');
        panel.appendChild(closeBtn);
        panel.appendChild(title);

        var list = document.createElement('div');
        list.className = 'help-list';

        // 已购买状态条
        var purchased = P.isPurchased();
        if (purchased) {
            var done = document.createElement('div');
            done.className = 'help-item';
            done.innerHTML = '<span class="help-item-icon">✅</span>'
                + '<span class="help-item-text" style="color:#4ade80;font-size:13px;font-weight:600;">'
                + _tx('libstorePurchased', '已购买全库，62,984 台全部可离线收听') + '</span>';
            list.appendChild(done);
        }

        // 免费层
        var free = document.createElement('div');
        free.className = 'help-item';
        free.innerHTML = '<span class="help-item-icon">🎁</span>'
            + '<span class="help-item-text">'
            + '<div style="color:#f0f4f8;font-size:14px;font-weight:600;">' + _tx('libstoreFreeTitle', '免费层') + '</div>'
            + '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">' + _tx('libstoreFreeDesc', '{0} 台热门电台永久免费进本地库').replace('{0}', String(P.freeTierCount)) + '</div>'
            + '</span>';
        list.appendChild(free);

        // 整库买断卡（核心转化钩子）
        var bundle = document.createElement('div');
        bundle.className = 'help-item';
        bundle.innerHTML =
            '<span class="help-item-icon">📦</span>'
            + '<span class="help-item-text" style="display:block;">'
            + '<div style="display:flex;align-items:baseline;gap:8px;">'
            +   '<span style="color:#f0764f;font-size:22px;font-weight:800;">¥' + P.bundlePriceYuan + '</span>'
            +   '<span style="color:#94a3b8;font-size:12px;text-decoration:line-through;">¥' + byVol + '</span>'
            +   (savePct > 0 ? '<span style="color:#4ade80;font-size:12px;font-weight:600;">省 ' + savePct + '%</span>' : '')
            + '</div>'
            + '<div style="color:#cbd5e1;font-size:13px;margin-top:4px;font-weight:600;">' + _tx('libstoreBundleTitle', '整库买断') + '</div>'
            + '<div style="color:#94a3b8;font-size:12px;margin-top:3px;line-height:1.6;">'
            +   _tx('libstoreBundleDesc', '全库 {0} 台一次解锁，离线可听')
            .replace('{0}', _fmt(L.total))
            + '：高清无损 <b style="color:#e2e8f0;">' + _fmt(L.hiq) + '</b> 台 + 普通 ' + _fmt(L.std) + ' 台'
            + '</div>'
            + '<div style="color:#64748b;font-size:11px;margin-top:3px;">' + _tx('libstoreSnapshot', '规格截至 {0}').replace('{0}', L.snapshotDate) + '</div>'
            + '</span>';
        list.appendChild(bundle);

        // 计价规则（按量 + 向下取整 + 免费层边界）
        var rule = document.createElement('div');
        rule.className = 'help-item';
        rule.innerHTML = '<span class="help-item-icon">📐</span>'
            + '<span class="help-item-text" style="color:#94a3b8;font-size:12px;line-height:1.7;">'
            + _tx('libstoreRuleTitle', '按量计价（探索分类 / 搜索子集）：')
            + '<div style="margin-top:4px;color:#cbd5e1;">'
            +   _tx('libstoreRuleStd', '普通电台 1 分/台') + ' · ' + _tx('libstoreRuleHiq', '高清无损 2 分/台')
            + '</div>'
            + '<div style="margin-top:2px;">' + _tx('libstoreRuleRound', '按中选台数计价，向下取整到整数元；不足 1 元为 0 元') + '</div>'
            + '<div style="margin-top:2px;">' + _tx('libstoreRuleFree', '前 {0} 台免费层不重复计费').replace('{0}', String(P.freeTierCount)) + '</div>'
            + '</span>';
        list.appendChild(rule);

        // 下单（个人收款码）
        var pay = document.createElement('div');
        pay.className = 'help-item';
        var qrHtml;
        if (P.pay && P.pay.qr) {
            qrHtml = '<div style="margin-top:10px;text-align:center;">'
                + '<img src="' + P.pay.qr + '" alt="收款码" style="max-width:200px;border-radius:8px;display:block;margin:0 auto;background:#fff;padding:6px;" />'
                + (P.pay.note ? '<div style="color:#94a3b8;font-size:11px;margin-top:6px;line-height:1.5;">' + P.pay.note + '</div>' : '')
                + '</div>';
        } else {
            qrHtml = '<div style="color:#64748b;font-size:12px;margin-top:8px;text-align:center;">'
                + _tx('libstoreQrPending', '个人收款码待配置（支付后提交凭证，后台审核后自动放权）') + '</div>';
        }
        pay.innerHTML = '<span class="help-item-icon">💳</span>'
            + '<span class="help-item-text" data-store="pay" style="display:block;">'
            + '<div style="color:#cbd5e1;font-size:13px;font-weight:600;">' + _tx('libstorePayTitle', '支付方式') + '</div>'
            + '<div style="color:#94a3b8;font-size:12px;margin-top:2px;">' + _tx('libstorePayDesc', '扫上方收款码支付 ¥99，付款后上传凭证自动放权') + '</div>'
            + qrHtml
            + '<input data-store="email" type="text" placeholder="' + _tx('libstoreEmailPh', '联系邮箱（核对/开通通知）') + '" '
            + ' style="width:100%;box-sizing:border-box;margin-top:10px;padding:9px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.15);border-radius:8px;color:#e2e8f0;font-size:13px;" />'
            + '<input data-store="proof" type="file" accept="image/*" '
            + ' style="display:none;" />'
            + '<button data-store="submit" style="width:100%;margin-top:8px;padding:10px;background:rgba(240,118,79,.18);border:1px solid #f0764f;color:#f0764f;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;">'
            + _tx('libstoreSubmitProof', '选择付款凭证并提交') + '</button>'
            + '<div data-store="status" style="color:#94a3b8;font-size:12px;margin-top:8px;line-height:1.5;"></div>'
            + '</span>';
        list.appendChild(pay);

        panel.appendChild(list);
        storeOverlay.appendChild(panel);
        document.body.appendChild(storeOverlay);

        // 绑定：提交凭证（先选付款截图，再提交 + 轮询解锁）
        var submitBtn = storeOverlay.querySelector('[data-store="submit"]');
        var proofInput = storeOverlay.querySelector('[data-store="proof"]');
        var emailInput = storeOverlay.querySelector('[data-store="email"]');
        var statusEl = storeOverlay.querySelector('[data-store="status"]');
        if (submitBtn) {
            submitBtn.onclick = function () {
                var file = proofInput ? proofInput.files[0] : null;
                if (!file) {
                    if (proofInput) proofInput.click(); // 先让用户选截图
                    if (statusEl) statusEl.textContent = _tx('libstoreNeedProof', '请先选择付款成功截图');
                    return;
                }
                var email = emailInput ? emailInput.value.trim() : '';
                window.submitLibraryProof({ file: file, email: email, statusEl: statusEl, submitBtn: submitBtn });
            };
        }
    };

    // ==================== 提交付款凭证 + 轮询解锁 ====================
    function _v2Base() {
        var b = (typeof window.getApiUrl === 'function') ? window.getApiUrl('') : 'https://breezeradio.com.cn/api/v1';
        return b.replace(/\/v1\/?$/, '/v2');
    }

    function _authHeaders() {
        var h = {};
        try {
            var tk = (typeof window.getAuthToken === 'function') ? window.getAuthToken() : null;
            if (tk) h['Authorization'] = 'Bearer ' + tk;
        } catch (e) {}
        return h;
    }

    function _plat() {
        try {
            return (window.Entitlement && typeof window.Entitlement.platform === 'function')
                ? window.Entitlement.platform() : 'web';
        } catch (e) { return 'web'; }
    }

    /**
     * 提交付款截图 → 服务端 OCR 放权 → 轮询 /status 直到 purchased。
     * 个人收款码无支付回调，自动放权 = 金额≈¥99 + 成功 + 收款人匹配；否则转人工，
     * 前端持续轮询直到人工放行（或 5 分钟超时，提示客服核对）。
     */
    window.submitLibraryProof = function (arg) {
        var P = LIBRARY_PRICING;
        var file = arg && arg.file;
        var email = (arg && arg.email) || '';
        var statusEl = arg && arg.statusEl;
        var submitBtn = arg && arg.submitBtn;

        // 邮箱兜底：登录账号邮箱
        if (!email && window.getUserInfo) {
            try { var u = window.getUserInfo(); if (u && u.email) email = u.email; } catch (e) {}
        }
        var setMsg = function (m, color) {
            if (statusEl) { statusEl.textContent = m; statusEl.style.color = color || '#94a3b8'; }
        };

        var fd = new FormData();
        fd.append('image', file);
        fd.append('email', email || '');
        var dev = (typeof window.getDeviceId === 'function') ? (window.getDeviceId() || '') : '';
        if (dev) fd.append('device_id', dev);

        setMsg(_tx('libstoreSubmitting', '正在校验付款凭证…'));
        if (submitBtn) submitBtn.disabled = true;

        fetch(_v2Base() + '/library/purchase/submit?platform=' + encodeURIComponent(_plat()),
            { method: 'POST', headers: _authHeaders(), body: fd })
            .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
            .then(function (res) {
                var j = res.j || {};
                if (res.ok && j.status === 'ok') {
                    if (j.purchased) {
                        P.markPurchased();
                        setMsg(_tx('libstoreGranted', '✅ 已开通全库，正在解锁本地下载…'), '#4ade80');
                        if (typeof window.onLibraryPurchased === 'function') window.onLibraryPurchased();
                        return;
                    }
                    // 转人工：轮询 /status 直到放行
                    setMsg(_tx('libstorePending', '已提交，客服核对后开通（自动检测中）…'));
                    _pollLibraryPurchase(function (granted) {
                        if (granted) {
                            P.markPurchased();
                            setMsg(_tx('libstoreGranted', '✅ 已开通全库'), '#4ade80');
                            if (typeof window.onLibraryPurchased === 'function') window.onLibraryPurchased();
                        } else {
                            setMsg(_tx('libstorePendingSlow', '已提交，请保持面板打开，客服核对后会自动解锁'), '#f0764f');
                        }
                        if (submitBtn) submitBtn.disabled = false;
                    });
                } else {
                    setMsg(j.detail || j.message || _tx('libstoreSubmitFail', '提交失败，请重试'), '#f87171');
                    if (submitBtn) submitBtn.disabled = false;
                }
            })
            .catch(function () {
                setMsg(_tx('libstoreNetErr', '网络错误，请稍后重试'), '#f87171');
                if (submitBtn) submitBtn.disabled = false;
            });
    };

    // 轮询 /status：每 5s 一次，最多 60 次（5 分钟）。人工放行后立即回调 granted=true。
    function _pollLibraryPurchase(onDone) {
        var P = LIBRARY_PRICING;
        if (P.isPurchased()) { onDone(true); return; }
        var tries = 0, MAX = 60;
        (function tick() {
            tries++;
            var dev = (typeof window.getDeviceId === 'function') ? (window.getDeviceId() || '') : '';
            var qs = dev ? '?device_id=' + encodeURIComponent(dev) : '';
            fetch(_v2Base() + '/library/purchase/status' + qs, { headers: _authHeaders() })
                .then(function (r) { return r.json(); })
                .then(function (j) {
                    if (j && j.purchased) { onDone(true); return; }
                    if (tries >= MAX) { onDone(false); return; }
                    setTimeout(tick, 5000);
                })
                .catch(function () {
                    if (tries >= MAX) { onDone(false); return; }
                    setTimeout(tick, 5000);
                });
        })();
    }

    /** 页面加载 / 打开面板时同步一次购买态（查服务端放权结果，回填 localStorage）。 */
    window.syncLibraryPurchase = function () {
        var P = LIBRARY_PRICING;
        if (P.isPurchased()) return;
        var dev = (typeof window.getDeviceId === 'function') ? (window.getDeviceId() || '') : '';
        var qs = dev ? '?device_id=' + encodeURIComponent(dev) : '';
        fetch(_v2Base() + '/library/purchase/status' + qs, { headers: _authHeaders() })
            .then(function (r) { return r.json(); })
            .then(function (j) {
                if (j && j.purchased) P.markPurchased();
            })
            .catch(function () {});
    };

    window.closeStorePanel = function () {
        if (storeOverlay) { storeOverlay.remove(); storeOverlay = null; }
    };
})();
