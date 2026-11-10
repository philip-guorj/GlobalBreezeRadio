# 寰宇听风 · 暗色主题设计规范 v1.0

> 基于真实界面截图分析 · 保留品牌红色 #e53e3e · 沉浸式收听体验

---

## 一、色彩系统

### 1.1 背景色系

| 用途 | 色值 | Alpha | 说明 |
|------|------|-------|------|
| 页面底色 | `#08090a` | 100% | 最深层，营造沉浸感 |
| 卡片背景 | `#121316` | 100% | 内容容器 |
| 悬浮层 | `#1a1b1e` | 100% | hover/active 状态 |
| 输入框 | `#222328` | 100% | 搜索框、输入区域 |
| 分隔线 | `rgba(255,255,255,0.07)` | 7% | 微边界，替代实线 |
| 弱化边界 | `rgba(255,255,255,0.04)` | 4% | 极淡层次分隔 |

### 1.2 文字色系

| 用途 | 色值 | 对比度 |
|------|------|--------|
| 主文字 | `#f0f1f2` | 15.2:1 |
| 次要文字 | `#93979b` | 4.8:1 |
| 弱化文字 | `#52565b` | 2.4:1 |
| 禁用/占位 | `#3a3d42` | 1.6:1 |

### 1.3 功能色

| 用途 | 色值 | Alpha | 说明 |
|------|------|-------|------|
| **品牌红** | `#e53e3e` | 100% | 主强调色，选中态、C T A |
| 品牌浅 | `rgba(229,62,62,0.15)` | 15% | 背景高亮 |
| 品牌边框 | `rgba(229,62,62,0.3)` | 30% | 边框高亮 |
| 品牌发光 | `rgba(229,62,62,0.4)` | 40% | 按钮阴影 |
| 金琥珀 | `#c49a3c` | 100% | 选中态下划线、收藏星标 |
| 成功绿 | `#34d399` | 100% | 在线状态 |
| 成功浅 | `rgba(52,211,153,0.12)` | 12% | 成功背景 |
| 警告橙 | `#fbbf24` | 100% | 缓冲状态 |
| 危险红 | `#f87171` | 100% | 离线/错误 |

### 1.4 色板可视化

```
页面底色    ████ #08090a
卡片背景    ████ #121316
悬浮层      ████ #1a1b1e
输入框      ████ #222328
──────────────────────
主文字      ████ #f0f1f2
次要文字    ████ #93979b
弱化文字    ████ #52565b
──────────────────────
品牌红      ████ #e53e3e
金琥珀      ████ #c49a3c
成功绿      ████ #34d399
```

---

## 二、字体规范

### 2.1 字体族

```css
font-family: 'Inter', 'Noto Sans SC', -apple-system, BlinkMacSystemFont, sans-serif;
```

### 2.2 字号阶梯

| 层级 | 变量 | 像素值 | 字重 | 用途 |
|------|------|--------|------|------|
| Display | `--font-48` | 48px | 500 | 封面大标题 |
| H1 | `--font-28` | 28px | 500 | 页面标题 |
| H2 | `--font-24` | 24px | 500 | 区块标题 |
| H3 | `--font-20` | 20px | 500 | 卡片标题 |
| Body | `--font-base` | 16px | 400 | 正文 |
| Small | `--font-sm` | 13px | 400 | 辅助文字 |
| Caption | `--font-xs` | 12px | 400 | 标签、说明 |
| Micro | `--font-2xs` | 11px | 400 | 元数据 |

### 2.3 字间距

- 标题：`letter-spacing: -0.5px`（紧凑）
- 正文：`letter-spacing: 0`（正常）
- 标签：`letter-spacing: 0.5px`（宽松）
- 数字：`font-variant-numeric: tabular-nums`

---

## 三、组件规范

### 3.1 状态栏

```css
.status-bar {
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 8px 16px 4px;
}
```

### 3.2 App 标题栏

```css
.app-header {
  background: var(--bg);
  border-bottom: 1px solid var(--border-soft);
  padding: 8px 14px 10px;
}

.app-logo {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--brand);
  box-shadow: 0 2px 8px var(--brand-glow);
}
```

### 3.3 标签导航

```css
.tabs {
  display: flex;
  border-bottom: 1px solid var(--border);
}

.tab {
  flex: 1;
  text-align: center;
  padding: 10px 0;
  font-size: 14px;
  color: var(--text-muted);
  position: relative;
}

.tab.active {
  color: var(--text);
  border-bottom: 2.5px solid var(--brand);
  margin-bottom: -1px;
}
```

### 3.4 栏目标题

```css
.section-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 14px 14px 8px;
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
}

.section-head .icon {
  font-size: 16px;
}

.section-head .subtitle {
  font-size: 13px;
  font-weight: 400;
  color: var(--text-muted);
  margin-left: 2px;
}

.section-head .more {
  margin-left: auto;
  font-size: 13px;
  color: var(--text-muted);
  cursor: pointer;
}

.section-head .arrow {
  font-size: 16px;
  color: var(--text-muted);
  margin-left: auto;
}
```

### 3.5 电台卡片

```css
.station-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  transition: all 0.15s ease;
}

.station-card:hover {
  background: var(--surface-2);
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0,0,0,0.3);
}

.station-card.favorited .card-icon {
  border-color: var(--brand);
  box-shadow: 0 0 0 2px rgba(229,62,62,0.2);
}

.card-icon {
  width: 100%;
  padding-top: 100%;
  border-radius: 8px;
  background: linear-gradient(135deg, #2a2a2a, #1a1a1a);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
}
```

### 3.6 搜索框

```css
.search-input {
  width: 100%;
  padding: 9px 14px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--text);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s;
}

.search-input:focus {
  border-color: var(--brand);
}

.search-input::placeholder {
  color: var(--text-muted);
}
```

### 3.7 筛选芯片

```css
.chip {
  padding: 5px 11px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 500;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-sec);
  cursor: pointer;
  transition: all 0.15s;
}

.chip.active {
  background: var(--brand-soft);
  border-color: var(--brand-border);
  color: #ff8a8a;
}
```

### 3.8 语音搜索按钮

```css
.btn-voice {
  width: 100%;
  padding: 10px;
  border-radius: 9999px;
  background: var(--brand-soft);
  border: 1px solid var(--brand-border);
  color: #ff8a8a;
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: all 0.15s;
}

.btn-voice:hover {
  background: rgba(229,62,62,0.2);
  box-shadow: 0 4px 12px var(--brand-glow);
}
```

### 3.9 迷你播放器

```css
.mini-player {
  position: absolute;
  bottom: 50px;
  left: 0;
  right: 0;
  padding: 9px 12px;
  background: linear-gradient(to top, var(--surface), rgba(18,19,22,0.95));
  border-top: 1px solid var(--border);
  border-radius: 14px 14px 0 0;
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  gap: 9px;
}

.mp-icon {
  width: 32px;
  height: 32px;
  border-radius: 7px;
  background: var(--brand);
  box-shadow: 0 2px 10px var(--brand-glow);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
}
```

### 3.10 底部导航栏

```css
.nav-bar {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  padding: 7px 0 12px;
  background: rgba(8,9,10,0.95);
  border-top: 1px solid var(--border);
  backdrop-filter: blur(12px);
}

.nav-item {
  flex: 1;
  text-align: center;
  cursor: pointer;
}

.nav-icon {
  font-size: 19px;
  margin-bottom: 2px;
  display: block;
  transition: all 0.15s;
}

.nav-label {
  font-size: 10px;
  color: var(--text-muted);
  transition: all 0.15s;
}

.nav-item.active .nav-label {
  color: var(--brand);
}

.nav-item.active .nav-icon {
  color: var(--brand);
  transform: scale(1.1);
}
```

---

## 四、间距系统

### 4.1 基础单位

```css
:root {
  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
  --space-xl: 24px;
  --space-2xl: 32px;
  --space-3xl: 48px;
}
```

### 4.2 组件间距

| 组件 | 上边距 | 下边距 | 左边距 | 右边距 |
|------|--------|--------|--------|--------|
| 状态栏 | 8px | 4px | 16px | 16px |
| 标题栏 | 8px | 10px | 14px | 14px |
| Tab | 10px | 0 | 0 | 0 |
| 栏目标题 | 14px | 8px | 14px | 14px |
| 卡片网格 | 10px | 12px | 12px | 12px |
| 分类列表 | 4px | 0 | 12px | 12px |
| 搜索区 | 10px | 12px | 12px | 12px |
| 迷你播放器 | - | - | 12px | 12px |
| 底部导航 | 7px | 12px | 0 | 0 |

---

## 五、圆角规范

| 场景 | 圆角值 | 示例 |
|------|--------|------|
| 卡片 | 10px | 电台卡片 |
| 图标容器 | 8px | 电台 Logo |
| 按钮 | 9999px | 搜索按钮、语音搜索 |
| 输入框 | 10px | 搜索输入框 |
| 芯片 | 20px | 筛选条件 |
| 导航栏 | 14px | 迷你播放器顶部 |
| 手机框架 | 28px | 屏幕圆角 |

---

## 六、阴影与发光

### 6.1 卡片阴影

```css
/* 默认状态 */
box-shadow: 0 1px 3px rgba(0,0,0,0.2);

/* Hover 状态 */
box-shadow: 0 4px 12px rgba(0,0,0,0.3);

/* 收藏态 */
box-shadow: 0 0 0 2px rgba(229,62,62,0.2);
```

### 6.2 品牌发光

```css
/* Logo 发光 */
box-shadow: 0 2px 8px rgba(229,62,62,0.4);

/* 按钮发光 */
box-shadow: 0 4px 12px rgba(229,62,62,0.35);

/* 选中态发光 */
box-shadow: 0 0 0 3px rgba(229,62,62,0.15);
```

---

## 七、动效规范

### 7.1 过渡效果

```css
/* 通用过渡 */
transition: all 0.15s ease;

/* 仅颜色过渡 */
transition: color 0.15s, background 0.15s, border-color 0.15s;
```

### 7.2 按钮按压

```css
button:active {
  transform: scale(0.96);
  opacity: 0.9;
}
```

### 7.3 卡片悬浮

```css
.station-card:hover {
  transform: translateY(-2px);
  background: var(--surface-2);
}
```

### 7.4 导航激活

```css
.nav-item.active .nav-icon {
  transform: scale(1.1);
}
```

---

## 八、无障碍

### 8.1 对比度

- 主文字 vs 背景：≥ 15:1
- 次要文字 vs 背景：≥ 4.5:1
- 弱化文字 vs 背景：≥ 2.5:1

### 8.2 触摸目标

- 最小尺寸：44 × 44 px
- 按钮高度：≥ 40px
- 图标按钮：≥ 44px

### 8.3 减少动画

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}
```

---

## 九、实施建议

### 9.1 渐进式改造

1. **第一阶段**：替换背景色和文字色
2. **第二阶段**：调整卡片和按钮样式
3. **第三阶段**：添加阴影和发光效果
4. **第四阶段**：优化动效和过渡

### 9.2 兼容性处理

```css
/* 支持浅色和深色模式 */
:root {
  color-scheme: light dark;
}

/* 暗色模式媒体查询 */
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #08090a;
    --surface: #121316;
    /* ... */
  }
}
```

### 9.3 测试清单

- [ ] 所有文字对比度达标
- [ ] 触摸目标大小符合规范
- [ ] 动效在减少动画模式下禁用
- [ ] 深色模式切换流畅
- [ ] 真机视觉效果符合预期

---

## 十、附录

### A. 当前设计 vs 升级设计对比

| 元素 | 当前 | 升级 |
|------|------|------|
| 页面背景 | #ffffff | #08090c |
| 卡片背景 | #fff + #eee 边框 | #121316 + rgba 边界 |
| 品牌红 | #e53e3e | #e53e3e + glow |
| 金琥珀 | #c49a3c | #c49a3c（保留） |
| 语音搜索 | 蓝紫渐变 | 品牌红半透明 |
| 底部导航 | #fff 实线 | rgba + blur |
| 栏目标题 | 15px / 600 | 18px / 700 + 副标题 |

### B. 设计资源

- 字体：Inter + 思源黑体
- 图标：系统 emoji / SVG
- 截图来源：用户真实界面截图

---

**版本**: v1.0  
**日期**: 2026-10-31  
**状态**: 方案评审中
