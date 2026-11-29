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

    private let decoder = HlsAudioDecoder()
    private let recognizer = SpeechRecognizer()
    private let workQ = DispatchQueue(label: "com.globalbreeze.subtitlebridge", qos: .userInitiated)
    private var wireOnce = false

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
        decoder.onPcm = { [weak self] pcm in
            guard let self, self.active else { return }
            self.recognizer.feed(pcm)
        }
        decoder.onState = { [weak self] s, d in
            self?.emitState(s, d)
        }
        decoder.onDecodeError = { [weak self] msg in
            self?.emit("_onBRLocalSubtitleError", ["message": msg])
        }
        recognizer.onText = { [weak self] text, isFinal in
            guard let self, self.active else { return }
            if !text.trimmingCharacters(in: .whitespaces).isEmpty { self.gotText = true }
            let sentence = self.lastSentence(text)
            if !sentence.isEmpty {
                self.emit("_onBRLocalSubtitleOriginal", ["text": sentence, "final": isFinal])
            }
            if isFinal { self.handleFinal(text: text) }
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

        decoder.start(url: currentStreamUrl)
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
        decoder.stop()
        recognizer.stop()
        emitState("idle", "")
        brlog("stop")
    }

    // MARK: - 整句结算 + 云端翻译

    private func handleFinal(text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return }
        if currentSrcLang == currentDstLang || currentDstLang.isEmpty { return }
        if t == lastTranslatedSource { return }
        lastTranslatedSource = t
        translate(t)
    }

    private func translate(_ text: String) {
        workQ.async { [weak self] in
            guard let self else { return }
            if let out = self.cloudTranslate(text), !out.isEmpty {
                self.emit("_onBRLocalSubtitleTranslated", ["text": out])
            } else {
                self.fallbackOriginal(text)
            }
        }
    }

    private func fallbackOriginal(_ text: String) {
        emit("_onBRLocalSubtitleTranslated", ["text": text])
        if !fallbackNotified {
            fallbackNotified = true
            emitState("translate-fallback", "cloud-unavailable")
        }
    }

    // MARK: - 云端翻译（同步等待，workQ 后台线程执行）

    private func cloudTranslate(_ text: String) -> String? {
        guard let url = URL(string: Self.updateHost + "/api/v2/translate") else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 12)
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
        guard sem.wait(timeout: .now() + 14) == .success, let got else {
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

    private func lastSentence(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        let ends = CharacterSet(charactersIn: ".!?…。！?…;；")
        var lastEnd: String.Index?
        for i in t.indices where t[i].unicodeScalars.contains(where: { ends.contains($0) }) {
            lastEnd = i
        }
        if let idx = lastEnd {
            let tail = String(t[t.index(after: idx)...]).trimmingCharacters(in: .whitespaces)
            if tail.count >= 2 { t = tail }
        }
        if t.count > 400 { t = String(t.suffix(400)) }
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
