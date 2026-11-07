# Theme & Design Tokens (radio-pwa / 寰宇听风)

PWA 静态站（无框架）；主题 = CSS 变量。品牌主色 #b0472f（陶土红），10 色主题运行时覆盖 --primary（default 免费，其余 9 色 VIP）。
字体缩放 --font-scale（用户档位 0.9~1.3，默认 1.0）。暗色 = html.br-dark-mode 覆盖块。

## 1. Compact token summary
- primary: #b0472f；warm gray 阶 gray-100 #f9f7f4 → gray-900 #211d19
- radius: sm 8 / md 12 / lg 16 / full
- shadows: sm/md/lg 三档（暖色 rgba(24,20,18,…)）
- glass: --glass-bg rgba(255,252,248,.72) + blur(20px)
- font scale: 2xs 11 → 24 24px + display clamp

## 2. Raw tokens
```css
        :root {
            color-scheme: light dark;
            --primary: #b0472f;
            --primary-rgb: 176,71,47;
            --primary-dark: #8f3722;
            --primary-light: #d9806d;
            --primary-lightest: #f3d8d1;
            --brand-red: #e53e3e;
            --brand-red-rgb: 229,62,62;
            --brand-soft: rgba(229,62,62,0.15);
            --brand-border: rgba(229,62,62,0.3);
            --brand-glow: rgba(229,62,62,0.4);
            --warning: #ffd700;
            --warning-light: #fff3b2;
            --success: #43e97b;
            --success-light: #a8ff78;
            --danger: #e74c3c;
            --dark: #061830;
            --dark-light: #0d2240;
            --gray-100: #f9f7f4;
            --gray-200: #edeae4;
            --gray-300: #dcd7cf;
            --gray-400: #c2bab0;
            --gray-500: #a29a90;
            --gray-600: #6f675e;
            --gray-700: #4c463f;
            --gray-800: #35302b;
            --gray-900: #211d19;
            /* 表面体系：卡片白面 + 暖灰描边（暗色模式在下方媒体查询里换深表面）
               2026-11-07 P1：中性灰全部换暖灰（2–3% 棕相），与品牌陶土/秋香暖色协调 */
            --surface: #ffffff;
            --surface-border: rgba(0, 0, 0, 0.06);
            /* 分层暖阴影：短距贴地一层 + 长距扩散一层；暖黑(24,20,18)呼应品牌橙 */
            --shadow-sm: 0 1px 2px rgba(24,20,18,0.05), 0 1px 3px rgba(24,20,18,0.08);
            --shadow-md: 0 2px 4px rgba(24,20,18,0.05), 0 8px 20px rgba(24,20,18,0.10);
            --shadow-lg: 0 4px 8px rgba(24,20,18,0.04), 0 16px 40px rgba(24,20,18,0.14);
            --radius-sm: 8px;
            --radius-md: 12px;
            --radius-lg: 16px;
            --radius-full: 9999px;
            /* ===== 质感增强 token（推荐页高级感改造）===== */
            --accent: #c15f3c;
            --on-glass-accent: #f0b184;
            --card-surface: #ffffff;
            --card-border: rgba(20,14,10,0.07);
            --primary-soft: #e69a83;
            --primary-warm: #d9755c;
            --ios-blue: #007aff;
            --modal-bg: rgba(255, 255, 255, 0.82);
            --modal-border: rgba(0, 0, 0, 0.08);
            /* P1 玻璃语言（P3 纯收听模式 / 头部磨砂复用；暗色块内覆盖） */
            --glass-bg: rgba(255, 252, 248, 0.72);
            --glass-border: rgba(20, 14, 10, 0.08);
            --glass-blur: saturate(170%) blur(20px);
            /* ============ 语义化字体阶梯（Dynamic Type / 原则15）============
               基准 html{font-size:16px}（见下方正文），rem 在默认下与 px 像素级等价；
               开启系统大字体时整体等比放大，替代散落 px，便于主题与无障碍。
               --font-scale：用户自选文字大小档位（极小.9/标准1/大1.1/更大1.2/特大1.3），
               由「我的→文字大小」写 localStorage(brFontScale) 并 setProperty('--font-scale')，
               全站 274 处 var(--font-*) 引用一次性生效；内联 px 字号不缩放（输入类另有 16px 防缩放规则）。 */
            --font-scale: 1.0;    /* 2026-11-07 P1：默认 1.0（用户拍板）；「我的→文字大小」显式档位仍优先 */
            --font-2xs: calc(0.6875rem * var(--font-scale));  /* 11px */
            --font-xs:  calc(0.75rem  * var(--font-scale));    /* 12px */
            --font-sm:  calc(0.8125rem * var(--font-scale));  /* 13px */
            --font-md:  calc(0.875rem * var(--font-scale));   /* 14px */
            --font-15:  calc(0.9375rem * var(--font-scale));  /* 15px */
            --font-base: calc(1rem * var(--font-scale));      /* 16px */
            --font-17:  calc(1.0625rem * var(--font-scale));  /* 17px */
            --font-18:  calc(1.125rem * var(--font-scale));   /* 18px */
            --font-lg:  calc(1.1875rem * var(--font-scale));  /* 19px */
            --font-20:  calc(1.25rem * var(--font-scale));    /* 20px */
            --font-22:  calc(1.375rem * var(--font-scale));   /* 22px */
            --font-24:  calc(1.5rem * var(--font-scale));     /* 24px */
            --font-display: calc(clamp(1.05rem, 4.5vw, 1.35rem) * var(--font-scale)); /* 大标题自适应 */
            --font-8: calc(0.5rem * var(--font-scale));     /* 8px */
            --font-9: calc(0.5625rem * var(--font-scale));     /* 9px */
            --font-10: calc(0.625rem * var(--font-scale));    /* 10px */
            --font-11: calc(0.6875rem * var(--font-scale));   /* 11px */
            --font-12: calc(0.75rem * var(--font-scale));     /* 12px */
            --font-13: calc(0.8125rem * var(--font-scale));   /* 13px */
            --font-14: calc(0.875rem * var(--font-scale));    /* 14px */
            --font-28: calc(1.75rem * var(--font-scale));     /* 28px */
            --font-48: calc(3rem * var(--font-scale));     /* 48px */
        }

html.br-dark-mode {
            --dark: #0d0b0a;
            --dark-light: #171310;
            --gray-100: #0f0d0b;
            --gray-200: #171310;
            --gray-300: #201b17;
            --gray-400: #2a2420;
            --gray-500: #57504a;
            --gray-600: #96908a;
            --gray-700: #d6d2ce;
            --gray-800: #f1efec;
            --gray-900: #ffffff;
            --brand-red: #e53e3e;
            --brand-soft: rgba(229,62,62,0.15);
            --brand-border: rgba(229,62,62,0.3);
            --brand-glow: rgba(229,62,62,0.4);
        }
```

## 3. Key component CSS（卡片/磁贴/气泡/迷你栏节选）
```css

        .station-card {
            flex-shrink: 0;
            min-width: 0;
            width: 100%;
            box-sizing: border-box;
            overflow: hidden;
            padding: 10px 6px;
            background: var(--surface, var(--gray-100));
            border: 1px solid var(--surface-border, transparent);
            border-radius: 12px;
            cursor: pointer;
            /* P1：贴地层轻阴影，与 recommend-card 卡片语言对齐 */
            box-shadow: var(--shadow-sm);
            transition: background 0.2s ease, transform 0.15s ease, box-shadow 0.2s ease;
            text-align: center;
            outline: none;
            position: relative;
            -webkit-appearance: none;
            appearance: none;
        }


            .recommend-card {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.07);
                border-radius: 12px;
                padding: 12px 14px;
                transition: all 0.2s ease;
            }
            .recommend-card:hover {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.12);
                transform: translateY(-1px);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }
            .recommend-card-icon {
                background: var(--gray-300);
                border-radius: 8px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 20px;
            }
            .recommend-card-name {
                color: var(--gray-800);
                font-size: var(--font-14);
                font-weight: 600;
                line-height: 1.4;
            }
            .recommend-card-meta {
                color: var(--gray-600);
                font-size: var(--font-11);
                display: flex;
                align-items: center;
                gap: 6px;
            }
            .recommend-card.favorited .recommend-card-dot::before {
                color: #e53e3e;
                text-shadow: 0 0 8px rgba(229,62,62,0.5);
            }

            /* 分类卡片 */
            .category-card {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.07);
                border-radius: 12px;
                padding: 12px 14px;
                transition: all 0.2s ease;
            }
            .category-card:hover {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.12);
                transform: translateY(-1px);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }
            .category-card-icon {
                width: 40px;
                height: 40px;
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
                flex-shrink: 0;
            }
            .category-card-name {
                color: var(--gray-800);
                font-size: var(--font-14);
                font-weight: 600;
                line-height: 1.4;
            }
            .category-card-meta {
                color: var(--gray-600);
                font-size: var(--font-11);
            }
            .category-card.favorited .category-card-dot::before {
                color: #e53e3e;
                text-shadow: 0 0 8px rgba(229,62,62,0.5);
            }

            /* 搜索结果显示项 */
            .search-result-item {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.07);
                border-radius: 12px;
                padding: 12px 14px;
                transition: all 0.2s ease;
            }
            .search-result-item:hover {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.12);
                transform: translateX(2px);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }
            .search-result-item:active {
                background: var(--gray-300);
            }
            .search-result-icon {
                background: var(--gray-300);
                border-radius: 8px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
            }
            .search-result-name {
                color: var(--gray-800);
                font-size: var(--font-14);
                font-weight: 600;
                line-height: 1.4;
            }
            .search-result-meta {
                color: var(--gray-600);
                font-size: var(--font-11);
            }

            /* 筛选按钮 */
            .filter-btn {
                background: var(--gray-300);
                color: var(--gray-700);
                border-color: rgba(255,255,255,0.07);
            }
            .filter-btn:hover {
                background: var(--gray-400);
            }
            .filter-btn.active {
                background: var(--brand-red);
                color: white;
                box-shadow: 0 2px 8px rgba(229,62,62,0.4);
            }

            /* 筛选芯片（搜素页） */
            .chip {
                padding: 6px 12px;
                border-radius: 20px;
                font-size: var(--font-12);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }
            .chip:hover {
                border-color: rgba(255,255,255,0.15);
            }
            .chip.active {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }

            /* 搜索框 */
            .explore-input {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.07);
                color: var(--gray-800);
                border-radius: 10px;
                padding: 10px 14px;
                font-size: var(--font-13);
            }
            .explore-input:focus {
                background: var(--gray-200);
                border-color: var(--brand-red);
                box-shadow: 0 0 0 3px rgba(229,62,62,0.15);
            }

            /* 语音搜索按钮 */
            .btn-voice {
                padding: 10px 16px;
                border-radius: 9999px;
                background: var(--brand-red);
                color: #fff;
                font-size: var(--font-13);
                font-weight: 600;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                cursor: pointer;
                transition: all 0.2s ease;
                margin-top: 8px;
            }
            .btn-voice:hover {
                background: #c53030;
                box-shadow: 0 4px 12px rgba(229,62,62,0.4);
            }
            .btn-voice:active {
                transform: scale(0.97);
            }
            .btn-voice .voice-icon {
                font-size: 16px;
            }

            /* 探索选择器（下拉框） */
            .explore-section {
                background: transparent;
            }
            .explore-picker {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.12);
                border-radius: 12px;
                width: 100%;
                max-height: 320px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                -webkit-overflow-scrolling: touch;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4);
            }
            .explore-picker-header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 10px 12px;
                border-bottom: 1px solid rgba(255,255,255,0.07);
                font-size: var(--font-base);
                font-weight: 600;
                color: var(--gray-800);
                flex-shrink: 0;
            }
            .explore-picker-search {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.07);
                color: var(--gray-800);
                border-radius: 8px;
                padding: 6px 10px;
                font-size: var(--font-12);
                outline: none;
            }
            .explore-picker-search:focus {
                background: var(--gray-200);
                border-color: var(--brand-red);
            }
            .explore-picker-close {
                border: none;
                background: none;
                font-size: var(--font-base);
                cursor: pointer;
                color: var(--gray-500);
                padding: 2px;
                flex-shrink: 0;
            }
            .explore-picker-list {
                overflow-y: visible;
                flex: 1;
            }
            .explore-picker-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 12px;
                cursor: pointer;
                border-bottom: 0.5px solid rgba(255,255,255,0.07);
                transition: background 0.15s;
                border-radius: 6px;
            }
            .explore-picker-item:last-child {
                border-bottom: none;
            }
            .explore-picker-item:hover {
                background: var(--gray-300);
            }
            .explore-picker-item-active {
                background: rgba(var(--brand-rgb), 0.15);
            }
            .explore-picker-item-active .explore-picker-name {
                color: var(--brand-red);
                font-weight: 600;
            }
            .explore-picker-name {
                font-size: var(--font-13);
                color: var(--gray-800);
            }
            .explore-picker-count {
                font-size: var(--font-11);
                color: var(--gray-500);
            }
            .explore-picker-empty {
                padding: 24px 12px;
                text-align: center;
                color: var(--gray-500);
                font-size: var(--font-13);
            }

            /* 按钮组（搜索|智能搜索|重置） */
            .btn-row {
                display: flex;
                gap: 8px;
                margin-top: 12px;
            }
            .btn-row .btn {
                flex: 1;
                padding: 10px 16px;
                border-radius: 10px;
                border: none;
                font-size: var(--font-13);
                font-weight: 600;
                cursor: pointer;
                transition: all 0.2s ease;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
            }
            .btn-row .btn:active {
                transform: scale(0.97);
            }
            .btn-search {
                background: var(--gray-800);
                color: var(--gray-800);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-search:hover {
                background: var(--gray-700);
                border-color: rgba(255,255,255,0.15);
            }
            .btn-smart {
                background: var(--gray-600);
                color: var(--gray-800);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-smart:hover {
                background: var(--gray-500);
                border-color: rgba(255,255,255,0.15);
            }
            .btn-reset {
                background: var(--gray-300);
                color: var(--gray-600);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-reset:hover {
                background: var(--gray-400);
                color: var(--gray-800);
            }
            .btn-voice-line {
                display: flex;
                justify-content: center;
                margin-top: 8px;
            }

            /* 探索选择器底部操作栏 */
            .explore-picker-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 12px;
                border-top: 1px solid rgba(255,255,255,0.07);
                background: var(--gray-100);
                flex-shrink: 0;
            }
            .explore-picker-pills {
                display: flex;
                gap: 6px;
            }
            .explore-picker-pill {
                padding: 4px 10px;
                border-radius: 8px;
                font-size: var(--font-11);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .explore-picker-pill:hover {
                border-color: rgba(255,255,255,0.15);
            }
            .explore-picker-pill.active {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }
            .explore-picker-actions {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .explore-picker-action-btn {
                padding: 6px 12px;
                border-radius: 8px;
                font-size: var(--font-12);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .explore-picker-action-btn:hover {
                background: var(--gray-400);
                color: var(--gray-800);
            }
            .explore-picker-action-btn.primary {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }
            .explore-picker-action-btn.primary:hover {
                background: #c53030;
            }
            .explore-picker-collection {
                display: flex;
                align-items: center;
                gap: 4px;
                font-size: var(--font-12);
                color: var(--gray-500);
                flex-shrink: 0;
            }
            .explore-picker-collection-icon {
                font-size: 14px;
            }

            /* 国家标签 */
            .country-tag {
                background: rgba(229,62,62,0.2);
                color: #ff8a8a;
                padding: 4px 10px;
                border-radius: 16px;
                font-size: var(--font-11);
                font-weight: 500;
                display: inline-flex;
                align-items: center;
                gap: 4px;
                border: 1px solid rgba(229,62,62,0.3);
            }

            /* 国家标签 */
            .country-tag {
                background: rgba(229,62,62,0.2);
                color: #ff8a8a;
            }

            /* 语速徽标 */
            .speech-rate-badge.fast {
                background: rgba(229,62,62,0.15);
                color: #ff8a8a;
            }
            .speech-rate-badge.slow {
                background: rgba(52,211,153,0.15);
                color: #34d399;
            }
            .speech-rate-badge.medium {
                background: rgba(251,191,36,0.15);
                color: #fbbf24;
            }

            .loading {
                color: var(--gray-600);
            }
            .error {
                background: rgba(231,76,60,0.15);
                color: #f87171;
            }
            .skeleton-item {
                background: var(--gray-300);
            }
            .skeleton-icon, .skeleton-line {
                background: var(--gray-400);
            }

            /* 栏目标题 */
            .section-head {
                color: var(--gray-800);
            }
            .section-head .subtitle {
                color: var(--gray-500);
            }
            .section-head .more,
            .section-head .arrow {
                color: var(--gray-500);
            }
        }


            .category-card {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.07);
                border-radius: 12px;
                padding: 12px 14px;
                transition: all 0.2s ease;
            }
            .category-card:hover {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.12);
                transform: translateY(-1px);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }
            .category-card-icon {
                width: 40px;
                height: 40px;
                border-radius: 10px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
                flex-shrink: 0;
            }
            .category-card-name {
                color: var(--gray-800);
                font-size: var(--font-14);
                font-weight: 600;
                line-height: 1.4;
            }
            .category-card-meta {
                color: var(--gray-600);
                font-size: var(--font-11);
            }
            .category-card.favorited .category-card-dot::before {
                color: #e53e3e;
                text-shadow: 0 0 8px rgba(229,62,62,0.5);
            }

            /* 搜索结果显示项 */
            .search-result-item {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.07);
                border-radius: 12px;
                padding: 12px 14px;
                transition: all 0.2s ease;
            }
            .search-result-item:hover {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.12);
                transform: translateX(2px);
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            }
            .search-result-item:active {
                background: var(--gray-300);
            }
            .search-result-icon {
                background: var(--gray-300);
                border-radius: 8px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
            }
            .search-result-name {
                color: var(--gray-800);
                font-size: var(--font-14);
                font-weight: 600;
                line-height: 1.4;
            }
            .search-result-meta {
                color: var(--gray-600);
                font-size: var(--font-11);
            }

            /* 筛选按钮 */
            .filter-btn {
                background: var(--gray-300);
                color: var(--gray-700);
                border-color: rgba(255,255,255,0.07);
            }
            .filter-btn:hover {
                background: var(--gray-400);
            }
            .filter-btn.active {
                background: var(--brand-red);
                color: white;
                box-shadow: 0 2px 8px rgba(229,62,62,0.4);
            }

            /* 筛选芯片（搜素页） */
            .chip {
                padding: 6px 12px;
                border-radius: 20px;
                font-size: var(--font-12);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }
            .chip:hover {
                border-color: rgba(255,255,255,0.15);
            }
            .chip.active {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }

            /* 搜索框 */
            .explore-input {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.07);
                color: var(--gray-800);
                border-radius: 10px;
                padding: 10px 14px;
                font-size: var(--font-13);
            }
            .explore-input:focus {
                background: var(--gray-200);
                border-color: var(--brand-red);
                box-shadow: 0 0 0 3px rgba(229,62,62,0.15);
            }

            /* 语音搜索按钮 */
            .btn-voice {
                padding: 10px 16px;
                border-radius: 9999px;
                background: var(--brand-red);
                color: #fff;
                font-size: var(--font-13);
                font-weight: 600;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                cursor: pointer;
                transition: all 0.2s ease;
                margin-top: 8px;
            }
            .btn-voice:hover {
                background: #c53030;
                box-shadow: 0 4px 12px rgba(229,62,62,0.4);
            }
            .btn-voice:active {
                transform: scale(0.97);
            }
            .btn-voice .voice-icon {
                font-size: 16px;
            }

            /* 探索选择器（下拉框） */
            .explore-section {
                background: transparent;
            }
            .explore-picker {
                background: var(--gray-200);
                border: 1px solid rgba(255,255,255,0.12);
                border-radius: 12px;
                width: 100%;
                max-height: 320px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                -webkit-overflow-scrolling: touch;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4);
            }
            .explore-picker-header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 10px 12px;
                border-bottom: 1px solid rgba(255,255,255,0.07);
                font-size: var(--font-base);
                font-weight: 600;
                color: var(--gray-800);
                flex-shrink: 0;
            }
            .explore-picker-search {
                background: var(--gray-300);
                border-color: rgba(255,255,255,0.07);
                color: var(--gray-800);
                border-radius: 8px;
                padding: 6px 10px;
                font-size: var(--font-12);
                outline: none;
            }
            .explore-picker-search:focus {
                background: var(--gray-200);
                border-color: var(--brand-red);
            }
            .explore-picker-close {
                border: none;
                background: none;
                font-size: var(--font-base);
                cursor: pointer;
                color: var(--gray-500);
                padding: 2px;
                flex-shrink: 0;
            }
            .explore-picker-list {
                overflow-y: visible;
                flex: 1;
            }
            .explore-picker-item {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 12px;
                cursor: pointer;
                border-bottom: 0.5px solid rgba(255,255,255,0.07);
                transition: background 0.15s;
                border-radius: 6px;
            }
            .explore-picker-item:last-child {
                border-bottom: none;
            }
            .explore-picker-item:hover {
                background: var(--gray-300);
            }
            .explore-picker-item-active {
                background: rgba(var(--brand-rgb), 0.15);
            }
            .explore-picker-item-active .explore-picker-name {
                color: var(--brand-red);
                font-weight: 600;
            }
            .explore-picker-name {
                font-size: var(--font-13);
                color: var(--gray-800);
            }
            .explore-picker-count {
                font-size: var(--font-11);
                color: var(--gray-500);
            }
            .explore-picker-empty {
                padding: 24px 12px;
                text-align: center;
                color: var(--gray-500);
                font-size: var(--font-13);
            }

            /* 按钮组（搜索|智能搜索|重置） */
            .btn-row {
                display: flex;
                gap: 8px;
                margin-top: 12px;
            }
            .btn-row .btn {
                flex: 1;
                padding: 10px 16px;
                border-radius: 10px;
                border: none;
                font-size: var(--font-13);
                font-weight: 600;
                cursor: pointer;
                transition: all 0.2s ease;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
            }
            .btn-row .btn:active {
                transform: scale(0.97);
            }
            .btn-search {
                background: var(--gray-800);
                color: var(--gray-800);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-search:hover {
                background: var(--gray-700);
                border-color: rgba(255,255,255,0.15);
            }
            .btn-smart {
                background: var(--gray-600);
                color: var(--gray-800);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-smart:hover {
                background: var(--gray-500);
                border-color: rgba(255,255,255,0.15);
            }
            .btn-reset {
                background: var(--gray-300);
                color: var(--gray-600);
                border: 1px solid rgba(255,255,255,0.07);
            }
            .btn-reset:hover {
                background: var(--gray-400);
                color: var(--gray-800);
            }
            .btn-voice-line {
                display: flex;
                justify-content: center;
                margin-top: 8px;
            }

            /* 探索选择器底部操作栏 */
            .explore-picker-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 10px 12px;
                border-top: 1px solid rgba(255,255,255,0.07);
                background: var(--gray-100);
                flex-shrink: 0;
            }
            .explore-picker-pills {
                display: flex;
                gap: 6px;
            }
            .explore-picker-pill {
                padding: 4px 10px;
                border-radius: 8px;
                font-size: var(--font-11);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .explore-picker-pill:hover {
                border-color: rgba(255,255,255,0.15);
            }
            .explore-picker-pill.active {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }
            .explore-picker-actions {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .explore-picker-action-btn {
                padding: 6px 12px;
                border-radius: 8px;
                font-size: var(--font-12);
                font-weight: 500;
                background: var(--gray-300);
                border: 1px solid rgba(255,255,255,0.07);
                color: var(--gray-600);
                cursor: pointer;
                transition: all 0.2s ease;
            }
            .explore-picker-action-btn:hover {
                background: var(--gray-400);
                color: var(--gray-800);
            }
            .explore-picker-action-btn.primary {
                background: var(--brand-red);
                border-color: var(--brand-red);
                color: #fff;
                box-shadow: 0 2px 8px rgba(229,62,62,0.3);
            }
            .explore-picker-action-btn.primary:hover {
                background: #c53030;
            }
            .explore-picker-collection {
                display: flex;
                align-items: center;
                gap: 4px;
                font-size: var(--font-12);
                color: var(--gray-500);
                flex-shrink: 0;
            }
            .explore-picker-collection-icon {
                font-size: 14px;
            }

            /* 国家标签 */
            .country-tag {
                background: rgba(229,62,62,0.2);
                color: #ff8a8a;
                padding: 4px 10px;
                border-radius: 16px;
                font-size: var(--font-11);
                font-weight: 500;
                display: inline-flex;
                align-items: center;
                gap: 4px;
                border: 1px solid rgba(229,62,62,0.3);
            }

            /* 国家标签 */
            .country-tag {
                background: rgba(229,62,62,0.2);
                color: #ff8a8a;
            }

            /* 语速徽标 */
            .speech-rate-badge.fast {
                background: rgba(229,62,62,0.15);
                color: #ff8a8a;
            }
            .speech-rate-badge.slow {
                background: rgba(52,211,153,0.15);
                color: #34d399;
            }
            .speech-rate-badge.medium {
                background: rgba(251,191,36,0.15);
                color: #fbbf24;
            }

            .loading {
                color: var(--gray-600);
            }
            .error {
                background: rgba(231,76,60,0.15);
                color: #f87171;
            }
            .skeleton-item {
                background: var(--gray-300);
            }
            .skeleton-icon, .skeleton-line {
                background: var(--gray-400);
            }

            /* 栏目标题 */
            .section-head {
                color: var(--gray-800);
            }
            .section-head .subtitle {
                color: var(--gray-500);
            }
            .section-head .more,
            .section-head .arrow {
                color: var(--gray-500);
            }
        }


        .mine-card {
            background: var(--card-surface);
            border: 1px solid var(--card-border);
            border-radius: 16px;
            box-shadow: var(--shadow-sm);
            margin-bottom: 12px;
            overflow: hidden;
        }


        .spp {
            position: fixed;
            left: 0; right: 0; bottom: 0;
            top: 0;
            background: #ffffff;
            color: #1a1a1a;
            border-radius: 0;
            box-shadow: none;
            z-index: 9800;
            transform: translateY(100%);
            transition: transform 0.32s cubic-bezier(.22,.61,.36,1);
            display: flex;
            flex-direction: column;
            overflow: hidden;
            -webkit-overflow-scrolling: touch;
        }
```
