// ============================================================
// SpeechRecognizer.swift — 端侧语音识别（Apple 系统 Speech，2026-11-28）
//
// 与 Android 的 LiteRT Whisper-Tiny 等价，但走系统 SFSpeechRecognizer：
//   · 流式 interim（边说边出字）
//   · 端侧识别（requiresOnDeviceRecognition 可用时优先，音频不出设备）
//
// 输入：HlsAudioDecoder 吐出的 16kHz mono float PCM
// 输出：onText(text, isFinal) 回调（后台线程）
//
// 注意：SFSpeechRecognizer(locale:) 需要完整 BCP-47 标签（en-US / zh-CN），
// 只给 "en" 在部分系统会返回 nil，必须做映射。
// ============================================================
import Foundation
import Speech
import AVFoundation

final class SpeechRecognizer {

    /// 识别结果回调（后台线程）。text 为当前句子，isFinal 是否句末结算。
    typealias TextSink = (String, Bool) -> Void

    var onText: TextSink?
    var onState: ((String, String) -> Void)?
    var onError: ((String) -> Void)?

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var active = false
    private var feedCount = 0
    private let audioQueue = DispatchQueue(label: "com.globalbreeze.speech", qos: .userInitiated)

    /// 直播流永不 naturally final（没有 endAudio 就没有 isFinal=true），
    /// 会导致 handleFinal/翻译永不触发。按累计音频时长定期封口结算一段，
    /// 再开新 request 继续，模拟句子边界。
    private var segmentSamples = 0
    private let segmentSamplesLimit = 16000 * 8   // 每 8 秒收一句
    private var sealed = false                    // endAudio 后到 final 回调之间，停止 append

    private let sampleRate: Double = 16000
    private let channels: AVAudioChannelCount = 1
    private lazy var format: AVAudioFormat = AVAudioFormat(
        commonFormat: .pcmFormatFloat32,
        sampleRate: sampleRate,
        channels: channels,
        interleaved: false)!

    // MARK: - 启动 / 停止

    func start(language: String) {
        audioQueue.async { [weak self] in self?.begin(language: language) }
    }

    func stop() {
        audioQueue.async { [weak self] in self?.stopLocked() }
    }

    /// 只能在 audioQueue 内调用：串行队列里再 async 一次 stop() 会在 begin 之后
    /// 才执行，把刚创建的识别请求立刻取消（原实现的隐蔽竞态）。
    private func stopLocked() {
        active = false
        task?.cancel()
        request?.endAudio()   // SFSpeechAudioBufferRecognitionRequest 无 cancel()，只有 endAudio()
        task = nil
        request = nil
        recognizer = nil
        sealed = false
        segmentSamples = 0
    }

    /// 喂 PCM（16kHz mono float，后台线程安全）
    func feed(_ samples: [Float]) {
        audioQueue.async { [weak self] in
            guard let self, self.active, !self.sealed, let req = self.request, !samples.isEmpty else { return }
            let n = AVAudioFrameCount(samples.count)
            guard let buf = AVAudioPCMBuffer(pcmFormat: self.format, frameCapacity: n) else { return }
            buf.frameLength = n
            samples.withUnsafeBufferPointer { src in
                guard let dst = buf.floatChannelData?.pointee, let from = src.baseAddress else { return }
                dst.update(from: from, count: samples.count)
            }
            req.append(buf)
            self.feedCount += 1
            self.segmentSamples += samples.count
            if self.feedCount == 1 || self.feedCount % 50 == 0 {
                RadioPlayerBridge.slog("[BRSub] ASR fed \(self.feedCount) batches, last=\(samples.count) samples")
            }
            // 直播流封口：满一段就 endAudio 让识别器结算 isFinal，
            // 回调里会自动 openRequest 重开，继续接后续音频。
            if self.segmentSamples >= self.segmentSamplesLimit {
                RadioPlayerBridge.slog("[BRSub] ASR 分段封口 samples=\(self.segmentSamples)")
                self.segmentSamples = 0
                self.sealed = true
                req.endAudio()
            }
        }
    }

    // MARK: - 内部

    private func begin(language: String) {
        stopLocked()
        let localeId = Self.localeIdentifier(for: language)
        let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId))
        guard let rec else {
            RadioPlayerBridge.slog("[BRSub] ASR 不支持语言 \(language) → \(localeId)")
            onError?("不支持的识别语言: \(language)")
            onState?("unavailable", localeId)
            return
        }
        recognizer = rec
        active = true
        segmentSamples = 0
        onState?("recognizing", localeId)
        RadioPlayerBridge.slog("[BRSub] ASR begin locale=\(localeId) onDevice=\(rec.supportsOnDeviceRecognition) available=\(rec.isAvailable)")

        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            guard let self else { return }
            RadioPlayerBridge.slog("[BRSub] ASR auth=\(status.rawValue)")
            if status == .authorized {
                self.audioQueue.async { self.openRequest() }
            } else {
                self.onState?("unavailable", "auth denied")
                self.onError?("语音识别未授权（状态=\(status.rawValue)）")
            }
        }
    }

    private func openRequest() {
        guard active, let recognizer else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.taskHint = .dictation
        // 端侧优先（隐私）；不支持端侧的系统自动回落网络
        if recognizer.supportsOnDeviceRecognition {
            req.requiresOnDeviceRecognition = true
        }
        req.shouldReportPartialResults = true   // 流式 interim
        request = req
        sealed = false
        RadioPlayerBridge.slog("[BRSub] ASR request opened onDevice=\(req.requiresOnDeviceRecognition)")

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let result {
                let text = result.bestTranscription.formattedString
                if !text.isEmpty { self.onText?(text, result.isFinal) }
            }
            if let error {
                self.onState?("unavailable", "session error")
                self.onError?("识别会话错误: \(error.localizedDescription)")
            }
            // 分段封口后的 final：重开新请求继续识别直播流。
            if let result, result.isFinal, self.active {
                self.audioQueue.async {
                    guard self.active else { return }
                    self.openRequest()
                }
            }
        }
    }

    /// "en" → "en-US"，"zh" → "zh-CN"；SFSpeechRecognizer 只认完整标签
    private static func localeIdentifier(for tag: String) -> String {
        let s = tag.lowercased().replacingOccurrences(of: "_", with: "-")
        let base = String(s.prefix(while: { $0 != "-" }))
        switch base {
        case "en": return "en-US"
        case "zh", "cmn", "mandarin", "chinese": return "zh-CN"
        case "ja": return "ja-JP"
        case "ko": return "ko-KR"
        case "fr": return "fr-FR"
        case "de": return "de-DE"
        case "es": return "es-ES"
        default: return s.contains("-") ? s : "\(base)-\(base.uppercased())"
        }
    }
}
