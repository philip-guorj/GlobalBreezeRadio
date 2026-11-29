// ============================================================
// RadioPlayerBridge.swift — iOS 原生电台播放器桥（window.RadioPlayer）
//
// 治本：iOS 之前电台走 WKWebView 里的 HTML5 <audio>，息屏/后台时系统
// 节流 webview 媒体 I/O + 后台网络 → 直播流停供 → PWA 看门狗 ~20s 才
// 自动重连恢复，表现为「息屏后暂停一段再重新播放」。
//
// 本桥把播放下沉到原生 AVPlayer（ExoPlayer 的 iOS 等价物），对齐 Android
// 的 AudioInterface/RadioService 前台服务：后台不被节流，息屏继续播放。
//
// 契约来源（与 Android 逐行对齐，勿改口径）：
//   · 方法面 = www/ 侧对 window.RadioPlayer.* 的全部调用（见 js shim）
//   · play() 收到的 URL 形如 exoplayer://[direct://|tencent://]<真实URL>
//     （www/station-data.js getAudioUrl 在 isNative 时生成）
//   · buildUrl/needProxy/DOMESTIC_DIRECT_HOSTS 与
//     android/.../AudioInterface.java 逐项一致（改一处必同步，见其注释）
//   · 网页已有回调：window._onNativePlaybackState(playing) /
//     window._onNativePlaybackFailed()；_startExoPlaybackCheck 200ms 轮询 isPlaying()
//   · ready 信号：window.__brOnRadioPlayerReady()（对齐 MainActivity 注入后回调）
// ============================================================
import UIKit
import Capacitor
import WebKit
import AVFoundation

final class RadioPlayerBridge: NSObject, WKScriptMessageHandler {
    static let shared = RadioPlayerBridge()

    /// 同时写 NSLog + print + 落盘（Documents/rp.log；`devicectl device copy from` 可取回）
    private static let logFileURL: URL = {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("rp.log")
    }()
    private static let tsFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        return f
    }()

    /// 从网页拿当前电台列表里的图标地址，后台预取进磁盘缓存（只取前 80 个，避免打爆代理）
    private func prefetchStationIcons() {
        guard let wv = Self.findBridgeWebView() else { return }
        let js = "(function(){try{var l=(window.stations||(window.BR&&BR.stations)||[]);return JSON.stringify(l.slice(0,80).map(function(s){return s&&(s.favicon||s.icon||'')||''}))}catch(e){return '[]'}})()"
        wv.evaluateJavaScript(js) { [weak self] value, _ in
            guard let json = value as? String,
                  let data = json.data(using: .utf8),
                  let arr = (try? JSONSerialization.jsonObject(with: data)) as? [String] else { return }
            let urls = arr.filter { !$0.isEmpty }
            self?.brlog("预取电台图标 \(urls.count) 个")
            NowPlayingManager.prefetchIcons(urls)
        }
    }

    /// 供其它原生类（NowPlayingManager 等）复用的落盘日志：统一进 Documents/rp.log
    static func slog(_ msg: String) {
        NSLog("[NP] %@", msg)
        print("[NP] \(msg)")
        do {
            let url = Self.logFileURL
            var existing = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            if existing.utf8.count > 200_000 { existing = String(existing.suffix(100_000)) }
            existing += "\(tsFormatter.string(from: Date())) [NP] \(msg)\n"
            try existing.write(to: url, atomically: true, encoding: .utf8)
        } catch { /* 取证失败不影响播放 */ }
    }

    private func brlog(_ msg: String) {
        NSLog("[RP] %@", msg)
        print("[RP] \(msg)")
        // 落盘：读改写追加（iOS FileHandle 无 forUpdatingAt 构造器），上限 200KB 自动裁剪
        do {
            let url = Self.logFileURL
            var existing = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            if existing.utf8.count > 200_000 { existing = String(existing.suffix(100_000)) }
            existing += "\(Self.tsFormatter.string(from: Date())) [RP] \(msg)\n"
            try existing.write(to: url, atomically: true, encoding: .utf8)
        } catch { /* 取证失败不影响播放 */ }
    }

    /// JS 侧注入的对象名；网页 isNative = !!(window.Capacitor && window.RadioPlayer)
    static let handlerName = "radioPlayerBridge"

    /// 必须 >= NATIVE_HLS_MIN_CODE(761)，否则 stream-router 把 HLS 台走「老 APK 代理后缀」路径。
    /// 取 Android 当前线上 code 同档（≥819），保证新 APK 原生 HLS 路径生效。
    static let versionCode = 819

    private let player = AVPlayer()
    private var bridgeSetup = false
    /// 观测 timeControlStatus：息屏后 AVPlayer 何时停、为何停（调试取证用）
    private var statusObs: NSKeyValueObservation?
    /// 播放位置定时观测：字幕按「真实落后直播边缘几段」对齐，不能写死 3 段。
    private var timeObs: Any?
    /// 原生重连：EOS 后自动重试（3次，5s/15s/30s 递增），兜住后台断流与服务器部署空窗；JS 看门狗兜底
    private let maxNativeRetry = 3
    private var nativeRetryCount = 0
    private var lastPlayUrl: String = ""
    private var lastRouteUrl: String = ""     // exoplayer:// 剥离后、buildUrl 前的路由输入
    private var lastFinalUrl: String = ""     // buildUrl 结果（判定当前出口用）
    private var proxyAltTried = false         // 本台是否已做过 CF↔腾讯 换出口
    private var activateTries = 0
    // 锁屏「正在播放」所需元数据（由 shim 的 setStationName/setStationIcon 喂入）
    private var stationName: String = ""
    private var stationFavicon: String = ""
    private var nowPlayingSubtitle: String = ""
    private var lifecycleObs: [NSObjectProtocol] = []

    // 定时关闭（熄屏后仍由原生真正停播，与 Android setSleepTimer 语义一致）
    private var sleepWorkItem: DispatchWorkItem?

    // ============================================================
    // 注入 webview
    // ============================================================
    /// 取 CAPBridgeViewController 的 WKWebView。
    /// ⚠️ 本 App 走 UIScene 生命周期，`AppDelegate.window` 常为 nil（window 由 scene 持有），
    /// 必须兜底遍历 connectedScenes → UIWindowScene.windows，否则永远取不到 webView，
    /// 表现为「桥注入静默失败、锁屏控制无效、播放仍走 WebView」。
    private func webView() -> WKWebView? { Self.findBridgeWebView() }

    static func findBridgeWebView() -> WKWebView? {
        findBridgeVC(in: bridgeWindow()?.rootViewController)?.bridge?.webView
    }

    private static func bridgeWindow() -> UIWindow? {
        if let w = (UIApplication.shared.delegate as? AppDelegate)?.window, w.rootViewController != nil {
            return w
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for s in scenes where s.activationState == .foregroundActive {
            if let key = s.windows.first(where: { $0.isKeyWindow }) { return key }
            if let first = s.windows.first { return first }
        }
        for s in scenes {
            if let key = s.windows.first(where: { $0.isKeyWindow }) { return key }
        }
        for s in scenes { if let w = s.windows.first { return w } }
        return nil
    }

    private static func findBridgeVC(in vc: UIViewController?) -> CAPBridgeViewController? {
        guard let vc else { return nil }
        if let cap = vc as? CAPBridgeViewController { return cap }
        if let cap = vc.children.compactMap({ $0 as? CAPBridgeViewController }).first { return cap }
        if let nav = vc as? UINavigationController { return findBridgeVC(in: nav.visibleViewController) }
        if let tab = vc as? UITabBarController { return findBridgeVC(in: tab.selectedViewController) }
        if let presented = vc.presentedViewController { return findBridgeVC(in: presented) }
        return nil
    }

    /// 启动：注册 message handler + 注入 window.RadioPlayer shim（事件驱动，无轮询）
    func activate() {
        guard !bridgeSetup else { return }
        guard let wv = webView() else {
            // webview 未就绪，短暂重试（同 NowPlayingManager，非持续轮询）
            activateTries += 1
            if activateTries % 20 == 1 { brlog("activate 等待 webView（第\(activateTries)次；delegate=\(String(describing: UIApplication.shared.delegate)) window=\(String(describing: (UIApplication.shared.delegate as? AppDelegate)?.window)) root=\(String(describing: (UIApplication.shared.delegate as? AppDelegate)?.window?.rootViewController))") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.activate()
            }
            return
        }
        let ucc = wv.configuration.userContentController
        ucc.add(self, name: Self.handlerName)
        // 用户脚本只对「之后」的页面加载生效：注入 atDocumentStart（整页刷新自动重跑，幂等），
        // 再对当前这次加载手动补执行几次（对齐 NowPlayingManager 的兜底）。
        let script = WKUserScript(source: RadioPlayerBridge.jsShim,
                                  injectionTime: .atDocumentStart,
                                  forMainFrameOnly: true)
        ucc.addUserScript(script)
        for delay in [0.0, 0.5, 1.5, 3.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, let wv = self.webView() else { return }
                wv.evaluateJavaScript(Self.jsShim) { _, err in
                    if let err { self.brlog("jsShim 注入失败: \(err.localizedDescription)") }
                }
                // 桥已就绪，通知前端解除 _waitForRadioPlayer 等待（对齐 MainActivity 注入后回调）
                wv.evaluateJavaScript("window.__brOnRadioPlayerReady && window.__brOnRadioPlayerReady();")
                // 自检：确认 shim 真的落到页面上下文（否则前端永远 isNative=false，静默走 WebView）
                wv.evaluateJavaScript("(function(){try{return 'RP='+(typeof window.RadioPlayer)+' shim='+!!(window.RadioPlayer&&window.RadioPlayer.__brNativeRP)+' cap='+!!(window.Capacitor)+' isNative='+(window.Capacitor&&window.Capacitor.isNative)}catch(e){return 'ERR '+e}})()") { v, _ in
                    self.brlog("自检 \(v ?? "nil")")
                }
            }
        }
        // 音频会话 + 中断/路由监听（播放时真正激活；此处先挂监听）
        configureAudioNotifications()
        observeAppLifecycle()
        bridgeSetup = true
        brlog("已注入 window.RadioPlayer（code=\(Self.versionCode)）\(sessionDesc())")
        // 预取电台图标：换台时命中磁盘缓存 → 封面一次到位，不闪 App 图标、不拖上一台的图
        prefetchStationIcons()
    }

    /// 音频会话当前状态（取证：确认锁屏后会话是否被系统停用）
    private func sessionDesc() -> String {
        let s = AVAudioSession.sharedInstance()
        return " | session cat=\(s.category.rawValue) otherAudio=\(s.isOtherAudioPlaying)"
    }

    /// App 生命周期观测：锁屏/回前台时把播放器状态钉进日志
    private func observeAppLifecycle() {
        guard lifecycleObs.isEmpty else { return }
        let pairs: [(Notification.Name, String)] = [
            (UIApplication.willResignActiveNotification, "willResignActive"),
            (UIApplication.didBecomeActiveNotification, "didBecomeActive"),
        ]
        for (name, label) in pairs {
            let ob = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                let item = self.player.currentItem
                let st: String = {
                    switch item?.status {
                    case .some(.readyToPlay): return "ready"
                    case .some(.failed): return "failed"
                    case .some(.unknown): return "unknown"
                    default: return "nil"
                    }
                }()
                let err = item?.error?.localizedDescription ?? "-"
                self.brlog("lifecycle \(label) tcs=\(self.player.timeControlStatus.rawValue) rate=\(self.player.rate) item=\(st) err=\(err) retry=\(self.nativeRetryCount)")
            }
            lifecycleObs.append(ob)
        }
    }

    // ============================================================
    // WKScriptMessageHandler：网页 JS → 原生
    // ============================================================
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName else { return }
        // shim 用 JSON.stringify 发字符串（与 Android @JavascriptInterface 口径一致），
        // 这里必须同时兼容 String(JSON) 与 Dictionary，否则所有指令被静默丢弃。
        var dict: [String: Any]?
        if let d = message.body as? [String: Any] {
            dict = d
        } else if let s = message.body as? String,
                  let data = s.data(using: .utf8),
                  let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            dict = d
        }
        guard let body = dict, let cmd = body["cmd"] as? String else {
            brlog("JS→原生 消息无法解析 type=\(type(of: message.body))")
            return
        }
        brlog("JS→原生 cmd=\(cmd)")
        switch cmd {
        case "play":       play(url: body["url"] as? String ?? "")
        case "pause":      pause()
        case "resume":     resume()
        case "stop":       stop()
        case "setVolume":  if let v = body["v"] as? Double { setVolume(v) }
        case "setGainDb":  setGainDb(body["db"] as? Double ?? 0)
        case "resetGain":  resetGain()
        case "enableAGC":  enableAGC(body["on"] as? Bool ?? false)   // 直播流无 AGC 语义，记录即可
        case "setSleepTimer":   setSleepTimer(body["s"] as? Int ?? 0)
        case "cancelSleepTimer": cancelSleepTimer()
        case "exitApp":  exitApp()
        // 锁屏「正在播放」：原生播放时网页 DOM 不再发 play/pause 事件，
        // 必须由桥把电台名/图标/播放态直接喂给 NowPlayingManager。
        case "setStationName":
            stationName = body["name"] as? String ?? ""
            // 换台必须清空上一台的 EPG 副标题：否则锁屏第二行会一直停在旧节目名（如「晚间新闻」），
            // 清空后由 NowPlayingManager 回落显示 App 名，等新台的 EPG 推来再覆盖。
            nowPlayingSubtitle = ""
            // 上一台的图标地址必须立刻清掉：setStationIcon 是另一条异步消息，
            // 中间任何一次刷新若还带着旧 favicon，就会把上一台的封面装给这一台。
            stationFavicon = ""
            NowPlayingManager.shared.stationNameForArtwork = stationName
            refreshNowPlaying()
        case "setStationIcon":
            // 只接受「当前电台」的图标：异步迟到消息里若带着别的台名，直接丢弃
            let iconName = body["name"] as? String ?? ""
            if !iconName.isEmpty, !stationName.isEmpty, iconName != stationName {
                brlog("丢弃过期图标 url=\(String((body["url"] as? String ?? "").prefix(50))) 属于=\(iconName) 当前=\(stationName)")
                return
            }
            stationFavicon = body["url"] as? String ?? ""
            refreshNowPlaying()
        case "updateNotificationSubtitle":
            nowPlayingSubtitle = body["s"] as? String ?? ""
            refreshNowPlaying()
        // Android-only / 纯 no-op 桩（见 js shim）：setAuthToken/setAppName/setStation*
        //  download*/setPlaylist*/setCodec/getLog/... —— 收到不做事，保证不报错。
        default:
            break
        }
    }

    // ============================================================
    // 播放核心
    // ============================================================
    private func play(url rawURL: String, isRetry: Bool = false) {
        cancelSleepTimer()
        guard !rawURL.isEmpty else { return }
        lastPlayUrl = rawURL
        if !isRetry { proxyAltTried = false }
        var url = rawURL
        // 剥 exoplayer://（与 Android play() 第一步一致）
        if url.hasPrefix("exoplayer://") { url = String(url.dropFirst("exoplayer://".count)) }
        lastRouteUrl = url
        let finalUrl = buildUrl(url)
        lastFinalUrl = finalUrl
        guard let playURL = URL(string: finalUrl) else {
            brlog("无法构造 URL: \(finalUrl)")
            pushPlaybackFailed()
            return
        }

        let isHls = finalUrl.lowercased().contains(".m3u8")
        // 取证：记录穿过桥的真实路由（raw / final / 是否 HLS / 是否代理）
        brlog("native route raw=\(rawURL.prefix(60)) final=\(finalUrl.prefix(80)) hls=\(isHls)")
        let item: AVPlayerItem
        if isHls {
            // 显式以 AVURLAsset 载入，让 AVFoundation 按 HLS 处理（代理别名 audio.m3u8 亦命中）
            item = AVPlayerItem(asset: AVURLAsset(url: playURL))
        } else {
            item = AVPlayerItem(url: playURL)
        }
        // 端侧字幕：给新 item 挂 MTAudioProcessingTap，旁路拿系统解码后的 PCM。
        // 必须在 replaceCurrentItem 之前设置 audioMix（设置后不可再改）。
        // tap 常驻、采集开关由字幕 start/stop 控制；换台自动跟随新 item。
        AudioTapCollector.shared.attach(to: item)
        player.replaceCurrentItem(with: item)
        player.volume = lastVolume
        observe(item)

        activatePlaybackSession()
        player.play()
        brlog("play(\(isHls ? "HLS" : "stream")) \(finalUrl.prefix(80))")
        // 端侧字幕（内部音频）：把播放器实际使用的流地址通知给字幕桥。
        // 必须用 lastFinalUrl（buildUrl 之后，代理出口也已确定），与 AVPlayer
        // 拿到的是同一路字节；lastRouteUrl 仍带 direct:// / tencent:// 路由前缀，
        // 解码器拿它连 URL 都构造不出来。字幕未开启时此回调是 no-op。
        LocalSubtitleBridge.shared.notifyCurrentStreamUrl(lastFinalUrl)
        refreshNowPlaying()
    }

    /// 锁屏/锁屏按钮直接调用此方法，绕过 JS 通道（原生已接管播放）
    public func togglePlayPause() {
        if player.timeControlStatus == .playing { pause() } else { resume() }
    }
    public func skipNext() {
        if let wv = Self.findBridgeWebView() {
            wv.evaluateJavaScript("(function(){try{if(window.playNextStation)window.playNextStation();}catch(e){}})();")
        }
    }
    public func skipPrev() {
        if let wv = Self.findBridgeWebView() {
            wv.evaluateJavaScript("(function(){try{if(window.playPreviousStation)window.playPreviousStation();}catch(e){}})();")
        }
    }
    private func pause()  { if player.timeControlStatus == AVPlayer.TimeControlStatus.playing { player.pause(); brlog("pause（JS 调用）"); refreshNowPlaying() } }
    private func resume() { if player.timeControlStatus != AVPlayer.TimeControlStatus.playing { player.play(); brlog("resume（JS 调用）") } }

    private func stop() {
        cancelSleepTimer()
        if let timeObs { player.removeTimeObserver(timeObs); self.timeObs = nil }
        player.pause()
        player.replaceCurrentItem(with: nil)
        pushPlaybackState(false)
        refreshNowPlaying()
        brlog("stop")
    }

    // 音量（0..1）；与 JS savedVolume 同口径
    private var lastVolume: Float = 1.0
    private func setVolume(_ v: Double) {
        lastVolume = Float(min(max(v, 0), 1))
        player.volume = lastVolume
    }

    // 增益/AGC：AVPlayer 音量钳制 0..1，无法做 >1.0 PCM 增益。直播电台主要靠 setVolume，
    // 这里 best-effort 把增益折算成 0..1 音量（>0dB 视为满音量，负 dB 按比例衰减），非精确 DSP。
    private func setGainDb(_ db: Double) {
        if db > 0 { lastVolume = 1.0; player.volume = 1.0 }
        else { let lin = pow(10.0, db / 20.0); lastVolume = Float(min(max(lin, 0), 1)); player.volume = lastVolume }
    }
    private func resetGain() { lastVolume = 1.0; player.volume = 1.0 }
    private func enableAGC(_ on: Bool) { brlog("enableAGC(\(on)) 直播流忽略（无 AGC）") }

    private func setSleepTimer(_ seconds: Int) {
        cancelSleepTimer()
        guard seconds > 0 else { return }
        let w = DispatchWorkItem { [weak self] in self?.stop() }
        sleepWorkItem = w
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds), execute: w)
        brlog("定时关闭 \(seconds)s")
    }
    private func cancelSleepTimer() { sleepWorkItem?.cancel(); sleepWorkItem = nil }

    private func exitApp() {
        // iOS 不做进程级退出（审核合规 + 无 Android 的"退出"语义），等价行为：停播。
        stop()
        brlog("exitApp（iOS：仅停播）")
    }

    // ============================================================
    // 播放状态 → JS（驱动 _startExoPlaybackCheck 轮询 + _onNativePlaybackState）
    // ============================================================
    private var kvo: [NSKeyValueObservation] = []

    private func observe(_ item: AVPlayerItem) {
        kvo.forEach { $0.invalidate() }
        kvo = [
            item.observe(\.status, options: [.new]) { [weak self] _, ch in
                guard let self else { return }
                switch ch.newValue {
                case .some(AVPlayerItem.Status.readyToPlay):
                    // 起播确认 → 推 true（轮询的 isPlaying() 读 JS 缓存）
                    self.pushPlaybackState(self.player.timeControlStatus == AVPlayer.TimeControlStatus.playing)
                case .some(AVPlayerItem.Status.failed):
                    self.pushPlaybackFailed()
                    self.retryNativePlay()
                default:
                    break
                }
            },
            item.observe(\.error, options: [.new]) { [weak self] _, ch in
                guard let self else { return }
                if let err = ch.newValue as? Error {
                    brlog("item.error \(err.localizedDescription) → 推送失败")
                    self.pushPlaybackFailed()
                }
            }
        ]
        pushPlaybackState(player.timeControlStatus == AVPlayer.TimeControlStatus.playing)
        if let timeObs { player.removeTimeObserver(timeObs); self.timeObs = nil }
        timeObs = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
            queue: .main) { [weak self] t in self?.pushPlaybackTime(t) }
    }

    /// 把当前播放位置 + 可播放区间末尾（直播边缘）推给 JS。
    /// subtitle-client.js 用 (dur-pos)/avgDur 反推「落后几段」，替代写死的 snOffset=3：
    /// iOS AVPlayer 比 hls.js 更贴近边缘，固定 3 段会让字幕稳定慢 ~12s。
    private func pushPlaybackTime(_ time: CMTime) {
        guard let wv = Self.findBridgeWebView() else { return }
        let posMs = time.isValid && time.seconds.isFinite ? Int64(max(0, time.seconds) * 1000) : -1
        var endMs: Int64 = -1
        if let ranges = player.currentItem?.seekableTimeRanges as? [CMTimeRange],
           let last = ranges.last {
            let end = CMTimeRangeGetEnd(last)
            if end.isValid && end.seconds.isFinite { endMs = Int64(end.seconds * 1000) }
        }
        // seekableEnd 在部分直播 HLS 上会停在旧位置，甚至小于 currentTime，
        // 不能直接当作直播边缘；loadedEnd 才是 AVPlayer 已缓冲到的最新位置。
        var loadedMs: Int64 = -1
        if let ranges = player.currentItem?.loadedTimeRanges as? [CMTimeRange],
           let last = ranges.last {
            let end = CMTimeRangeGetEnd(last)
            if end.isValid && end.seconds.isFinite { loadedMs = Int64(end.seconds * 1000) }
        }
        let js = "(function(){try{window.__brNativePlaybackTime={pos:\(posMs),dur:\(endMs),loaded:\(loadedMs)};}catch(e){}})();"
        wv.evaluateJavaScript(js)
    }

    private func pushPlaybackState(_ playing: Bool) {
        guard let wv = webView() else { return }
        let js = "window.__brSetNativePlaying && window.__brSetNativePlaying(\(playing ? "true" : "false"));"
        wv.evaluateJavaScript(js)
    }
    private func pushPlaybackFailed() {
        guard let wv = webView() else { return }
        wv.evaluateJavaScript("window.__brNativePlaybackFailed && window.__brNativePlaybackFailed();")
    }

    /// EOS 后原生自动重连：3×3s。若仍断流，交给 JS 看门狗（非阻塞、可中断）。
    private func retryNativePlay() {
        guard nativeRetryCount < maxNativeRetry else {
            brlog("nativeRetry 耗尽，交 JS 看门狗")
            pushPlaybackFailed()
            return
        }
        let attempt = nativeRetryCount + 1
        nativeRetryCount += 1
        // 2026-11-05：3×3s 改 5s/15s/30s 递增，覆盖服务器部署重启导致的代理出口空窗
        let delay = [5.0, 15.0, 30.0][min(attempt - 1, 2)]
        brlog("nativeRetry(\(attempt)/\(maxNativeRetry)) delay=\(delay)s")
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.nativeRetryCount > 0 else { return }
            self.pushPlaybackState(true)
            // 代理出口失败 → 先换另一侧基址（CF↔腾讯）重试一次，再原样重试
            var retryUrl = self.lastPlayUrl
            if !self.proxyAltTried, let alt = self.altProxyRoute() {
                self.proxyAltTried = true
                retryUrl = alt
                self.brlog("代理出口失败，换基址重试: \(alt.prefix(80))")
            }
            self.play(url: retryUrl, isRetry: true)
        }
    }

    /// 当前播放走代理出口时，给出另一侧基址的等价路由（CF↔腾讯）；非代理出口返回 nil。
    /// 语义与 www/proxy-config.js 的 brHlsProxyBaseAlt 一致（首选致命失败换另一侧一次）。
    private func altProxyRoute() -> String? {
        var real = lastRouteUrl
        for p in ["direct://", "tencent://", "cf://", "exoplayer://"] where real.hasPrefix(p) {
            real = String(real.dropFirst(p.count))
        }
        if real.isEmpty { return nil }
        if lastFinalUrl.contains("proxy.breezeradio.com.cn/proxy") { return "tencent://" + real }
        if lastFinalUrl.contains("breezeradio.com.cn/proxy") { return "cf://" + real }
        return nil
    }

    // ============================================================
    // 音频会话 + 中断/路由自愈（息屏后台续播 + 来电后自动恢复）
    // ============================================================
    private func configureAudioNotifications() {
        let nc = NotificationCenter.default
        // AVPlayer 状态机：息屏/断流/被抢占时这里会给出确切原因
        statusObs = player.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            guard let self else { return }
            let st: String
            switch p.timeControlStatus {
            case .playing: st = "playing"
            case .paused: st = "paused"
            case .waitingToPlayAtSpecifiedRate: st = "waiting"
            @unknown default: st = "unknown"
            }
            let reason = p.reasonForWaitingToPlay?.rawValue ?? "-"
            self.brlog("timeControlStatus=\(st) reason=\(reason)")
            // 直播流常先 readyToPlay（此时仍在 waiting）再转 playing，
            // 只靠 item 状态推事件会让 JS 永远停在 false（迷你条不亮）→ 必须按 tcs 变化推。
            if st == "playing" {
                self.pushPlaybackState(true)
                self.refreshNowPlaying()
            } else if st == "paused" {
                self.pushPlaybackState(false)
                self.refreshNowPlaying()
            }
        }
        nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.brlog("didEnterBackground")
        }
        nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let s = self else { return }
            s.brlog("willEnterForeground")
            // 回前台：若之前在播，恢复会话并播放
            if s.player.currentItem != nil, s.player.timeControlStatus != AVPlayer.TimeControlStatus.playing {
                s.activatePlaybackSession(); s.player.play()
            }
        }
        nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let info = note.userInfo,
                  let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else { return }
            if type == .ended {
                let shouldResume = ((info[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0) != 0
                guard shouldResume, let self, self.player.currentItem != nil else { return }
                // 来电/系统占用结束 → 自动恢复直播
                self.activatePlaybackSession()
                self.player.play()
                self.pushPlaybackState(true)
                self.brlog("中断结束 → 自动恢复播放")
            }
        }
    }

    /// 把当前电台 + 播放态推给锁屏「正在播放」（不依赖网页 DOM 事件）
    private func refreshNowPlaying() {
        let playing = (player.timeControlStatus == .playing)
        let s = AVAudioSession.sharedInstance()
        brlog("NowPlaying push title=\(stationName.isEmpty ? "-" : stationName) playing=\(playing) cat=\(s.category.rawValue) active=\(s.isOtherAudioPlaying ? "other" : "ok")")
        NowPlayingManager.shared.setNativeNowPlaying(title: stationName,
                                                     isPlaying: playing,
                                                     faviconURL: stationFavicon,
                                                     artist: nowPlayingSubtitle)
    }

    private func activatePlaybackSession() {
        // 不在主线程同步激活（避免 AVAudioSession Hang Risk，同 AppDelegate 说明）
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let s = AVAudioSession.sharedInstance()
            do {
                // 同 AppDelegate：必须非混音，否则拿不到 Now Playing（锁屏无卡片）
                try s.setCategory(.playback, mode: .default, options: [])
                try s.setActive(true)
            } catch {
                self?.brlog("会话激活失败: \(error)")
            }
        }
    }

    // ============================================================
    // URL 路由（逐项对齐 Android AudioInterface.buildUrl，勿单独改任一侧）
    // 2026-11-07 分流（与 www/proxy-config.js brHlsProxyBase 同语义）：非国内 host 的
    // 代理出口改走 CF 边缘（海外到海外，晚高峰不堵腾讯机国际段）；国内 host 直连
    // 不经过代理，tencent:// 前缀仍强制腾讯。
    // ============================================================
    static let DOMESTIC_DIRECT_HOSTS = [
        "neusoft.com", "radio.cn", "cri.cn", "rthk.hk", "ifeng.com",
        "breezeradio.com.cn", "qtfm.cn", "goldfm.cn", "cnr.cn",
        "ximalaya.com", "myalicdn.com",
        // ⚠️ 勿把 qingting.fm 加进来（见 Android AudioInterface 注释：不可直连，走代理）
    ]
    // 与 www/stream-router.js FOREIGN_HLS_HOSTS 逐项一致
    static let FOREIGN_HLS_HOSTS = [
        "radiofrance.fr", "as-hls-ww-live.akamaized.net", "voa-ingest.akamaized.net",
        "stream.pbs.org", "euronews.com", "liveaudio.net", "streamtheworld.com",
        "cloudfront.net", "master.nhkworld.jp", "euroradio.com", "sky.fm",
        "stream.live.vc.bbcmedia.co.uk",
    ]
    private static let PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url="
    // CF 边缘代理（同 worker 已在跑，/proxy/audio 边缘直出源站）
    private static let CF_PROXY_URL = "https://proxy.breezeradio.com.cn/proxy/audio?url="

    private func isDomesticDirectHost(_ url: String) -> Bool {
        Self.DOMESTIC_DIRECT_HOSTS.contains { url.contains($0) }
    }
    private func isForeignHlsHost(_ url: String) -> Bool {
        Self.FOREIGN_HLS_HOSTS.contains { url.lowercased().contains($0) }
    }
    private func needProxy(_ url: String) -> Bool { !isDomesticDirectHost(url) }

    private func encodeForProxy(_ s: String) -> String? {
        // 与 Android AudioInterface.buildUrl 的 java.net.URLEncoder.encode(url,"UTF-8") 同口径：
        // 只保留字母数字与 * - . _ ，其余（含 : / ? & = 空格）全部百分号编码。
        // 代理 /proxy/audio?url= 端点已按此解码（Android 线上即如此），勿改口径。
        let allowed = CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._")
        return s.addingPercentEncoding(withAllowedCharacters: allowed)
    }

    private func buildUrl(_ input: String) -> String {
        var url = input
        if url.hasPrefix("exoplayer://") { url = String(url.dropFirst("exoplayer://".count)) }

        // 强制直连分支
        if url.hasPrefix("direct://") {
            let real = String(url.dropFirst("direct://".count))
            if real.contains("breezeradio.com.cn/proxy") { return real }   // 已含代理，勿二次包裹
            if isForeignHlsHost(real) {
                return real.hasPrefix("http://") ? "https://" + real.dropFirst(7) : real   // FOREIGN_HLS 直连优先
            }
            if needProxy(real), let enc = encodeForProxy(real) {
                return Self.CF_PROXY_URL + enc   // 非国内 host → CF 边缘（见顶部分流说明）
            }
            if real.hasPrefix("http://") {   // 国内直连：http→https 升级
                return "https://" + real.dropFirst(7)
            }
            return real
        }
        // 强制腾讯云代理分支
        if url.hasPrefix("tencent://") {
            let real = String(url.dropFirst("tencent://".count))
            if let enc = encodeForProxy(real) { return Self.PROXY_URL + enc }
            return real
        }
        // 强制 CF 边缘代理分支（原生换出口用，JS 不会发此前缀）
        if url.hasPrefix("cf://") {
            let real = String(url.dropFirst("cf://".count))
            if let enc = encodeForProxy(real) { return Self.CF_PROXY_URL + enc }
            return real
        }
        // 自动路由（向后兼容，等价 direct 未指定出口）
        if isForeignHlsHost(url) {
            return url.hasPrefix("http://") ? "https://" + url.dropFirst(7) : url
        }
        if needProxy(url), let enc = encodeForProxy(url) {
            return Self.CF_PROXY_URL + enc   // 非国内 host → CF 边缘（见顶部分流说明）
        }
        return url
    }

    // ============================================================
    // JS shim：定义 window.RadioPlayer（iOS 专用；Android 已有原生对象，不覆盖）
    // 同步语义：isPlaying()/getAppVersionCode() 读 JS 缓存，原生经 evaluateJS 回填。
    // 计算属性（非存储属性）：初始化器需引用 Self.versionCode/handlerName，
    // 而 covariant Self 不能在存储属性初始化器里用，故用 computed static。
    // ============================================================
    static var jsShim: String {
        """
    (function(){
      if (window.RadioPlayer && window.RadioPlayer.__brNativeRP) return; // 已存在（Android 原生）则不动
      var CODE = \(Self.versionCode);
      var playing = false, lastUrl = '';
      var handler = null;
      try { handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.handlerName); } catch(e){}
      function post(cmd, extra){
        var m = { cmd: cmd };
        if (extra) for (var k in extra) m[k] = extra[k];
        try { if (handler) handler.postMessage(JSON.stringify(m)); } catch(e){}
      }
      // 原生回推钩子（evaluateJavaScript 调用）
      window.__brSetNativePlaying = function(p){ playing = !!p; try{ if (window._onNativePlaybackState) window._onNativePlaybackState(!!p); }catch(e){} };
      window.__brNativePlaybackFailed = function(){ try{ if (window._onNativePlaybackFailed) window._onNativePlaybackFailed(); }catch(e){} };
      if (typeof window.__brOnRadioPlayerReady !== 'function') { window.__brOnRadioPlayerReady = function(){}; }

      var RP = { __brNativeRP: true };
      // —— 核心（原生实现）——
      RP.getAppVersionCode = function(){ return CODE; };
      RP.isPlaying         = function(){ return playing; };
      RP.play              = function(u){ lastUrl = u || ''; post('play', { url: lastUrl }); };
      RP.pause             = function(){ post('pause'); };
      RP.resume            = function(){ post('resume'); };
      RP.stop              = function(){ post('stop'); };
      RP.setVolume         = function(v){ post('setVolume', { v: (typeof v === 'number' ? v : 1) }); };
      RP.setGainDb         = function(db){ post('setGainDb', { db: (typeof db === 'number' ? db : 0) }); };
      RP.resetGain         = function(){ post('resetGain'); };
      RP.enableAGC         = function(on){ post('enableAGC', { on: !!on }); };
      RP.setSleepTimer     = function(s){ post('setSleepTimer', { s: (parseInt(s,10)||0) }); };
      RP.cancelSleepTimer  = function(){ post('cancelSleepTimer'); };
      RP.exitApp           = function(){ post('exitApp'); };
      RP.getCurrentOriginalUrl = function(){ return lastUrl; };
      // 字幕对齐用：与 Android 同名同语义（直播为「当前位置 / 可播放区间末尾」）。
      // 原生每 0.5s 推一次 window.__brNativePlaybackTime。
      RP.getPlaybackPositionMs = function(){ return (window.__brNativePlaybackTime && window.__brNativePlaybackTime.pos) || -1; };
      RP.getPlaybackDurationMs = function(){ return (window.__brNativePlaybackTime && window.__brNativePlaybackTime.dur) || -1; };
      // AVPlayer 的 seekableTimeRanges 末尾比直播边缘少一个分片，字幕换算时补回。
      RP.__nativeTimeEndLagsOneSegment = true;
      // —— Android-only / 无副作用安全桩（iOS 不做：通知栏下载、APK 热更、图标位图、诊断等）——
      RP.setCodec           = function(c){ /* AVPlayer 自动探测；.m3u8 走 HLS */ };
      RP.setAuthToken       = function(t){ /* 直播流不经 auth；保留不报错 */ };
      RP.setAppName         = function(n){ /* NowPlaying 标题由 NowPlayingManager 承载 */ };
      var __brStationName = '';
      RP.setStationName     = function(n){ __brStationName = String(n || ''); post('setStationName', { name: __brStationName }); };
      RP.setStationIcon     = function(u){ post('setStationIcon', { url: String(u || ''), name: __brStationName }); };
      RP.setStationId       = function(id){};
      RP.setStationDelay    = function(d){};
      RP.setStationIconBitmap    = function(b64){ /* 图标走 NowPlayingManager canvas 通道 */ };
      RP.setStationIconBitmapFor = function(u,b64){};
      RP.updateNotificationSubtitle = function(s){ post('updateNotificationSubtitle', { s: String(s || '') }); };
      RP.download           = function(u,f){ /* iOS 更新走 App Store，无 APK 下载 */ };
      RP.downloadUpdate     = function(u,code,name){};
      // 更新通道域名：iOS 只有生产 App（更新走 App Store，无 APK/热更），固定生产域。
      // web 侧 window.getUpdateHost() 读取，替代此前写死的 dev（沙箱）域名。
      RP.getUpdateHost     = function(){ return 'https://breezeradio.com.cn'; };
      RP.getLog             = function(){ return ''; };
      RP.clearLog          = function(){};
      RP.getDiagnostics    = function(){ return ''; };
      RP.getPlayerStateString = function(){ return playing ? 'playing' : 'stopped'; };
      RP.consumeNativeReported = function(){ return false; };
      RP.setNativeReported = function(v){};
      RP.setPlaylist       = function(json, i){ /* 换台由网页 playNext/PreviousStation 驱动 */ };
      RP.setPlaylistIndex  = function(i){};
      RP.attemptNativeSkip = function(next){ return false; };
      RP.setPendingMediaCommand = function(c){};
      RP.getPendingMediaCommand   = function(){ return null; };

      window.RadioPlayer = RP;
      post('ready');
      window.__brOnRadioPlayerReady && window.__brOnRadioPlayerReady();
    })();
    """
    }
}
