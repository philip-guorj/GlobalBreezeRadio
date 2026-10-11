/**
 * captions-worker.js — Web Worker 推理引擎
 *
 * 通过 importScripts 加载 transformers.js（同一目录下 vendors 文件夹）
 * 模型文件通过 transformers.js 内置的 fetch 从远程服务器下载
 *
 * 维护 30s 环形缓冲（16kHz float32）
 * 接收主线程转发的音频数据，持续写入环形缓冲
 * 每 10s 执行一次 Whisper pipeline 推理
 * 通过 postMessage 返回转录结果
 *
 * 消息协议（接收）：
 *   {type:'init',  remoteHost:str, cdnPrefix:str}  — 初始化模型
 *   {type:'audio', samples:Float32Array}             — 音频数据写入环形缓冲
 *   {type:'start'}                                   — 启动推理循环
 *   {type:'stop'}                                    — 停止推理循环
 *
 * 消息协议（发送）：
 *   {type:'progress',     status,file,loaded,total,progress}  — 模型下载进度
 *   {type:'ready'}                                            — 模型就绪
 *   {type:'transcription', text}                               — 转录结果
 *   {type:'error',         message}                            — 错误
 */
// 加载 transformers.js（同源加载，避免 Blob Worker 的 null origin 限制）
importScripts('js/vendor/transformers.min.js');

(function() {
    'use strict';

    // ============ 常量 ============
    const SAMPLE_RATE = 16000;
    const BUFFER_SECONDS = 10;
    const INFERENCE_INTERVAL = 10; // 秒
    const RING_SIZE = SAMPLE_RATE * 30; // 30s 环形缓冲

    const WHISPER_MODEL_ID = 'Xenova/whisper-tiny';

    // ============ 状态 ============
    var WASM_BASE = '';          // 实际由主线程通过 cdnPrefix 传入，此默认值仅在 Blob Worker 回退时被覆盖
    var ringBuffer = new Float32Array(RING_SIZE);
    var ringPos = 0;
    var ringFull = false;
    var pipeline = null;         // transformers.pipeline 函数
    var transcriber = null;      // pipeline('automatic-speech-recognition', ...) 返回的 pipe
    var active = false;
    var inferenceTimer = null;
    var lastTranscription = '';
    var initialized = false;

    // ============ 环形缓冲 ============

    function _writeRing(samples) {
        for (var i = 0; i < samples.length; i++) {
            ringBuffer[ringPos++] = samples[i];
            if (ringPos >= RING_SIZE) {
                ringPos = 0;
                ringFull = true;
            }
        }
    }

    function _readRing() {
        var bufLen = SAMPLE_RATE * BUFFER_SECONDS;
        var out = new Float32Array(bufLen);
        if (ringPos >= bufLen) {
            out.set(ringBuffer.subarray(ringPos - bufLen, ringPos));
        } else if (ringFull) {
            // 跨环边界读取
            var tail = ringBuffer.subarray(RING_SIZE - (bufLen - ringPos));
            out.set(tail, 0);
            out.set(ringBuffer.subarray(0, ringPos), tail.length);
        } else {
            out = ringBuffer.subarray(0, ringPos).slice();
        }
        return out;
    }

    // ============ 模型初始化 ============

    function _initTransformer(remoteHost, cdnPrefix) {
        if (initialized) return Promise.resolve();

        return new Promise(function(resolve, reject) {
            var tf = self.transformers;
            if (!tf) {
                self.postMessage({ type: 'error', message: 'transformers.js 未正确加载' });
                reject(new Error('transformers.js not loaded'));
                return;
            }

            // 配置环境
            tf.env.cacheDir = 'radio-captions-v2';

            // 禁用本地模型路径（Blob Worker 无法解析本地路径）
            tf.env.allowLocalModels = false;
            tf.env.allowRemoteModels = true;

            // 模型文件和 WASM 路径均从 CDN 加载
            tf.env.remoteHost = remoteHost;
            tf.env.backends.onnx.wasm.wasmPaths = cdnPrefix || WASM_BASE;

            pipeline = tf.pipeline;

            // 创建语音识别流水线
            var options = {
                quantized: true,
                progress_callback: function(progress) {
                    try {
                        var pct = null;
                        if (progress.loaded != null && progress.total != null && progress.total > 0) {
                            pct = (progress.loaded / progress.total) * 100;
                        } else if (progress.progress != null) {
                            pct = progress.progress > 1 ? progress.progress : progress.progress * 100;
                        }
                        var status = progress.status || 'downloading';
                        var fileStr = progress.file || '';
                        if (fileStr) {
                            var parts = fileStr.split('/');
                            fileStr = parts[parts.length - 1];
                        }
                        self.postMessage({
                            type: 'progress',
                            status: status,
                            file: progress.file,
                            loaded: progress.loaded,
                            total: progress.total,
                            progress: pct,
                        });
                    } catch(e) {
                        // 静默
                    }
                },
            };

            pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, options).then(function(pipe) {
                transcriber = pipe;
                initialized = true;
                self.postMessage({ type: 'ready' });
                resolve();
            }).catch(function(err) {
                self.postMessage({ type: 'error', message: '模型初始化失败: ' + err.message });
                reject(err);
            });
        });
    }

    // ============ 推理调度 ============

    function _doTranscribe() {
        if (!transcriber || !active) return;

        var audioData = _readRing();
        if (audioData.length < SAMPLE_RATE * 2) return; // 不足 2 秒跳过

        transcriber(audioData, {
            sampling_rate: SAMPLE_RATE,
            return_timestamps: false,
            language: null,
            chunk_length_s: BUFFER_SECONDS,
            stride_length_s: 2,
            force_full_sequences: true,
            max_new_tokens: 80,
        }).then(function(result) {
            if (!active) return;
            var text = (result && result.text) || '';
            text = text.trim();
            if (text && text !== lastTranscription) {
                lastTranscription = text;
                self.postMessage({ type: 'transcription', text: text });
            }
        }).catch(function(err) {
            self.postMessage({ type: 'error', message: '推理失败: ' + err.message });
        });
    }

    function _startInferenceLoop() {
        if (inferenceTimer) return;
        inferenceTimer = setInterval(function() {
            if (!active) return;
            _doTranscribe();
        }, INFERENCE_INTERVAL * 1000);
    }

    function _stopInferenceLoop() {
        if (inferenceTimer) {
            clearInterval(inferenceTimer);
            inferenceTimer = null;
        }
    }

    // ============ 消息路由 ============

    self.addEventListener('message', function(e) {
        var msg = e.data;
        if (!msg || !msg.type) return;

        switch (msg.type) {
            case 'init':
                _initTransformer(msg.remoteHost, msg.cdnPrefix).catch(function(err) {
                    console.warn('[captions-worker] 初始化失败:', err.message);
                });
                break;

            case 'audio':
                if (msg.samples && msg.samples.length > 0) {
                    _writeRing(msg.samples);
                }
                break;

            case 'start':
                active = true;
                if (transcriber) {
                    // 立即执行一次推理
                    _doTranscribe();
                    _startInferenceLoop();
                }
                break;

            case 'stop':
                active = false;
                _stopInferenceLoop();
                ringPos = 0;
                ringFull = false;
                lastTranscription = '';
                break;
        }
    });

    console.log('[captions-worker] 已加载');
})();
