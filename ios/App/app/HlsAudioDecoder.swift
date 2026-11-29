// ============================================================
// HlsAudioDecoder.swift — 内部音频捕获（并行拉流解码，2026-11-28）
//
// 目的：给端侧字幕提供「干净 PCM」，不依赖系统音频捕获（ReplayKit）
// 或麦克风外放（戴耳机时失效）。
//
// 原理：电台流本身是网络流（HLS .m3u8 / MP3·AAC 直连）。原生层并行
// 拉取同一份音频并解码成 16kHz mono float PCM，直接喂给 ASR。
// 与 Android 的 ExoPlayer PCM tap 语义对齐（都是"播放器内部"的干净信号），
// 但 iOS 没有 AVPlayer PCM tap API，故走"并行拉流解码"。
//
// 两路解码器（按 URL 自动选择）：
//   ① HLS（.m3u8）：拉播放列表 → 逐分片下载 → AVAssetReader 解码为 16kHz PCM
//   ② MP3/AAC 直连流：按窗口拉取有限字节 → 本地临时文件 → AVAssetReader 解码
//      （无限直播流用 AVURLAsset 直接读会拿不到 tracks，实测 8s 超时后仍为空）
//
// 线程模型：所有下载/解码在后台串行队列；PCM 回调 onPcm 在后台线程发出，
// 调用方（LocalSubtitleBridge）只做非阻塞入队，绝不阻塞。
// ============================================================
import Foundation
import AVFoundation
import CoreMedia

final class HlsAudioDecoder {

    /// PCM 回调（后台线程调用）。samples 为 16kHz mono float32（-1.0...1.0）。
    typealias PcmSink = ([Float]) -> Void

    enum Kind { case hls, linear, unknown }

    private let queue = DispatchQueue(label: "com.globalbreeze.hlsdecoder", qos: .userInitiated)
    private let session: URLSession
    private let targetRate: Double = 16000
    private let targetChannels: AVAudioChannelCount = 1

    private var running = false
    private var cancelled = false
    private(set) var currentURL = ""

    var onPcm: PcmSink?
    var onState: ((String, String) -> Void)?
    var onDecodeError: ((String) -> Void)?

    init() {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 30
        c.timeoutIntervalForResource = 300
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: c)
    }

    // MARK: - 启动 / 停止

    /// url 为播放器实际使用的流地址（buildUrl 之后），与 AVPlayer 播放的同一份。
    func start(url: String) {
        stop()
        currentURL = url
        running = true
        cancelled = false
        onState?("decoding", "start")
        queue.async { [weak self] in self?.decodeLoop(url: url) }
    }

    func stop() {
        running = false
        cancelled = true
    }

    var isRunning: Bool { running }

    // MARK: - 类型探测

    private func kind(of url: String) -> Kind {
        let p = url.lowercased()
        if p.contains("m3u8") { return .hls }
        // 代理地址把真实 URL 编码进 query，m3u8 字面量仍在（只编码 : / ? 等）
        if p.contains(".mp3") || p.contains(".aac") || p.contains("audio/mpeg") || p.contains("audio/aac") {
            return .linear
        }
        // 未知扩展名：按直连流先试（失败由 onDecodeError 回报）
        return .linear
    }

    private func decodeLoop(url: String) {
        guard !cancelled else { return }
        let k = kind(of: url)
        RadioPlayerBridge.slog("[BRSub] decoder kind=\(k) url=\(url.prefix(90))")
        switch k {
        case .hls: runHls(url: url)
        case .linear: runLinear(url: url)
        case .unknown: onDecodeError?("无法识别的音频类型: \(url.prefix(60))")
        }
    }

    // MARK: - ① HLS 分片下载 + 解码

    private func runHls(url: String) {
        guard !cancelled else { return }
        var lastSegURL = ""
        while running && !cancelled {
            guard let list = fetchList(url), !list.isEmpty else {
                onDecodeError?("HLS 列表获取失败: \(url.prefix(60))")
                RadioPlayerBridge.slog("[BRSub] HLS 列表为空/失败: \(url.prefix(90))")
                Thread.sleep(forTimeInterval: 2); continue
            }
            if lastSegURL.isEmpty { RadioPlayerBridge.slog("[BRSub] HLS 列表 OK segments=\(list.count) first=\(list[0].suffix(70))") }
            // 直播滑动窗口：跟着上一分片往后走，而不是每次都取最后一片。
            // 找不到上一片（换台/窗口滑出）时才取最新边缘。
            let targetSeg: String
            if let idx = list.firstIndex(of: lastSegURL), idx + 1 < list.count {
                targetSeg = list[idx + 1]
            } else {
                targetSeg = list[list.count - 1]
            }
            if targetSeg == lastSegURL { Thread.sleep(forTimeInterval: 0.3); continue }
            lastSegURL = targetSeg

            guard let data = download(targetSeg) else {
                onDecodeError?("HLS 分片下载失败: \(targetSeg.suffix(40))")
                Thread.sleep(forTimeInterval: 0.5); continue
            }
            if let pcm = decodeSegment(data: data), !pcm.isEmpty {
                if lastSegURL == targetSeg { RadioPlayerBridge.slog("[BRSub] HLS 首片解码 PCM samples=\(pcm.count)") }
                onPcm?(pcm)
            } else if lastSegURL == targetSeg {
                RadioPlayerBridge.slog("[BRSub] HLS 分片解码为空 bytes=\(data.count)")
            }
        }
    }

    /// 返回绝对 URL 的分片列表；兼容相对路径与 master playlist（#EXT-X-STREAM-INF）
    private func fetchList(_ playlistURL: String, depth: Int = 0) -> [String]? {
        guard let u = URL(string: playlistURL),
              let (data, resp) = fetchData(u) else { return nil }
        guard let text = String(data: data, encoding: .utf8) else { return nil }
        // 播放列表若走 /proxy/audio?url=，相对分片必须按「源站列表 URL」解析，
        // 再重新套回同一代理前缀；直接相对代理 URL 会得到 .../seg0.ts 这种死链。
        let proxy = Self.proxyContext(for: u)
        let base = proxy?.origin ?? ((resp as? HTTPURLResponse)?.url ?? u)
        var segs: [String] = []
        var expectVariant = false
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            if line.hasPrefix("#") {
                expectVariant = line.hasPrefix("#EXT-X-STREAM-INF")
                continue
            }
            guard let absolute = URL(string: line, relativeTo: base)?.absoluteURL else { continue }
            let resolved = proxy.map { $0.prefix + Self.encodedForProxy(absolute.absoluteString) }
                ?? absolute.absoluteString
            if expectVariant {
                expectVariant = false
                if depth < 2, let variant = fetchList(resolved, depth: depth + 1) { return variant }
                continue
            }
            segs.append(resolved)
        }
        return segs.isEmpty ? nil : segs
    }

    /// 识别 /proxy/audio?url=<encoded> 形式的播放列表 URL
    private static func proxyContext(for url: URL) -> (prefix: String, origin: URL)? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
              comps.path.contains("/proxy/audio"),
              let enc = comps.queryItems?.first(where: { $0.name == "url" })?.value,
              let origin = URL(string: enc),
              let marker = url.absoluteString.range(of: "url=") else { return nil }
        return (String(url.absoluteString[..<marker.upperBound]), origin)
    }

    /// 与 RadioPlayerBridge.encodeForProxy 同口径（只留字母数字与 * - . _）
    private static func encodedForProxy(_ s: String) -> String {
        let allowed = CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private func download(_ u: String) -> Data? {
        guard let url = URL(string: u), let (data, _) = fetchData(url) else { return nil }
        return data.isEmpty ? nil : data
    }

    /// 同步版网络请求：本类跑在自有串行后台队列，用 semaphore 等回调即可。
    /// 不用 async/await，是为了避免把整条解码循环改成 async 传染到所有调用方。
    private func fetchData(_ url: URL) -> (Data, URLResponse?)? {
        let sem = DispatchSemaphore(value: 0)
        var got: (Data?, URLResponse?, Error?)?
        let task = session.dataTask(with: url) { data, resp, err in
            got = (data, resp, err)
            sem.signal()
        }
        task.resume()
        guard sem.wait(timeout: .now() + 35) == .success, let got else { return nil }
        let (data, resp, err) = got
        guard err == nil, let data else { return nil }
        return (data, resp)
    }

    /// 单段音频字节 → 16kHz mono float
    /// - 分片来源（HLS）：不传 ext，按 magic 自动判 ts/mp4
    /// - 直连流窗口（linear）：显式传 mp3/m4a，避免被误判成 mp4
    private func decodeSegment(data: Data, ext forcedExt: String? = nil) -> [Float]? {
        // AVURLAsset 识别本地文件靠扩展名：无扩展名的 TS 分片会打不开。
        // 0x47 = MPEG-TS sync byte；fMP4 分片按 .mp4 处理。
        let ext = forcedExt ?? (data.first == 0x47 ? "ts" : "mp4")
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("brsub_\(UUID().uuidString).\(ext)")
        do { try data.write(to: tmp) } catch { return nil }
        defer { try? FileManager.default.removeItem(at: tmp) }

        let asset = AVURLAsset(url: tmp)
        // TS 分片没有 moov 头，asset.tracks 同步读常为空 → 必须等异步加载。
        // 裸mpeg-ts 的 tracks 也让 AVAssetReader 很难识别，下面按结果分流。
        let sem = DispatchSemaphore(value: 0)
        asset.loadValuesAsynchronously(forKeys: ["tracks"]) { sem.signal() }
        _ = sem.wait(timeout: .now() + 5)
        var statusErr: NSError?
        let status = asset.statusOfValue(forKey: "tracks", error: &statusErr)
        let allTracks = asset.tracks
        RadioPlayerBridge.slog("[BRSub] decodeSegment ext=\(ext) bytes=\(data.count) tracksStatus=\(status.rawValue) tracks=\(allTracks.count) err=\(statusErr?.localizedDescription ?? "nil")")
        guard let track = allTracks.first(where: { $0.mediaType == .audio }),
              let reader = try? AVAssetReader(asset: asset) else {
            RadioPlayerBridge.slog("[BRSub] decodeSegment 无音轨或 reader 创建失败")
            return nil
        }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: Self.pcmSettings)
        guard reader.canAdd(output) else { RadioPlayerBridge.slog("[BRSub] decodeSegment canAdd=false"); return nil }
        reader.add(output)
        guard reader.startReading() else {
            RadioPlayerBridge.slog("[BRSub] decodeSegment startReading=false error=\(String(describing: reader.error))")
            return nil
        }

        var out: [Float] = []
        var buffers = 0
        while reader.status == .reading {
            guard let buf = output.copyNextSampleBuffer() else { break }
            buffers += 1
            out.append(contentsOf: floatFromSampleBuffer(buf))
        }
        let finalStatus = reader.status.rawValue
        let finalErr = reader.error?.localizedDescription ?? "nil"
        reader.cancelReading()
        RadioPlayerBridge.slog("[BRSub] decodeSegment buffers=\(buffers) samples=\(out.count) status=\(finalStatus) err=\(finalErr)")
        return out.isEmpty ? nil : out
    }

    // MARK: - ② MP3 / AAC 直连流

    private func runLinear(url: String) {
        guard !cancelled else { return }
        guard let assetURL = URL(string: url) else {
            onDecodeError?("直连流 URL 无效: \(url.prefix(60))")
            return
        }
        // 无限直播流不能交给 AVURLAsset：tracks 异步加载永远不 ready（实测
        // 8s 超时后 status=failed、tracks=0）。改为周期性下载有限窗口字节，
        // 落成带正确扩展名的临时文件，复用 HLS 分片的 AVAssetReader 解码路径。
        let lower = url.lowercased()
        let ext = lower.contains(".m4a") || lower.contains("audio/mp4") ? "m4a"
                : lower.contains(".aac") || lower.contains("audio/aac") ? "aac" : "mp3"
        RadioPlayerBridge.slog("[BRSub] decoder linear url=\(url.prefix(90)) ext=\(ext)")
        while running && !cancelled {
            guard let data = fetchChunk(assetURL, maxBytes: 160_000), !data.isEmpty else {
                RadioPlayerBridge.slog("[BRSub] linear chunk 下载失败，1.5s 后重试")
                Thread.sleep(forTimeInterval: 1.5); continue
            }
            guard let pcm = decodeSegment(data: data, ext: ext), !pcm.isEmpty else {
                RadioPlayerBridge.slog("[BRSub] linear chunk 解码为空 bytes=\(data.count)")
                Thread.sleep(forTimeInterval: 1.0); continue
            }
            onPcm?(pcm)
            RadioPlayerBridge.slog("[BRSub] linear chunk PCM samples=\(pcm.count) bytes=\(data.count)")
            if running && !cancelled { Thread.sleep(forTimeInterval: 0.5) }
        }
    }

    /// 从直播流拉取有限窗口（同步；本类已在后台串行队列）。
    /// URLSession.dataTask 的 completion 要等响应体结束，无限流永不结束；
    /// 用 delegate 边收边攒，够一个窗口就 cancel，避免InputStream对 HTTPS 直播流的不兼容。
    private func fetchChunk(_ url: URL, maxBytes: Int) -> Data? {
        let collector = ChunkCollector(maxBytes: maxBytes)
        let sess = URLSession(configuration: session.configuration,
                              delegate: collector,
                              delegateQueue: nil)
        defer { sess.finishTasksAndInvalidate() }
        let task = sess.dataTask(with: url)
        task.resume()
        if collector.sem.wait(timeout: .now() + 25) != .success {
            task.cancel()
            // 超时也可能已经攒到可用窗口（慢速流），别把字节丢掉再空转一轮。
            return collector.data.isEmpty ? nil : collector.data
        }
        return collector.data.isEmpty ? nil : collector.data
    }

    /// 直播流窗口收集器：收到足够字节即取消任务并放行等待线程。
    private final class ChunkCollector: NSObject, URLSessionDataDelegate {
        let maxBytes: Int
        let sem = DispatchSemaphore(value: 0)
        var data = Data()
        private var done = false

        init(maxBytes: Int) { self.maxBytes = maxBytes }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            self.data.append(data)
            if self.data.count >= maxBytes && !done {
                RadioPlayerBridge.slog("[BRSub] chunk 收满 bytes=\(self.data.count)")
                done = true
                dataTask.cancel()
                sem.signal()
            }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            RadioPlayerBridge.slog("[BRSub] chunk completed err=\(error?.localizedDescription ?? "nil") bytes=\(self.data.count)")
            if !done {
                done = true
                sem.signal()
            }
        }
    }

    // MARK: - 工具

    /// 必须显式声明 32-bit float / non-interleaved，否则 AVAssetReader 默认吐 16-bit int，
    /// 下面按 Float 读取会得到乱码。
    private static let pcmSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: 16000,
        AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 32,
        AVLinearPCMIsFloatKey: true,
        AVLinearPCMIsNonInterleaved: true
    ]

    /// 从 CMSampleBuffer 提取 16kHz mono float 采样。
    /// 用 CMAudioFormatDescription 读真实声道数，兼容多声道交织/非交织输入。
    private func floatFromSampleBuffer(_ sb: CMSampleBuffer) -> [Float] {
        let n = Int(CMSampleBufferGetNumSamples(sb))
        guard n > 0,
              let desc = CMSampleBufferGetFormatDescription(sb),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc) else { return [] }
        let ch = max(1, Int(asbd.pointee.mChannelsPerFrame))
        let byteSize = MemoryLayout<AudioBufferList>.size + (ch - 1) * MemoryLayout<AudioBuffer>.size
        let ablPtr = UnsafeMutablePointer<AudioBufferList>.allocate(
            capacity: max(1, byteSize / MemoryLayout<AudioBufferList>.stride))
        defer { ablPtr.deallocate() }
        var block: CMBlockBuffer?
        let st = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sb,
            bufferListSizeNeededOut: nil,
            bufferListOut: ablPtr,
            bufferListSize: byteSize,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
            blockBufferOut: &block)
        guard st == noErr else { return [] }
        let abl = UnsafeMutableAudioBufferListPointer(ablPtr)
        var out = [Float](repeating: 0, count: n)
        if asbd.pointee.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0, ch > 1 {
            for c in 0..<min(ch, abl.count) {
                guard let mData = abl[c].mData else { continue }
                let p = mData.assumingMemoryBound(to: Float.self)
                for i in 0..<n { out[i] += p[i] }
            }
        } else if let mData = abl[0].mData {
            let p = mData.assumingMemoryBound(to: Float.self)
            for i in 0..<n {
                var v: Float = 0
                for c in 0..<ch { v += p[i * ch + c] }
                out[i] = v
            }
        } else { return [] }
        if ch > 1 {
            for i in 0..<n { out[i] /= Float(ch) }
        }
        return out
    }
}
