// ============================================================
// LocalSubtitleBridge.swift — iOS 端侧字幕桥（window.BRLocalSubtitle）
//
// 与 Android 的 LocalSubtitleBridge（Java）协议逐字段对齐（2026-11-28）：
//   JS → 原生（经 webkit.messageHandlers 的 postMessage）：
//     start(srcLang, dstLang)       → 触发解码 + 识别（异步，状态回调）
//     begin()                       → ready 后真正开始（与 Android 同序）
//     stop()                        → 停止采集 + 识别
//     isSupported() / getState()    → 同步读
//
//   原生 → JS（evaluateJavaScript）：
//     window._onBRLocalSubtitleState(json)     {state, detail}
//     window._onBRLocalSubtitleOriginal(json)  {text, final}
//     window._onBRLocalSubtitleTranslated(json){text}
//     window._onBRLocalSubtitleError(json)     {message}
//
// 内部音频来源（播放器内部音频，非麦克风外放）：
//   HlsAudioDecoder 并行拉电台流（.m3u8 / MP3 / AAC）→ 16kHz PCM
//     → SpeechRecognizer（SFSpeechRecognizer 端侧流式识别）→ 原文
//     → 云端 /api/v2/translate → 译文
//     翻译失败/超时 → 端侧兜底：直接把原文顶到译文行（字幕不中断）
//
// 电台流地址由 RadioPlayerBridge 在 play() 时通知（播放器实际使用的 URL，
// 与 AVPlayer 同一路出口），前端 BRLocalSubtitle.start() 只传语言。
// ============================================================
import Foundation
import WebKit
import UIKit
import Capacitor

final class LocalSubtitleBridge: NSObject {

    static let shared = LocalSubtitleBridge()

    /// 更新域（与 RadioPlayerBridge.getUpdateHost 一致；iOS 只有生产 App，无沙箱分流）
    private static let updateHost = "https://breezeradio.com.cn"

    private var started = false
    private var active = false
    private var currentStreamUrl = ""
    private var currentSrcLang = "en"
    private var currentDstLang = "zh"
    private var lastTranslatedSource = ""
    private var fallbackNotified = false

    /// PCM 来源：AVPlayer 的 MTAudioProcessingTap 旁路（2026-11-29 根治 HLS）。
    /// HlsAudioDecoder 保留在工程中（iOS 裸 TS 诊断记录），但不再作为字幕输入。
    private let decoder = HlsAudioDecoder()
    private let tap = AudioTapCollector.shared
    private let recognizer = SpeechRecognizer()
    /// 并发队列：翻译是网络请求（2~6s），串行会让下一句排队等上一句，
    /// 造成日志里 6s 的双倍滞后。并发 + pairSeq 防乱序覆盖才是正确解。
    private let workQ = DispatchQueue(label: "com.globalbreeze.subtitlebridge", qos: .userInitiated, attributes: .concurrent)
    private let stateLock = NSLock()
    private var wireOnce = false

    /// 原译文成对上屏的序号/兜底标记：interim 不再单独吐英文，
    /// final 后启动 2.5 秒兜底（翻译慢时先出原文），译文回来则两行一起出。
    private var pairSeq = 0
    private var pairShown = false

    /// 预翻译缓存：interim 阶段就对"已经成句"的文本后台翻译，final 时命中直接出，
    /// 把翻译耗时藏进封口等待，消除「长度合适但滞后 3 秒」里的翻译那一段。
    /// key = 原文，value = 译文；只保留最近若干条，换台/停止清空。
    private var prefetchCache: [String: String] = [:]
    private var prefetchCandidate = ""
    /// 在途预翻译任务集合（2026-11-29 三次校准：改为并行多在途，不再互相取消）。
    /// 真机数据：interim 最后一条候选常在 final 前 0.02~0.05 秒才发出，
    /// 而翻译要 0.6~1.7 秒 → 必然来不及。旧实现「取消在途」把这个快要回来的
    /// 好候选杀掉了。改为允许多个在途并行（服务端实测单请求 2s，3~4 并发无压力），
    /// 让早发起的完整候选能回来入缓存，final 时自然命中一个足够接近的。
    private var inflightPrefetches: [(text: String, task: URLSessionDataTask?, startedAt: Date)] = []
    /// 在途请求的译文回调列表（按 text 索引）：final 未命中缓存时，若某个在途
    /// 与 final 足够接近，就等它回来（最多 1.2s）直接用，不另发实时翻译请求。
    private var inflightWaiters: [(String) -> Void] = []

    // MARK: - 注册

    func activate() {
        wire()
        registerHandler()
        brlog("LocalSubtitleBridge 已注册（iOS 端侧字幕，内部音频）")
    }

    /// 由 RadioPlayerBridge 在 play(url:) 时通知：播放器真正使用的流地址。
    func notifyCurrentStreamUrl(_ url: String) {
        currentStreamUrl = url
        brlog("notifyCurrentStreamUrl: \(url.prefix(60))")
    }

    /// JS 侧 BRLocalSubtitle.start() 的落点（经 WK message handler 转发）。
    func jsStart(src: String, dst: String) {
        start(srcLang: src, dstLang: dst)
    }

    func jsBegin()  { begin() }
    func jsStop()   { stop() }

    func registerHandler(in wv: WKWebView) {
        guard !wireOnce else { return }
        wireOnce = true
        let ucc = wv.configuration.userContentController
        ucc.add(self, name: Self.handlerName)
        // 用户脚本只对「之后」的页面加载生效；atDocumentStart 保证整页刷新后
        // BRLocalSubtitle 仍存在，另外补几次即时注入覆盖当前已加载的页面。
        // 与 RadioPlayerBridge 的做法一致。
        let script = WKUserScript(source: Self.jsShim,
                                  injectionTime: .atDocumentStart,
                                  forMainFrameOnly: true)
        ucc.addUserScript(script)
        for delay in [0.0, 0.5, 1.5, 3.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, let wv = Self.findBridgeWebView() else { return }
                wv.evaluateJavaScript(Self.jsShim) { _, err in
                    if let err { self.brlog("jsShim 注入失败: \(err.localizedDescription)") }
                }
            }
        }
    }

    private func registerHandler() {
        guard !wireOnce else { return }
        guard let wv = Self.findBridgeWebView() else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.registerHandler()
            }
            return
        }
        registerHandler(in: wv)
    }

    static let handlerName = "brLocalSubtitle"

    private func wire() {
        // PCM 从 AVPlayer 的 audio tap 来（系统解码后的干净信号，HLS/MP3 通用）。
        // tap 回调在 consumerQ 线程，只做非阻塞入队。
        tap.onPcm = { [weak self] pcm in
            guard let self, self.active else { return }
            self.recognizer.feed(pcm)
        }
        recognizer.onText = { [weak self] text, isFinal in
            guard let self, self.active else { return }
            if !text.trimmingCharacters(in: .whitespaces).isEmpty { self.gotText = true }
            // formattedString 在单个 request 内累积，用 lastSentence 只取当前句。
            let sentence = self.lastSentence(text)
            guard !sentence.isEmpty else { return }

            if !isFinal {
                // 边说边预翻译：interim 文本一旦成句（末尾标点或够长），就后台开翻。
                // 这样翻译与「继续说完这句」并行，final 时译文大概率已就绪 → 滞后
                // 只剩封口等待本身（用户认可的句子长度），不再额外叠加翻译耗时。
                self.prefetch(sentence)
                return
            }

            // final：原文 + 译文「成对」一次性 emit，前端看不到中间态。
            RadioPlayerBridge.slog("[BRSub] 原文 final=true len=\(sentence.count) \"\(String(sentence.prefix(120)))\"")
            let seq = self.nextPair()
            // 命中预翻译缓存 → 零等待上屏；未命中才走实时翻译（含 2.5s 兜底）。
            var cached: String?
            self.stateLock.lock()
            cached = self.prefetchCache[sentence]
            // interim 定稿与 final 常差一两个词：只在「双向近似」时复用译文。
            // 旧实现取最长公共前缀且无门槛 → "Shotgun I don't know" 的译文配给
            // final "Shotgun"、半句译文配给整句，正是这次中英对不上的根因。
            if cached == nil {
                var bestKey: String?
                var bestLen = 0
                for k in self.prefetchCache.keys {
                    guard Self.safeMatch(k, sentence) else { continue }
                    // 近似句里挑最长（最贴近 final）的那个候选
                    if k.count > bestLen { bestLen = k.count; bestKey = k }
                }
                if let k = bestKey { cached = self.prefetchCache[k] }
            }
            self.stateLock.unlock()
            if let hit = cached, !hit.isEmpty {
                RadioPlayerBridge.slog("[BRSub] 预翻译命中，零等待上屏 len=\(hit.count)")
                self.showPair(original: sentence, translated: hit)
            } else if let waited = self.waitForInflight(finalText: sentence, timeout: 2.2) {
                // 在途预翻译正好对上这句：复用它，不另发请求（服务端压力不增）
                RadioPlayerBridge.slog("[BRSub] 等在途预翻译命中，上屏 len=\(waited.count)")
                self.showPair(original: sentence, translated: waited)
            } else {
                RadioPlayerBridge.slog("[BRSub] 预翻译未命中，实时翻译")
                self.translate(sentence, seq: seq)
            }
        }
        recognizer.onState = { [weak self] s, d in
            guard let self else { return }
            // 前端只在 state=ready 时装看门狗并调 begin()；识别会话真正打开后
            // 才报 ready，避免 15s 看门狗过早启动误切云端。
            if s == "recognizing" {
                self.emitState("ready", d)
            } else if s == "unavailable" {
                self.emitState("unsupported", d)
            }
        }
        recognizer.onError = { [weak self] m in
            guard let self else { return }
            self.emit("_onBRLocalSubtitleError", ["message": m])
            self.emitState("unsupported", m)   // 让前端回落云端，别只留一行错误
        }
    }

    private var gotText = false

    // MARK: - 状态机

    func start(srcLang: String, dstLang: String) {
        currentSrcLang = Self.normalizeLang(srcLang)
        currentDstLang = Self.normalizeLang(dstLang)
        // 与前端 localSupportsStation() 一致：目前仅英语源
        if currentSrcLang != "en" {
            emitState("unsupported-lang", currentSrcLang)
            return
        }
        guard !currentStreamUrl.isEmpty else {
            emitState("error", "no-stream-url")
            return
        }
        started = true
        active = true
        gotText = false
        lastTranslatedSource = ""
        fallbackNotified = false
        prefetchCandidate = ""
        stateLock.lock()
        for item in inflightPrefetches { item.task?.cancel() }
        inflightPrefetches.removeAll()
        let waiters = inflightWaiters
        inflightWaiters.removeAll()
        prefetchCache.removeAll()
        stateLock.unlock()
        for w in waiters { w("") }   // 唤醒等待者，让它们走兜底而不是卡住

        // tap 常驻挂在 AVPlayer 上（play() 时 attach），这里只打开采集开关。
        // 不再自己下载解流：HLS/MP3/AAC 全由 AVPlayer 解码，tap 旁路拿 PCM。
        tap.setEnabled(true)
        recognizer.start(language: currentSrcLang)

        emitState("active", "")
        brlog("start src=\(currentSrcLang) dst=\(currentDstLang) url=\(currentStreamUrl.prefix(60))")
    }

    func begin() {
        guard active else { return }
        brlog("begin（解码 + 识别已活跃）")
    }

    func stop() {
        guard started else { return }
        started = false
        active = false
        stateLock.lock()
        for item in inflightPrefetches { item.task?.cancel() }
        inflightPrefetches.removeAll()
        let waiters = inflightWaiters
        inflightWaiters.removeAll()
        stateLock.unlock()
        for w in waiters { w("") }
        tap.setEnabled(false)
        recognizer.stop()
        emitState("idle", "")
        brlog("stop")
    }

    // MARK: - 整句结算 + 云端翻译（原文/译文成对上屏）

    /// 每次 final 递增，防止慢翻译回来时覆盖新句
    private func nextPair() -> Int {
        pairSeq += 1
        pairShown = false
        return pairSeq
    }

    /// 原文 + 译文两行「一次 JS 求值」原子上屏，前端不会看到中间态。
    /// 这是解决「英文早、中文晚约 2s」的关键：不再分两次 emit。
    /// - Parameters:
    ///   - allowUpgrade: 允许「同一句已用原文上屏」后再补中文（翻译慢时的两阶段上屏）。
    ///     跨句时仍由 pairSeq 拦住，不会覆盖更新的句子。
    private func showPair(original: String, translated: String, allowUpgrade: Bool = false) {
        // 已上屏过：只有允许升级、且这次真的带上了不同译文，才再推一次
        if pairShown, !(allowUpgrade && translated != original) { return }
        pairShown = true
        // 上屏内容全文入 log：以后「中英对不上」可直接比对原文/译文，不用猜。
        RadioPlayerBridge.slog("[BRSub] 上屏 EN=\"\(String(original.prefix(160)))\" ZH=\"\(String(translated.prefix(160)))\"")
        guard let o = json(["text": original, "final": true]),
              let t = json(["text": translated]) else { return }
        DispatchQueue.main.async {
            guard let wv = Self.findBridgeWebView() else { return }
            wv.evaluateJavaScript(
                "window._onBRLocalSubtitleOriginal && window._onBRLocalSubtitleOriginal(\(o));"
                + "window._onBRLocalSubtitleTranslated && window._onBRLocalSubtitleTranslated(\(t));")
        }
    }

    /// 完整句通常 20~70 字符；8 字符起翻，让预翻译在 3s 封口窗口内尽早完成。
    private static func looksSettled(_ text: String) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8
    }

    /// 预翻译候选能否安全复用给 final 句（2026-11-29 五次校准：保译文完整）。
    ///
    /// 教训链：25% 门槛虽有高命中率，但**译文只覆盖候选那一截**，真机上出现
    ///   final "…you're attacking us"(44) 配候选 "Some object or some idea"(24) 的译文
    ///   → 中文只剩「某个物体或某个想法」，后半句没翻 → 用户报「译文不按句对应」。
    /// 所以宁可少命中、走一次实时翻译（0.6~1.7s），也绝不给残缺译文。
    ///
    /// 判据：
    ///   · 候选不得长于 final（真前缀方向，杜绝多译出后半句）；
    ///   · 候选覆盖 final ≥ 85%（只允许差末尾一两个词，译文才算覆盖整句）；
    ///   · 纯前缀一致（允许开头 ≤2 字符识别抖动）。
    private static func safeMatch(_ candidate: String, _ finalText: String) -> Bool {
        if candidate == finalText { return true }
        let aa = Array(candidate), bb = Array(finalText)
        // 候选更长 = 句子被截短，复用会多译 → 拒绝
        guard aa.count <= bb.count, bb.count >= 8 else { return false }
        // 覆盖率 ≥85%：25% 时译文只翻前段，用户明确否决
        guard aa.count * 100 >= bb.count * 85 else { return false }
        // 允许开头最多 2 字符抖动，从抖动点起必须逐字符一致到候选末尾
        for skip in 0...min(2, aa.count - 1) {
            var ok = true
            for i in 0..<(aa.count - skip) {
                if aa[skip + i] != bb[i] { ok = false; break }
            }
            if ok { return true }
        }
        return false
    }

    /// 旧打分保留给测试断言兼容：返回前缀长度，但不再用于命中判定。
    private static func prefixScore(_ a: String, _ b: String) -> Int {
        let aa = Array(a), bb = Array(b)
        var i = 0
        while i < aa.count && i < bb.count && aa[i] == bb[i] { i += 1 }
        return i
    }

    /// 边说边预翻译：interim 文本够长就后台翻译存缓存，不上屏。
    ///
    /// 2026-11-29 六次校准（雪崩回归修复）：真机 33.9s 内发了 37 次请求（1.09 次/秒），
    /// 服务端单请求从 2s 恶化到 4~7s，直接 3 次 6s 超时、译文退化成英文。
    /// 教训：0.35s 限流 + 无取消 = 请求洪水，与服务端 2~4s 的响应时间相乘必然雪崩。
    ///
    /// 现在定稿：
    ///   · 限流 **1.5s** —— 一个 4s 句子最多 3 次，服务端并发自然压在 2 以内；
    ///   · `maxInflight = 2` —— 硬上限，超了取消最老的；
    ///   · 「已有足够覆盖的候选就不发」—— 文本只长了一两个词时，已有候选
    ///     已能覆盖 ≥85%，再发一次纯属浪费服务端算力。
    private var lastPrefetchAt: Date = .distantPast
    private let maxInflight = 2

    private func prefetch(_ text: String) {
        guard currentSrcLang != currentDstLang, !currentDstLang.isEmpty else { return }
        guard Self.looksSettled(text) else { return }
        let now = Date()
        guard now.timeIntervalSince(lastPrefetchAt) >= 1.5 else { return }
        stateLock.lock()
        let cached = prefetchCache[text] != nil
        let inFlight = inflightPrefetches.contains { $0.text == text }
        // 已有在途候选能覆盖这句的 ≥85%（即 final 只会多一两个词）→ 不必重发。
        // 这条是压请求量的关键：句子逐词增长时，尾部几个词不值得再花一次翻译。
        let covered = inflightPrefetches.contains { item in
            item.text.count <= text.count && Self.safeMatch(item.text, text)
        }
        if cached || inFlight || covered {
            stateLock.unlock()
            return
        }
        stateLock.unlock()
        lastPrefetchAt = now
        prefetchCandidate = text
        RadioPlayerBridge.slog("[BRSub] 预翻译发起 len=\(text.count) \"\(String(text.prefix(60)))\"")
        let task = cloudTranslateTask(text) { [weak self] out in
            guard let self else { return }
            let value = out ?? ""
            if !value.isEmpty {
                self.stateLock.lock()
                if self.prefetchCache.count >= 30 { self.prefetchCache.removeAll() }
                self.prefetchCache[text] = value
                self.stateLock.unlock()
            }
            // 唤醒等待这条结果的 final（可能一句有多个 waiter）
            self.stateLock.lock()
            let waiters = self.inflightWaiters
            self.inflightWaiters.removeAll()
            self.stateLock.unlock()
            for w in waiters { w(value) }
        }
        stateLock.lock()
        inflightPrefetches.append((text: text, task: task, startedAt: now))
        // 超上限时取消最老的一个（保服务端压力），保留最近的候选
        if inflightPrefetches.count > maxInflight {
            let dropped = inflightPrefetches.removeFirst()
            dropped.task?.cancel()
        }
        stateLock.unlock()
    }

    /// final 未命中缓存时调用：在途请求中若有与 final 足够接近的，
    /// 就在「剩余预算」内等它回来拿译文；超时返回 nil 让调用方走实时翻译。
    ///
    /// 2026-11-29 九次校准：等待时长改为**按在途已飞行时间动态计算**。
    /// 真机数据：预翻译候选常在 final 前 0.1 秒才变完整，翻译要 2~6 秒，
    /// 固定等 1.2 秒必然放弃 → 10/12 句退化成「重新发实时翻译」。
    /// 但在途请求已经跑了一段，剩余时间远小于重新发起，所以：
    ///   实际等待 = max(0.8s, 3.5s − 已飞行时间)
    /// 已经飞了 3 秒的只再等 0.8 秒；刚发起的等满 3.5 秒。
    /// 关键：不复用也要走实时翻译（同样 2~6 秒），所以等在途是纯赚。
    private func waitForInflight(finalText: String, timeout: TimeInterval) -> String? {
        // 在途里挑与 final 最匹配的一个（长度最长 = 最贴近），并取它的发起时间
        var bestInFlight = ""
        var bestStartedAt: Date?
        stateLock.lock()
        for item in inflightPrefetches where Self.safeMatch(item.text, finalText) {
            if item.text.count > bestInFlight.count {
                bestInFlight = item.text
                bestStartedAt = item.startedAt
            }
        }
        stateLock.unlock()
        guard !bestInFlight.isEmpty else { return nil }
        // 剩余预算：总预算 3.5s 扣掉已经在途飞过的时间
        let elapsed = bestStartedAt.map { Date().timeIntervalSince($0) } ?? 0
        let budget = max(0.6, min(timeout, 2.2 - elapsed))
        let sem = DispatchSemaphore(value: 0)
        // 线程安全的结果盒：回调线程写，final 线程读，用 stateLock 保护。
        final class Box { var value: String?; var ready = false }
        let box = Box()
        stateLock.lock()
        // 先复查缓存：回调可能已在注册 waiter 之前完成并写入缓存。
        var hit: String?
        var hitLen = 0
        for (k, v) in prefetchCache where Self.safeMatch(k, finalText) {
            if k.count > hitLen { hitLen = k.count; hit = v }
        }
        if let hit {
            box.value = hit
            box.ready = true
        } else {
            inflightWaiters.append { value in
                box.value = value.isEmpty ? nil : value
                box.ready = true
                sem.signal()
            }
        }
        let readyNow = box.ready
        stateLock.unlock()
        if readyNow { return box.value }
        if sem.wait(timeout: .now() + budget) == .success {
            stateLock.lock(); let v = box.value; stateLock.unlock()
            return v
        }
        return nil
    }

    private func translate(_ text: String, seq: Int) {
        // 同语言无需翻译：两行都显示原文
        if currentSrcLang == currentDstLang || currentDstLang.isEmpty {
            showPair(original: text, translated: text)
            return
        }
        // 兜底：翻译超过 4s 仍没回来，先出原文（字幕不空白），译文回来再补上行。
        // 2026-11-29 十次校准：服务端长句实测 2~9s 波动大，等满 8s 会让整句迟迟不出。
        // 改为 4s 先出原文 → 保字幕连续；译文回来时若还没被新句替换，就补上中文。
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in
            guard let self, self.active, self.pairSeq == seq, !self.pairShown else { return }
            self.showPair(original: text, translated: text, allowUpgrade: true)
        }
        stateLock.lock(); lastTranslatedSource = text; stateLock.unlock()
        workQ.async { [weak self] in
            guard let self else { return }
            let out = self.cloudTranslate(text)
            DispatchQueue.main.async {
                // 注意：允许在「原文已上屏」后补译文（upgrade），但不能覆盖更新的句子
                guard self.active, self.pairSeq == seq else { return }
                if let out, !out.isEmpty {
                    self.showPair(original: text, translated: out)
                } else {
                    // 翻译失败：译文行退回原文（字幕不中断），仅提示一次
                    self.showPair(original: text, translated: text)
                    if !self.fallbackNotified {
                        self.fallbackNotified = true
                        self.emitState("translate-fallback", "cloud-unavailable")
                    }
                }
            }
        }
    }

    // MARK: - 云端翻译

    /// 预翻译专用：异步 URLSessionTask，可被 cancel（在途取消避免请求洪水）。
    /// 取消时 completion 不会被调用（URLSession 语义），不会污染缓存。
    private func cloudTranslateTask(_ text: String, completion: @escaping (String?) -> Void) -> URLSessionDataTask? {
        guard let url = URL(string: Self.updateHost + "/api/v2/translate") else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = [
            "text": text, "source_lang": currentSrcLang,
            "target_lang": currentDstLang, "mode": "translate"
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let task = URLSession.shared.dataTask(with: req) { data, resp, err in
            guard err == nil, let data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let tr = j["translation"] as? String, !tr.isEmpty else {
                completion(nil)
                return
            }
            completion(tr)
        }
        task.resume()
        return task
    }

    /// 实时翻译（final 未命中预翻译时）：同步等待，workQ 后台线程执行。
    private func cloudTranslate(_ text: String) -> String? {
        let t0 = Date()
        RadioPlayerBridge.slog("[BRSub] translate 发起 len=\(text.count)")
        defer { RadioPlayerBridge.slog("[BRSub] translate 完成耗时=\(String(format: "%.2f", Date().timeIntervalSince(t0)))s") }
        guard let url = URL(string: Self.updateHost + "/api/v2/translate") else { return nil }
        // 服务端稳态 0.8~1.2s，冷启动偶发 12s 超时会拖垮「成对上屏」。
        // 收紧到 6s：超时就走兜底（译文退原文），不让一句卡住整条字幕链。
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = [
            "text": text,
            "source_lang": currentSrcLang,
            "target_lang": currentDstLang,
            "mode": "translate"
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let sem = DispatchSemaphore(value: 0)
        var got: (Data?, URLResponse?, Error?)?
        let task = URLSession.shared.dataTask(with: req) { data, resp, err in
            got = (data, resp, err)
            sem.signal()
        }
        task.resume()
        guard sem.wait(timeout: .now() + 9) == .success, let got else {
            brlog("translate 超时")
            return nil
        }
        let (data, resp, err) = got
        guard err == nil, let data,
              let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let tr = j["translation"] as? String, !tr.isEmpty else {
            brlog("translate 失败: \(err?.localizedDescription ?? "HTTP/status/字段异常")")
            return nil
        }
        return tr
    }

    // MARK: - 工具

    /// 从「累积识别文本」里只取当前这一句。
    /// formattedString 在同一个 SFSpeech 请求内会不断累积（越说越长），
    /// 直接上屏会导致字幕文字暴涨、且严重滞后于音频。
    /// 修复（2026-11-29 真机字幕错乱根因）：
    ///   1) 有句末标点 → 永远取最后一个标点之后的 tail；tail 为空时也返回空
    ///      （旧实现 tail<2 时保留整段，导致句号结尾时整段几百字顶上屏）。
    ///   2) 无标点 → 只保留最后 14 个词，杜绝整段累积滚屏。
    ///   3) 硬上限 200 字符兜底。
    /// 真机日志曾出现 `final len=3 "com"`：`foxnews.com` / `U.S.` / `3.14`
    /// 里的点被当句末标点，切出孤立碎片。只有点后面是空白或字符串结尾才算句尾。
    private static func isSentenceEnd(_ s: String, at i: String.Index) -> Bool {
        let c = s[i]
        guard c == "." else { return true }   // ! ? 。！？ 等照常算句末
        let next = s.index(after: i)
        guard next < s.endIndex else { return true }
        return s[next].isWhitespace
    }

    private func lastSentence(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        guard !t.isEmpty else { return "" }
        let ends = CharacterSet(charactersIn: ".!?…。！?…;；")
        var lastEnd: String.Index?
        for i in t.indices where t[i].unicodeScalars.contains(where: { ends.contains($0) }) {
            guard Self.isSentenceEnd(t, at: i) else { continue }
            lastEnd = i
        }
        if let idx = lastEnd {
            // 取最后一个标点之后的 tail（当前未结算的那一句）。
            let tail = String(t[t.index(after: idx)...]).trimmingCharacters(in: .whitespaces)
            if tail.isEmpty {
                // 句子正好以标点收尾：这是「完整句」，必须上屏，不能返回空。
                // 旧实现在这里返回空 → 所有带标点的完整句被丢弃，只剩半截兜底句。
                // 但要去掉更早的累积句，只保留最后标点分隔的这一句。
                let head = String(t[...idx]).trimmingCharacters(in: .whitespaces)
                var prevEnd: String.Index?
                for i in head.indices where head[i].unicodeScalars.contains(where: { ends.contains($0) }) {
                    guard Self.isSentenceEnd(head, at: i) else { continue }
                    prevEnd = i
                }
                if let p = prevEnd {
                    t = String(head[head.index(after: p)...]).trimmingCharacters(in: .whitespaces)
                } else {
                    t = head   // 只有一句，整句就是它
                }
            } else {
                t = tail
            }
        } else if t.count > 400 {
            // 无标点时才做保护性截断（2026-11-29 调整：兜底放宽到 10 秒，
            // 一句可达 30 词/150 字符，原来的 80 字符 / 14 词会直接把长句腰斩）。
            // 只在极端情况（>40 词）截尾，正常长句完整上屏。
            let words = t.split(separator: " ")
            if words.count > 40 { t = words.suffix(40).joined(separator: " ") }
        }
        if t.count > 500 { t = String(t.suffix(500)) }
        return t
    }

    private static func normalizeLang(_ tag: String) -> String {
        if tag.isEmpty { return "en" }
        let s = tag.lowercased()
        let base = String(s.prefix(while: { $0 != "-" && $0 != "_" }))
        if base.isEmpty { return "en" }
        if base == "cmn" || base == "mandarin" || base == "chinese" { return "zh" }
        if base == "english" { return "en" }
        return base
    }

    private func json(_ kv: [String: Any]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: kv) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// state 需要同时喂给 shim 的 getState() 和前端 subtitle-client.js 的回调。
    /// shim 故意不覆盖 _onBRLocalSubtitleState（那是前端定义的），只挂独立钩子。
    private func emitState(_ state: String, _ detail: String) {
        guard let j = json(["state": state, "detail": detail]) else { return }
        DispatchQueue.main.async {
            guard let wv = Self.findBridgeWebView() else { return }
            wv.evaluateJavaScript("(function(){"
                + "try{window.__brNativeLocalState&&window.__brNativeLocalState(\(j));}catch(e){}"
                + "try{window._onBRLocalSubtitleState&&window._onBRLocalSubtitleState(\(j));}catch(e){}"
                + "})();")
        }
    }

    private func emit(_ fn: String, _ kv: [String: Any]) {
        guard let j = json(kv) else { return }
        DispatchQueue.main.async {
            guard let wv = Self.findBridgeWebView() else { return }
            wv.evaluateJavaScript("window.\(fn) && window.\(fn)(\(j));")
        }
    }

    /// 字幕桥日志同时落盘到 Documents/rp.log，便于真机取证
    /// （NSLog 在沙箱里无法用 devicectl 直接抓；rp.log 可 copy from appDataContainer）。
    private func brlog(_ msg: String) {
        NSLog("[BRSub] %@", msg)
        RadioPlayerBridge.slog("[BRSub] \(msg)")
    }

    // MARK: - JS shim 注入（BRLocalSubtitle 对象 + 原生→JS 钩子）

    private static var jsShim: String {
        """
        (function(){
          if (window.BRLocalSubtitle && window.BRLocalSubtitle.__brNativeLocal) return;
          var handler = null;
          try { handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(handlerName); } catch(e){}
          function post(cmd, extra){
            var m = { cmd: cmd };
            if (extra) for (var k in extra) m[k] = extra[k];
            try { if (handler) handler.postMessage(JSON.stringify(m)); } catch(e){}
          }
          var state = 'idle';
          window.__brNativeLocalState = function(d){ try{ state=(d && d.state)||state; }catch(e){} };
          window.BRLocalSubtitle = {
            __brNativeLocal: true,
            isSupported: function(){ return true; },
            start:     function(src, dst){ post('start', { src: src, dst: dst }); },
            begin:     function(){ post('begin'); },
            stop:      function(){ post('stop'); },
            getState:  function(){ return state; }
          };
        })();
        """
    }
}

// MARK: - WKScriptMessageHandler

extension LocalSubtitleBridge: WKScriptMessageHandler {
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName else { return }
        var dict: [String: Any]?
        if let d = message.body as? [String: Any] {
            dict = d
        } else if let s = message.body as? String,
                  let data = s.data(using: .utf8),
                  let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            dict = d
        }
        guard let body = dict, let cmd = body["cmd"] as? String else { return }
        switch cmd {
        case "start": jsStart(src: body["src"] as? String ?? "en", dst: body["dst"] as? String ?? "zh-CN")
        case "begin": jsBegin()
        case "stop":  jsStop()
        default: break
        }
    }
}

// MARK: - 复用 RadioPlayerBridge 的 webView 查找（避免重复实现）

extension LocalSubtitleBridge {
    static func findBridgeWebView() -> WKWebView? {
        RadioPlayerBridge.findBridgeWebView()
    }
}
