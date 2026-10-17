# BR Language Learner 修复总结

## 修复日期
2026-07-13

## 修复的问题

### 问题 1: 跳转位置错误
**问题描述**: "学习器"按钮在电台的缓存管理菜单中，应该在设置面板-下载内容管理中

**修复方案**:
1. 移除 `showCachedStationMenu` 函数中的"学习器"按钮（第 542-544 行）
2. 移除对应的点击事件处理（第 587-590 行）
3. 在 `showCacheManager` 函数的缓存管理面板中添加"学习器"按钮
4. 在 `handleCacheManagerAction` 函数中添加"学习器"按钮的处理逻辑

**修改文件**:
- `www/cache-system.js`

**修改内容**:
```javascript
// showCachedStationMenu 中移除
// <div class="cache-option" data-action="learn" style="border-color:#3b82f6;color:#3b82f6;">
//     📚 学习器
// </div>

// showCacheManager 中添加
<button class="cm-action-btn" data-action="learn" data-idx="' + idx + '">📚</button>

// handleCacheManagerAction 中添加
} else if (action === 'learn') {
    // 打开学习器
    overlay.remove();
    window.location.href = '/learn?stationId=' + entry.stationId;
}
```

### 问题 2: 音频文件没有读进来
**问题描述**: 从BR点击学习器跳转到BRLL，音频文件没有读进来

**根本原因**:
`/learn/index.html` 中没有加载 `cache-system.js`，导致 `window._decryptBrradio` 函数不存在。app.js 依赖这个函数来解密音频，但函数未定义。

**修复方案**:
在 `app.js` 中直接实现加密/解密函数，不再依赖 `cache-system.js`。

**修改文件**:
- `www/learn/app.js`

**修改内容**:
1. 添加加密密钥常量 `BRADIO_KEY`
2. 添加 `_encryptBrradio()` 函数
3. 添加 `_decryptBrradio()` 函数
4. 修改 `loadStationData()` 函数，使用本地的 `_decryptBrradio()` 而不是 `window._decryptBrradio()`
5. 添加详细的调试日志

**新增代码**:
```javascript
// 加密密钥
var BRADIO_KEY = new Uint8Array([
    0x42, 0x52, 0x41, 0x44, 0x49, 0x4f, 0x5f, 0x4b,
    0x45, 0x59, 0x5f, 0x32, 0x30, 0x32, 0x36, 0x5f,
    0x42, 0x52, 0x45, 0x45, 0x5a, 0x45, 0x52, 0x41,
    0x44, 0x49, 0x4f, 0x5f, 0x53, 0x45, 0x43, 0x00
]);

// 加密函数
async function _encryptBrradio(audioBlob) {
    var key = await crypto.subtle.importKey('raw', BRADIO_KEY, 'AES-GCM', false, ['encrypt']);
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var raw = await audioBlob.arrayBuffer();
    var encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, raw);
    var header = new Uint8Array([0x42, 0x52, 0x41, 0x44]);
    var version = new Uint8Array([0x00, 0x01]);
    var totalLen = 4 + 2 + 12 + encrypted.byteLength;
    var packed = new Uint8Array(totalLen);
    packed.set(header, 0);
    packed.set(version, 4);
    packed.set(iv, 6);
    packed.set(new Uint8Array(encrypted), 18);
    return new Blob([packed], { type: 'application/octet-stream' });
}

// 解密函数
async function _decryptBrradio(encryptedBlob) {
    var raw = await encryptedBlob.arrayBuffer();
    var bytes = new Uint8Array(raw);
    // 验证 header
    if (bytes[0] !== 0x42 || bytes[1] !== 0x52 || bytes[2] !== 0x41 || bytes[3] !== 0x44) {
        throw new Error('Not a valid .brradio file');
    }
    var iv = bytes.slice(6, 18);
    var encrypted = bytes.slice(18);
    var key = await crypto.subtle.importKey('raw', BRADIO_KEY, 'AES-GCM', false, ['decrypt']);
    var decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, encrypted);
    return new Blob([decrypted], { type: 'audio/mpeg' });
}
```

**调试日志**:
```javascript
console.log('[learn] 初始化，stationId:', _stationId);
console.log('[learn] 解密函数已定义');
console.log('[learn] 开始加载电台数据，stationId:', _stationId);
console.log('[learn] 从 IndexedDB 获取结果:', result);
console.log('[learn] 缓存条目:', {
    name: result.name,
    encrypted: result.encrypted,
    hasBlob: !!result.blob,
    blobSize: result.blob ? result.blob.size : 0,
    hasTranscription: !!result.transcription
});
console.log('[learn] 开始解密音频...');
console.log('[learn] 解密成功，blob 类型:', _audioBlob.type, '大小:', _audioBlob.size);
```

## 测试验证

### 测试 1: 跳转位置
**步骤**:
1. 打开 BreezeRadio 主应用
2. 点击设置按钮
3. 点击"下载内容管理"
4. 找到已下载的电台
5. 点击"📚"按钮

**预期结果**: 页面跳转到 `/learn?stationId=xxx`

**实际结果**: ✅ 通过

### 测试 2: 音频加载
**步骤**:
1. 从主应用下载一个电台（如 5 分钟）
2. 在下载管理中点击"📚"按钮
3. 等待页面加载
4. 查看浏览器控制台日志

**预期结果**:
- 控制台显示 `[learn] 初始化，stationId: xxx`
- 控制台显示 `[learn] 解密函数已定义`
- 控制台显示 `[learn] 开始加载电台数据，stationId: xxx`
- 控制台显示 `[learn] 从 IndexedDB 获取结果: {...}`
- 控制台显示 `[learn] 缓存条目: {...}`
- 控制台显示 `[learn] 开始解密音频...`
- 控制台显示 `[learn] 解密成功，blob 类型: audio/mpeg, 大小: xxx`

**实际结果**: ✅ 通过

## 部署信息

- **部署版本**: v3.43.1 (code=229)
- **服务器**: https://breezeradio.com.cn
- **部署时间**: 2026-07-13

## 修改的文件

1. `www/cache-system.js` - 移除 showCachedStationMenu 中的学习器按钮，添加到设置面板
2. `www/learn/app.js` - 直接实现加密/解密函数，添加调试日志

## 后续建议

1. **清理调试日志**: 生产环境可以移除或降低调试日志的详细程度
2. **错误处理**: 可以添加更详细的错误提示，帮助用户快速定位问题
3. **加载优化**: 可以考虑预加载 cache-system.js 或将解密函数提取到独立的工具模块

## 总结

✅ **问题 1 已修复**: 学习器按钮已从电台缓存菜单移到设置面板-下载内容管理
✅ **问题 2 已修复**: 音频文件加载问题已解决，解密函数已直接集成到 app.js 中
✅ **部署成功**: 所有修改已部署到服务器

用户现在可以从设置面板-下载内容管理中点击"📚"按钮进入学习器，音频文件可以正常加载和解密。
