import UIKit
import Capacitor
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UIWindowSceneDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // 关键：配置后台音频会话，使锁屏/后台能继续播放电台
        configureAudioSession()
        return true
    }

    // MARK: - UIScene 生命周期（iOS 13+ / 新 SDK 强制要求，否则启动失败导致黑屏）
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        return UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    }

    func application(_ application: UIApplication, didDiscardSceneSessions sceneSessions: Set<UISceneSession>) {}

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // 系统会根据 Info.plist 的 UISceneStoryboardFile (Main) 自动创建 window 与初始 ViewController (CAPBridgeViewController)
        guard let _ = scene as? UIWindowScene else { return }
    }

    // MARK: - 后台音频会话
    private func configureAudioSession() {
        // setCategory / setActive 不可在主线程同步调用，否则触发 AVAudioSession Hang Risk 警告（UI 卡顿）。
        // 统一放到后台队列执行，兼容 iOS 13+ 且不依赖 iOS 15 的异步 activate API。
        DispatchQueue.global(qos: .userInitiated).async {
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playback,
                                        mode: .default,
                                        options: [.mixWithOthers, .allowBluetoothHFP])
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
