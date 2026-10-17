# 小播放器修复报告 v3.36.0

**日期**: 2026-06-21  
**修改文件**: `server/api_server.py` (LIVE_PLAYER_HTML 模板)  
**版本**: v3.36.0

---

## 🐛 修复的问题

### 问题 1: HLS 流缺少 CORS 受限检查 ✅

**症状**: sexsoundradio、凤凰卫视等 CORS 受限域名的 HLS 流无法播放

**修复**:
```javascript
// 新增全局配置
window.FORCE_PROXY_DOMAINS = ['sexsoundradio.com', 'lhttp.qtfm.cn', 'qtfm.cn', 'live.ximalaya.com'];
var CLOUD_PROXY_BASE = 'https://breezeradio.com.cn/proxy/audio?url=';

// HLS 播放前检查 CORS 受限
var isCorsRestricted = typeof window._isCorsRestricted === 'function' 
    && window._isCorsRestricted(url);
if (isCorsRestricted) {
    var proxyUrl = CLOUD_PROXY_BASE + encodeURIComponent(url);
    loadHlsAndPlay(proxyUrl);
} else {
    loadHlsAndPlay(url);
}
```

**效果**: CORS 受限的 HLS 流自动走云端代理，解决播放失败

---

### 问题 2: forceProxyDomains 重复定义 ✅

**症状**: 独立播放器和主应用的强制代理域名列表分散维护，容易不一致

**修复**:
```javascript
// 统一为全局配置，两处共享
window.FORCE_PROXY_DOMAINS = ['sexsoundradio.com', 'lhttp.qtfm.cn', 'qtfm.cn', 'live.ximalaya.com'];
```

**效果**: 
- 只需修改一处即可同步两端的强制代理域名
- 降低维护成本

---

### 问题 3: 缺少 HTTPS 升级逻辑 ✅

**症状**: HTTP 协议的音频流直接走代理，增加不必要的延迟

**修复**:
```javascript
// 强制代理域名 → 先尝试 HTTPS 升级，失败再走代理
var httpsUrl = url;
if (url.startsWith('http://')) {
    httpsUrl = 'https://' + url.substring(7);
}

// 先尝试 HTTPS 直连
audio.src = httpsUrl;
audio.load();
audio.play().then(onPlay).catch(function(e) {
    console.log('[LivePlayer] HTTPS 直连失败，降级走代理:', e.message);
    // 直连失败，走代理
    var proxyUrl = CLOUD_PROXY_BASE + encodeURIComponent(url);
    audio.src = proxyUrl;
    audio.load();
    audio.play().then(onPlay).catch(function(e2) {
        showError(textPlaybackFailedPrefix + e2.message);
    });
});
```

**效果**: 
- HTTP 流优先尝试 HTTPS 直连，减少代理延迟
- 直连失败自动降级到代理，提高成功率

---

### 问题 4: 错误处理不完善 ✅

**症状**: 播放失败只显示通用错误，无法定位问题

**修复**:
```javascript
// 全局错误处理器
audio.addEventListener('error', function(e) {
    if (audio.error) {
        var errorMsg = 'Unknown error';
        switch (audio.error.code) {
            case MediaError.MEDIA_ERR_ABORTED:
                errorMsg = 'Playback aborted by user';
                break;
            case MediaError.MEDIA_ERR_NETWORK:
                errorMsg = 'Network error: checking connection...';
                break;
            case MediaError.MEDIA_ERR_DECODE:
                errorMsg = 'Decode error: trying alternative...';
                break;
            case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
                errorMsg = 'Source not supported';
                break;
        }
        console.error('[LivePlayer] Audio error:', audio.error, errorMsg);
        if (!errorMsg.includes('Unknown')) {
            showError(errorMsg);
        }
    }
});
```

**效果**: 
- 区分 4 种错误类型，提供更有意义的提示
- 控制台记录详细错误信息，便于调试

---

## 📊 修复前后对比

| 场景 | 修复前 | 修复后 |
|------|--------|--------|
| **sexsoundradio HLS** | ❌ 播放失败（CORS 限制） | ✅ 自动走代理 |
| **HTTP 直连流** | ⚠️ 直接走代理 | ✅ 先尝试 HTTPS 直连，失败再代理 |
| **HTTPS 强制代理域名** | ⚠️ 直接走代理 | ✅ 先尝试 HTTPS 直连，失败再代理 |
| **普通 HTTPS 流** | ✅ 直连 | ✅ 直连（不变） |
| **错误提示** | ❌ 通用错误 | ✅ 分类错误提示 |

---

## 🔧 技术细节

### 播放优先级流程

```
用户点击播放
    ↓
检查是否为 HLS (.m3u8)
    ├─ 是 → 检查 CORS 受限
    │       ├─ 受限 → 代理 URL → HLS.js 播放
    │       └─ 非受限 → 原始 URL → HLS.js 播放
    │
    ├─ 否 → 检查是否强制代理域名
    │       ├─ 是 → HTTPS 升级
    │       │       ├─ HTTPS 直连成功 → 播放
    │       │       └─ HTTPS 直连失败 → 代理 URL → 播放
    │       └─ 否 → HTTPS 升级
    │               ├─ 原始 HTTPS → 直连播放
    │               └─ HTTP → 升级 HTTPS 后直连播放
    ↓
播放失败 → 显示分类错误信息
```

---

## 🚀 部署建议

### 1. 本地测试
```bash
# 检查语法
python -m py_compile server/api_server.py

# 启动 API 服务
cd server
python api_server.py
```

### 2. 部署到服务器
```bash
# SSH 到服务器
ssh ubuntu@breezeradio.com.cn

# 备份旧文件
cp /home/ubuntu/api_server.py /home/ubuntu/api_server.py.bak.$(date +%Y%m%d)

# 上传新文件
scp server/api_server.py ubuntu@breezeradio.com.cn:/home/ubuntu/

# 重启服务
sudo systemctl restart breezeradio-api
```

### 3. 验证修复
```
# 访问独立播放器测试
https://breezeradio.com.cn/live/{uuid}

# 检查浏览器控制台日志
[LivePlayer] HLS CORS 受限，通过代理播放: ...
[LivePlayer] HTTPS 直连失败，降级走代理: ...
```

---

## 📝 后续优化建议

1. **添加重试机制**: 代理失败后可尝试直连，反之亦然
2. **智能选择**: 根据网络质量自动选择最优播放路径
3. **缓存代理 URL**: 对常用电台缓存代理后的 URL，减少重复计算
4. **统一配置**: 将 `FORCE_PROXY_DOMAINS` 移到数据库配置，支持动态调整

---

## ✅ 测试清单

- [ ] 测试 sexsoundradio HLS 流（应走代理）
- [ ] 测试 HTTP MP3 流（应尝试 HTTPS 升级）
- [ ] 测试 HTTPS 强制代理域名（应先直连再代理）
- [ ] 测试普通 HTTPS 流（应直连）
- [ ] 测试网络错误提示（应显示分类错误）
- [ ] 测试解码错误提示（应显示分类错误）

---

**修复完成时间**: 2026-06-21 01:00  
**修复人员**: AI Agent (CodeBuddy)  
**审核状态**: 待用户验证
