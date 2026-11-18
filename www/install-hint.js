/**
 * install-hint.js —— PWA 安装引导（iOS Safari / 鸿蒙 NEXT / 安卓原生安装）
 *
 * iOS 没有 beforeinstallprompt，用户必须在 Safari 里手动「分享 → 添加到主屏幕」；
 * 鸿蒙 NEXT 的 ArkWeb 同样不保证触发 beforeinstallprompt，需要手动「添加到桌面」。
 * 规则：
 *   · 只在「未安装 + 手机浏览器」显示；原生 APK / iOS App 内一律不显示
 *   · 第二次访问，或第一次成功播放后 8 秒，才弹（一进站就弹会把人赶走）
 *   · 关掉后永久不再自动弹；想再看一次走 #install / 我的页面入口
 *   · 安卓/Huawei Browser 若支持 beforeinstallprompt，走系统原生安装条
 */
(function () {
    'use strict';

    var KEY = 'br_install_hint_v1';
    var ua = navigator.userAgent || '';
    var isNative = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function'
        && window.Capacitor.isNativePlatform()) || /BreezeRadio|Capacitor/i.test(ua);
    var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var isAndroid = /Android/.test(ua);
    var isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome\/|Firefox\//.test(ua);
    var isInApp = /MicroMessenger|Weibo|QQ\/|Alipay|DingTalk|baiduboxapp/i.test(ua);
    // 纯血鸿蒙 NEXT 的 UA 特征：OpenHarmony / ArkWeb / OHOS。
    // 「Linux; Android 12; HarmonyOS; HMSCore」是兼容层，能装 APK，不能算进这里。
    var isHarmonyNext = /OpenHarmony|ArkWeb|OHOS|HarmonyOS[\s/]?[5-9]\b/i.test(ua);
    var mode = isHarmonyNext ? 'harmony' : (isIOS ? 'ios' : '');

    function eligible() {
        if (isNative || standalone() || state().off || !mode) return false;
        if (mode === 'ios') return isSafari && !isInApp;
        return true;   // 鸿蒙：内置浏览器也弹，文案里引导去系统浏览器
    }

    function standalone() {
        try {
            if (window.navigator.standalone === true) return true;
            if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
            if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return true;
        } catch (e) {}
        return false;
    }

    function state() {
        try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function save(patch) {
        try {
            var s = state();
            for (var k in patch) s[k] = patch[k];
            localStorage.setItem(KEY, JSON.stringify(s));
        } catch (e) {}
    }

    var STYLE = ''
        + '.brih-mask{position:fixed;inset:0;background:rgba(4,10,28,.55);opacity:0;transition:opacity .22s ease;z-index:9998}'
        + '.brih-mask.on{opacity:1}'
        + '.brih{position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#fff;color:#111c33;'
        + 'border-radius:20px 20px 0 0;padding:10px 18px calc(18px + env(safe-area-inset-bottom,0px));'
        + 'transform:translateY(110%);transition:transform .26s cubic-bezier(.22,.8,.28,1);'
        + 'box-shadow:0 -10px 34px rgba(10,20,40,.22);font-family:-apple-system,"PingFang SC",system-ui,sans-serif}'
        + '.brih.on{transform:translateY(0)}'
        + '.brih .grab{width:36px;height:4px;border-radius:2px;background:#dde2ea;margin:0 auto 14px}'
        + '.brih h3{margin:0 0 4px;font-size:16px;font-weight:600;letter-spacing:.01em}'
        + '.brih .sub{margin:0 0 14px;font-size:12.5px;color:#6b7688;line-height:1.5}'
        + '.brih .step{display:flex;gap:10px;align-items:flex-start;margin:0 0 11px}'
        + '.brih .step .n{flex:0 0 auto;width:20px;height:20px;border-radius:50%;background:#eaf1fd;color:#1a5fd0;'
        + 'font-size:11.5px;font-weight:600;display:grid;place-items:center;margin-top:1px}'
        + '.brih .step .t{font-size:13px;line-height:1.55;color:#2b3648}'
        + '.brih .step .t b{color:#0d1b3e}'
        + '.brih .kbd{display:inline-flex;align-items:center;gap:3px;border:1px solid #dbe3ef;background:#f7faff;'
        + 'border-radius:6px;padding:1px 6px;font-size:12px;color:#2b6fd8;vertical-align:1px}'
        + '.brih .inapp{display:none;font-size:12px;color:#c0392b;background:#fff5f3;border:1px solid #ffd9d2;'
        + 'border-radius:8px;padding:8px 10px;margin:0 0 10px;line-height:1.55;text-align:left}'
        + '.brih .foot{display:flex;align-items:center;justify-content:space-between;margin-top:6px}'
        + '.brih .later{font-size:13px;color:#8b94a6;padding:8px 4px}'
        + '.brih .go{font-size:13px;color:#c0392b;padding:8px 4px}'
        + '.brih-android{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));'
        + 'z-index:9997;background:#111c33;color:#fff;border-radius:14px;padding:12px 14px;display:flex;'
        + 'align-items:center;gap:10px;box-shadow:0 10px 28px rgba(10,20,40,.28);font-size:13px;'
        + 'transform:translateY(140%);transition:transform .26s ease}'
        + '.brih-android.on{transform:translateY(0)}'
        + '.brih-android .btn{margin-left:auto;background:#fff;color:#111c33;border:0;border-radius:9px;'
        + 'padding:7px 13px;font-size:12.5px;font-weight:600}';

    var mask, sheet, built = false;

    function build() {
        if (built) return;
        built = true;
        var i18nT = function (k) { return (window._i18n && window._i18n.t) ? window._i18n.t(k) : k; };

        var st = document.createElement('style');
        st.textContent = STYLE;
        document.head.appendChild(st);

        mask = document.createElement('div');
        mask.className = 'brih-mask';
        mask.addEventListener('click', hide);

        sheet = document.createElement('div');
        sheet.className = 'brih';
        sheet.innerHTML = ''
            + '<div class="grab"></div>'
            + '<h3></h3>'
            + '<p class="sub"></p>'
            + '<div class="step"><span class="n">1</span><span class="t"></span></div>'
            + '<div class="step"><span class="n">2</span><span class="t"></span></div>'
            + '<div class="step"><span class="n">3</span><span class="t"></span></div>'
            + '<div class="inapp"></div>'
            + '<div class="foot"><span class="later" id="brihLater"></span>'
            + '<span class="go" id="brihGuide"></span></div>';

        document.body.appendChild(mask);
        document.body.appendChild(sheet);

        refreshI18n();

        sheet.querySelector('#brihLater').addEventListener('click', function () {
            save({ off: true, offAt: Date.now() });
            hide();
        });
        sheet.querySelector('#brihGuide').addEventListener('click', function () {
            location.href = 'install.html';
        });
    }

    var shown = false;
    function show() {
        if (deferred || shown || !eligible()) return;   // 有系统安装条时不重复弹手动引导
        build();
        shown = true;
        requestAnimationFrame(function () {
            mask.classList.add('on');
            sheet.classList.add('on');
        });
        save({ shownAt: Date.now() });
    }

    function hide() {
        if (!built) return;
        mask.classList.remove('on');
        sheet.classList.remove('on');
    }

    // ---------- 触发时机 ----------
    function armTriggers() {
        if (isNative) return;   // APK / iOS App 内不弹网页安装引导
        var s = state();
        var visits = (s.visits || 0) + 1;
        save({ visits: visits });

        // 1) 第二次访问：进站 9 秒后弹
        if (visits >= 2) {
            setTimeout(show, 9000);
        }

        // 2) 首次成功播放后 8 秒弹（此时用户已经确认产品有用）
        var audio = document.getElementById('audioPlayer');
        if (audio && !audio.__brihHooked) {
            audio.__brihHooked = true;
            var onPlay = function () {
                if (s.shownAt) return;
                setTimeout(show, 8000);
            };
            audio.addEventListener('playing', onPlay, { once: true });
        }
    }

    // ---------- 安卓原生安装 ----------
    var deferred = null;
    window.addEventListener('beforeinstallprompt', function (e) {
        e.preventDefault();
        deferred = e;
        if (isNative || state().off || standalone()) return;
        var bar = document.createElement('div');
        bar.className = 'brih-android';
        bar.innerHTML = '<span></span><button class="btn"></button>';
        document.body.appendChild(bar);
        requestAnimationFrame(function () { bar.classList.add('on'); });
        bar.querySelector('.btn').addEventListener('click', function () {
            bar.classList.remove('on');
            if (deferred) { deferred.prompt(); deferred = null; }
        });
        refreshI18n();
    });

    // ---------- i18n ----------
    function refreshI18n() {
        if (!built) return;
        var i18nT = function (k) { return (window._i18n && window._i18n.t) ? window._i18n.t(k) : k; };
        var h = mode === 'harmony'
            ? { title: 'installHarmonyTitle', sub: 'installHarmonySub',
                steps: ['installHarmonyStep1', 'installHarmonyStep2', 'installHarmonyStep3'] }
            : { title: 'installIosTitle', sub: 'installIosSub',
                steps: ['installIosStep1', 'installIosStep2', 'installIosStep3'] };
        sheet.querySelector('h3').textContent = i18nT(h.title);
        sheet.querySelector('.sub').textContent = i18nT(h.sub);
        for (var i = 0; i < 3; i++) { sheet.querySelectorAll('.step .t')[i].textContent = i18nT(h.steps[i]); }
        var inapp = sheet.querySelector('.inapp');
        if (isInApp) {
            inapp.textContent = i18nT('installInAppHint');
            inapp.style.display = 'block';
        } else {
            inapp.style.display = 'none';
        }
        sheet.querySelector('.later').textContent = i18nT('installLater');
        sheet.querySelector('.go').textContent = i18nT('installGuide');
        var bar = document.querySelector('.brih-android');
        if (bar) {
            bar.querySelector('span').textContent = i18nT(mode === 'harmony' ? 'installHarmonySub' : 'installAndroidSub');
            bar.querySelector('.btn').textContent = i18nT('installAndroidBtn');
        }
    }

    window.eventBus = window.eventBus || { on: function () { } };
    window.eventBus.on('language-changed', refreshI18n);

    window.addEventListener('appinstalled', function () {
        save({ off: true, installedAt: Date.now() });
    });

    window.BRInstallHint = {
        show: show,
        hide: hide,
        reset: function () { save({ off: false, shownAt: 0 }); },
        get installed() { return standalone(); }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', armTriggers);
    } else {
        armTriggers();
    }
})();
