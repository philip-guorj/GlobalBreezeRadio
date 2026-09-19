/**
 * PeekCarousel v1.1 —— 居中聚焦 · 无限循环跑马灯（机制同原型 _preview_c2_final.html）
 * 渲染 3 份副本，虚拟位 v 常驻中段 [N,2N)；位移 =(容器宽-卡宽)/2 - v*step；
 * 跨段先瞬移 ±N 归一化再动画走一步 → 永不触底。纯 DOM，无依赖。
 * v1.1 新增 animateTo(idx)：点击非焦点卡起播后，按最短路径一次过渡把该卡转到焦点中心。
 */
(function () {
    'use strict';
    // animMs 必须与 anim 里的 .35s 对齐：animateTo() 靠它判定过渡已结束，才能安全瞬移归位
    var DEF = { cardWidth: 144, gap: 8, threshold: 35, animMs: 350, anim: 'transform .35s cubic-bezier(.4,0,.2,1)' };
    function wrapIdx(i, n) { return ((i % n) + n) % n; }

    function create(opts) {
        if (!opts) return null;
        var container = opts.container, track = opts.track;
        if (!container || !track) return null;
        var CW = opts.cardWidth || DEF.cardWidth;
        var GAP = (opts.gap === undefined || opts.gap === null) ? DEF.gap : opts.gap;
        var STEP = CW + GAP;
        var THRESHOLD = opts.threshold || DEF.threshold;
        var prevEl = opts.prevEl || null, nextEl = opts.nextEl || null, numEl = opts.numEl || null;
        var N = 0, v = 0, alive = true, suppressUntil = 0, sx = 0, sy = 0, rafId = null, ro = null;
        var lastW = 0, lastActiveIdx = -1, dragging = false, axisLock = null;
        var normTimer = null;   // animateTo 的归位定时器：过渡未走完时不能归一化

        function centerOffset() { return Math.max(0, ((container.clientWidth || 0) - CW) / 2); }

        function applyActive() {
            if (!N) return;
            var cur = wrapIdx(v, N), kids = track.children, L = kids.length;
            // 3 份副本中同一 idx 各出现一次（idx / idx+N / idx+2N），必须同时带 .active——
            // 跨段瞬移 ±N 后可见的那一份会变。但只需翻转"上一张 + 新一张"共 6 个节点，
            // 原实现每次滑动遍历 3N 个节点（附近电台可达 270 张）会导致整棵 track 样式重算。
            if (lastActiveIdx !== -1 && lastActiveIdx !== cur) {
                for (var a = lastActiveIdx; a < L; a += N) {
                    if (kids[a]) kids[a].classList.remove('active');
                }
            }
            for (var b = cur; b < L; b += N) {
                var k = kids[b];
                if (k && !k.classList.contains('active')) k.classList.add('active');
            }
            lastActiveIdx = cur;
            if (numEl) numEl.textContent = String(cur + 1);
            if (typeof opts.onIndexChange === 'function') { try { opts.onIndexChange(cur); } catch (e) {} }
        }

        function setV(val, animate) {
            v = val;
            lastW = container.clientWidth || 0;
            track.style.transition = animate ? DEF.anim : 'none';
            track.style.transform = 'translateX(' + (centerOffset() - v * STEP) + 'px)';
            track.setAttribute('data-v', String(v));
            if (!animate) { void track.offsetWidth; }
            applyActive();
        }

        function move(dir) {
            if (!alive || N < 2) return;
            if (v + dir < N) { v = v + N; setV(v, false); }
            else if (v + dir >= 2 * N) { v = v - N; setV(v, false); }
            setV(v + dir, true);
        }

        // 最短路径转到第 idx 张：点击非焦点卡起播后，把这张卡迅速转进焦点中心。
        // 与 move() 的差异：不限一步，d 步一次性过渡走完（|d| ≤ N/2 保证方向最短）；
        // 过渡结束后 v 可能落在中段之外，但 v 与 N+wrapIdx(v,N) 的位移差恰好 N*STEP
        // （整整一份副本的宽度），逐像素等价，可直接瞬移归位，看不到跳变。
        function animateTo(idx) {
            if (!alive || N < 2) return;
            var d = wrapIdx(Number(idx) || 0, N) - wrapIdx(v, N);
            if (d > N / 2) d -= N;
            else if (d < -N / 2) d += N;
            if (!d) return;
            if (normTimer) { clearTimeout(normTimer); normTimer = null; }
            setV(v + d, true);
            normTimer = setTimeout(function () {
                normTimer = null;
                if (!alive || !N) return;
                var norm = N + wrapIdx(v, N);
                if (norm !== v) setV(norm, false);
            }, DEF.animMs + 40);
        }

        function reflow(force) {
            if (!alive || !N) return;
            var w = container.clientWidth || 0;
            if (!w) return;
            // 宽度没变就直接返回：移动端地址栏伸缩 / 旋转会高频触发 ResizeObserver，
            // 而 setV(v,false) 内含 void offsetWidth 强制同步布局，无谓触发会明显掉帧
            if (!force && w === lastW) return;
            setV(v, false);
        }

        function render(list) {
            var arr = Array.isArray(list) ? list : [];
            N = arr.length;
            if (!N) { track.innerHTML = ''; if (numEl) numEl.textContent = '0'; return; }
            var html = '';
            for (var i = 0; i < 3 * N; i++) { html += opts.renderCard(arr[i % N], i % N, i); }
            track.innerHTML = html;
            v = N;
            if (normTimer) { clearTimeout(normTimer); normTimer = null; }
            lastActiveIdx = -1;   // 节点已全部重建，激活缓存失效
            setV(v, false);
            if (typeof opts.afterRender === 'function') { try { opts.afterRender(track); } catch (e) {} }
            requestAnimationFrame(function () { if (alive) setV(v, false); });
        }

        function onPrev(e) { if (e && e.stopPropagation) e.stopPropagation(); move(-1); }
        function onNext(e) { if (e && e.stopPropagation) e.stopPropagation(); move(1); }

        function onTouchStart(e) {
            if (!e.touches || e.touches.length !== 1) return;
            sx = e.touches[0].clientX; sy = e.touches[0].clientY;
            dragging = false; axisLock = null; suppressUntil = 0;
        }

        // 跟手：x 轴锁定后实时位移，松手吸附最近一格（最多跨一格，不做惯性甩飞）
        function onTouchMove(e) {
            if (!alive || N < 2 || !e.touches || e.touches.length !== 1) return;
            var dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
            if (!axisLock) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;          // 死区：轻点/微抖不参与拖动
                axisLock = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
                if (axisLock === 'y') return;                              // 纵向手势让给页面滚动
                track.style.transition = 'none';                           // 进入跟手模式，关过渡
            }
            if (axisLock !== 'x') return;
            dragging = true;
            if (e.cancelable && e.preventDefault) e.preventDefault();
            var d = dx, lim = STEP;
            if (d > lim) d = lim + (d - lim) * 0.35;                       // 超出一格后橡皮筋阻尼
            else if (d < -lim) d = -lim + (d + lim) * 0.35;
            track.style.transform = 'translateX(' + (centerOffset() - v * STEP + d) + 'px)';
        }

        function onTouchEnd(e) {
            if (!e.changedTouches || !e.changedTouches.length) return;
            var dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
            if (dragging) {
                dragging = false; axisLock = null;
                suppressUntil = Date.now() + 400;
                if (e.stopPropagation) e.stopPropagation();   // 不冒泡到 document 的长按收藏判定
                var steps = Math.round(dx / STEP);
                if (steps > 1) steps = 1; else if (steps < -1) steps = -1;
                if (steps !== 0) move(-steps);
                else setV(v, true);                            // 未过半格 → 动画弹回原位
                return;
            }
            axisLock = null;
            if (Math.abs(dx) <= THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return;
            suppressUntil = Date.now() + 400;
            if (e.stopPropagation) e.stopPropagation();   // 不冒泡到 document 的长按收藏判定
            move(dx < 0 ? 1 : -1);
        }
        function onClickCapture(e) {
            if (Date.now() >= suppressUntil) return;
            e.stopPropagation();
            if (e.preventDefault) e.preventDefault();
        }
        function onResize() {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(function () { rafId = null; reflow(); });
        }
        function onOrient() { setTimeout(reflow, 120); }

        function destroy() {
            alive = false;
            if (normTimer) { clearTimeout(normTimer); normTimer = null; }
            if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
            container.removeEventListener('touchstart', onTouchStart);
            container.removeEventListener('touchmove', onTouchMove);
            container.removeEventListener('touchend', onTouchEnd);
            container.removeEventListener('click', onClickCapture, true);
            if (prevEl) prevEl.removeEventListener('click', onPrev);
            if (nextEl) nextEl.removeEventListener('click', onNext);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('orientationchange', onOrient);
            track.style.transition = 'none';
            track.style.transform = 'none';
        }

        container.addEventListener('touchstart', onTouchStart, { passive: true });
        // touchmove 需非 passive 才能在横向跟手时 preventDefault
        container.addEventListener('touchmove', onTouchMove, { passive: false });
        container.addEventListener('touchend', onTouchEnd, { passive: true });
        container.addEventListener('click', onClickCapture, true);
        if (prevEl) prevEl.addEventListener('click', onPrev);
        if (nextEl) nextEl.addEventListener('click', onNext);
        window.addEventListener('resize', onResize);
        window.addEventListener('orientationchange', onOrient);

        // 容器尺寸变化（折叠栏展开 / 页面切换 / 旋转）→ 重算居中位移
        if (typeof ResizeObserver === 'function') {
            try {
                ro = new ResizeObserver(function () {
                    if (container.clientWidth) reflow();
                });
                ro.observe(container);
            } catch (e) { ro = null; }
        }

        if (opts.items && opts.items.length) render(opts.items);

        return {
            render: render,
            next: function () { move(1); },
            prev: function () { move(-1); },
            reflow: reflow,
            /** 无动画跳到第 idx 张（0 基），越界自动取模（重挂载恢复视图用，不做动画） */
            goTo: function (idx) { if (alive && N) setV(N + wrapIdx(Number(idx) || 0, N), false); },
            /** 最短路径动画转到第 idx 张（0 基）：点击非焦点卡起播后把该卡转到焦点中心 */
            animateTo: animateTo,
            index: function () { return N ? wrapIdx(v, N) : -1; },
            total: function () { return N; },
            destroy: destroy
        };
    }

    window.PeekCarousel = { create: create, wrapIdx: wrapIdx, version: '1.1.0' };
})();
