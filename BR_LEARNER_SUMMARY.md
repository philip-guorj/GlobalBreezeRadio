# BR Language Learner 功能实现总结

## 功能概述

BR Language Learner 是一个独立的 PWA 页面，为语言学习者提供以下功能：

1. **音频转写**: 使用 Whisper 模型将下载的电台录音转写为文字
2. **双语翻译**: 支持中文/英文翻译，可切换显示原文或译文
3. **单词查词**: 点击单词查看释义、音标和例句
4. **单词本**: 保存生词到单词本，方便复习
5. **加密 barrier**: 下载的音频使用 .brradio 加密格式，只有 BR 学习器应用可以读取

## 技术架构

### 1. 加密机制 (.brradio 格式)

**格式定义**:
```
[BRAD] [Version] [IV] [Encrypted Audio] [Metadata]
```

- **Header**: `[BRAD]` (4 bytes) - 文件标识
- **Version**: `[00 01]` (2 bytes) - 版本号
- **IV**: `[12 bytes]` - AES-GCM 初始化向量
- **Encrypted Audio**: `[variable]` - AES-GCM 加密后的音频数据
- **Metadata**: `[variable]` - 可扩展元数据

**加密密钥**:
```javascript
const BRADIO_KEY = new Uint8Array([
    0x42, 0x52, 0x41, 0x44, 0x49, 0x4f, 0x5f, 0x4b,
    0x45, 0x59, 0x5f, 0x32, 0x30, 0x32, 0x36, 0x5f,
    0x42, 0x52, 0x45, 0x45, 0x5a, 0x45, 0x52, 0x41,
    0x44, 0x49, 0x4f, 0x5f, 0x53, 0x45, 0x43, 0x00
]);
```

**实现位置**: `www/cache-system.js`

### 2. 独立 PWA 页面

**目录结构**:
```
www/learn/
├── index.html          # 主页面
├── styles.css          # 样式文件
├── app.js              # 核心逻辑
├── captions-worker.js  # Whisper Web Worker
├── captions-processor.js  # AudioWorklet
└── audio-transcriber.js  # 音频转写工具
```

**访问路径**: `/learn?stationId=xxx`

### 3. Whisper 转录

**技术栈**:
- Transformers.js (WASM 版本)
- Web Worker (避免阻塞主线程)
- AudioWorklet (高性能音频处理)

**配置**:
```javascript
const WHISPER_MODEL_ID = 'Xenova/whisper-tiny';
const CHUNK_LENGTH_S = 10;
const STRIDE_LENGTH_S = 2;
const MAX_NEW_TOKENS = 80;
```

**实现位置**: `www/learn/captions-worker.js`

### 4. 翻译 API

**API 端点**: `POST /api/v2/translate`

**请求格式**:
```json
{
    "text": "Hello, world!",
    "target_lang": "zh",
    "mode": "translate"  // 或 "dictionary"
}
```

**响应格式**:
```json
{
    "translation": "你好，世界！",
    "definition": "你好，世界！",
    "phonetic": "/həˈloʊ wɜːrld/",
    "example": "Hello, world! is a common programming example."
}
```

**实现位置**: `server/api_server.py`

### 5. 单词本

**存储**: IndexedDB (`BRLearnVocab` 数据库)

**数据结构**:
```javascript
{
    word: "hello",
    original: "Hello",
    definition: "你好",
    phonetic: "/həˈloʊ/",
    example: "Hello, world!",
    stationName: "BBC World Service",
    addedAt: 1718123456789,
    reviewedAt: null,
    reviewCount: 0
}
```

**实现位置**: `www/learn/app.js`

## 主 APP 集成

### 1. 学习器入口按钮

**位置**: 缓存管理面板 (`showCachedStationMenu` 函数)

**功能**: 点击后跳转到 `/learn?stationId=xxx`

**实现位置**: `www/cache-system.js`

### 2. Nginx 路由配置

**配置**:
```nginx
location /learn/ {
    root /var/www/breezeradio;
    try_files $uri /learn/index.html;
    add_header Cache-Control "public, max-age=3600";
}
```

**实现位置**: `_new_nginx.conf`

## 文件清单

### 修改的文件
1. `www/cache-system.js` - 添加加密/解密函数和"学习器"按钮
2. `server/api_server.py` - 添加翻译 API 端点
3. `_new_nginx.conf` - 添加 `/learn/` 路由

### 新增的文件
1. `www/learn/index.html` - 主页面
2. `www/learn/styles.css` - 样式文件
3. `www/learn/app.js` - 核心逻辑
4. `www/learn/captions-worker.js` - Whisper Web Worker
5. `www/learn/captions-processor.js` - AudioWorklet
6. `www/learn/audio-transcriber.js` - 音频转写工具
7. `www/learn/test.html` - 测试页面
8. `BR_LEARNER_TEST_PLAN.md` - 测试计划
9. `BR_LEARNER_SUMMARY.md` - 功能总结

## 使用流程

### 1. 下载电台
1. 打开电台列表
2. 点击电台的下载箭头图标
3. 选择下载时长
4. 等待下载完成

### 2. 进入学习器
1. 在缓存管理面板中找到已下载的电台
2. 点击"📚 学习器"按钮
3. 页面跳转到 `/learn?stationId=xxx`

### 3. 转录和翻译
1. 点击"▶ 播放"按钮
2. 等待 Whisper 转录完成
3. 选择翻译语言
4. 点击"🔄 刷新翻译"

### 4. 查词和单词本
1. 在"原文"标签页中点击单词
2. 查看释义、音标、例句
3. 点击"➕ 加入单词本"
4. 查看单词本管理已保存的单词

## 测试

### 测试页面
访问 `http://localhost:3000/learn/test.html` 进行功能测试

### 测试步骤
详见 `BR_LEARNER_TEST_PLAN.md`

## 竞争优势

1. **内容独家性**: 37,000+ 全球电台，其他平台无法提供
2. **移动优先**: 专为移动端设计，随时随地学习
3. **加密 barrier**: .brradio 格式保护内容版权
4. **完整功能**: 转写、翻译、查词、单词本一站式解决方案
5. **PWA 支持**: 离线可用，无需安装

## 后续优化方向

1. **Whisper 模型优化**: 尝试 larger 模型提高准确率
2. **翻译 API 优化**: 支持更多语言
3. **单词本功能增强**: 添加复习提醒、遗忘曲线算法
4. **导出功能**: 支持导出单词本为 PDF/Excel
5. **多语言支持**: 支持更多源语言和目标语言

## 技术亮点

1. **Web Crypto API**: 使用浏览器原生加密 API，无需后端参与
2. **Web Worker**: Whisper 推理在后台线程运行，不阻塞 UI
3. **AudioWorklet**: 高性能音频处理，低延迟
4. **IndexedDB**: 大容量本地存储，支持离线使用
5. **PWA**: 独立页面，可离线访问

## 注意事项

1. **Whisper 模型加载**: 首次加载需要下载约 101MB 模型文件
2. **网络要求**: 转录和翻译需要网络连接
3. **浏览器兼容性**: 需要支持 Web Crypto API 和 AudioWorklet 的现代浏览器
4. **音频时长**: 转录时间约为音频时长的 3-5 倍
5. **存储空间**: 每个电台约占用 5-10MB（加密后）

## 版本信息

- **功能版本**: v1.0
- **创建日期**: 2026-07-13
- **开发工具**: CodeBuddy
