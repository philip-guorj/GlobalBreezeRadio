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
        if (window.__npBridgeInjected) return;   // 同一页面上下文只绑定一次（可能被用户脚本与手动补执行各跑一遍）
        window.__npBridgeInjected = 1;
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
        // 上一台/下一台：此前 iOS 只有 WebKit mediaSession（station-share.js 的 JS 处理器）
        // 一条通道收 next/prev，锁屏/耳机换台完全依赖 WebView 会话活性（熄屏/会话抖动即失灵，
        // 即对比安卓「原生 attemptNativeSkip 兜底」的结构性差距）。这里注册原生命令转发 JS，
        // 与安卓 RadioService.skipNext/skipPrevious 同语义：调全局 playNextStation/
        // playPreviousStation 在点击电台时登记的当前栏目列表内环绕。同一次按键仍可能被
        // WebKit 通道重复派发，JS 侧 playNextStation 入口有同方向 200ms 去重兜底，不会跳两台。
        rc.nextTrackCommand.addTarget { [weak self] _ in self?.handleRemote(.next); return .success }
        rc.previousTrackCommand.addTarget { [weak self] _ in self?.handleRemote(.prev); return .success }
    }

    private enum RemoteCmd { case play, pause, toggle, next, prev }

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
        case .next:
            // 下一台：调全局换台入口（PlayerCore 版，含死站自动跳过与显示列表环绕）
            js = "(function(){try{if(window.playNextStation)window.playNextStation();}catch(e){}})();"
        case .prev:
            // 上一台：同上
            js = "(function(){try{if(window.playPreviousStation)window.playPreviousStation();}catch(e){}})();"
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
            if (!st) return JSON.stringify({playing:false});
            var a = document.querySelector('audio');
            var playing = a ? !a.paused : false;
            var name = st.name || st.station_name || '';
            var fav = st.favicon || st.f || '';
            return JSON.stringify({ playing: playing, name: name, favicon: fav });
          } catch(e){ return JSON.stringify({playing:false}); }
        })();
        """
        guard let str = await evaluateJS(npJS) as? String,
              let data = str.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            // 网页取不到（webView 未就绪/已销毁/JS 异常）：**什么都不做**。
            // 不能 clearNowPlaying()——那会把 WebKit mediaSession 正在渲染的卡片一起抹掉；
            // 停播时 WebKit 自己会撤下卡片，无需原生代劳。
            return
        }
        let playing = (obj["playing"] as? Bool) ?? false
        let name = (obj["name"] as? String) ?? ""
        let favicon = (obj["favicon"] as? String) ?? ""
        updateNowPlaying(title: name, isPlaying: playing, favicon: favicon)
    }

    /// 原生 AVPlayer 桥直供的「正在播放」更新。
    /// 原生播放时网页 <audio> 不再触发 play/pause，锁屏卡片只能由这条通道刷新；
    /// 同时把 playbackState 明确置位，否则系统可能不渲染卡片。
    func setNativeNowPlaying(title: String, isPlaying: Bool, faviconURL: String = "", artist: String = "") {
        nativeArtist = artist   // 允许清空：空串时回落 App 名，避免锁屏残留下一个台的旧节目名
        updateNowPlaying(title: title, isPlaying: isPlaying, favicon: faviconURL)
        MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
        RadioPlayerBridge.slog("native update title=\(title) playing=\(isPlaying ? 1 : 0) favicon=\(faviconURL.isEmpty ? "空" : String(faviconURL.prefix(60)))")
    }

    /// 副标题/主播名（网页 updateNotificationSubtitle 推来；空则回退 App 名）
    private var nativeArtist: String = ""
    /// 下一次写入 nowPlayingInfo 时是否要先清掉旧封面
    private var staleArtworkCleanup = false
    /// 当前显示的是否只是「占位」App 图标（真实封面到位后需替换）
    private var artworkIsPlaceholder = false
    /// 换台世代号：异步取图/网页下发的迟到结果，世代不符一律丢弃
    private var artworkGen = 0
    /// 当前封面的来源标签（app图标 / canvas / 代理 / 直连），仅用于取证
    private var artworkSourceName = "none"
    /// 上次写入 nowPlayingInfo 的签名：一次播放会连推 5 次刷新，重复写入会让系统忽略封面更新
    private var lastWrittenSignature = ""
    /// 占位图（App 图标）的延时任务：只有真图在宽限期内拿不到才顶上去，避免闪一下 App 图标
    private var placeholderWork: DispatchWorkItem?
    private var placeholderScheduledGen = -1

    private func updateNowPlaying(title: String, isPlaying: Bool, favicon: String) {
        let center = MPNowPlayingInfoCenter.default()
        // ⚠️ 取不到电台信息时**不要**置 nil：iOS 锁屏/控制中心那张卡片同时由 WebKit 内建
        // mediaSession 渲染（station-share.js 的 navigator.mediaSession.metadata），
        // 置 nil 会把那张正常显示的卡片一起抹掉。本管理器只做「补充/增强」，不做清零。
        guard !title.isEmpty else { return }
        // 换台（标题变化）才丢弃旧封面；同一电台的播放/暂停刷新必须保住已拿到的封面，
        // 否则每次刷新都会把锁屏封面抹掉（安卓无此问题：通知栏图标是常驻的原生位图）。
        if title != lastTitle {
            lastTitle = title
            lastArtwork = nil
            // 关键：仅把 lastArtwork 置空不够——nowPlayingInfo 字典里仍留着上一台的 artwork，
            // 系统会继续显示旧图标。必须显式移除，等新图标下载完（约 1s）再写回。
            staleArtworkCleanup = true
            artworkGen += 1
            artworkIsPlaceholder = false
        }
        // 合并写入：保留字典型里已有、非本管理器负责的键（WebKit mediaSession 写的封面、
        // 时长、asset URL 等），避免整字典覆盖导致双写互相抹除。
        // 去重：签名相同就别再写。iOS 对同一个「正在播放」条目短时间内重复写 artwork
        // 会直接忽略这次更新（表现为「换了台但封面不变」），必须先压掉冗余写入。
        let signature = "\(title)|\(nativeArtist)|\(isPlaying)|\(artworkGen)|\(artworkSourceName)"
        if !staleArtworkCleanup, signature == lastWrittenSignature { return }
        lastWrittenSignature = signature

        var info = center.nowPlayingInfo ?? [:]
        if staleArtworkCleanup {
            info.removeValue(forKey: MPMediaItemPropertyArtwork)
            staleArtworkCleanup = false
            RadioPlayerBridge.slog("换台撤掉旧封面: \(title)")
        }
        info[MPMediaItemPropertyTitle] = title
        info[MPMediaItemPropertyArtist] = nativeArtist.isEmpty ? "寰宇听风" : nativeArtist
        info[MPNowPlayingInfoPropertyIsLiveStream] = true
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = 0
        if let art = lastArtwork { info[MPMediaItemPropertyArtwork] = art }
        center.nowPlayingInfo = info

        // 播放时需保证音频会话处于 active，系统“正在播放”才会显示（模拟器无声故跳过，详见 AppDelegate）
        if isPlaying {
            try? AVAudioSession.sharedInstance().setActive(true)
        }

        // ① 缓存优先：之前播过的台图标已落盘，这里直接同步换图 —— 干净的一次切换，
        //    既不会闪 App 图标，也不会拖着上一台的封面。
        if lastArtwork == nil {
            if let cached = cachedArtwork(favicon: favicon) {
                applyArtwork(cached, isPlaceholder: false, source: "磁盘缓存")
            } else {
                // ② 没缓存：先不顶占位图，给真图 1.5s 宽限（换台瞬间宁可短暂留白，
                //    也不要「闪一下 App 图标再换成真图」这种拖泥带水的观感）。
                schedulePlaceholderIfNeeded()
            }
        }

        // ③ 真图来源：缓存未命中时并发拉取（代理→直连），到位即覆盖占位/留白。
        guard artworkIsPlaceholder || lastArtwork == nil else { return }
        let gen = artworkGen
        Task { [weak self] in
            await self?.fetchArtworkSmart(favicon: favicon, gen: gen)
        }
    }

    /// 多出口取图：服务端 /proxy/icon 优先（走三出口，海外源可达），失败再直连原始 favicon。
    /// 任一成功即替换占位图；全失败就保留 App 图标（宁可显示自己的图标，也不留空白）。
    @MainActor
    private func fetchArtworkSmart(favicon: String, gen: Int) async {
        RadioPlayerBridge.slog("取图开始 favicon=\(favicon.isEmpty ? "空" : String(favicon.prefix(70)))")
        var candidates: [URL] = []
        if let proxied = proxiedIconURL(favicon) { candidates.append(proxied) }
        var raw = favicon.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.hasPrefix("//") { raw = "https:" + raw }
        if raw.hasPrefix("http"), let direct = URL(string: raw), !candidates.contains(direct) {
            candidates.append(direct)
        }
        for url in candidates {
            guard gen == artworkGen else { return }        // 已换台，丢弃迟到结果
            if let art = await downloadArtwork(url: url) {
                guard gen == artworkGen else { return }
                applyArtwork(art, isPlaceholder: false, source: "网络")
                RadioPlayerBridge.slog("封面取到: \(url.absoluteString.prefix(90))")
                return
            }
            RadioPlayerBridge.slog("封面失败: \(url.absoluteString)")
        }
    }

    /// 下载并解码一张封面（PNG/JPG 直解，SVG 走 WKWebView 渲染）。
    /// 带磁盘缓存：同一电台第二次换回时立刻出图，不再等网络（代理实测 3s 级）。
    @MainActor
    private func downloadArtwork(url: URL) async -> MPMediaItemArtwork? {
        if let file = cacheFile(for: url), let data = try? Data(contentsOf: file),
           let img = UIImage(data: data), img.size.width > 0, let art = makeArtwork(img) {
            return art
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 8
        req.cachePolicy = .returnCacheDataElseLoad
        guard let (data, response) = try? await URLSession.shared.data(for: req) else {
            RadioPlayerBridge.slog("下载异常: \(url.absoluteString.prefix(60))")
            return nil
        }
        if let file = cacheFile(for: url) { try? data.write(to: file, options: .atomic) }
        let mime = (response as? HTTPURLResponse)?.mimeType
        let img: UIImage?
        if let direct = UIImage(data: data), direct.size.width > 0 {
            img = direct
        } else if isSVG(mime: mime, data: data) {
            img = await renderSVG(data: data)
        } else {
            img = nil
        }
        guard let img = img else { return nil }
        return makeArtwork(img)
    }

    /// 后台预取一批电台图标进磁盘缓存（限并发 4，已缓存的跳过）
    static func prefetchIcons(_ favicons: [String]) {
        let mgr = NowPlayingManager.shared
        let urls = favicons.compactMap { mgr.proxiedIconURL($0) }
        guard !urls.isEmpty else { return }
        Task.detached(priority: .utility) {
            await withTaskGroup(of: Void.self) { group in
                var queue = urls
                var running = 0
                func addNext() {
                    while running < 4, let u = queue.first {
                        queue.removeFirst()
                        running += 1
                        group.addTask { await NowPlayingManager.shared.prefetchOne(u) }
                    }
                }
                addNext()
                for await _ in group { running -= 1; addNext() }
            }
        }
    }

    private func prefetchOne(_ url: URL) async {
        if let file = cacheFile(for: url), FileManager.default.fileExists(atPath: file.path) { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: req), !data.isEmpty else { return }
        if let file = cacheFile(for: url) { try? data.write(to: file, options: .atomic) }
    }

    /// 同步读缓存：命中则立刻返回可用的封面（换台不再等网络）
    private func cachedArtwork(favicon: String) -> MPMediaItemArtwork? {
        guard let url = proxiedIconURL(favicon), let file = cacheFile(for: url),
              let data = try? Data(contentsOf: file),
              let img = UIImage(data: data), img.size.width > 0 else { return nil }
        return makeArtwork(img)
    }

    /// 宽限期结束后仍无真图，才顶 App 图标（每个换台世代只排一次）
    private func schedulePlaceholderIfNeeded() {
        guard placeholderScheduledGen != artworkGen else { return }
        placeholderScheduledGen = artworkGen
        placeholderWork?.cancel()
        let gen = artworkGen
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, gen == self.artworkGen, self.lastArtwork == nil,
                  let placeholder = self.appIconArtwork() else { return }
            self.applyArtwork(placeholder, isPlaceholder: true, source: "App图标(兜底)")
        }
        placeholderWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    /// 封面磁盘缓存路径（FNV-1a 哈希，无需引入 CryptoKit）
    private func cacheFile(for url: URL) -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let dir = caches.appendingPathComponent("NPIcons", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var h: UInt64 = 0xcbf29ce484222325
        for b in url.absoluteString.utf8 { h = (h ^ UInt64(b)) &* 0x100000001b3 }
        return dir.appendingPathComponent(String(h, radix: 16) + ".img")
    }

    /// 占位封面：App 自己的图标（与 PWA 同一张 public/app-icon.png）
    private func appIconArtwork() -> MPMediaItemArtwork? {
        let path = Bundle.main.bundlePath + "/public/app-icon.png"
        guard let img = UIImage(contentsOfFile: path) else { return nil }
        return makeArtwork(img)
    }

    /// 把封面写入系统“正在播放”，并记下来供后续刷新复用
    @MainActor
    private func applyArtwork(_ artwork: MPMediaItemArtwork, isPlaceholder: Bool = false, source: String = "?") {
        if !isPlaceholder { placeholderWork?.cancel(); placeholderWork = nil }
        artworkSourceName = isPlaceholder ? "app图标占位" : source
        RadioPlayerBridge.slog(isPlaceholder ? "先顶 App 图标占位" : "封面已更新(已写入锁屏)")
        RadioPlayerBridge.slog("artwork source=\(artworkSourceName)")
        lastArtwork = artwork
        artworkIsPlaceholder = isPlaceholder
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
        // ⚠️ 用户脚本只对「之后」的页面加载生效：本管理器是 app 启动后才挂上的，当前这次加载
        // 很可能已经跑过 documentEnd，于是本次会话收不到 play/pause 事件（锁屏标题/播放态不同步）。
        // 故手动补执行几次；脚本自带 __npBridgeInjected 幂等标记，重复执行只是空转。
        for delay in [0.0, 1.0, 3.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self = self else { return }
                Task { @MainActor in _ = await self.evaluateJS(self.injectJS) }
            }
        }
        bridgeSetup = true
    }

    @MainActor
    private func webView() -> WKWebView? {
        // 与 RadioPlayerBridge 共用同一取法：UIScene 下 AppDelegate.window 可能为 nil
        RadioPlayerBridge.findBridgeWebView()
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
            let name = (body["name"] as? String) ?? ""
            Task { @MainActor in self.applyPushedIcon(dataURL, name: name) }
            return
        }
        refreshNowPlaying()
    }

    /// 解码网页 canvas 产出的 PNG dataURL 并写入系统封面
    @MainActor
    private func applyPushedIcon(_ dataURL: String, name: String = "") {
        // 只接受「当前电台」的封面：canvas 产物是异步画出来的，切台瞬间常会把上一台的图送来
        if !name.isEmpty, !stationNameForArtwork.isEmpty, name != stationNameForArtwork {
            RadioPlayerBridge.slog("丢弃过期封面: \(name)（当前 \(stationNameForArtwork)）")
            return
        }
        guard let img = decodeDataURL(dataURL), let artwork = makeArtwork(img) else {
            RadioPlayerBridge.slog("canvas 封面解码失败 len=\(dataURL.count)")
            return
        }
        applyArtwork(artwork, isPlaceholder: false, source: "网页canvas:\(name.isEmpty ? "?" : name)")
    }

    /// 当前电台名（由桥在 setStationName 时同步过来），用于封面归属校验
    var stationNameForArtwork: String = ""

    /// 解析 data:image/xxx;base64,<data> 形式的图片
    private func decodeDataURL(_ s: String) -> UIImage? {
        guard let comma = s.firstIndex(of: ",") else { return nil }
        let b64 = String(s[s.index(after: comma)...])
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return nil }
        return UIImage(data: data)
    }
}
