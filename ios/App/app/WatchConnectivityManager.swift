import Foundation
import WatchConnectivity
import Capacitor
import WebKit

/// 手机端 WatchConnectivity 桥接：
/// - 把 Web 层收藏夹 + 正在播放 推送到手表（仅在“状态变化时”事件驱动推送，零轮询）
/// - 接收手表的播放指令，转发给 Web 层
final class WatchConnectivityManager: NSObject, WCSessionDelegate, WKScriptMessageHandler {
    static let shared = WatchConnectivityManager()
    private var session: WCSession?
    private var bridgeSetup = false

    /// 注入到网页的脚本：监听 <audio> 的播放/暂停并通知原生（事件驱动、零轮询）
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

    func activate() {
        guard WCSession.isSupported() else { return }
        let s = WCSession.default
        s.delegate = self
        s.activate()
        self.session = s
        ensureWebViewBridge()
    }

    /// 组合推送：收藏夹 + 正在播放（一次 applicationContext 同时下发，避免互相覆盖）
    func pushStateToWatch() {
        guard let session = session,
              session.activationState == .activated,
              session.isWatchAppInstalled else { return }

        let favJS = "(function(){ try { return localStorage.getItem('radioFavorites') || '[]'; } catch(e){ return '[]'; } })();"
        evaluateJS(favJS) { favResult in
            let favStr = (favResult as? String) ?? "[]"
            let npJS = """
            (function(){
              try {
                var idx = window.currentStationIndex;
                var st = (typeof idx === 'number' && idx >= 0 && window.stations && window.stations[idx]) ? window.stations[idx] : null;
                if (!st && window.BR && window.BR._currentPlayingStation) st = window.BR._currentPlayingStation;
                if (!st) return JSON.stringify({playing:false});
                var a = document.querySelector('audio');
                var playing = a ? !a.paused : false;
                return JSON.stringify({ playing: playing, name: st.name || st.station_name || '', url: st.url || st.url_resolved || '' });
              } catch(e){ return JSON.stringify({playing:false}); }
            })();
            """
            self.evaluateJS(npJS) { npResult in
                let npStr = (npResult as? String) ?? "{\"playing\":false}"
                do {
                    try session.updateApplicationContext(["favorites": favStr, "nowPlaying": npStr])
                } catch {
                    print("[Watch] updateApplicationContext failed: \(error)")
                }
            }
        }
    }

    /// 收到手表指令
    func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard let command = message["command"] as? String else { return }
        switch command {
        case "requestFavorites", "requestNowPlaying":
            pushStateToWatch()

        case "play":
            if let payload = message["station"] as? String {
                let js = """
                (function(){
                    try {
                        var s = \(payload);
                        if (window.playStationByUrl) {
                            window.playStationByUrl(s.url, s.name || '', s.favicon || s.icon || '', s.id || '', s);
                        }
                    } catch(e) { console.error('[Watch] play failed', e); }
                })();
                """
                evaluateJS(js) { [weak self] _ in self?.pushStateToWatch() }
            }

        case "togglePlay":
            let js = "try { if (window.PlayerCore && window.PlayerCore.togglePlay) window.PlayerCore.togglePlay(); else if (window.togglePlay) window.togglePlay(); } catch(e){}"
            evaluateJS(js) { [weak self] _ in self?.pushStateToWatch() }

        default:
            break
        }
    }

    // MARK: - 网页桥接：监听播放状态变化（事件驱动，零轮询）
    private func ensureWebViewBridge() {
        guard !bridgeSetup else { return }
        guard let wv = webView() else {
            // 启动时 webView 可能尚未就绪，短暂重试几次（非持续轮询）
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.ensureWebViewBridge()
            }
            return
        }
        wv.configuration.userContentController.add(self, name: "nowPlayingBridge")
        // 用 WKUserScript 注入：绑定在 userContentController 上，页面每次加载/整页刷新都会自动重新执行，监听不丢
        let script = WKUserScript(source: injectJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        wv.configuration.userContentController.addUserScript(script)
        bridgeSetup = true
    }

    private func webView() -> WKWebView? {
        guard let appDelegate = UIApplication.shared.delegate as? AppDelegate,
              let root = appDelegate.window?.rootViewController as? CAPBridgeViewController else { return nil }
        return root.bridge?.webView
    }

    private func evaluateJS(_ js: String, completion: ((Any?) -> Void)?) {
        DispatchQueue.main.async {
            guard let wv = self.webView() else { completion?(nil); return }
            wv.evaluateJavaScript(js) { res, _ in completion?(res) }
        }
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "nowPlayingBridge" {
            pushStateToWatch()
        }
    }

    // MARK: - WCSessionDelegate
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        if activationState == .activated {
            pushStateToWatch()      // 连接瞬间同步一次当前状态
            ensureWebViewBridge()   // 注册播放监听，之后状态变化即事件驱动推送
        }
    }
    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
