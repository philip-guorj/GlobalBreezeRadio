# VOA Learning English「能播但无声」诊断报告

- 日期：2026-09-27
- 电台：`VOA Learning English`（stations.id = **220381**，`is_active=true`）
- 源地址：`https://voa-ingest.akamaized.net/hls/live/2035234/160_342L/playlist.m3u8`
- 结论：**APP 侧无缺陷。该电台上游直播流本身在「空播」（数字静音），播放器只是忠实地播放了一段全零音频。**

## 一、证据链（4 条独立互证）

### 1. 媒体实体完全合法 → 所以"可以播放"
```
master playlist  #EXT-X-STREAM-INF:BANDWIDTH=140800,CODECS="mp4a.40.2"
                .../160_342L/playlist342L.m3u8          ← 唯一变体（排除"选错变体"）
分段           .../02875/playlist342L8_00094.aac  → HTTP 200, audio/aac, 160239 B
ffprobe        aac (LC), 48000 Hz, stereo, 10.00s, 128 kb/s
```
编码/容器/时长/分段命名全部正常，ExoPlayer 能正常解析、缓冲、推进进度条 —— 这正是用户看到的"可以播放"。

### 2. 实测电平：整段数字静音
```
ffmpeg -af volumedetect <分段>
mean_volume: -91.0 dB
max_volume : -91.0 dB      ← 16bit 数字零的下限；10 秒内无一个有效样本
```

### 3. 对照组（同方法、同链路）证明测量有效
| 源 | mean_volume | max_volume | 判定 |
|---|---|---|---|
| VOA Learning English | **-91.0 dB** | **-91.0 dB** | 静音 |
| 清晨音乐台 `ls.qingting.fm/4915` | -14.0 dB | -0.8 dB | 有声 |
| 德云社 `stream.zeno.fm/...` | -27.4 dB | -14.9 dB | 有声 |

### 4. 我们自己的音频校验早已独立得出同一结论
```
id=220381  audio_ok=False  audio_fail_reason=silence(rms=0.0000/0.0000)
           loudness_db=-91.0  gain_db=78.0  measured=2026-09-26 04:28
```
（本次复测仍在静音；master 只有一个变体，源站自 2026-08-24 起持续输出静音。）

## 二、暴露出的两个真实缺陷（这才值得修）

### 缺陷 1：静音源被算出 `gain_db=+78 dB`
`loudness_db=-91.0` → 流水线按"响度拉到 -13 LUFS"算出 `gain_db = +78.0`。

APP 侧会真的应用它：
```870:874:www/modules/player-core.js
if (station.gain_db != null && typeof window.setFixedGain === 'function') {
    window.setFixedGain(station.gain_db);
```
而 `www/volume-stabilizer.js` 的 `setFixedGain()` 里，JS 自己算的线性增益被 `GAIN_MAX=4.0` 夹住了，但**送给原生的却是未夹取的原始值**：
```189:194:www/volume-stabilizer.js
    if (vars.isUsingExoPlayer && window.RadioPlayer) {
        if (window.RadioPlayer.setGainDb) {
            window.RadioPlayer.setGainDb(gainDb);   // ← 原始 +78dB 直达 GainAudioProcessor
```
对静音源无影响（0 × 7943 = 0），**但一旦该源恢复有声，+78 dB 会瞬间削波爆音**。护栏建议：`loudness_db <= -90` 视为"不可测"，`gain_db` 置 `0`/`null`。

### 缺陷 2：已判静音却未停用，规模 507 个
```
总电台 44846 / 已音频校验 43327
  audio_ok=True  → 37384
  audio_ok=False → 4905   （silence 532、http_404 1230、no_pcm 693、io_error 677 …）
is_active=true 且 reason ILIKE 'silence%' → 507 个（全部 loud=-91.0 / gain=+78.0）
名单样例：Hong Kong Radio Community、London Malayalam Radio、1170 SEN Sydney、
         辉县人民广播电台、SENQ、Totally 80s Radio、VOA Learning English …
```
即：校验链路已经判定了，但没有任何环节据此停用或提示，用户点进去就是"能播但没声"。

## 三、与「清晨/怀集/德云社」是两个完全不同的问题

本次同方法的实测已证明：**清晨（-14.0 dB）、德云社（-27.4 dB）的源都有真实音频**，库内 `audio_ok=True`（rms 0.2268 / 0.0982）。
所以那 3 台不属于本次"源空播"范畴，其无声在 APP 路由层（`tencent://` 分支零兜底 + 819 修复尚未发布），需另行处置。

## 四、待确认的处置方向

| 方案 | 内容 | 影响面 |
|---|---|---|
| A（推荐，最小） | 给静音标记台加处置：`is_active=false` 或前端置灰提示；同时给 gain 流水线加 `loudness<=-90 → gain=0` 护栏 | 507 台数据 + 1 处护栏 |
| B | 仅修 VOA Learning English：换一个真正有声的源（该台本质是点播节目，需先找到并验证 24h 有声源） | 单台 |
| C | 不改数据，只在 APP 端对"静音/无声"电台做播放前提示 | 需 APK 或纯 JS |
