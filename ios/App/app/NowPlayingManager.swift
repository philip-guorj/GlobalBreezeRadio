import Foundation
import Capacitor
import WebKit
import MediaPlayer
import AVFoundation

/// 把网页电台播放状态同步到系统“正在播放”（锁屏 / 通知栏 / 手表系统 Now Playing），
/// 无需自定义手表 App、无需 WatchConnectivity。纯系统功能，由音频会话 + MPNowPlayingInfoCenter 驱动。
final class NowPlayingManager: NSObject, WKScriptMessageHandler {
    static let shared = NowPlayingManager()
    private var bridgeSetup = false
    private var commandsSetup = false
    /// 当前在播电台的封面（来自网页 canvas 通道，或兜底代理），换台才重置
    private var lastArtwork: MPMediaItemArtwork?
    private var lastTitle = ""
    private var svgDelegates: [SVGRenderDelegate] = []

    /// 注入到网页的脚本：监听 <audio> 的播放/暂停并通知原生（事件驱动，零轮询）
    private let injectJS = """
    (function(){
      try {
        function post(){ try { window.webkit.messageHandlers.nowPlayingBridge.postMessage('changed'); } catch(e){} }
        function bind(a){
          a.addEventListener('play', post);
          a.addEventListener('pause', post);
          a.addEventListener('ended', post);
          a.addEventListener('loadedmetadata', post);
        }
        var a = document.querySelector('audio');
        if (a) bind(a);
        var obs = new MutationObserver(function(muts){
          muts.forEach(function(m){
            if (!m.addedNodes) return;
            m.addedNodes.forEach(function(n){
              if (n.nodeType !== 1) return;
              if (n.tagName === 'AUDIO') bind(n);
              var aa = n.querySelector && n.querySelector('audio');
              if (aa) bind(aa);
            });
          });
        });
        obs.observe(document.documentElement, { childList: true, subtree: true });
        window.addEventListener('play', post, true);
        window.addEventListener('pause', post, true);
        post();
      } catch(e){}
    })();
    """

    /// 启动：注册系统远程控制命令 + 注入网页播放监听
    func activate() {
        setupRemoteCommands()
        Task { @MainActor in self.ensureWebViewBridge() }
    }

    // MARK: - 系统远程控制命令（锁屏 / 耳机 / 手表上的播放暂停）
    private func setupRemoteCommands() {
        guard !commandsSetup else { return }
        commandsSetup = true
        let rc = MPRemoteCommandCenter.shared()
        rc.playCommand.addTarget { [weak self] _ in self?.handleRemote(.play); return .success }
        rc.pauseCommand.addTarget { [weak self] _ in self?.handleRemote(.pause); return .success }
        rc.togglePlayPauseCommand.addTarget { [weak self] _ in self?.handleRemote(.toggle); return .success }
    }

    private enum RemoteCmd { case play, pause, toggle }

    private func handleRemote(_ cmd: RemoteCmd) {
        let js: String
        switch cmd {
        case .play:
            // 仅在当前暂停时恢复播放，避免“播放中再按播放”反而暂停
            js = "(function(){try{var a=document.querySelector('audio');if(a&&a.paused){if(window.PlayerCore&&window.PlayerCore.togglePlay)window.PlayerCore.togglePlay();}}catch(e){}})();"
        case .pause:
            js = "(function(){try{var a=document.querySelector('audio');if(a&&!a.paused){if(window.PlayerCore&&window.PlayerCore.togglePlay)window.PlayerCore.togglePlay();}}catch(e){}})();"
        case .toggle:
            js = "(function(){try{if(window.PlayerCore&&window.PlayerCore.togglePlay)window.PlayerCore.togglePlay();}catch(e){}})();"
        }
        Task { [weak self] in
            _ = await self?.evaluateJS(js)
            self?.refreshNowPlaying()
        }
    }

    // MARK: - 刷新系统“正在播放”信息
    func refreshNowPlaying() {
        Task { [weak self] in
            await self?.doRefreshNowPlaying()
        }
    }

    @MainActor
    private func doRefreshNowPlaying() async {
        let npJS = """
        (function(){
          try {
            var idx = window.currentStationIndex;
            var byIdx = !!(typeof idx === 'number' && idx >= 0 && window.stations && window.stations[idx]);
            var st = byIdx ? window.stations[idx] : null;
            if (!st && window.BR && window.BR._currentPlayingStation) st = window.BR._currentPlayingStation;
            if (!st) { try { localStorage.setItem('br_diag_np', JSON.stringify({playing:false, reason:'no-st'})); } catch(e2){} return JSON.stringify({playing:false}); }
            var a = document.querySelector('audio');
            var playing = a ? !a.paused : false;
            var name = st.name || st.station_name || '';
            var fav = st.favicon || st.f || '';
            // 【临时诊断】记录原生这次取到的字段与来源（供从设备侧捞 localStorage 排查，定位后删除）
            try { localStorage.setItem('br_diag_np', JSON.stringify({ playing: playing, name: name, favicon: fav, idx: idx, byIdx: byIdx, hasAudio: !!a, audioPaused: a ? a.paused : null, stId: String(st.id || '') })); } catch(e2){}
            return JSON.stringify({ playing: playing, name: name, favicon: fav });
          } catch(e){ return JSON.stringify({playing:false}); }
        })();
        """
        guard let str = await evaluateJS(npJS) as? String,
              let data = str.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            clearNowPlaying()
            return
        }
        let playing = (obj["playing"] as? Bool) ?? false
        let name = (obj["name"] as? String) ?? ""
        let favicon = (obj["favicon"] as? String) ?? ""
        updateNowPlaying(title: name, isPlaying: playing, favicon: favicon)
    }

    private func updateNowPlaying(title: String, isPlaying: Bool, favicon: String) {
        let center = MPNowPlayingInfoCenter.default()
        guard !title.isEmpty else {
            center.nowPlayingInfo = nil
            return
        }
        // 换台（标题变化）才丢弃旧封面；同一电台的播放/暂停刷新必须保住已拿到的封面，
        // 否则每次刷新都会把锁屏封面抹掉（安卓无此问题：通知栏图标是常驻的原生位图）。
        if title != lastTitle {
            lastTitle = title
            lastArtwork = nil
        }
        var baseInfo: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: "寰宇听风",
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: 0,
        ]
        if let art = lastArtwork { baseInfo[MPMediaItemPropertyArtwork] = art }
        center.nowPlayingInfo = baseInfo

        // 播放时需保证音频会话处于 active，系统“正在播放”才会显示（模拟器无声故跳过，详见 AppDelegate）
        if isPlaying {
            try? AVAudioSession.sharedInstance().setActive(true)
        }

        // 封面主通道：网页侧 canvas 生成的 dataURL（与安卓同源），已在 <audio> play 时经
        // nowPlayingBridge 推来（见 applyPushedIcon）。这里只在还没拿到封面时兜底走服务端
        // /proxy/icon —— 网页 canvas 通道失败（如无 favicon 的冷门台）时才用得上。
        guard lastArtwork == nil, let url = proxiedIconURL(favicon) else { return }
        Task { [weak self] in
            await self?.fetchAndApplyArtwork(url: url)
        }
    }

    /// 兜底通道（仅在网页 canvas 未推来封面时使用）：下载图标并写入 nowPlayingInfo，
    /// PNG/JPG 直接解码，SVG 走 WKWebView 渲染
    @MainActor
    private func fetchAndApplyArtwork(url: URL) async {
        diagJS("fallback-fetch len=\(url.absoluteString.count)")
        do {
            let (data, response) = try await URLSession.shared.data(from: url)
            let mime = (response as? HTTPURLResponse)?.mimeType
            let img: UIImage?
            if let direct = UIImage(data: data), direct.size.width > 0 {
                img = direct                       // PNG / JPG / GIF 等原生支持
            } else if isSVG(mime: mime, data: data) {
                img = await renderSVG(data: data)  // SVG 需 WebView 渲染
            } else {
                img = nil
            }
            guard let img = img, let artwork = makeArtwork(img) else {
                diagJS("fallback-FAIL http=\((response as? HTTPURLResponse)?.statusCode ?? -1) mime=\(mime ?? "-") bytes=\(data.count)")
                return
            }
            applyArtwork(artwork)
            diagJS("fallback-ok http=\((response as? HTTPURLResponse)?.statusCode ?? -1) bytes=\(data.count)")
        } catch {
            diagJS("fallback-err \(error.localizedDescription)")
        }
    }

    /// 把封面写入系统“正在播放”，并记下来供后续刷新复用
    @MainActor
    private func applyArtwork(_ artwork: MPMediaItemArtwork) {
        lastArtwork = artwork
        let center = MPNowPlayingInfoCenter.default()
        guard var info = center.nowPlayingInfo else { return }   // 标题尚未写入时只记账，下轮刷新带上
        info[MPMediaItemPropertyArtwork] = artwork
        center.nowPlayingInfo = info
    }

    /// 判断数据是否为 SVG（按 MIME 或内容特征）
    private func isSVG(mime: String?, data: Data) -> Bool {
        if let m = mime?.lowercased(), m.contains("svg") { return true }
        return (String(data: data, encoding: .utf8)?.contains("<svg") ?? false)
    }

    /// 用 WKWebView 把 SVG 渲染成 UIImage（必须在主线程调用，且需入视图树才能快照）
    @MainActor
    private func renderSVG(data: Data) async -> UIImage? {
        guard let window = self.webView()?.window ?? UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene }).first?.windows.first else { return nil }
        let size = CGSize(width: 256, height: 256)
        let webView = WKWebView(frame: CGRect(x: -10000, y: -10000, width: size.width, height: size.height))
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        window.addSubview(webView)
        let html: String
        if let s = String(data: data, encoding: .utf8) {
            html = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head>" +
                   "<body style='margin:0;padding:0;background:transparent;display:flex;align-items:center;" +
                   "justify-content:center;min-height:100%'>\(s)</body></html>"
        } else { html = "" }
        return await withCheckedContinuation { (continuation: CheckedContinuation<UIImage?, Never>) in
            var finished = false
            var delegate: SVGRenderDelegate!
            let cleanup: (UIImage?) -> Void = { [weak webView, weak self, weak delegate] image in
                guard !finished else { return }
                finished = true
                if let self = self, let d = delegate,
                   let idx = self.svgDelegates.firstIndex(where: { $0 === d }) {
                    self.svgDelegates.remove(at: idx)
                }
                webView?.removeFromSuperview()
                continuation.resume(returning: image)
            }
            delegate = SVGRenderDelegate(onDone: cleanup)
            svgDelegates.append(delegate)
            webView.navigationDelegate = delegate
            // 超时保护：极端情况下（如 SVG 永不加载完成）也要 resume，避免悬挂
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) {
                _ = cleanup(nil)
            }
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    /// 图标代理基址：与安卓 RadioService.ICON_CLOUD_PROXY_BASE、JS canvas 通道同口径。
    private static let iconProxyBase = "https://breezeradio.com.cn/proxy/icon?url="
    private static let iconProxyMarker = "/proxy/icon?url="

    /// 把（可能协议相对的）favicon 地址归一化为**服务端图标代理**地址；非 http(s) 一律视为无效。
    ///
    /// 【修复】此前 iOS 直接 URLSession 直连 station.favicon 原始外链，靠 UIImage 自己解码：
    /// 遇到客户端不可达的源（如 NBC News Radio 的 https://iscale.iheart.com/catalog/live/6043，
    /// 直连 HTTP 000）或无扩展名 / .ico / .svg 的源就完全拿不到封面，而页面与安卓因走服务端
    /// 固化/栅格化通道仍能显示。现统一走 /proxy/icon：服务端下载并栅格化成 PNG（带长缓存），
    /// 与安卓 RadioService.proxyUrlFor 行为一致。
    private func proxiedIconURL(_ s: String) -> URL? {
        var raw = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.hasPrefix("//") { raw = "https:" + raw }
        guard raw.hasPrefix("http://") || raw.hasPrefix("https://") else { return nil }
        if raw.contains(Self.iconProxyMarker) { return URL(string: raw) }   // 防重复包裹
        let allowed = CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        guard let enc = raw.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: Self.iconProxyBase + enc)
    }

    /// 用 UIImage 生成 MPMediaItemArtwork（自适应缩放）
    private func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork? {
        guard image.size.width > 0, image.size.height > 0 else { return nil }
        return MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    /// 承载 WKWebView 导航回调，把 SVG 渲染结果通过回调传出（只负责 didFinish 后快照）
    private final class SVGRenderDelegate: NSObject, WKNavigationDelegate {
        let onDone: (UIImage?) -> Void
        init(onDone: @escaping (UIImage?) -> Void) { self.onDone = onDone; super.init() }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self, weak webView] in
                webView?.takeSnapshot(with: nil) { image, _ in
                    self?.onDone(image)
                }
            }
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { onDone(nil) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { onDone(nil) }
    }

    private func clearNowPlaying() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    // MARK: - 网页桥接：监听播放状态变化（事件驱动，零轮询）
    @MainActor
    private func ensureWebViewBridge() {
        guard !bridgeSetup else { return }
        guard let wv = webView() else {
            // 启动时 webView 可能尚未就绪，短暂重试几次（非持续轮询）
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                Task { @MainActor in self?.ensureWebViewBridge() }
            }
            return
        }
        wv.configuration.userContentController.add(self, name: "nowPlayingBridge")
        // 用 WKUserScript 注入：绑定在 userContentController 上，页面每次加载/整页刷新都会自动重新执行，监听不丢
        let script = WKUserScript(source: injectJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        wv.configuration.userContentController.addUserScript(script)
        bridgeSetup = true
    }

    @MainActor
    private func webView() -> WKWebView? {
        guard let appDelegate = UIApplication.shared.delegate as? AppDelegate,
              let root = appDelegate.window?.rootViewController as? CAPBridgeViewController else { return nil }
        return root.bridge?.webView
    }

    @MainActor
    private func evaluateJS(_ js: String) async -> Any? {
        do {
            return try await webView()?.evaluateJavaScript(js)
        } catch {
            return nil
        }
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "nowPlayingBridge" else { return }
        // 网页侧下发的封面：{type:'icon', url, name, data:'data:image/png;base64,...'}
        // 与安卓 setStationIconBitmapFor 吃的是同一份 canvas 产物（见 player-core.js _pushStationIcon）
        if let body = message.body as? [String: Any], (body["type"] as? String) == "icon" {
            let dataURL = (body["data"] as? String) ?? ""
            let nm = (body["name"] as? String) ?? ""
            diagJS("recv-icon name=\(nm) len=\(dataURL.count)")
            Task { @MainActor in self.applyPushedIcon(dataURL) }
            return
        }
        diagJS("recv-changed")
        refreshNowPlaying()
    }

    /// 【临时诊断】把原生侧的关键节点写进网页 localStorage，供从设备侧捞取（定位后删除）
    private func diagJS(_ s: String) {
        let esc = s.replacingOccurrences(of: "\\", with: "\\\\")
                   .replacingOccurrences(of: "'", with: "\\'")
                   .replacingOccurrences(of: "\n", with: " ")
        Task { [weak self] in
            _ = await self?.evaluateJS("try{localStorage.setItem('br_diag_msg','\(esc)')}catch(e){}")
        }
    }

    /// 解码网页 canvas 产出的 PNG dataURL 并写入系统封面
    @MainActor
    private func applyPushedIcon(_ dataURL: String) {
        let img = decodeDataURL(dataURL)
        let hasInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo != nil
        guard let img = img, let artwork = makeArtwork(img) else {
            diagJS("decode-FAIL len=\(dataURL.count) info=\(hasInfo)")
            return
        }
        applyArtwork(artwork)
        diagJS("decode-ok size=\(Int(img.size.width))x\(Int(img.size.height)) infoBefore=\(hasInfo) infoAfter=\(MPNowPlayingInfoCenter.default().nowPlayingInfo != nil)")
    }

    /// 解析 data:image/xxx;base64,<data> 形式的图片
    private func decodeDataURL(_ s: String) -> UIImage? {
        guard let comma = s.firstIndex(of: ",") else { return nil }
        let b64 = String(s[s.index(after: comma)...])
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return nil }
        return UIImage(data: data)
    }
}
