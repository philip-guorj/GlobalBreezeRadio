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
    /// 会导致 handleFinal/翻译永不触发。需要在合适时机主动 endAudio 封口结算。
    ///
    /// 完整句子封口（2026-11-29 定稿：用户要求完整句子 + 翻译 + 与音频同步）：
    ///   · **停顿封口是主路径** —— 播报人真正停顿才结算，句界自然完整（用户 23:16 明确「到停顿」）；
    ///   · **4 秒软上限** —— 连续播报不停顿时切一次（真机 5s 仍出 101 字符长句 → 翻译 2~9s 不稳定）；
    ///   · 10 秒硬兜底 —— 极端情况保底；
    ///   · 句末标点 / 1.5 秒最小长度 —— 辅助提前切分与防碎句；
    ///   · 预翻译把翻译耗时藏进封口等待，命中即零等待上屏。
    private var segmentSamples = 0
    private let segmentSamplesLimit = 16000 * 10         // 10 秒硬兜底（极端情况才触发）
    private let softLimitSamples = 16000 * 4             // 4 秒软上限（连读不停时切一次）
    private let minPunctuationSamples = 16000 * 3 / 2    // 标点封口的最小长度 1.5 秒
    private var sealed = false                    // endAudio 后到 final 回调之间，停止 append
    /// 封口 → final 回调之间仍持续到来的 PCM：不能丢（8s 时丢一小截不明显，
    /// 3s 时会丢掉近半句）。暂存，新 request 打开后一次性补喂。
    private var pendingDuringSeal: [Float] = []
    private let maxPendingSamples = 16000 * 20    // 保护：兜底 10s 后仍要留足补喂余量

    /// 停顿封口（2026-11-29 五次校准：仍按句子，阈值微调）。
    /// 用户要「到停顿」，但 1.1s 对快语速偏严 —— 真机出现 6~9 秒/60~80 词的单句，
    /// 服务端翻译要 2~6s、容易超时。降到 0.9s：仍是句间停顿（词间换气通常 <0.7s），
    /// 但能把长句切成 3~6 秒的适中长度，翻译压力与滞后都更可控。
    private var stallGeneration = 0
    private var lastInterimText = ""
    private var lastTextChangeAt = Date()
    private let stallIdleSec = 0.9
    private let minStallChars = 20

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
        pendingDuringSeal.removeAll()
        stallGeneration += 1
        lastInterimText = ""
    }

    /// 把一段 PCM 包装成 16kHz mono buffer 喂给指定 request（只能在 audioQueue 内调用）
    private func append(_ samples: [Float], to req: SFSpeechAudioBufferRecognitionRequest) {
        guard !samples.isEmpty else { return }
        let n = AVAudioFrameCount(samples.count)
        guard let buf = AVAudioPCMBuffer(pcmFormat: self.format, frameCapacity: n) else { return }
        buf.frameLength = n
        samples.withUnsafeBufferPointer { src in
            guard let dst = buf.floatChannelData?.pointee, let from = src.baseAddress else { return }
            dst.update(from: from, count: samples.count)
        }
        req.append(buf)
    }

    /// 喂 PCM（16kHz mono float，后台线程安全）
    func feed(_ samples: [Float]) {
        audioQueue.async { [weak self] in
            guard let self, self.active, let req = self.request, !samples.isEmpty else { return }
            if self.sealed {
                // 封口等待 final 期间到达的音频先存着，新 request 打开后补喂。
                if self.pendingDuringSeal.count + samples.count <= self.maxPendingSamples {
                    self.pendingDuringSeal.append(contentsOf: samples)
                } else {
                    let drop = min(samples.count, self.maxPendingSamples / 4)
                    self.pendingDuringSeal.removeFirst(drop)
                    self.pendingDuringSeal.append(contentsOf: samples)
                    RadioPlayerBridge.slog("[BRSub] ASR sealed 缓冲超限，丢弃最旧 \(drop) samples")
                }
                return
            }
            self.append(samples, to: req)
            self.feedCount += 1
            self.segmentSamples += samples.count
            if self.feedCount == 1 || self.feedCount % 50 == 0 {
                RadioPlayerBridge.slog("[BRSub] ASR fed \(self.feedCount) batches, last=\(samples.count) samples")
            }
            // ① 停顿封口（按句子）：识别文本 1.1s 没新增词 + 已够 20 字符 → 句尾。
            //    放在 feed 心跳里而非识别回调：停顿后 SFSpeech 不再吐结果，
            //    回调会停，只有持续到来的 PCM 才能检测到「已经沉默多久」。
            //    阈值不能再低：0.45s 会把词间换气当成句尾，一句切成好几个碎片。
            if !self.lastInterimText.isEmpty,
               self.segmentSamples >= self.minPunctuationSamples,
               self.lastInterimText.count >= self.minStallChars,
               Date().timeIntervalSince(self.lastTextChangeAt) >= self.stallIdleSec {
                self.seal(reason: "停顿")
                return
            }
            // ② 5 秒软上限（2026-11-29 用户选定）：连续快速播报时句间几乎不留
            //    0.9s 空白，句长会涨到 9~10 秒 / 60~80 词，一屏字数太多不好读。
            //    超过 5 秒且已够 20 字符，就在「当前词边界」主动结算一次。
            //    注意：这是软上限 —— 正常停顿会先于它触发（0.9s 停顿 VS 5s），
            //    只有连读不停时才由它接管，所以不会把正常句子切碎。
            if self.segmentSamples >= self.softLimitSamples,
               self.lastInterimText.count >= self.minStallChars {
                self.seal(reason: "4s软上限")
                return
            }
            // ③ 10 秒硬兜底（防极端情况句子无限增长）
            if self.segmentSamples >= self.segmentSamplesLimit {
                self.seal(reason: "10s兜底")
            }
        }
    }

    /// 主动封口结算（只能在 audioQueue 内调用）。
    /// endAudio 让识别器吐 isFinal，回调里会自动 openRequest 重开新请求。
    private func seal(reason: String) {
        guard active, !sealed, let req = request else { return }
        RadioPlayerBridge.slog("[BRSub] ASR 封口(\(reason)) samples=\(segmentSamples)")
        segmentSamples = 0
        sealed = true
        req.endAudio()
    }

    /// 识别文本是否以句末标点结尾（句尾可能带引号/括号，先剥掉）
    private static func endsSentence(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let tail = t.trimmingCharacters(in: CharacterSet(charactersIn: "\"'”’)]）」』"))
        guard let last = tail.last else { return false }
        return ".!?。！？…".contains(last)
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
        // 新请求从头累积：generation 隔离旧请求的 callbacks，清空停顿检测旧文本，
        // 重置计时基准，避免上一句旧文本让新句立刻误判「停顿」提前封口。
        stallGeneration += 1
        let gen = stallGeneration
        lastInterimText = ""
        lastTextChangeAt = Date()
        RadioPlayerBridge.slog("[BRSub] ASR request opened onDevice=\(req.requiresOnDeviceRecognition)")

        // 补喂封口期间暂存的音频：短句分段下这段不能丢，否则字幕会断句。
        let pending = pendingDuringSeal
        pendingDuringSeal.removeAll()
        if !pending.isEmpty {
            append(pending, to: req)
            segmentSamples = pending.count % segmentSamplesLimit
            RadioPlayerBridge.slog("[BRSub] ASR 补喂封口期音频 samples=\(pending.count)")
        }

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let result {
                let text = result.bestTranscription.formattedString
                if !text.isEmpty { self.onText?(text, result.isFinal) }
                // 只在 audioQueue 内更新识别文本状态 + 判定标点封口，避免与 feed 竞态。
                // generation 隔离：旧请求的 callbacks 绝不能污染新请求的停顿检测。
                self.audioQueue.async {
                    guard self.active, !self.sealed, self.stallGeneration == gen else { return }
                    // 只有「词数真的增加」才算有新内容。SFSpeech 会用微调后的
                    // 置信度反复吐同一文本（或只补个标点），若按 text 变化刷新，
                    // 停顿计时被无限重置 → 停顿封口永不触发 → 每句都等 3s 兜底，
                    // 这就是字幕晚 2.5s 的主因。
                    let wordCount = text.split(separator: " ").count
                    let lastWordCount = self.lastInterimText.split(separator: " ").count
                    if !text.isEmpty, wordCount > lastWordCount {
                        self.lastInterimText = text
                        self.lastTextChangeAt = Date()
                    }
                    // 标点封口：interim 出现句末标点且够长 → 整句结算。
                    // 注意标点后若又跟词则不再算句尾（formattedString 累积）。
                    if !result.isFinal, Self.endsSentence(text),
                       self.segmentSamples >= self.minPunctuationSamples {
                        self.seal(reason: "标点")
                    }
                }
            }
            if let error {
                // 封口后报错会永远停在 sealed（final 不来）→ 字幕彻底停摆。
                // 这种是可自愈的分段边界错误：静默重开，不报 unsupported 误伤前端切云端。
                if self.sealed {
                    RadioPlayerBridge.slog("[BRSub] ASR 封口期会话错误，自愈重开: \(error.localizedDescription)")
                    self.audioQueue.async {
                        guard self.active else { return }
                        self.openRequest()
                    }
                    return
                }
                self.onState?("unavailable", "session error")
                self.onError?("识别会话错误: \(error.localizedDescription)")
                return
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
