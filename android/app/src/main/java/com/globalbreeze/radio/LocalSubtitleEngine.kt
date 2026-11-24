package com.globalbreeze.radio

import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.annotation.RequiresApi
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.common.audio.AudioSource
import com.google.mlkit.genai.speechrecognition.SpeechRecognition
import com.google.mlkit.genai.speechrecognition.SpeechRecognizer
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.SpeechRecognizerResponse
import com.google.mlkit.genai.speechrecognition.speechRecognizerOptions
import com.google.mlkit.genai.speechrecognition.speechRecognizerRequest
import com.google.mlkit.genai.speechtranslation.SpeechTranslation
import com.google.mlkit.genai.speechtranslation.SpeechTranslator
import com.google.mlkit.genai.speechtranslation.SpeechTranslatorOptions
import com.google.mlkit.genai.speechtranslation.SpeechTranslatorRequest
import com.google.mlkit.genai.speechtranslation.SpeechTranslatorResponse
import com.google.mlkit.genai.speechtranslation.TranslationAudio
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import java.io.FileOutputStream
import java.util.Locale

/**
 * 端侧字幕引擎（2026-11-24）
 *
 * 旗舰 Android 上用 ML Kit GenAI 双 client：
 *   - SpeechRecognizer：外部 PCM (via PFD pipe) → 原文 partial/final
 *   - SpeechTranslator：同一份 PCM (via Channel) → 目标语言译文
 *
 * PCM 由 LocalSubtitleProcessor 从 ExoPlayer 渲染链旁路 tap，经 JNI 桥 onPcm() 送入。
 * 结果经 Callback 回传，最终由 LocalSubtitleBridge evaluateJavascript 送 WebView。
 *
 * 全部 @RequiresApi(26)：ML Kit GenAI 最低 API 26；非旗舰机型 checkStatus 会返回
 * UNAVAILABLE/DOWNLOADABLE，UI 据此降级。minSdk 仍为 24，由 Java 桥侧做版本守卫。
 */
@RequiresApi(Build.VERSION_CODES.O)
class LocalSubtitleEngine(private val callback: Callback) {

    interface Callback {
        fun onState(state: String, detail: String)          // idle/initializing/ready/downloading/unsupported/error/active
        fun onOriginal(text: String, final: Boolean)
        fun onTranslated(text: String)
        fun onError(message: String)
    }

    companion object {
        private const val TAG = "LocalSubtitleEngine"
        private const val SAMPLE_RATE = 16000
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private var recognizer: SpeechRecognizer? = null
    private var translator: SpeechTranslator? = null

    // Recognition: PFD 写端（PCM 实时写入）
    private var pipe: Array<ParcelFileDescriptor>? = null
    private var pcmOut: FileOutputStream? = null

    // Translation: Channel → Flow
    private var translationChannel: Channel<TranslationAudio>? = null

    private var srcLocale: Locale = Locale.US
    private var dstLocale: Locale = Locale.CHINA
    private var jobs = mutableListOf<Job>()

    @Volatile
    private var active = false
    @Volatile
    private var ready = false

    /** 设备是否具备端侧字幕能力（同步判断版本；模型可用性走异步 ensureReady） */
    fun isDeviceSupported(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        return try {
            val opts: SpeechRecognizerOptions = speechRecognizerOptions {
                locale = Locale.US
                preferredMode = SpeechRecognizerOptions.Mode.MODE_ADVANCED
            }
            val client = SpeechRecognition.getClient(opts)
            // checkStatus 是 suspend；此处同步调用用 runBlocking（JS isSupported 是同步接口）。
            val st = runBlocking { client.checkStatus() }
            client.close()
            Log.d(TAG, "isDeviceSupported: checkStatus=$st")
            // AVAILABLE 直接可用；DOWNLOADABLE 表示机型支持但需下模型
            st == FeatureStatus.AVAILABLE || st == FeatureStatus.DOWNLOADABLE
        } catch (e: Exception) {
            Log.w(TAG, "isDeviceSupported error: ${e.message}")
            false
        }
    }

    /**
     * 初始化：检查两个 client 的状态，必要时下载模型，然后 warmup。
     * 完成后回调 onState("ready")；失败回调 onState("unsupported"/"error")。
     */
    fun ensureReady(srcLang: String, dstLang: String) {
        srcLocale = localeOf(srcLang, Locale.US)
        dstLocale = localeOf(dstLang, Locale.CHINA)
        if (srcLocale.language == dstLocale.language) dstLocale = Locale.CHINA

        scope.launch {
            try {
                callback.onState("initializing", "")
                if (!createClients()) return@launch

                // Recognition 模型
                val recStatus = recognizer!!.checkStatus()
                Log.d(TAG, "recognition status=$recStatus")
                if (recStatus == FeatureStatus.DOWNLOADABLE) {
                    callback.onState("downloading", "recognition")
                    if (!downloadRecognition()) return@launch
                } else if (recStatus != FeatureStatus.AVAILABLE) {
                    callback.onState("unsupported", "recognition:$recStatus")
                    return@launch
                }

                // Translation 模型
                val transStatus = translator!!.checkStatus()
                Log.d(TAG, "translation status=$transStatus")
                if (transStatus == FeatureStatus.DOWNLOADABLE) {
                    callback.onState("downloading", "translation")
                    if (!downloadTranslation()) return@launch
                } else if (transStatus != FeatureStatus.AVAILABLE) {
                    // 翻译模型不可用 → 仍可用原文，但双行降级为单行；不视为完全不支持
                    callback.onState("partial", "translation:$transStatus")
                }

                // warmup 降首字延迟
                try { recognizer!!.warmup() } catch (e: Exception) { Log.w(TAG, "warmup rec: ${e.message}") }
                ready = true
                callback.onState("ready", "")
            } catch (e: Exception) {
                Log.e(TAG, "ensureReady error: ${e.message}")
                callback.onError(e.message ?: "init failed")
                callback.onState("error", e.message ?: "")
            }
        }
    }

    private fun createClients(): Boolean {
        try {
            recognizer?.close()
            translator?.close()
            val recOpts: SpeechRecognizerOptions = speechRecognizerOptions {
                locale = srcLocale
                preferredMode = SpeechRecognizerOptions.Mode.MODE_ADVANCED
            }
            recognizer = SpeechRecognition.getClient(recOpts)
            val transOpts = SpeechTranslatorOptions.Builder(srcLocale, dstLocale).build()
            translator = SpeechTranslation.getClient(transOpts)
            return true
        } catch (e: Exception) {
            Log.e(TAG, "createClients error: ${e.message}")
            callback.onState("unsupported", e.message ?: "")
            return false
        }
    }

    private suspend fun downloadRecognition(): Boolean {
        var ok = false
        try {
            recognizer!!.download().collect { st ->
                when (st) {
                    is DownloadStatus.DownloadProgress -> callback.onState("downloading", "recognition")
                    is DownloadStatus.DownloadCompleted -> ok = true
                    is DownloadStatus.DownloadFailed -> {
                        callback.onError("recognition download failed: ${st.e.message}")
                    }
                    else -> {}
                }
            }
        } catch (e: Exception) {
            callback.onError("download: ${e.message}")
        }
        return ok
    }

    private suspend fun downloadTranslation(): Boolean {
        var ok = false
        try {
            translator!!.download().collect { st ->
                when (st) {
                    is DownloadStatus.DownloadProgress -> callback.onState("downloading", "translation")
                    is DownloadStatus.DownloadCompleted -> ok = true
                    is DownloadStatus.DownloadFailed -> {
                        callback.onError("translation download failed: ${st.e.message}")
                    }
                    else -> {}
                }
            }
        } catch (e: Exception) {
            callback.onError("download: ${e.message}")
        }
        return ok
    }

    /** 开始识别会话：启动 PFD 写线程 + 两个 client 的流式收集 */
    fun start() {
        if (!ready || active) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        scope.launch {
            try {
                active = true
                callback.onState("active", "")

                // ---- Recognition: PFD pipe ----
                pipe = ParcelFileDescriptor.createPipe()
                pcmOut = FileOutputStream(pipe!![1].fileDescriptor)
                val request = speechRecognizerRequest {
                    audioSource = AudioSource.fromPfd(pipe!![0], AudioSource.Mode.STREAMING)
                }
                jobs += scope.launch {
                    try {
                        recognizer!!.startRecognition(request).collect { resp ->
                            when (resp) {
                                is SpeechRecognizerResponse.PartialTextResponse ->
                                    callback.onOriginal(resp.text, false)
                                is SpeechRecognizerResponse.FinalTextResponse ->
                                    callback.onOriginal(resp.text, true)
                                is SpeechRecognizerResponse.ErrorResponse ->
                                    callback.onError("ASR: ${resp.e.message}")
                                else -> {}
                            }
                        }
                    } catch (e: Exception) {
                        callback.onError("ASR flow: ${e.message}")
                    }
                }

                // ---- Translation: Channel → Flow ----
                val channel = Channel<TranslationAudio>(64)
                translationChannel = channel
                jobs += scope.launch {
                    try {
                        val req = SpeechTranslatorRequest.Builder(channel.receiveAsFlow()).build()
                        translator!!.startTranslation(req).collect { resp ->
                            when (resp) {
                                is SpeechTranslatorResponse.Text -> callback.onTranslated(resp.translatedText)
                                is SpeechTranslatorResponse.ErrorResponse ->
                                    callback.onError("Trans: ${resp.e.message}")
                                else -> {}
                            }
                        }
                    } catch (e: Exception) {
                        callback.onError("Trans flow: ${e.message}")
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "start error: ${e.message}")
                callback.onError("start: ${e.message}")
                stop()
            }
        }
    }

    /**
     * 喂入一帧 16kHz mono 16bit PCM（由 LocalSubtitleProcessor 降采样后调用）。
     * 同字节同时写 Recognition pipe 与 Translation channel。
     */
    fun onPcm(pcm: ByteArray) {
        if (!active) return
        // Recognition（写 pipe，实时速率由 processor 侧节奏保证）
        try { pcmOut?.write(pcm); pcmOut?.flush() } catch (e: Exception) { /* pipe 关闭时忽略 */ }
        // Translation（offer 而非 send，满了丢帧，避免阻塞音频线程）
        val ch = translationChannel
        if (ch != null && !ch.isClosedForSend) {
            ch.trySend(TranslationAudio(srcLocale, pcm))
        }
    }

    /** 停止会话并释放流式资源；client 保留以便下次快速 restart */
    fun stop() {
        active = false
        ready = false
        jobs.forEach { it.cancel() }
        jobs.clear()
        try { pcmOut?.close() } catch (e: Exception) {}
        pcmOut = null
        try { translationChannel?.close() } catch (e: Exception) {}
        translationChannel = null
        try { pipe?.get(0)?.close(); pipe?.get(1)?.close() } catch (e: Exception) {}
        pipe = null
        scope.launch {
            try { recognizer?.stopRecognition() } catch (e: Exception) {}
        }
        callback.onState("idle", "")
    }

    /** 彻底释放（页面退出 / 换台） */
    fun release() {
        stop()
        try { recognizer?.close() } catch (e: Exception) {}
        try { translator?.close() } catch (e: Exception) {}
        recognizer = null
        translator = null
    }

    private fun localeOf(tag: String, fallback: Locale): Locale = try {
        Locale.Builder().setLanguageTag(tag).build()
    } catch (e: Exception) {
        fallback
    }
}
