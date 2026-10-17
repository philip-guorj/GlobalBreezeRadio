# BR Language Learner 测试计划

## Phase 7: 完整流程测试

### 测试环境
- 本地开发环境: `http://localhost:3000`
- 服务器环境: `https://www.breezeradio.com.cn`

### 测试步骤

#### 1. 下载电台 → .brradio 加密存储
**前置条件**: 电台列表正常显示
**测试步骤**:
1. 打开电台列表
2. 点击某个电台的下载箭头图标
3. 选择下载时长（如 5 分钟）
4. 等待下载完成

**预期结果**:
- 下载进度条正常显示
- 下载完成后显示"已下载"提示
- IndexedDB 中存储的 blob 类型为 `application/octet-stream`（加密后）
- 文件名包含 `.brradio` 后缀

**验证方法**:
```javascript
// 在浏览器控制台执行
const db = await openCacheDb();
const req = db.transaction('cache', 'readonly').objectStore('cache').getAll();
const result = await new Promise(resolve => req.onsuccess = () => resolve(req.result));
console.log(result);
```

#### 2. 点击"学习器"按钮 → 导航到 /learn?stationId=xxx
**前置条件**: 已下载至少一个电台
**测试步骤**:
1. 在缓存管理面板中找到已下载的电台
2. 点击"学习器"按钮（📚 学习器）

**预期结果**:
- 页面跳转到 `/learn?stationId=xxx`
- 显示电台名称、图标、时长、大小等信息
- 播放控制按钮正常显示

#### 3. 学习器解密音频
**前置条件**: 已进入学习器页面
**测试步骤**:
1. 观察页面加载过程
2. 检查控制台是否有错误

**预期结果**:
- IndexedDB 中的加密 blob 被正确解密
- 音频播放器可以正常加载
- 控制台无 CORS 错误或解密错误

**验证方法**:
```javascript
// 在学习器页面控制台执行
console.log('Audio blob:', window._audioBlob);
console.log('Blob type:', window._audioBlob.type);
```

#### 4. Whisper 转录
**前置条件**: 音频已解密
**测试步骤**:
1. 点击"▶ 播放"按钮
2. 观察转写状态显示
3. 等待转录完成

**预期结果**:
- 转写状态显示"转写中..."
- 进度条正常更新
- 转写完成后显示转写文本
- 控制台显示 Whisper 模型加载进度

**验证方法**:
```javascript
// 在学习器页面控制台执行
console.log('Transcription:', window._transcription);
```

#### 5. 翻译功能
**前置条件**: 已完成转录
**测试步骤**:
1. 选择翻译语言（中文/English）
2. 点击"🔄 刷新翻译"按钮
3. 观察译文显示

**预期结果**:
- 译文正确显示在"译文"标签页
- 原文和译文可以切换显示
- 翻译结果符合预期

**验证方法**:
```javascript
// 在学习器页面控制台执行
console.log('Translation:', window._translation);
```

#### 6. 查词功能
**前置条件**: 已完成转录和翻译
**测试步骤**:
1. 在"原文"标签页中，点击某个单词
2. 观察查词弹窗显示

**预期结果**:
- 弹窗显示单词的释义、音标、例句
- 弹窗可以关闭
- 查词结果符合预期

**验证方法**:
```javascript
// 在学习器页面控制台执行
console.log('Word lookup:', window._currentWord);
```

#### 7. 单词本功能
**前置条件**: 已完成查词
**测试步骤**:
1. 在查词弹窗中点击"➕ 加入单词本"
2. 观察单词本弹窗显示
3. 查看单词列表

**预期结果**:
- 单词被添加到单词本
- 单词本显示单词数量
- 单词列表显示已保存的单词
- 单词可以删除

**验证方法**:
```javascript
// 在学习器页面控制台执行
const db = await openVocabDb();
const req = db.transaction('vocab', 'readonly').objectStore('vocab').getAll();
const result = await new Promise(resolve => req.onsuccess = () => resolve(req.result));
console.log('Vocabulary:', result);
```

#### 8. 导出 .brradio 文件
**前置条件**: 已下载电台
**测试步骤**:
1. 在缓存管理面板中找到已下载的电台
2. 点击"学习器"按钮
3. 在学习器页面点击"导出"按钮（如果有的话）

**预期结果**:
- 下载一个 `.brradio` 文件
- 外部工具无法读取该文件内容
- 文件可以被 BR 学习器应用重新打开

**验证方法**:
```bash
# 使用 hexdump 查看文件头
hexdump -C downloaded.brradio | head -5

# 预期输出: 42 52 41 44 00 01 ... (BRAD header)
```

### 常见问题排查

#### 问题 1: Whisper 模型加载失败
**症状**: 控制台显示 "Failed to load transformers.js"
**排查**:
1. 检查网络连接
2. 检查 CDN 地址是否可访问: https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/
3. 检查 transformers.min.js 文件是否存在

#### 问题 2: 音频解密失败
**症状**: 控制台显示 "Not a valid .brradio file"
**排查**:
1. 检查 IndexedDB 中的 blob 是否存在
2. 检查 cache-system.js 中的加密密钥是否正确
3. 检查 blob 是否被转录覆盖

#### 问题 3: 翻译 API 调用失败
**症状**: 控制台显示 "Translation API error"
**排查**:
1. 检查 api_server.py 是否运行
2. 检查 ai_service.py 配置是否正确
3. 检查网络连接

#### 问题 4: 单词本无法保存
**症状**: 单词添加后刷新页面消失
**排查**:
1. 检查 IndexedDB 数据库 `BRLearnVocab` 是否创建成功
2. 检查 store 名称是否正确
3. 检查浏览器是否支持 IndexedDB

### 测试通过标准
- 所有 8 个测试步骤全部通过
- 无控制台错误
- 用户体验流畅
- 功能符合预期

### 测试报告
测试完成后填写以下信息：
- 测试日期: ___________
- 测试人员: ___________
- 测试环境: 本地 / 服务器
- 测试结果: 通过 / 失败
- 遇到的问题: ___________
- 改进建议: ___________
