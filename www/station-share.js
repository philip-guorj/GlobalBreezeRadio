    /** 取翻译，缺键/未就绪时回退 fallback（避免英文界面残留中文） */
    function _sh(key, fallback) {
        try { if (typeof window.brT === 'function') return window.brT(key, fallback); } catch (e) {}
        return fallback;
    }

    function _showShareModal(html) {
        // 移除已有的弹窗
        if (_shareModal) _closeShareModal();

        var overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;animation:fadeIn 0.2s ease';
        overlay.id = '_shareOverlay';
        
        var box = document.createElement('div');
        box.style.cssText = 'background:#fff;border-radius:16px;padding:28px 24px;max-width:340px;width:90%;text-align:center;box-shadow:0 8px 40px rgba(0,0,0,0.3);position:relative';
        
        box.innerHTML = html;
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        
        _shareModal = overlay;
        _shareModalContent = box;
        
        // 点击遮罩不关闭，只有点击按钮才能关闭
        return box;
    }

    function _closeShareModal() {
        if (_shareModal) {
            _shareModal.remove();
            _shareModal = null;
            _shareModalContent = null;
        }
    }

    /**
     * 分享当前正在播放的电台
     * 弹出弹窗 → 显示进度 → 完成后显示内容 → 用户确认关闭
     */
    window.shareCurrentStation = function() {
        // 1. 在点击瞬间锁定当前电台信息（避免异步回调时数据被覆盖）
        var station = _currentPlayingStation || (currentStationIndex >= 0 && stations[currentStationIndex] ? stations[currentStationIndex] : null);
        if (!station) {
            if (window.showToast) window.showToast(window.t ? window.t('shareNoStation') : '没有正在播放的电台', 'info', 2000);
            return;
        }
        
        // 逐一捕获当前值——不引用 station 对象，避免后续 station 被修改
        var uuid = String(station.station_uuid || station.stationuuid || station.id || '');
        var stationName = String(station.name || '电台');
        var streamUrl = String(resolveStreamUrl(station) || '');
        var favicon = String(station.favicon || '');
        var lang = typeof window.getLanguage === 'function' ? window.getLanguage() : 'zh';
        var sharePrefix = typeof window.t === 'function' ? window.t('shareText' + (lang === 'en' ? 'En' : 'Zh')) : '';
        
        // 2. 显示加载弹窗
        var loadingHtml;
        if (lang === 'en') {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">Generating Share Link...</div><div style="font-size:13px;color:#888">Creating share link and paste it to clipboard</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        } else {
            loadingHtml = '<div style="font-size:40px;margin-bottom:12px">⏳</div><div style="font-size:16px;font-weight:600;color:#333;margin-bottom:6px">生成分享链接...</div><div style="font-size:13px;color:#888">正在创建分享链接并复制到剪贴板</div><div style="margin:16px auto 0;width:24px;height:24px;border:3px solid #e0e0e0;border-top-color:#e94560;border-radius:50%;animation:shareSpin 0.8s linear infinite"></div>';
        }
        _showShareModal(loadingHtml);
        
        // 添加旋转动画（只加一次）
        if (!document.getElementById('_shareSpinStyle')) {
            var styleEl = document.createElement('style');
            styleEl.id = '_shareSpinStyle';
            styleEl.textContent = '@keyframes shareSpin{to{transform:rotate(360deg)}}';
            document.head.appendChild(styleEl);
        }
        
        // 3. 构建原始分享 URL
        var params = new URLSearchParams();
        if (uuid) params.set('uuid', uuid);
        if (streamUrl) params.set('url', streamUrl);
        if (stationName) params.set('name', stationName);
        if (favicon) params.set('favicon', favicon);
        params.set('lang', lang);
        
        var originalUrl = 'https://breezeradio.com.cn/live/' + (uuid || 'unknown');
        if (params.toString()) {
            originalUrl += '?' + params.toString();
        }
        
        // 4. 生成短链接 + 获取 AI 描述（并行执行）
        var shortUrlPromise = new Promise(function(resolve) {
            _getShortUrl(originalUrl, function(shortUrl) {
                resolve(shortUrl);
            });
        });
        
        var aiPromise;
        if (uuid) {
            var aiLang = lang || 'zh';
            aiPromise = fetch(API_BASE_URL + '/api/v1/ai/describe?station_uuid=' + uuid + '&lang=' + aiLang)
                .then(function(r) { return r.json(); })
                .then(function(data) {
                    // 后端 AI 不可用时返回的字段拼接也跳过，只用真正的 AI 简介
                    if (data.source === 'fallback') return '';
                    var d = data.description || data.ai_description || '';
                    // 二次兜底：服务端字段拼接文本特征
                    if (/，来自.+电台，标签:/.test(d) || /, a .* radio station from .*\. Tags:/i.test(d)) return '';
                    if (d === 'AI 生成失败' || d === 'AI generation failed') return '';
                    return d;
                })
                .catch(function() { return ''; });
        } else {
            aiPromise = Promise.resolve('');
        }
        
        // 5. 所有并行任务完成后，更新弹窗内容
        Promise.all([shortUrlPromise, aiPromise]).then(function(results) {
            var shortUrl = results[0];
            var aiDesc = results[1];

            // 6. 异步记录分享事件（不影响用户交互）
            var shortCode = '';
            if (shortUrl) {
                var parts = shortUrl.split('/');
                shortCode = parts[parts.length - 1] || '';
            }
            if (shortCode || uuid) {
                fetch((API_BASE_URL || 'https://breezeradio.com.cn') + '/api/v2/share/log', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        station_id: uuid,
                        duration: 0,
                        source: shortCode
                    })
                }).catch(function() {});
            }

            // 构建完整的分享文本：优先使用浮动页已缓存的 AI 简介，无缓存时才调用 AI
            // 语言校验：AI 简介必须与当前界面语言匹配（按中文字符占比判断），否则弃用兜底字段拼接
            var finalDesc = '';
            var cacheKey = uuid ? (uuid + '_' + lang) : null;
            if (cacheKey && _sppState.descCache && _sppState.descCache[cacheKey]) {
                finalDesc = _sppState.descCache[cacheKey];
            } else {
                finalDesc = (station.ai_description || aiDesc || '').toString().trim();
            }
            // 兜底清理残留的 sep 分隔符变体，避免分享文本中出现 ---sep---
            if (finalDesc) finalDesc = _cleanSepNoise(finalDesc).trim();
            if (finalDesc) {
                var _dz = (finalDesc.match(/[\u4e00-\u9fa5]/g) || []).length;
                var _dr = _dz / (finalDesc.length || 1);
                if ((lang === 'zh' && _dr < 0.3) || (lang !== 'zh' && _dr >= 0.3)) finalDesc = '';
            }
            if (!finalDesc || finalDesc === 'AI 生成失败' || finalDesc === 'AI generation failed') {
                var shareBits = [];
                if (station.country) shareBits.push(station.country);
                if (station.language) shareBits.push(station.language);
                if (station.tags) shareBits.push(station.tags);
                finalDesc = stationName + (shareBits.length ? ' | ' + shareBits.join(' | ') : '');
            }

            var fullText;
            if (finalDesc) {
                fullText = sharePrefix + stationName + '】\n' + finalDesc + '\n' + shortUrl;
            } else {
                fullText = sharePrefix + stationName + '】\n' + shortUrl;
            }
            
            // 异步尝试自动复制（可能在 App WebView 中失败，不影响弹窗展示）
            _copyToClipboard(fullText);
            
            var escapedText = window._escapeHtml(fullText);
            var escapedName = window._escapeHtml(stationName);
            var textForAttr = window._escapeHtml(fullText).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
            
            // 更新弹窗为完成状态（始终显示手动复制按钮作为保险）
            var doneHtml;
            if (lang === 'en') {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Share Link Ready!</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">Share this station with your friends:</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#d5432f;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 Copy Link</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>'
                    + '</div>';
            } else {
                doneHtml = '<div style="font-size:40px;margin-bottom:12px">✅</div>'
                    + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">分享链接已生成</div>'
                    + '<div style="font-size:13px;color:#666;margin-bottom:14px;line-height:1.5">可以分享给朋友啦，链接内容如下：</div>'
                    + '<div style="background:#f5f5f5;border-radius:8px;padding:10px 12px;font-size:12px;color:#555;text-align:left;word-break:break-all;line-height:1.5;margin-bottom:6px;max-height:120px;overflow-y:auto">' + escapedText + '</div>'
                    + '<div style="font-size:12px;color:#999;margin-bottom:16px">' + escapedName + '</div>'
                    + '<div style="display:flex;gap:10px;justify-content:center">'
                    + '<button onclick="_modalCopyClick(this)" data-text="' + textForAttr + '" style="flex:1;background:#d5432f;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;font-weight:500">📋 复制到剪切板</button>'
                    + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>'
                    + '</div>';
            }
            
            if (_shareModalContent) {
                _shareModalContent.innerHTML = doneHtml;
            }
        }).catch(function(err) {
            // 出错时恢复弹窗，让用户重试
            if (_shareModalContent) {
                var errHtml;
                if (lang === 'en') {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">Failed to Generate Link</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">Please try again later</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">OK</button>';
                } else {
                    errHtml = '<div style="font-size:40px;margin-bottom:12px">❌</div>'
                        + '<div style="font-size:16px;font-weight:600;color:#333;margin-bottom:8px">生成分享链接失败</div>'
                        + '<div style="font-size:13px;color:#666;margin-bottom:20px;line-height:1.5">请稍后重试</div>'
                        + '<button onclick="_closeShareModal()" style="background:#e94560;color:#fff;border:none;border-radius:8px;padding:10px 28px;font-size:14px;cursor:pointer;font-weight:500">确定</button>';
                }
                _shareModalContent.innerHTML = errHtml;
            }
        });
    };
    
    /**
     * 弹窗内手动复制按钮点击处理（按钮点击 = 用户手势，clipboard API 保证可用）
     */
    window._modalCopyClick = function(btn) {
        var text = btn.getAttribute('data-text');
        if (!text) return;
        // 将 HTML 实体还原为原文
        var ta = document.createElement('textarea');
        ta.innerHTML = text;
        var cleanText = ta.value;
        ta.remove();
        navigator.clipboard.writeText(cleanText).then(function() {
            btn.textContent = _sh('shareCopied', '✓ 已复制');
            btn.style.background = '#34C759';
            setTimeout(function() {
                btn.textContent = _sh('shareCopyClipboard', '📋 复制到剪切板');
                btn.style.background = '#d5432f';
            }, 2000);
        }).catch(function() {
            // 终极降级：弹出提示框让用户手动复制
            prompt((window.brT ? window.brT('copyManually', '请手动复制:') : '请手动复制:'), cleanText);
        });
    };

    /**
     * 获取短链接
     */
    function _getShortUrl(originalUrl, callback) {
        // 使用完整 API URL（兼容 App 内 WebView）
        var apiUrl = API_BASE_URL + '/api/shorten';
        
        // 优先使用后端 API
        fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: originalUrl })
        })
        .then(function(response) { return response.json(); })
        .then(function(data) {
            callback(data.short_url);
        })
        .catch(function() {
            // 如果后端 API 失败，使用前端 Base62 编码缩短
            _encodeShortUrl(originalUrl).then(function(shortUrl) {
                callback(shortUrl);
            });
        });
    }

    /**
     * 前端 Base62 编码缩短 URL（降级方案）
     * 注意：后端 /s/{code} 只认数据库里注册过的短码，
     * 因此这里生成的短码必须同时 POST /api/shorten 注册，
     * 否则打开会 404。注册失败则返回完整链接（保证可播放）。
     */
    function _encodeShortUrl(url) {
        var encoder = new TextEncoder();
        var data = encoder.encode(url);

        return crypto.subtle.digest('SHA-256', data).then(function(hashBuffer) {
            var hashArray = new Uint8Array(hashBuffer);
            // 取前 6 字节拼接为整数（修复 parseInt 逗号解析 NaN 的 bug）
            var hashInt = 0;
            for (var i = 0; i < 6; i++) {
                hashInt = hashInt * 256 + hashArray[i];
            }
            var base62 = _toBase62(hashInt);

            // 先尝试注册到后端，让 /s/{code} 可解析
            var apiUrl = API_BASE_URL + '/api/shorten';
            return fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: url })
            }).then(function(resp) {
                return resp.json();
            }).then(function(d) {
                if (d && d.short_url) return d.short_url;
                // 注册失败（后端未收录），返回完整链接保证可播放
                return url;
            }).catch(function() {
                // 后端不可用，直接返回完整链接
                return url;
            });
        });
    }

    function _toBase62(num) {
        var BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        if (num === 0) return BASE62[0];
        var result = [];
        while (num > 0) {
            result.push(BASE62[num % 62]);
            num = Math.floor(num / 62);
        }
        return result.reverse().join('');
    }

    /**
     * 显示社交分享选择器
     */
    function _showShareDialog(shortUrl, stationName) {
        // 创建分享弹窗
        var overlay = document.createElement('div');
        overlay.className = 'share-overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:10000;display:flex;align-items:flex-end;justify-content:center;';
        overlay.onclick = function(e) { if (e.target === overlay) overlay.remove(); };

        var dialog = document.createElement('div');
        dialog.style.cssText = 'background:#fff;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:480px;max-height:70vh;overflow-y:auto;';

        var title = document.createElement('h3');
        title.textContent = (window.brT
            ? window.brT('shareTitleWith', '分享 {0}').replace('{0}', stationName || window.brT('shareStationGeneric', '电台'))
            : '分享 ' + (stationName || '电台'));
        title.style.cssText = 'margin:0 0 16px 0;font-size:18px;color:#333;';
        dialog.appendChild(title);

        // 短链接展示
        var linkBox = document.createElement('div');
        linkBox.style.cssText = 'display:flex;gap:8px;margin-bottom:16px;';

        var linkInput = document.createElement('input');
        linkInput.value = shortUrl;
        linkInput.style.cssText = 'flex:1;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px;';
        linkInput.readOnly = true;
        linkBox.appendChild(linkInput);

        var copyBtn = document.createElement('button');
        copyBtn.textContent = (window.brT ? window.brT('shareCopy', '复制') : '复制');
        copyBtn.style.cssText = 'padding:10px 16px;background:#d5432f;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;';
        copyBtn.onclick = function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                copyBtn.textContent = (window.brT ? window.brT('shareCopied', '✓ 已复制') : '✓ 已复制');
                setTimeout(function() { copyBtn.textContent = (window.brT ? window.brT('shareCopy', '复制') : '复制'); }, 2000);
            });
        };
        linkBox.appendChild(copyBtn);
        dialog.appendChild(linkBox);

        // 社交分享按钮区域
        var sectionTitle = document.createElement('div');
        sectionTitle.textContent = (window.brT ? window.brT('shareTo', '分享到') : '分享到');
        sectionTitle.style.cssText = 'font-size:14px;color:#666;margin-bottom:12px;';
        dialog.appendChild(sectionTitle);

        var shareButtons = document.createElement('div');
        shareButtons.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:12px;';

        // 微信
        var wechatBtn = _createShareBtn('💬', _sh('shareWechat', '微信'), function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(wechatBtn);

        // 微信收藏
        var collectBtn = _createShareBtn('⭐', _sh('shareCollect', '收藏'), function() {
            _shareToWeChat(shortUrl);
        });
        shareButtons.appendChild(collectBtn);

        // QQ
        var qqBtn = _createShareBtn('🐧', 'QQ', function() {
            _shareToQQ(shortUrl);
        });
        shareButtons.appendChild(qqBtn);

        // 微博
        var weiboBtn = _createShareBtn('🔴', _sh('shareWeibo', '微博'), function() {
            _shareToWeibo(shortUrl, stationName);
        });
        shareButtons.appendChild(weiboBtn);

        // 浏览器分享（Web Share API）
        var browserBtn = _createShareBtn('🔗', _sh('shareMore', '更多'), function() {
            _nativeShare(shortUrl, stationName);
        });
        shareButtons.appendChild(browserBtn);

        // 复制链接
        var linkBtn = _createShareBtn('📋', _sh('shareLink', '链接'), function() {
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                overlay.remove();
            });
        });
        shareButtons.appendChild(linkBtn);

        // 短信
        var smsBtn = _createShareBtn('📱', _sh('shareSms', '短信'), function() {
            window.open('sms:?body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(smsBtn);

        // 邮件
        var emailBtn = _createShareBtn('📧', _sh('shareEmail', '邮件'), function() {
            window.open('mailto:?subject=' + encodeURIComponent(_sh('shareTitle', '分享电台') + '：' + (stationName || '')) + '&body=' + encodeURIComponent(shortUrl));
        });
        shareButtons.appendChild(emailBtn);

        dialog.appendChild(shareButtons);

        // 关闭按钮
        var closeBtn = document.createElement('button');
        closeBtn.textContent = _sh('shareCancel', '取消');
        closeBtn.style.cssText = 'width:100%;margin-top:16px;padding:12px;background:#f5f5f5;color:#666;border:none;border-radius:8px;font-size:16px;cursor:pointer;';
        closeBtn.onclick = function() { overlay.remove(); };
        dialog.appendChild(closeBtn);

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
    }

    function _createShareBtn(icon, label, onclick) {
        var btn = document.createElement('button');
        btn.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;padding:12px 8px;border:1px solid #eee;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;color:#666;';
        btn.innerHTML = '<span style="font-size:24px;">' + icon + '</span>' + label;
        btn.onclick = onclick;
        return btn;
    }

    /**
     * 分享到微信（复制链接提示扫码）
     */
    function _shareToWeChat(shortUrl) {
        // 尝试使用 Web Share API
        if (navigator.share) {
            navigator.share({ title: _sh('shareTitle', '分享电台'), url: shortUrl }).catch(function() {});
        } else {
            // 复制链接，提示用户在微信中粘贴
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
                document.querySelector('.share-overlay')?.remove();
            });
        }
    }

    /**
     * 分享到 QQ
     */
    function _shareToQQ(shortUrl) {
        var qqUrl = 'https://connect.qq.com/widget/shareqq/index.html?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent('分享电台');
        window.open(qqUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 分享到微博
     */
    function _shareToWeibo(shortUrl, stationName) {
        var weiboUrl = 'https://service.weibo.com/share/share.php?url=' + encodeURIComponent(shortUrl) + '&title=' + encodeURIComponent(stationName || '分享电台');
        window.open(weiboUrl, '_blank', 'width=600,height=400');
    }

    /**
     * 使用原生分享（Web Share API）
     */
    function _nativeShare(shortUrl, stationName) {
        if (navigator.share) {
            navigator.share({
                title: stationName || '分享电台',
                url: shortUrl
            }).catch(function() {});
        } else {
            // 不支持 Web Share API，降级为复制链接
            navigator.clipboard.writeText(shortUrl).then(function() {
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            });
        }
    }

    function _copyToClipboard(text, onSuccess, onFail) {
        // 1. 优先使用 Capacitor Clipboard 插件（Android WebView）
        var capClipboard = null;
        try { capClipboard = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Clipboard; } catch(e) {}
        if (capClipboard && capClipboard.write) {
            capClipboard.write({
                string: text
            }).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _webClipboardCopy(text, onSuccess, onFail);
            });
            return;
        }
        _webClipboardCopy(text, onSuccess, onFail);
    }

    function _webClipboardCopy(text, onSuccess, onFail) {
        // 2. 使用 Web Clipboard API
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function() {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            }).catch(function() {
                _fallbackCopy(text, onSuccess, onFail);
            });
        } else {
            _fallbackCopy(text, onSuccess, onFail);
        }
    }

    function _fallbackCopy(text, onSuccess, onFail) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '0';
        ta.style.top = '0';
        ta.style.width = '1px';
        ta.style.height = '1px';
        ta.style.opacity = '0.01';
        ta.style.pointerEvents = 'none';
        ta.style.zIndex = '-1';
        ta.readOnly = true;
        document.body.appendChild(ta);
        try {
            ta.focus();
            ta.select();
            var ok = document.execCommand('copy');
            if (ok) {
                if (onSuccess) onSuccess();
                if (window.showToast) window.showToast(window.t ? window.t('shareLinkCopied') : '电台链接已复制，赶快去粘贴分享吧', 'info', 5000);
            } else {
                if (onFail) onFail();
            }
        } catch (e) {
            if (onFail) onFail();
        }
        document.body.removeChild(ta);
    }

    // 暴露给虚拟滚动等其他模块（使用 getter/setter 保持同步）
    Object.defineProperty(window, 'currentLanguage', {
        get() { return currentLanguage; },
        set(val) { currentLanguage = val; },
        configurable: true
    });
    Object.defineProperty(window, 'currentSearchQuery', {
        get() { return currentSearchQuery; },
        set(val) { currentSearchQuery = val; },
        configurable: true
    });
    Object.defineProperty(window, '_isAISearchMode', {
        get() { return _isAISearchMode; },
        set(val) { _isAISearchMode = val; },
        configurable: true
    });
    // P4：移除 setter —— 所有写操作已收口到 BRState.setDisplayList（原地调和，P2），
    // 原生重推副作用已改由 subscribe('displaylist', pushDisplayListToNative) 承载（station-state.js P3）。
    // 仅保留 getter 作为只读镜像：180 个读站点继续经 window._currentDisplayList 访问，不再可被直接写绕过。
    Object.defineProperty(window, '_currentDisplayList', {
        get() { return _currentDisplayList; },
        configurable: true
    });

    // ============ ExoPlayer 播放状态确认轮询 ============
    // 点击/切换电台时，图标立即进入等待状态（月亮脉动）并停止字幕滚动，
    // 等 ExoPlayer 确认真正开始播放后才切换到太阳旋转+字幕滚动。
    // 防止电台链接无法播放时仍错误显示"太阳旋转+滚动字幕"
    window._startExoPlaybackCheck = function(station, index) {
        if (!window.RadioPlayer) return;

        // 记录本次等待确认的电台：_onNativePlaybackFailed 用它标记失败台，
        // 而不是失败时再读 currentStationIndex（用户可能已切台，会标错）
        _exoPendingStation = station || null;
        _exoPendingIndex = (typeof index === 'number') ? index : -1;

        // 立即进入等待状态（月亮脉动）+ 停止字幕滚动
        var playIcon = document.getElementById('playIcon');
        if (playIcon) {
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
        }
        var mq = document.getElementById('stationMarquee');
        if (mq) {
            mq.classList.add('stopped');
        }

        _exoPlayingGen++;
        var myGen = _exoPlayingGen;
        if (_exoPlaybackTimer) { clearInterval(_exoPlaybackTimer); _exoPlaybackTimer = null; }
        var elapsed = 0;
        _exoPlaybackTimer = setInterval(function() {
            // 200ms 粒度：原生侧没有"开始播放"的回调推送，只能轮询 isPlaying()，
            // 原来 500ms 会让卡片播放态额外晚最多 0.5s 才亮起
            elapsed += 200;
            if (myGen !== _exoPlayingGen) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                return;
            }
            try {
                if (window.RadioPlayer.isPlaying && window.RadioPlayer.isPlaying()) {
                    clearInterval(_exoPlaybackTimer);
                    _exoPlaybackTimer = null;
                    var playIcon = document.getElementById('playIcon');
                    if (playIcon) {
                        playIcon.classList.remove('paused', 'pulse-simulated');
                        playIcon.classList.add('playing', 'pulse-simulated');
                    }
                    updatePlayerFavoriteBtn();
                    if (station) {
                        startMarquee(station.name);
                        markStationConnected(station);
                        _exoPendingStation = null;
                        _exoPendingIndex = -1;
                        // 同步更新通知栏 MediaSession 元数据，确保与迷你播放栏一致
                        try {
                            if (navigator.mediaSession) {
                                var artwork = undefined;
                                if (station.favicon && isValidFavicon(station.favicon)) {
                                    var src = safeFaviconUrl(station.favicon);
                                    artwork = [
                                        { src: src, sizes: '96x96', type: 'image/png' },
                                        { src: src, sizes: '192x192', type: 'image/png' },
                                        { src: src, sizes: '512x512', type: 'image/png' }
                                    ];
                                    var ext = src.split('.').pop().toLowerCase();
                                    if (ext === 'svg') {
                                        artwork = [{ src: src, sizes: '96x96', type: 'image/svg+xml' }];
                                    } else if (ext === 'ico') {
                                        artwork = [{ src: src, sizes: '96x96', type: 'image/x-icon' }];
                                    }
                                }
                                navigator.mediaSession.metadata = new MediaMetadata({
                                    title: station.name || '电台',
                                    artist: station.country || '',
                                    album: 'BreezeRadio',
                                    artwork: artwork
                                });
                            }
                        } catch(e) {}
                    }
                    updateStationHighlight();
                    return;
                }
            } catch(e) {}
            if (elapsed >= 25000) {
                clearInterval(_exoPlaybackTimer);
                _exoPlaybackTimer = null;
                // 25s 仍未起播（弱网下 ExoPlayer 起播可能偏慢，故放宽到 25s）
                // → 视为播放失败，统一走失败处理（提示 + 标红 + 复位）
                if (typeof window._onNativePlaybackFailed === 'function') {
                    window._onNativePlaybackFailed();
                }
            }
        }, 200);
    };

    // ============ 原生播放状态同步（通知栏/锁屏/耳机按键 → 页面 UI） ============
    // RadioService 的 pause()/resume()/stop() 会通过 evaluateJavascript 推送播放状态到这里。
    // 只翻转 playIcon 的 class：迷你播放栏与浮动播放页通过 MutationObserver 自动跟随，
    // updateStationHighlight() 统一刷新各列表的 playing 高亮。
    // 注意：此处不要调用 markStationConnected —— 它带 checkin / 播放时长上报副作用，
    //       页面内点播路径（_startExoPlaybackCheck）已经负责该上报，避免重复。
    window._onNativePlaybackState = function(playing) {
        if (!isUsingExoPlayer) return;   // 仅原生 ExoPlayer 会话需要同步
        var playIcon = document.getElementById('playIcon');
        if (!playIcon) return;
        playing = !!playing;
        var uiPlaying = playIcon.classList.contains('playing');
        if (playing === uiPlaying) return;   // 幂等：与当前 UI 一致则忽略
        if (playing) {
            // 原生已恢复播放 → 补上播放态视觉
            playIcon.classList.remove('paused');
            playIcon.classList.add('playing', 'pulse-simulated');
            var idx = window.currentStationIndex;
            var st = (typeof window.stations !== 'undefined' && idx >= 0 && idx < window.stations.length) ? window.stations[idx] : null;
            if (st) {
                if (typeof window.startMarquee === 'function') window.startMarquee(st.name);
                if (typeof window.updatePlayerFavoriteBtn === 'function') window.updatePlayerFavoriteBtn();
            }
        } else {
            // 原生已暂停/停止 → 补上暂停态视觉
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
            if (typeof window.stopVisualization === 'function') window.stopVisualization();
        }
        if (typeof window.updateStationHighlight === 'function') window.updateStationHighlight();
    };

    // ============ 原生全链路失败回调 ============
    // RadioService.handleAllFallbacksFailed() 通过 evaluateJavascript 调用（主代理/直连各档出口均已失败）。
    // 原生侧虽已先推送 notifyJsPlaybackState(false)，但 _onNativePlaybackState 是幂等的
    // （UI 已处于 paused 时直接 return），不会执行 stopVisualization / 高亮刷新，
    // 因此这里必须显式复位，并补齐与 Web 失败路径同等的行为：提示 + 标红（回写 lastcheckok）+ 清空当前台。
    window._onNativePlaybackFailed = function() {
        if (!isUsingExoPlayer) return;   // 仅原生 ExoPlayer 会话需要处理

        // 停掉等待轮询，避免继续停在"月亮脉动"直到超时
        _exoPlayingGen++;
        if (_exoPlaybackTimer) { clearInterval(_exoPlaybackTimer); _exoPlaybackTimer = null; }

        // UI 复位为暂停态
        var playIcon = document.getElementById('playIcon');
        if (playIcon) {
            playIcon.classList.remove('playing', 'pulse-simulated');
            playIcon.classList.add('paused');
        }
        var mq = document.getElementById('stationMarquee');
        if (mq) mq.classList.add('stopped');
        if (typeof window.stopVisualization === 'function') window.stopVisualization();

        // 用发起时记录的电台标记失败，避免用户已切台时标错
        var idx = _exoPendingIndex;
        var pendingStation = _exoPendingStation;
        _exoPendingStation = null;
        _exoPendingIndex = -1;
        if (idx >= 0 && pendingStation && typeof window.markStationInvalidIcon === 'function') {
            window.markStationInvalidIcon(idx);
        }

        window.currentStationIndex = -1;
        if (typeof window.updateStationHighlight === 'function') window.updateStationHighlight();
        if (typeof window.showStatusMsg === 'function') {
            window.showStatusMsg(
                window.t ? window.t('stationNotPlayable') : '⚠️ 该电台暂时无法播放，可能是服务器连接问题',
                5000
            );
        }
    };

    // 兜底校准：App 从后台回到前台 / 页面重新可见时，主动查询一次原生真实播放状态，
    // 防止后台期间 evaluateJavascript 推送被系统延迟或丢弃导致 UI 失步。
    function _syncNativePlaybackStateOnVisible() {
        if (document.hidden) return;
        if (!isUsingExoPlayer) return;
        if (!window.RadioPlayer || typeof window.RadioPlayer.isPlaying !== 'function') return;
        try {
            window._onNativePlaybackState(!!window.RadioPlayer.isPlaying());
        } catch (e) {}
    }
    document.addEventListener('visibilitychange', _syncNativePlaybackStateOnVisible);
    window.addEventListener('pageshow', function() {
        setTimeout(_syncNativePlaybackStateOnVisible, 300);
    });

    window.filterByLanguage = filterByLanguage;
    console.log('[station-manager.js] filterByLanguage 已注册');

    // ============ MediaSession API: 锁屏/通知栏/耳机媒体控制 ============
    function initMediaSession() {
        if (!('mediaSession' in navigator)) {
            console.log('[MediaSession] 不支持 MediaSession API');
            return;
        }
        console.log('[MediaSession] 初始化媒体会话控制');

        // 获取当前播放电台信息
        function getStationInfo() {
            if (currentStationIndex < 0 || currentStationIndex >= stations.length) return null;
            return stations[currentStationIndex];
        }

        // iOS 锁屏/控制中心必须显式把 playbackState 置为 'playing'，
        // 否则系统只给极简控件（仅播放/暂停），不显示上一首/下一首按钮。
        function syncPlaybackState() {
            try {
                var _a = document.getElementById('audioPlayer');
                // 自动跳过死站期间：强制保持 playing，避免 iOS 锁屏判定“暂停”而停止派发 prev/next
                if ((window.__BR && window.__BR._skipKeepPlaying) ||
                    (_a && !_a.paused && !_a.ended)) {
                    navigator.mediaSession.playbackState = 'playing';
                } else {
                    navigator.mediaSession.playbackState = 'paused';
                }
            } catch (e) {
                try { navigator.mediaSession.playbackState = 'playing'; } catch (e2) {}
            }
        }

        // 有电台真正开始播放时，清除自动跳过标志（恢复正常换台响应）
        function _clearSkipFlags() {
            try {
                if (window.__BR) { window.__BR._skipKeepPlaying = false; window.__BR._skipInProgress = false; }
            } catch (e) {}
        }

        // 构造锁屏封面：优先电台 favicon，缺失/无效时回退到 App 图标。
        // iOS 要求 metadata.artwork 有效才显示上一首/下一首（换台）按钮，
        // 故无论如何都给出一个可加载的封面（App 图标同域，无 CORS 问题）。
        function stationArtwork(station) {
            if (station && station.favicon && isValidFavicon(station.favicon)) {
                var src = safeFaviconUrl(station.favicon);
                var ext = src.split('.').pop().toLowerCase();
                if (ext === 'svg') return [{ src: src, sizes: '96x96', type: 'image/svg+xml' }];
                if (ext === 'ico') return [{ src: src, sizes: '96x96', type: 'image/x-icon' }];
                return [
                    { src: src, sizes: '96x96', type: 'image/png' },
                    { src: src, sizes: '192x192', type: 'image/png' },
                    { src: src, sizes: '512x512', type: 'image/png' }
                ];
            }
            var o = '';
            try { o = location.origin; } catch (e) {}
            return [
                { src: o + '/icon-96.png', sizes: '96x96', type: 'image/png' },
                { src: o + '/icon-192.png', sizes: '192x192', type: 'image/png' },
                { src: o + '/icon-512.png', sizes: '512x512', type: 'image/png' }
            ];
        }

        // 更新 MediaSession 元数据
        function updateMediaSessionMetadata() {
            var station = getStationInfo();
            if (!station) { syncPlaybackState(); return; }

            navigator.mediaSession.metadata = new MediaMetadata({
                title: station.name || '电台',
                artist: station.country || '',
                album: 'BreezeRadio',
                artwork: stationArtwork(station)
            });
            // 元数据更新时同步播放态（iOS 激活上一首/下一首按钮的前提）
            syncPlaybackState();
        }

        // 注册动作处理器（iOS 在会话激活后才真正显示上一首/下一首，
        // 故每次 play 时再注册一次，确保处理器始终生效）
        function registerHandlers() {
            navigator.mediaSession.setActionHandler('play', function() {
                console.log('[MediaSession] play 动作');
                try { togglePlay(); } catch (e) {}
            });
            navigator.mediaSession.setActionHandler('pause', function() {
                console.log('[MediaSession] pause 动作');
                try { togglePlay(); } catch (e) {}
            });
            navigator.mediaSession.setActionHandler('previoustrack', function() {
                console.log('[MediaSession] previoustrack 动作');
                try { playPreviousStation(); } catch(e) { console.error('[MediaSession] previoustrack error:', e); }
            });
            navigator.mediaSession.setActionHandler('nexttrack', function() {
                console.log('[MediaSession] nexttrack 动作');
                try { playNextStation(); } catch(e) { console.error('[MediaSession] nexttrack error:', e); }
            });
        }

        registerHandlers();

        // 监听 <audio> 真实播放/暂停，同步给系统媒体会话。
        // iOS 在 audio 真正 play 之后才会把 playbackState 置为 'playing'，
        // 锁屏/控制中心的上一首/下一首按钮才会显示。
        try {
            var _audioEl = document.getElementById('audioPlayer');
            if (_audioEl) {
                // 新台真正开始播放的那一刻重设元数据，iOS 才会刷新锁屏标题/封面
                // （仅在 playStation 包装里 setTimeout 设置时，常落在“旧台停/新台未起”的间隙，iOS 不采纳）
                _audioEl.addEventListener('play', function() { registerHandlers(); syncPlaybackState(); updateMediaSessionMetadata(); _clearSkipFlags(); });
                _audioEl.addEventListener('playing', function() { syncPlaybackState(); updateMediaSessionMetadata(); _clearSkipFlags(); });
                _audioEl.addEventListener('pause', syncPlaybackState);
                _audioEl.addEventListener('ended', syncPlaybackState);
            }
        } catch (e) {}

        // ============ 后台媒体命令轮询（熄屏耳机按键后备机制） ============
        // 熄屏时 WebView JS timers 可能被暂停，evaluateJavascript 不执行。
        // onResume 后 JS 恢复运行，setInterval 立即消费积压的命令。
        // 同时 MainActivity.onPause() 已通过 resumeTimers() 尽量保持 JS 存活。
        _pollPendingMediaCommand();
        function _pollPendingMediaCommand() {
            try {
                var rp = window.RadioPlayer;
                if (rp && typeof rp.getPendingMediaCommand === 'function') {
                    var cmd = rp.getPendingMediaCommand();
                    if (cmd === 'skip_next') {
                        console.log('[MediaCmd] 轮询到 skip_next');
                        try { playNextStation(); } catch(e) { console.error('[MediaCmd] skip_next error:', e); }
                    } else if (cmd === 'skip_prev') {
                        console.log('[MediaCmd] 轮询到 skip_prev');
                        try { playPreviousStation(); } catch(e) { console.error('[MediaCmd] skip_prev error:', e); }
                    }
                }
            } catch (e) {
                // 忽略轮询错误（RadioPlayer 未就绪时可能抛异常）
            }
            // 使用 setInterval 替代 setTimeout，更稳定
            setTimeout(_pollPendingMediaCommand, 100);
        }

        // 监听播放状态变化，更新元数据
        const origPlayStation = playStation;
        const origTogglePlay = togglePlay;

        // 包装 playStation 以更新元数据
        window.playStation = function(index) {
            const result = origPlayStation(index);
            setTimeout(function() { updateMediaSessionMetadata(); syncPlaybackState(); }, 100);
            return result;
        };

        // 包装 togglePlay 以更新元数据
        window.togglePlay = function() {
            const result = origTogglePlay();
            setTimeout(function() { updateMediaSessionMetadata(); syncPlaybackState(); }, 100);
            return result;
        };

        // 初始更新元数据
        updateMediaSessionMetadata();
    }

    // 页面加载后初始化 MediaSession
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initMediaSession);
    } else {
        initMediaSession();
    }

    // ============ 分类切换（推荐/收藏/新闻/音乐） ============
    var _currentCategory = 'recommend';
    window.getCurrentCategory = function() { return _currentCategory; };
    var _categoryData = {
        recommend: null,
        favorites: null,
        news: null,
        music: null,
        discover: null
    };

    // 同步顶部分类标签高亮：按 data-category 精确匹配，category 为 null/无匹配时全部取消
    window._syncCategoryTabs = function(category) {
        document.querySelectorAll('.category-tab').forEach(function(tab) {
            if (category && tab.getAttribute('data-category') === category) {
                tab.classList.add('active');
            } else {
                tab.classList.remove('active');
            }
        });
    };

    /**
     * 切换分类标签
     * @param {string} category - 分类名称：recommend/favorites/news/music
     * @param {HTMLElement} btn - 点击的按钮（保留以兼容原有调用签名）
     */
    window.switchCategory = function(category, btn) {
        // 从历史页/搜索页等非主页点击顶部分类标签时，先把路由同步回主页，避免旧页面残留
        if (typeof window.getCurrentPage === 'function' && window.getCurrentPage() !== 'home'
            && typeof window.switchPage === 'function') {
            window.switchPage('home');
        }

        // 更新标签激活状态
        window._syncCategoryTabs(category);

        _currentCategory = category;
        _currentPage = category;

        // 收藏分类：进入即把播放列表锁定为整份收藏，覆盖所有入口（分类标签点击、showFavorites、
        // 手势滑动、returning 自动跳转），不再依赖「必须点具体卡片」才设列表。否则在收藏页直接按
        // 耳机/蓝牙下一首时 _currentDisplayList 仍是上一次栏目的列表，表现为“收藏没全部进入播放列表”。
        // 注意：此分支是收藏页播放列表修复的真正入口——之前只改了 showFavorites/点击 handler，
        // 而普通用户点分类标签走的是 switchCategory 而非 showFavorites。
        if (category === 'favorites' && typeof window.buildFavoritesDisplayList === 'function') {
            var _favDl = window.buildFavoritesDisplayList();
            if (_favDl && _favDl.length) {
                BRState.setDisplayList(_favDl);
            }
        }

        // 行为埋点 P0：顶部分类视图进入（recommend/favorites/category/explore 等）
        try {
            if (window.trackBehavior && window.trackBehavior.event) {
                window.trackBehavior.event('enter_cat_' + category);
            }
        } catch (e) {}

        // 隐藏主电台列表，显示分类内容区，同时确保其他页面被隐藏
        var stationsSection = document.getElementById('stationsSection');
        var pageHome = document.getElementById('pageHome');
        if (stationsSection) stationsSection.style.display = 'none';
        if (pageHome) pageHome.style.display = 'block';
        // 切换分类时确保其他页面容器关闭（防止从"我的"/历史/搜索页切换分类后残留）
        ['pageMine', 'pageSearch', 'pageRecording', 'pageHistory', 'pageExplore'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el) el.classList.remove('active');
        });

        // 渲染分类内容
        _renderCategoryContent(category);
    };

    /**
     * 渲染分类内容
     * @param {string} category
     */
    function _renderCategoryContent(category) {
        var pageHome = document.getElementById('pageHome');
        if (!pageHome) return;

        switch (category) {
            case 'recommend':
                _renderRecommendPage(pageHome);
                break;
            case 'favorites':
                _renderFavoritesPage(pageHome);
                break;
            case 'news':
                _renderNewsPage(pageHome);
                break;
            case 'music':
                _renderMusicPage(pageHome);
                break;
            case 'others':
                _renderOthersPage(pageHome);
                break;
            case 'discover':
                _renderDiscoveryPage(pageHome);
                break;
            case 'category':
                if (typeof window.renderCategoryTilePage === 'function') {
                    window.renderCategoryTilePage(pageHome);
                } else {
                    _renderExplorePage(pageHome);
                }
                break;
            case 'explore':
                _renderExplorePage(pageHome);
                break;
        }
    }

    /**
     * 渲染推荐页（混合推荐 + 热度区块）
     */
    

    // 场景歌单 slot 判定（每日全天覆盖，任何时刻都展示一个场景）
    // 工作日: 5-9 morning / 9-11 light / 11-13 noon / 13-17 afternoon / 17-18 commute / 18-22 evening / 22-5 night
    // 周末/法定假日(含调休补班由服务器 /date-status 判定): 5-10 weekend_morning / 10-13 weekend_noon /
    //         13-18 weekend_afternoon / 18-22 evening / 22-5 night
    var SCENE_SLOT_SCHEDULE = {
        weekday: { cut: [5, 9, 11, 13, 17, 18, 22], keys: ['morning', 'light', 'noon', 'afternoon', 'commute', 'evening', 'night'] },
        weekend: { cut: [5, 10, 13, 18, 22], keys: ['weekend_morning', 'weekend_noon', 'weekend_afternoon', 'evening', 'night'] }
    };
    function _sceneSlotScheme(d) {
        // 优先用服务器判定的作息方案（法定假日→weekend；调休补班周六日→weekday）；未就绪退回本地星期判断
        if (window.DATE_STATUS && window.DATE_STATUS.scheme) {
            return window.DATE_STATUS.scheme === 'weekend' ? 'weekend' : 'weekday';
        }
        d = d || new Date();
        var day = d.getDay();
        return (day === 0 || day === 6) ? 'weekend' : 'weekday';
    }
    function _getCurrentSceneSlotKey(d) {
        d = d || new Date();
        var hour = d.getHours();
        var scheme = _sceneSlotScheme(d);
        var s = SCENE_SLOT_SCHEDULE[scheme];
        var key = s.keys[s.keys.length - 1]; // night（覆盖凌晨 0-5）
        for (var i = s.cut.length - 1; i >= 0; i--) {
            if (hour >= s.cut[i]) { key = s.keys[i]; break; }
        }
        return key;
    }
    function _getSceneTitle(pl) {
        if (!pl) return '';
        if (typeof window.tPlaylist === 'function') {
            var tp = window.tPlaylist(pl.key);
            if (tp && tp !== pl.key) return tp;
        }
        var keyMap = {
            morning: 'sceneMorning', afternoon: 'sceneAfternoon',
            evening: 'sceneEvening', night: 'sceneNight',
            weekend_morning: 'sceneWeekendMorning', weekend_afternoon: 'sceneWeekendAfternoon'
        };
        var key = keyMap[pl.key];
        if (key) {
            var t = window.t || function(k){return k;};
            var translated = t(key);
            if (translated && translated !== key) return translated;
        }
        return (pl.label || '').replace(/^[^\s]+\s/, '');
    }

    // 附近电台本地兜底：API 结果未就绪/失败时，从已加载的 window.stations 按国家+省份过滤
    // 电台 state 字段为英文全名或"城市 州码"（如 'California' / 'Los Angeles CA'）；
    // ip-api 的 state 是州码（'CA'），state_name 是英文全名（'California'）
    function _nearbyLocalFallback(geoCC, geoState, localLang) {
        var cc = (geoCC || '').toUpperCase();
        if (!cc) return [];
        var pool = (window.stations || []).filter(function(s) {
            return (s.countrycode || '').toUpperCase() === cc;
        });
        var stateName = (window.USER_LOCATION && window.USER_LOCATION.state_name) || '';
        var code = (geoState || '').toUpperCase();
        var picked = [];
        if (stateName) {
            picked = pool.filter(function(s) {
                return (s.state || '').toLowerCase().indexOf(stateName.toLowerCase()) >= 0;
            });
        }
        if (picked.length < 6 && code) {
            // 州码兜底：匹配 'CA' 这类独立出现或结尾的州码（如 'Los Angeles CA'）
            pool.forEach(function(s) {
                var st = (s.state || '').toUpperCase();
                if (!st || picked.indexOf(s) >= 0) return;
                if (st === code || st.indexOf(' ' + code) >= 0 || st.indexOf(code + ' ') >= 0) picked.push(s);
            });
        }
        if (!picked.length) picked = pool;   // 州省无匹配 → 国家级兜底
        // 有 GPS 经纬度时先按距离排序，否则按语种排序
        var _userLat = (window.USER_LOCATION && window.USER_LOCATION.geo_lat);
        var _userLon = (window.USER_LOCATION && window.USER_LOCATION.geo_long);
        if (typeof _userLat === 'number' && typeof _userLon === 'number') {
            picked.sort(function(a, b) {
                var aLat = a.geo_lat, aLon = a.geo_long;
                var bLat = b.geo_lat, bLon = b.geo_long;
                if (aLat == null || aLon == null) return 1;
                if (bLat == null || bLon == null) return -1;
                return _haversineDist(_userLat, _userLon, aLat, aLon)
                     - _haversineDist(_userLat, _userLon, bLat, bLon);
            });
        } else {
            // 本地语种优先排序（沿用场景歌单的排序逻辑）
            var _savedLang = window.currentLanguage;
            window.currentLanguage = localLang;
            _sortStationsByLang(picked);
            window.currentLanguage = _savedLang;
        }
        return picked.slice(0, 12);
    }

