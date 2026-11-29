// ============================================================
// AudioTapCollector.swift — 从 AVPlayer 直接旁路「解码后 PCM」（2026-11-29）
//
// 根治端侧字幕在 HLS（.ts 分片）上拿不到音频的问题。
//
// 背景 / 为什么不再自己下载解分片：
//   · 安卓端从 ExoPlayer 的 DefaultAudioSink 挂 AudioProcessor 旁路拿已解码 PCM，
//     自己从不下载解 HLS 分片。iOS 的对应做法就是 MTAudioProcessingTap：
//     挂在 AVPlayerItem.audioMix 上，拿到系统解码器输出的线性 PCM。
//   · 之前的 HlsAudioDecoder 并行拉流 + AVAssetReader 解裸 TS：Mac 上能解，
//     iOS 真机 tracks=0「无法打开」（iOS 不给 AVAssetReader 解裸 MPEG-TS）；
//     包本地 m3u8 也在两端都失败，已回退。
//   · tap 走 AVPlayer 自己的媒体栈，播放器能播就一定能拿到 PCM —— HLS/MP3/AAC
//     一视同仁，换码率/换分片/直连流全部由系统处理。
//
// 实时线程纪律（Apple 明确要求，process 回调在实时音频线程）：
//   · process 里只做 memcpy 到无锁 SPSC 环形缓冲，绝不分配内存 / 加锁 / 阻塞 / 落盘
//   · 采样率/格式转换放到消费端（timer 线程）做，再喂 SpeechRecognizer
//   · 环形缓冲单生产者（音频线程）单消费者（consumerQ），索引用单调计数
//
// 链路：AVPlayer → audioMix(tap) → ring → resample 16k mono → LocalSubtitleBridge
//       → SpeechRecognizer → 原文 → 云端翻译 → 译文
// ============================================================
import Foundation
import AVFoundation
import MediaToolbox
import CoreMedia

final class AudioTapCollector: NSObject {

    static let shared = AudioTapCollector()

    // MARK: - 环形缓冲（SPSC，生产者=音频线程，消费者=consumerQ）
    private struct Ring {
        var buf: UnsafeMutablePointer<Float>
        let capacity: Int
        var write: Int = 0     // 只被音频线程写
        var read: Int = 0      // 只被消费线程写
    }
    private var ring: Ring
    private let consumerQ = DispatchQueue(label: "com.globalbreeze.audiotap", qos: .userInitiated)
    private var consumeTimer: DispatchSourceTimer?

    // MARK: - tap 生命周期
    private var tap: MTAudioProcessingTap?
    private var enabled = false
    private weak var attachedItem: AVPlayerItem?

    // 诊断计数（音频线程写，消费/日志线程读，仅取证用）
    private var tapCallbackCount: Int = 0
    private var tapFrameCount: Int = 0
    private var ringOverflow: Int = 0
    private var lastSrcRate: Double = 0
    private var lastChannels: Int = 0
    private var lastFormatFlags: UInt32 = 0

    /// PCM 回调（consumerQ 线程），16kHz mono float32
    var onPcm: (([Float]) -> Void)?

    private let targetRate: Double = 16000
    private static let ringSeconds = 4.0
    private static let maxRate = 48000.0

    // MARK: - 输出延迟（语音压后，字幕先到）
    //
    // 用户 2026-11-29 要求：「语音压后 3 秒，等着字幕上来」。
    // 直接把 AVPlayer 延后播放没用 —— tap 挂在解码输出上，识别会跟着一起延，
    // 字幕相对声音的滞后不变。正确做法是**在 tap 内部拆开两条时间轴**：
    //   · 解码出的 PCM 立刻写入 ASR 环形缓冲 → 识别实时进行，字幕照常生成；
    //   · 同一份 PCM 先存进 delayBuf，送给扬声器的换成「3 秒前」的数据。
    // 结果：耳朵听到的声音比真实进度慢 3 秒，而字幕已经提前算好 → 听感同步。
    // 实时线程纪律不变：只 memcpy，不分配、不加锁。
    /// 延迟秒数（0 = 关闭，恢复原始行为）。用户 23:41 指定 4.0s。
    private let outputDelaySeconds: Double = 4.0
    private var delayBuf: UnsafeMutablePointer<Float>?
    private var delayCapacity = 0
    /// 已写入延迟缓冲的总帧数（单调计数）
    private var delayWritten = 0
    /// 当前源采样率下对应的延迟帧数
    private var delayFrames = 0
    private var delayActive = false
    /// 单次 process 回调上限保护（超出则本批不做延迟替换，避免越界）
    private static let maxFramesPerCallback = 8192

    override init() {
        let cap = Int(Self.maxRate * Self.ringSeconds)
        let buf = UnsafeMutablePointer<Float>.allocate(capacity: cap)
        buf.initialize(repeating: 0, count: cap)
        ring = Ring(buf: buf, capacity: cap)
        super.init()
    }

    deinit {
        ring.buf.deinitialize(count: ring.capacity)
        ring.buf.deallocate()
        delayBuf?.deallocate()
    }

    // MARK: - 公开 API

    /// 由 RadioPlayerBridge 在 play() 换台时调用：给新 item 挂 tap。
    /// 必须在 replaceCurrentItem 之前调（audioMix 设置后不可再改）。
    func attach(to item: AVPlayerItem) {
        detach()
        attachedItem = item

        var newTap: MTAudioProcessingTap?
        var callbacks = makeCallbacks()
        let status = MTAudioProcessingTapCreate(
            kCFAllocatorDefault, &callbacks,
            MTAudioProcessingTapCreationFlags(kMTAudioProcessingTapCreationFlag_PreEffects),
            &newTap)
        guard status == noErr, let t = newTap else {
            slog("tap 创建失败 status=\(status)")
            return
        }
        tap = t

        // 不指定 trackID：AVAudioMixInputParameters() 对 item 所有音频轨生效，
        // 避免异步 load tracks 的竞态（直播流都是单音轨）。
        let mix = AVMutableAudioMix()
        let params = AVMutableAudioMixInputParameters()
        params.audioTapProcessor = t
        mix.inputParameters = [params]
        item.audioMix = mix

        resetRing()
        startConsumeTimer()
        slog("tap attached")
    }

    func detach() {
        consumeTimer?.cancel()
        consumeTimer = nil
        attachedItem?.audioMix = nil
        attachedItem = nil
        tap = nil                 // CFType 释放 → finalize
    }

    /// 字幕开启/关闭：只控制是否把 PCM 喂给识别器；tap 常驻避免换台重建竞态。
    func setEnabled(_ on: Bool) {
        let was = enabled
        enabled = on
        if on && !was {
            resetRing()
            // 字幕关闭期间不采集，延迟缓冲也是旧的；重新开始要重新预热 3 秒，
            // 否则会播出上一次的残留音频。
            delayWritten = 0
        }
        slog("setEnabled \(on)")
    }

    var isEnabled: Bool { enabled }

    func stats() -> (callbacks: Int, frames: Int, rate: Double, channels: Int, flags: UInt32, overflow: Int) {
        (tapCallbackCount, tapFrameCount, lastSrcRate, lastChannels, lastFormatFlags, ringOverflow)
    }

    // MARK: - C 回调（clientInfo 传 self 的非托管指针，init 里写入 storage）

    private func makeCallbacks() -> MTAudioProcessingTapCallbacks {
        MTAudioProcessingTapCallbacks(
            version: Int32(kMTAudioProcessingTapCallbacksVersion_0),
            clientInfo: Unmanaged.passUnretained(self).toOpaque(),
            init: { _, clientInfo, storageOut in
                storageOut.pointee = clientInfo
            },
            finalize: { _ in },
            prepare: { tap, _, format in
                guard let obj = tapCollector(from: tap) else { return }
                obj.notePrepare(format.pointee)
            },
            unprepare: { _ in },
            process: { tap, numberFrames, _, bufferList, framesOut, flagsOut in
                // 1) 必须取源音频（in-place，mData 由系统填），否则播放静音
                var srcFlags: MTAudioProcessingTapFlags = 0
                var actuallyRead: CMItemCount = 0
                let err = MTAudioProcessingTapGetSourceAudio(
                    tap, numberFrames, bufferList, &srcFlags, nil, &actuallyRead)
                framesOut.pointee = actuallyRead
                flagsOut.pointee = srcFlags
                guard err == noErr, actuallyRead > 0 else { return }
                guard let obj = tapCollector(from: tap) else { return }
                obj.writeSamples(bufferList, frames: Int(actuallyRead))
            })
    }

    private func notePrepare(_ f: AudioStreamBasicDescription) {
        lastSrcRate = f.mSampleRate
        lastChannels = Int(f.mChannelsPerFrame)
        lastFormatFlags = f.mFormatFlags
        slog("prepare rate=\(f.mSampleRate) ch=\(f.mChannelsPerFrame) flags=\(f.mFormatFlags) bits=\(f.mBitsPerChannel)")

        // 输出延迟缓冲：按源采样率算帧数（44100/48000 各不相同，不能用固定值）
        guard outputDelaySeconds > 0 else { delayActive = false; return }
        let rate = f.mSampleRate > 0 ? f.mSampleRate : 44100
        delayFrames = Int(rate * outputDelaySeconds)
        let need = delayFrames + Self.maxFramesPerCallback * 2
        if delayCapacity < need {
            delayBuf?.deallocate()
            delayBuf = UnsafeMutablePointer<Float>.allocate(capacity: need)
            delayBuf?.initialize(repeating: 0, count: need)
            delayCapacity = need
        }
        delayWritten = 0
        delayActive = true
        slog("输出延迟启用 \(outputDelaySeconds)s frames=\(delayFrames) rate=\(rate)（字幕实时、声音压后）")
    }

    /// 实时线程：只做 memcpy 到 ring，不分配/不加锁/不落盘。
    private func writeSamples(_ list: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        tapCallbackCount += 1
        tapFrameCount += frames
        guard enabled else { return }

        let buffers = UnsafeMutableAudioBufferListPointer(list)
        guard buffers.count > 0 else { return }
        let isFloat = (lastFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isInterleaved = (lastFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0
        let ch = max(1, lastChannels)

        let w0 = ring.write
        let cap = ring.capacity
        for frame in 0..<frames {
            var mono: Float = 0
            if isInterleaved {
                if let base = buffers[0].mData {
                    if isFloat {
                        let p = base.assumingMemoryBound(to: Float.self)
                        for c in 0..<ch { mono += p[frame * ch + c] }
                    } else {
                        let p = base.assumingMemoryBound(to: Int16.self)
                        for c in 0..<ch { mono += Float(p[frame * ch + c]) / 32768.0 }
                    }
                }
            } else {
                for b in 0..<min(ch, buffers.count) {
                    guard let data = buffers[b].mData else { continue }
                    if isFloat {
                        mono += data.assumingMemoryBound(to: Float.self)[frame]
                    } else {
                        mono += Float(data.assumingMemoryBound(to: Int16.self)[frame]) / 32768.0
                    }
                }
            }
            ring.buf[(w0 + frame) % cap] = mono / Float(ch)
            if delayActive, let db = delayBuf, delayCapacity > 0 {
                db[(delayWritten + frame) % delayCapacity] = mono / Float(ch)
            }
        }
        let w1 = w0 + frames
        if w1 - ring.read > cap {
            ring.read = w1 - cap
            ringOverflow += 1
        }
        ring.write = w1

        // 用「3 秒前」的缓存覆盖将要播放的数据 → 听感滞后；ASR 已在上面吃到实时数据。
        // 写入位置 [delayWritten, +frames) 与读取位置 [delayWritten-delayFrames, +frames)
        // 不重叠（delayFrames 远大于单批帧数），因此可以边写边读。
        guard delayActive, let db = delayBuf, delayCapacity > 0,
              frames <= Self.maxFramesPerCallback else {
            delayWritten += frames
            return
        }
        let base = delayWritten
        let hasHistory = base >= delayFrames
        for frame in 0..<frames {
            let v: Float = hasHistory
                ? db[(base - delayFrames + frame) % delayCapacity]
                : 0                                   // 预热期（前 3 秒）静音
            writeMono(v, into: buffers, frame: frame,
                      ch: ch, isFloat: isFloat, isInterleaved: isInterleaved)
        }
        delayWritten += frames
    }

    /// 把单声道值写回输出缓冲（覆盖系统刚填好的原始音频）。
    private func writeMono(_ v: Float, into buffers: UnsafeMutableAudioBufferListPointer,
                           frame: Int, ch: Int, isFloat: Bool, isInterleaved: Bool) {
        let clamped = max(-1, min(1, v))
        let s16 = Int16(clamped * 32767)
        if isInterleaved {
            guard let base = buffers[0].mData else { return }
            if isFloat {
                let p = base.assumingMemoryBound(to: Float.self)
                for c in 0..<ch { p[frame * ch + c] = clamped }
            } else {
                let p = base.assumingMemoryBound(to: Int16.self)
                for c in 0..<ch { p[frame * ch + c] = s16 }
            }
        } else {
            for b in 0..<min(ch, buffers.count) {
                guard let data = buffers[b].mData else { continue }
                if isFloat {
                    data.assumingMemoryBound(to: Float.self)[frame] = clamped
                } else {
                    data.assumingMemoryBound(to: Int16.self)[frame] = s16
                }
            }
        }
    }

    // MARK: - 消费（timer 线程）：降采样 + 回调

    private func startConsumeTimer() {
        consumeTimer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: consumerQ)
        t.schedule(deadline: .now() + 0.05, repeating: .milliseconds(40))
        t.setEventHandler { [weak self] in self?.consume() }
        t.resume()
        consumeTimer = t
    }

    private func consume() {
        guard enabled else { return }
        let w = ring.write
        let r = ring.read
        let available = w - r
        guard available >= 320 else { return }   // 攒够 ~20ms@16k 再送，减少调用次数

        var pcm = [Float](repeating: 0, count: available)
        for i in 0..<available {
            pcm[i] = ring.buf[(r + i) % ring.capacity]
        }
        ring.read = w

        let rate = lastSrcRate > 0 ? lastSrcRate : 44100
        let out = Self.resample(pcm, from: rate, to: targetRate)
        if !out.isEmpty { onPcm?(out) }
    }

    private func resetRing() {
        ring.write = 0
        ring.read = 0
    }

    /// 线性插值降采样：任意源采样率 → 16k mono（消费线程，非实时）。
    static func resample(_ input: [Float], from src: Double, to dst: Double) -> [Float] {
        guard src > 0, dst > 0, !input.isEmpty else { return [] }
        let ratio = src / dst
        let outCount = Int(Double(input.count) / ratio)
        guard outCount > 0 else { return [] }
        var out = [Float](repeating: 0, count: outCount)
        for i in 0..<outCount {
            let pos = Double(i) * ratio
            let i0 = Int(pos)
            let frac = Float(pos - Double(i0))
            let a = input[i0]
            let b = (i0 + 1 < input.count) ? input[i0 + 1] : a
            out[i] = a + (b - a) * frac
        }
        return out
    }

    private func slog(_ msg: String) {
        RadioPlayerBridge.slog("[BRSub][Tap] \(msg)")
    }
}

/// C 回调里取回 collector（文件级函数，避免闭包捕获 dynamic Self 导致 C 函数指针无法形成）
private func tapCollector(from tap: MTAudioProcessingTap) -> AudioTapCollector? {
    let raw = MTAudioProcessingTapGetStorage(tap)   // 返回非可选指针；init 里已写入 self
    return Unmanaged<AudioTapCollector>.fromOpaque(raw).takeUnretainedValue()
}
