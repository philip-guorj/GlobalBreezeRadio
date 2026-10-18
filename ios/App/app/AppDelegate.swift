import UIKit
import Capacitor
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UIWindowSceneDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // 关键：配置后台音频会话，使锁屏/后台能继续播放电台
        configureAudioSession()
        // 原生接管锁屏/耳机上一台/下一台等远程命令 + 同步系统「正在播放」信息。
        // 此前这个方法从未被调用（NowPlayingManager 是死代码），锁屏换台只能靠 WebView 会话内
        // 的 mediaSession 处理器，熄屏/会话抖动即失灵。webView 尚未就绪时管理器会自行重试。
        NowPlayingManager.shared.activate()
        return true
    }

    // MARK: - UIScene 生命周期（iOS 13+ / 新 SDK 强制要求，否则启动失败导致黑屏）
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        // 不依赖 Info.plist 的 UISceneManifest（cap sync 会清空它），
        // 直接在代码里指定委托类与 Storyboard，规避 “Info.plist contained no UIScene configuration dictionary” 警告。
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = AppDelegate.self
        config.storyboard = UIStoryboard(name: "Main", bundle: nil)
        return config
    }

    func application(_ application: UIApplication, didDiscardSceneSessions sceneSessions: Set<UISceneSession>) {}

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // 显式创建 window 与根视图控制器（CAPBridgeViewController），
        // 避免依赖 UIKit 的隐式 Storyboard 行为导致 window 为 nil -> 黑屏。
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        let storyboard = UIStoryboard(name: "Main", bundle: nil)
        window.rootViewController = storyboard.instantiateInitialViewController()
        window.makeKeyAndVisible()
        self.window = window
    }

    // MARK: - 后台音频会话
    private func configureAudioSession() {
        // setCategory / setActive 不可在主线程同步调用，否则触发 AVAudioSession Hang Risk 警告（UI 卡顿）。
        // 统一放到后台队列执行，兼容 iOS 13+ 且不依赖 iOS 15 的异步 activate API。
        // 注意：.playback 分类仅支持 .mixWithOthers / .duckOthers 等选项；
        // .allowBluetoothHFP 仅对 playAndRecord/record 有效，与 .playback 组合会抛 OSStatus -50。
        DispatchQueue.global(qos: .userInitiated).async {
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playback,
                                        mode: .default,
                                        options: [.mixWithOthers])
                try session.setActive(true)
            } catch {
                print("[Audio] AVAudioSession 配置失败: \(error)")
            }
        }
        // 监听中断（来电/其它 App 占用音频）—— 通知在主线程派发
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil, queue: .main
        ) { _ in
            // 中断结束自动恢复由前端 mediaSession 处理
        }
    }

    // MARK: - URL / Universal Links
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}
