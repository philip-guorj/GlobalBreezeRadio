package com.globalbreeze.radio;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.util.Log;

import androidx.media3.common.MimeTypes;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 音频接口 — 薄封装层
 *
 * 接收 WebView JS 调用，通过 Intent 转发到 RadioService（Foreground Service）。
 * 所有 ExoPlayer 播放逻辑完全移入 RadioService。
 * JS 接口签名完全不变：play(url)/pause()/stop()/isPlaying()/setVolume(v)
 */
public class AudioInterface {
    private static final String TAG = "AudioInterface";
    private static final String PROXY_URL = "https://breezeradio.com.cn/proxy/audio?url=";
    // 说明：CF Worker 已于 2026-09-26 从 App 容灾链中摘除（中国大陆 SNI 阻断，100% 不可达，
    // 见 reports/backup_playback_scan_812_20260925.md），故本类与 RadioService 都不再拼 CF 地址。

    // 国外 HLS 源站白名单（2026-09-25 腾讯云出网三出口实测）
    // 这些 host 国内直连全部可用，且 TTFB 全部最快或接近最快（radiofrance 0.20s / BBC 0.29s /
    // cloudfront 0.54s / streamtheworld 0.09s / nhk 0.36s），故命中此名单的 HLS 台【直连优先】，
    // 失败后由 RadioService.getNextFallbackUrl() 降级到主代理（唯一可靠备用出口）。
    private static final String[] FOREIGN_HLS_HOSTS = {
        "radiofrance.fr",
        "as-hls-ww-live.akamaized.net",
        "voa-ingest.akamaized.net",
        "stream.pbs.org",
        "euronews.com",
        "liveaudio.net",
        "streamtheworld.com",
        "cloudfront.net",
        "master.nhkworld.jp",
        "euroradio.com",
        "sky.fm",
        // BBC World Service 原生源站：语义上不是 HLS（是 MP3 流），但本白名单的作用就是
        // 「该 host 国内直连最快，走直连优先链」，故一并纳入（与 RadioJSInterface.needProxy
        // 的 bbcmedia.co.uk 直连口径一致）。
        "stream.live.vc.bbcmedia.co.uk",
    };

    /** 国外 HLS 源站白名单判定（单一真源，2026-09-27 收敛；RadioService 已改为直接委托本方法）。
     *  语义为 hostname 精确/后缀匹配（与 stream-router.js 的 isForeignHlsHost 一致）。 */
    static boolean isForeignHlsHost(String url) {
        if (url == null) return false;
        // 取 hostname（去掉协议、路径、查询串）
        String host = url.toLowerCase();
        int schemeEnd = host.indexOf("://");
        if (schemeEnd < 0) return false;
        host = host.substring(schemeEnd + 3);
        int slash = host.indexOf('/');
        if (slash >= 0) host = host.substring(0, slash);
        for (String h : FOREIGN_HLS_HOSTS) {
            if (host.equals(h) || host.endsWith("." + h)) return true;
        }
        return false;
    }

    private final Context context;
    private String currentStationName = "";
    private String currentStationIcon = "";
    private String currentStationId = "";
    private int currentStationDelay = -1;
    private String authToken = "";

    // 直连容灾状态（在 AudioInterface 层管理，不涉及 ExoPlayer）
    private String currentOriginalUrl = null;
    // 音频编码类型（传给 ExoPlayer 跳过流探测，减少 3-5s 启动延迟）
    private String currentMimeType = "";

    // ====== 定时关闭（原生兜底）======
    // WebView 熄屏后 JS 定时器被挂起/节流，纯前端 setInterval 在后台不触发，
    // 导致「定时关闭」在真正使用时（锁屏睡觉）失效。故由原生侧（前台音频服务常驻）
    // 用 Handler 主线程延时触发真正停止播放，作为可靠兜底。
    private android.os.Handler sleepHandler = null;
    private final Runnable sleepRunnable = new Runnable() {
        @Override
        public void run() {
            Log.d(TAG, "定时关闭触发 -> 原生停止播放");
            try {
                Intent intent = new Intent(context, RadioService.class);
                intent.setAction(RadioService.ACTION_STOP);
                context.startForegroundService(intent);
            } catch (Exception e) {
                Log.e(TAG, "定时关闭停止失败: " + e.getMessage());
            }
        }
    };

    public AudioInterface(Context context) {
        this.context = context;
        sInstance = this;
        sleepHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    }

    // ====== 国内可直连域名白名单（单一真源，2026-09-27 收敛）======
    // 「该域名不需要代理，其余一律走代理」，避免因 GFW 限速/阻断导致 ExoPlayer 无声播放。
    // 代理服务器自身域名也在表内（避免双重代理）。
    //
    // ⚠️ 这份清单必须与以下位置【逐项一致】，任何增删都要同时改（或直接调用本方法，勿再抄一份）：
    //    · Android: RadioService.isDomesticStreamUrl()  → 已改为直接委托本方法
    //    · Web:     www/stream-router.js 的 DOMESTIC_DIRECT_HOSTS（window.isDomesticDirectUrl）
    //    · Web:     www/station-manager.js getAudioUrl() / www/proxy-config.js（Web 端判定）
    // 历史教训（v5.37.2/814 → v5.37.4/816 → v5.37.7/819 连续三次同一根因故障）：
    //   同一份清单在四处各写一份，改一处漏一处即造成「两端策略相反」——一端直连一端代理，
    //   症状是「同一电台网页端可播、APP 无声」，每次都要重新排查数小时。故收敛为一份。
    static final String[] DOMESTIC_DIRECT_HOSTS = {
        "neusoft.com",
        "radio.cn",
        "cri.cn",
        "rthk.hk",
        "ifeng.com",
        "breezeradio.com.cn",
        "qtfm.cn",
        "goldfm.cn",
        "cnr.cn",
        "ximalaya.com",
        "myalicdn.com",
        // 【勿再把 qingting.fm 加进来】蜻蜓 FM 不可直连：
        //   v5.37.2(code814) 将其加入本白名单后，清晨音乐台/怀集音乐之声等 qingting 系台
        //   在 APP 上由「走代理(可播)」退化为「直连(无声)」；而 Web 端同一 URL
        //   (https://ls.qingting.fm/...m3u8) 因 CORS 受限被 station-hls.js 的 _CORS_BAD
        //   强制走代理，仍可播 —— 两端策略相反即当次 bug 根因，故 816 移出并恢复走代理。
        // 注：qtfm.cn(lhttp.*) 保留直连——Web 端同 URL 直连 0.39s 稳定可播，
        //     而经主代理实测 4.7~6.5s 且仅转发约 64KB 即断流（见 v5.37.7/code819 与
        //     station-manager.js 的注释），两端一致。
    };

    /** 国内可直连域名判定（单一真源，判定语义为 substring，与 Web 端 url.indexOf 一致） */
    static boolean isDomesticDirectHost(String url) {
        if (url == null) return false;
        for (String host : DOMESTIC_DIRECT_HOSTS) {
            if (url.contains(host)) return true;
        }
        return false;
    }

    // ====== 判断是否走代理 ======
    private boolean needProxy(String url) {
        if (url == null) return false;
        return !isDomesticDirectHost(url);
    }

    // 从带路由前缀的 URL 中提取真实 URL
    private String extractRealUrl(String url) {
        if (url == null) return null;
        if (url.startsWith("direct://"))  return url.substring("direct://".length());
        if (url.startsWith("tencent://")) return url.substring("tencent://".length());
        return url;
    }

    // ====== 三路出口路由（构建最终播放地址） ======
    // 路由优先级：
    //   · 直连已记失败的 host（DirectFailHosts，对齐 Web br_direct_fail_hosts）→ 主代理起步
    //   · FOREIGN_HLS_HOSTS 白名单（国外 HLS 源站）→ 直连优先（2026-09-25 调整，
    //     容灾链 直连 → 主代理 由 RadioService.getNextFallbackUrl() 执行）
    //   · 其他 → 主代理（腾讯云）优先 > 直连
    // 即使 stream-router.js 标记为 direct://，也先走代理（避免 HTTPS 流被墙导致无声）
    private String buildUrl(String url) {
        if (url == null) return url;

        // 剥离 exoplayer:// 前缀
        if (url.startsWith("exoplayer://")) {
            url = url.substring("exoplayer://".length());
        }

        // 强制直连（needProxy=false 时直接返回直连 URL）
        if (url.startsWith("direct://")) {
            String realUrl = url.substring("direct://".length());

            // 🔍 检测是否已经是代理 URL（JS 侧 StreamRouter 可能已嵌入代理地址）
            // 避免双重代理：已经走代理的 URL 直接返回，不再次包装
            if (realUrl.contains("breezeradio.com.cn/proxy")) {
                Log.d(TAG, "⚠️ 已是代理URL(direct包装)，直接使用: " + realUrl);
                return realUrl;
            }

            // 【2026-09-26】直连失败学习表（对齐 Web br_direct_fail_hosts）：该 host 近 7 天内
            // 直连已被证明不可达（直连出口报错 / 启动看门狗停滞，由 RadioService 记录）
            // → 直接用主代理起步，避免每次播放都白等一轮直连超时；直连成功后会被自动清除。
            if (DirectFailHosts.shouldProxy(context, realUrl)) {
                try {
                    String encoded = java.net.URLEncoder.encode(realUrl, "UTF-8");
                    Log.d(TAG, "☁️ 直连已记失败 → 主代理起步: " + DirectFailHosts.hostOf(realUrl));
                    return PROXY_URL + encoded;
                } catch (Exception e) {
                    Log.e(TAG, "URL编码失败，继续直连: " + e.getMessage());
                }
            }

            // FOREIGN_HLS_HOSTS 命中 → 直连优先（失败由 RadioService 容灾链降级主代理）
            if (isForeignHlsHost(realUrl)) {
                String fhDirect = realUrl.replaceFirst("^http://", "https://");
                Log.d(TAG, "🔗 FOREIGN_HLS 直连优先: " + fhDirect);
                return fhDirect;
            }

            if (needProxy(realUrl)) {
                // 需要代理 → 返回代理 URL（直连 URL 已存入 EXTRA_ORIGINAL_URL 作为容灾）
                try {
                    String encoded = java.net.URLEncoder.encode(realUrl, "UTF-8");
                    String proxyUrl = PROXY_URL + encoded;
                    Log.d(TAG, "☁️ direct→代理: " + proxyUrl);
                    return proxyUrl;
                } catch (Exception e) {
                    Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                }
            }
            // 国内直连（needProxy=false）：明文 http 音频升级为 https（源站 https 普遍可用，
            // 与 WebView 端 getAudioUrl Mixed Content 防护对称，避免 ExoPlayer 走明文 http）。
            if (realUrl.startsWith("http://")) {
                String httpsDirect = realUrl.replace("http://", "https://");
                Log.d(TAG, "🔗 直连 http→https 升级: " + httpsDirect);
                return httpsDirect;
            }
            Log.d(TAG, "🔗 直连(no proxy): " + realUrl);
            return realUrl;
        }
        // 强制腾讯云代理
        if (url.startsWith("tencent://")) {
            String realUrl = url.substring("tencent://".length());
            // 已显式要求走主代理，直接返回（FOREIGN_HLS 的直连优先只作用于「未指定出口」的场景）
            try {
                String encoded = java.net.URLEncoder.encode(realUrl, "UTF-8");
                String proxyUrl = PROXY_URL + encoded;
                Log.d(TAG, "☁️ 腾讯云代理: " + proxyUrl);
                return proxyUrl;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                return realUrl;
            }
        }
        // ====== 自动路由（向后兼容） ======
        // 直连已记失败的 host → 主代理起步（同 direct:// 分支）
        if (DirectFailHosts.shouldProxy(context, url)) {
            try {
                String encoded = java.net.URLEncoder.encode(url, "UTF-8");
                Log.d(TAG, "☁️ 直连已记失败 → 主代理起步(自动路由): " + DirectFailHosts.hostOf(url));
                return PROXY_URL + encoded;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，继续直连: " + e.getMessage());
            }
        }
        // FOREIGN_HLS_HOSTS 命中 → 直连优先（失败由 RadioService 容灾链降级主代理）
        if (isForeignHlsHost(url)) {
            String fhDirect = url.replaceFirst("^http://", "https://");
            Log.d(TAG, "🔗 FOREIGN_HLS 直连优先: " + fhDirect);
            return fhDirect;
        }
        if (needProxy(url)) {
            try {
                String encoded = java.net.URLEncoder.encode(url, "UTF-8");
                Log.d(TAG, "自动代理URL: " + PROXY_URL + encoded);
                return PROXY_URL + encoded;
            } catch (Exception e) {
                Log.e(TAG, "URL编码失败，降级直连: " + e.getMessage());
                return url;
            }
        }
        Log.d(TAG, "自动直连URL: " + url);
        return url;
    }

    // ====== 设置当前电台名（由 JS 层在播放前调用） ======
    @android.webkit.JavascriptInterface
    public void setStationName(String name) {
        this.currentStationName = name != null ? name : "";
    }

    @android.webkit.JavascriptInterface
    public void setStationIcon(String iconUrl) {
        this.currentStationIcon = iconUrl != null ? iconUrl : "";
        // 记录当前请求的 URL，异步回调比较用（"" 归一化：JS 侧"本台无图标"也传 ""，
        // 原生 clearStationIcon 的归属校验依赖 "" 语义）
        RadioService.currentIconRequestUrl = iconUrl != null ? iconUrl : "";
        // 提前开始加载电台图标，让通知构建时图标可能已就绪
        if (iconUrl != null && !iconUrl.isEmpty()) {
            triggerIconLoad(iconUrl);
        }
    }

    /**
     * 显式告知原生"本台无可用图标"（JS canvas 候选序列全败时调用，v6.14.17 起）：
     * 原生清空上一台的过渡位图，通知栏/锁屏回落 App 图标，不再长期显示旧台 logo。
     * 归属 URL 校验保证上一台的"无图"消息不影响当前台。
     * 旧 APK 无此接口，JS 端特性探测后才调用（纯新增，向后兼容）。
     */
    @android.webkit.JavascriptInterface
    public void clearStationIcon(String iconUrl) {
        Log.d(TAG, "clearStationIcon: 本台无可用图标，回落 App 图标 (" + iconUrl + ")");
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_CLEAR_STATION_ICON);
        intent.putExtra(RadioService.EXTRA_ICON_URL, iconUrl != null ? iconUrl : "");
        startRadioService(intent);
    }

    /**
     * 拉起 RadioService 执行一次性命令。
     * 【修复 v5.31.20/code768】图标通道原来用 startService：Android 8+ 后台应用调用会被系统
     * 拒绝（IllegalStateException 被 catch 静默吞掉）→ 熄屏/后台切台时预加载与 base64 两条
     * 快速通道失效，图标只能等 play 路径的 URL 兜底，表现为"图标不及时更新"。
     * 改用 startForegroundService 后服务即使不在前台也能被拉起；且 RadioService.onStartCommand
     * 首行即无条件 startForeground(占位通知)，不存在 5 秒未置前台的 crash 风险。
     */
    private void startRadioService(Intent intent) {
        try {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                // API 22~25 无 startForegroundService，前台窗口内 startService 即可
                context.startService(intent);
            }
        } catch (Exception e) {
            Log.e(TAG, "启动 RadioService 失败(" + intent.getAction() + "): " + e.getMessage());
        }
    }

    // 提前触发电台图标加载（通知构建时可能已就绪）
    private void triggerIconLoad(String iconUrl) {
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_PRELOAD_ICON);
        intent.putExtra(RadioService.EXTRA_ICON_URL, iconUrl);
        startRadioService(intent);
    }

    @android.webkit.JavascriptInterface
    public void setStationId(String stationId) {
        this.currentStationId = stationId != null ? stationId : "";
    }

    @android.webkit.JavascriptInterface
    public void setStationDelay(int delayMs) {
        this.currentStationDelay = delayMs;
        Log.d(TAG, "setStationDelay: " + delayMs + "ms");
    }

    @android.webkit.JavascriptInterface
    public void setAuthToken(String token) {
        this.authToken = token != null ? token : "";
    }

    /**
     * 设置电台音频编码类型（由 JS 层在播放前调用）。
     * ExoPlayer 通过 MIME type 跳过流探测（probing），直接初始化解码器，
     * 可减少非 HLS 电台 3-5 秒启动延迟。
     * 映射: HLS/M3U8→application/x-mpegURL, MP3→audio/mpeg, AAC→audio/mp4, OGG→audio/ogg
     *
     * 【HLS 修复 v5.31.13/code761】ExoPlayer 只按 URL「末段路径」的扩展名推断媒体类型，
     * 电台走代理后地址是 .../proxy/audio?url=xxx（末段无 .m3u8）→ 被判为 ProgressiveMediaSource，
     * 把 m3u8 playlist 文本当音频解码 → UnrecognizedInputFormat，所有走代理的 HLS 电台必然无声。
     * 显式声明 application/x-mpegURL 后，媒体类型与 URL 后缀无关，代理/直连两条出口
     * （含容灾降级）都能正确走 HlsMediaSource。
     */
    @android.webkit.JavascriptInterface
    public void setCodec(String codec) {
        if (codec == null || codec.isEmpty()) {
            currentMimeType = "";
            return;
        }
        String upper = codec.toUpperCase();
        if (upper.contains("HLS") || upper.contains("M3U8") || upper.contains("MPEGURL")) {
            currentMimeType = MimeTypes.APPLICATION_M3U8;
        } else if (upper.contains("MP3")) {
            currentMimeType = "audio/mpeg";
        } else if (upper.contains("AAC")) {
            currentMimeType = "audio/mp4";
        } else if (upper.contains("OGG") || upper.contains("OPUS")) {
            currentMimeType = "audio/ogg";
        } else {
            currentMimeType = "";
        }
        Log.d(TAG, "setCodec: " + codec + " → " + currentMimeType);
    }

    /**
     * 是否 HLS 流：URL 中出现 .m3u8 即判定为 HLS。
     * 注意：代理地址里被 URL 编码的源地址同样含 ".m3u8"（点号不被 URLEncoder 编码），
     * 因此代理形态也能识别；最终播放地址（含 /proxy/audio.m3u8 别名）同样命中。
     */
    private boolean looksLikeHlsStream(String url) {
        return url != null && url.toLowerCase().contains(".m3u8");
    }

    /**
     * 设置电台图标 base64 数据（由 JS 层渲染 canvas 后生成，绕过 Java 端网络加载的不确定性）。
     * 格式：data:image/png;base64,...
     * 兼容保留：未携带归属 URL，老 JS（或热更前的页面）仍会调用这个接口。
     */
    @android.webkit.JavascriptInterface
    public void setStationIconBitmap(String base64Data) {
        pushStationIconBitmap(null, base64Data);
    }

    /**
     * 带归属 URL 的图标下发接口（v5.32.7/code782 起 JS 优先调用）。
     * 原生会校验 iconUrl 是否仍是"当前请求的图标 URL"，不一致就丢弃：
     * 快速连续切台时，上一电台迟到的 dataURL 便不会覆盖新电台的图标。
     */
    @android.webkit.JavascriptInterface
    public void setStationIconBitmapFor(String iconUrl, String base64Data) {
        pushStationIconBitmap(iconUrl, base64Data);
    }

    private void pushStationIconBitmap(String iconUrl, String base64Data) {
        if (base64Data == null || !base64Data.startsWith("data:image")) {
            Log.w(TAG, "setStationIconBitmap: 无效的 base64 数据");
            return;
        }
        try {
            // 解码 base64
            String base64 = base64Data.substring(base64Data.indexOf(',') + 1);
            byte[] decoded = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            final Bitmap bmp = BitmapFactory.decodeByteArray(decoded, 0, decoded.length);
            if (bmp == null) {
                Log.w(TAG, "setStationIconBitmap: decodeByteArray 返回 null");
                return;
            }
            // 缩到媒体卡安全口径（≤256px 正方形）：JS canvas 产出 512，但 Intent 里
            // parcel Bitmap 受 Binder 1MB 事务上限约束（512×512 ARGB 恰好 1MB，
            // 必抛 TransactionTooLargeException → 图标静默丢失、通知栏退回 APP 图标）。
            // 这里统一压到 256，既满足深色大窗渲染清晰度，又把事务控制在 ~256KB。
            final Bitmap scaled;
            if (bmp.getWidth() == RadioService.MEDIA_ARTWORK_MAX
                    && bmp.getHeight() == RadioService.MEDIA_ARTWORK_MAX) {
                scaled = bmp;
            } else {
                scaled = RadioService.fitSquareCenter(bmp, RadioService.MEDIA_ARTWORK_MAX);
            }
            if (scaled != bmp) {
                bmp.recycle();
            }

            // 通知 RadioService 更新图标
            Intent intent = new Intent(context, RadioService.class);
            intent.setAction(RadioService.ACTION_SET_STATION_ICON_BITMAP);
            intent.putExtra(RadioService.EXTRA_STATION_ICON_BITMAP, scaled);
            if (iconUrl != null) {
                // 归属 URL：RadioService 侧据此判断该图标是否已过期
                intent.putExtra(RadioService.EXTRA_ICON_URL, iconUrl);
            }
            startRadioService(intent);

            Log.d(TAG, "setStationIconBitmap: ✅ 图标已设置 (" + decoded.length
                    + " bytes, url=" + iconUrl + ")");
        } catch (Exception e) {
            Log.e(TAG, "setStationIconBitmap 失败: " + e.getMessage());
        }
    }

    // ====== 设置应用名（语言切换后更新通知栏 + 锁屏） ======
    @android.webkit.JavascriptInterface
    public void setAppName(String name) {
        Log.d(TAG, "setAppName: " + name);
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_UPDATE_APP_NAME);
        intent.putExtra(RadioService.EXTRA_APP_NAME, name != null ? name : "寰宇听风");
        context.startForegroundService(intent);
    }

    // ====== 更新通知栏副标题（EPG 节目信息 → 通知栏 + 锁屏） ======
    @android.webkit.JavascriptInterface
    public void updateNotificationSubtitle(String subtitle) {
        Log.d(TAG, "updateNotificationSubtitle: " + subtitle);
        // 服务未运行（未播放）时忽略，避免无意义拉起前台服务
        if (RadioService.getInstance() == null) {
            Log.d(TAG, "updateNotificationSubtitle 忽略（RadioService 未运行）");
            return;
        }
        try {
            Intent intent = new Intent(context, RadioService.class);
            intent.setAction(RadioService.ACTION_UPDATE_SUBTITLE);
            intent.putExtra(RadioService.EXTRA_SUBTITLE, subtitle != null ? subtitle : "");
            context.startService(intent);
        } catch (Exception e) {
            Log.w(TAG, "updateNotificationSubtitle 失败: " + e.getMessage());
        }
    }

    // ====== JS 桥接口（签名不变） ======
    @android.webkit.JavascriptInterface
    public void play(String url) {
        Log.d(TAG, "play 调用，原始URL: " + url);

        if (url == null) return;

        // 剥离 exoplayer:// 前缀
        if (url.startsWith("exoplayer://")) {
            url = url.substring("exoplayer://".length());
        }

        // 提取真实 URL 并重置容灾状态
        currentOriginalUrl = extractRealUrl(url);

        if (currentOriginalUrl == null) {
            Log.e(TAG, "无法提取真实 URL");
            return;
        }

        // 构建最终播放地址
        String finalUrl = buildUrl(url);
        Log.d(TAG, "最终播放URL: " + finalUrl);

        // HLS 兜底（v5.31.13/code761）：JS 明确传了 HLS 就用它；否则只要 URL 里出现 .m3u8
        // 也强制声明 HLS —— 代理地址（/proxy/audio?url=…）没有 .m3u8 后缀，若不声明会被
        // 当成渐进流解析 playlist 文本而失败（见 setCodec 注释）。
        String mimeForPlay = currentMimeType;
        if (looksLikeHlsStream(url) || looksLikeHlsStream(finalUrl)) {
            mimeForPlay = MimeTypes.APPLICATION_M3U8;
        }

        // 启动 RadioService 播放
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_PLAY);
        intent.putExtra(RadioService.EXTRA_URL, finalUrl);
        intent.putExtra(RadioService.EXTRA_STATION_NAME, currentStationName);
        intent.putExtra(RadioService.EXTRA_STATION_ICON, currentStationIcon);
        intent.putExtra(RadioService.EXTRA_STATION_ID, currentStationId);
        intent.putExtra(RadioService.EXTRA_STATION_DELAY, currentStationDelay);
        intent.putExtra(RadioService.EXTRA_AUTH_TOKEN, authToken);
        // 音频编码 MIME type（跳过 ExoPlayer 流探测 / 显式声明 HLS）
        intent.putExtra(RadioService.EXTRA_MIME_TYPE, mimeForPlay);

        // 容灾 URL：当主 URL 播放失败时，自动降级到原始直连
        intent.putExtra(RadioService.EXTRA_ORIGINAL_URL, currentOriginalUrl);

        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void pause() {
        Log.d(TAG, "暂停");
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_PAUSE);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void resume() {
        Log.d(TAG, "恢复播放");
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_RESUME);
        context.startForegroundService(intent);
    }

    @android.webkit.JavascriptInterface
    public void stop() {
        Log.d(TAG, "停止");
        // 重置容灾状态
        currentOriginalUrl = null;
        // 彻底停止时一并清除定时关闭（避免播放已停但定时器仍触发）
        cancelSleepTimer();

        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_STOP);
        context.startForegroundService(intent);
    }

    // ====== 定时关闭（原生兜底）======
    // JS 侧设置/取消定时关闭时同步调用，确保熄屏后仍能由原生真正停止播放。
    @android.webkit.JavascriptInterface
    public void setSleepTimer(int seconds) {
        cancelSleepTimer();
        if (seconds <= 0) return;
        Log.d(TAG, "设置定时关闭: " + seconds + "s");
        if (sleepHandler != null) {
            sleepHandler.postDelayed(sleepRunnable, seconds * 1000L);
        }
    }

    @android.webkit.JavascriptInterface
    public void cancelSleepTimer() {
        if (sleepHandler != null && sleepRunnable != null) {
            sleepHandler.removeCallbacks(sleepRunnable);
        }
    }

    /**
     * JS 侧定时关闭设定/取消时同步桌面小组件：把到点时间戳写入共享 prefs，
     * 使 App 未打开时 widget 也能显示倒计时并正确停播。widget 侧点击循环
     * 切换档位走的是同一份 prefs（WidgetStateStore.KEY_SLEEP_END）。
     * 同时设系统闹钟（到点停播 + 分钟滴答刷新）：App 关闭后 JS 定时器失效，
     * 由闹钟路径兜底；App 在线时 JS 原生兜底（setSleepTimer）与闹钟双保险。
     * @param endMs 到点时间戳（epoch ms）；0 = 取消定时
     */
    @android.webkit.JavascriptInterface
    public void syncSleepEndToWidget(long endMs) {
        try {
            WidgetStateStore.saveSleepEnd(context, endMs);
            RadioWidgetProvider.applySleepTimer(context, endMs);
            RadioWidgetProvider.refreshAllWidgets(context);
        } catch (Exception e) {
            Log.w(TAG, "syncSleepEndToWidget 失败: " + e.getMessage());
        }
    }

    @android.webkit.JavascriptInterface
    public boolean isPlaying() {
        RadioService service = RadioService.getInstance();
        return service != null && service.isPlaying();
    }

    @android.webkit.JavascriptInterface
    public void setVolume(float volume) {
        Intent intent = new Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_SET_VOLUME);
        intent.putExtra(RadioService.EXTRA_VOLUME, volume);
        context.startForegroundService(intent);
    }

    // ====== GainAudioProcessor 增益控制（替代反射 hack） ======

    /**
     * 设置 GainAudioProcessor 的增益值 (dB)。
     * JS 侧在切台时基于服务器测量的 gain_db 调用。
     * GainAudioProcessor 直接在 PCM 数据层面施加增益，绕过 ExoPlayer 0~1 音量限制。
     *
     * @param gainDb 增益分贝值，例如 +2.4 放大，-4.1 衰减
     */
    @android.webkit.JavascriptInterface
    public void setGainDb(float gainDb) {
        RadioService service = RadioService.getInstance();
        if (service != null) {
            service.setGainDb(gainDb);
        }
    }

    /**
     * 重置 GainAudioProcessor 增益为 1.0（无增益）。
     */
    @android.webkit.JavascriptInterface
    public void resetGain() {
        RadioService service = RadioService.getInstance();
        if (service != null) {
            service.resetGain();
        }
    }

    /**
     * 启用/禁用 GainAudioProcessor 的 AGC 自动增益控制。
     * JS 侧在电台无预置响度数据时调用此方法。
     *
     * @param enable true 启用 AGC，false 禁用
     */
    @android.webkit.JavascriptInterface
    public void enableAGC(boolean enable) {
        RadioService service = RadioService.getInstance();
        if (service != null) {
            service.enableAGC(enable);
        }
    }

    // ====== 应用内诊断接口（用户无需 Logcat 即可查看错误） ======

    /** 获取文件日志内容（最后 50 行） */
    @android.webkit.JavascriptInterface
    public String getLog() {
        String fullLog = RadioService.getLogContent();
        if (fullLog == null || fullLog.isEmpty()) return "日志为空";
        // 截取最后 8192 字节
        if (fullLog.length() > 8192) {
            fullLog = fullLog.substring(fullLog.length() - 8192);
        }
        return fullLog;
    }

    /** 清空日志 */
    @android.webkit.JavascriptInterface
    public void clearLog() {
        RadioService.clearLog();
    }

    /**
     * 更新通道域名（app-version.json / 热更 zip / APK 下载的 host）。
     * 由 gradle -PBR_UPDATE_HOST 注入 BuildConfig.UPDATE_HOST：
     *   · 生产构建不传 → https://breezeradio.com.cn（默认值）
     *   · 沙箱构建（scripts/build_sandbox_apk.py）→ https://dev.breezeradio.com.cn
     * web 侧 window.getUpdateHost() 读取本方法，替代此前写死的 dev 域名
     * （2026-10-31 事故：生产 APP 误比沙箱清单 apkCode，弹出假的"请选择更新方式"）。
     * 旧 APK 无此桥时 web 回退生产域名，行为见 www/settings.js::getUpdateHost。
     */
    @android.webkit.JavascriptInterface
    public String getUpdateHost() {
        return BuildConfig.UPDATE_HOST;
    }

    /**
     * 获取诊断信息（JSON 格式，供 JS 解析显示）
     * 包含：播放器状态、播放代数、容灾索引、当前 URL、重试次数
     */
    @android.webkit.JavascriptInterface
    public String getDiagnostics() {
        RadioService svc = RadioService.getInstance();
        if (svc == null) return "{\"error\":\"RadioService 未初始化\"}";

        StringBuilder sb = new StringBuilder();
        sb.append("{");
        sb.append("\"isPlaying\":").append(svc.isPlaying()).append(",");
        sb.append("\"playerState\":\"").append(escapeJson(svc.getPlayerState())).append("\",");
        sb.append("\"stationName\":\"").append(escapeJson(currentStationName)).append("\",");
        sb.append("\"currentUrl\":\"").append(escapeJson(RadioService.getCurrentUrlForDiagnostics())).append("\",");
        sb.append("\"fallbackUrlIndex\":").append(RadioService.getFallbackUrlIndex()).append(",");
        sb.append("\"playbackRetryCount\":").append(RadioService.getPlaybackRetryCount()).append(",");
        sb.append("\"hasOriginalUrl\":").append(currentOriginalUrl != null).append(",");
        sb.append("\"isNative\":true");
        sb.append("}");
        return sb.toString();
    }

    /** JS 侧轮询调用的简化状态（轻量级，减少线程切换开销） */
    @android.webkit.JavascriptInterface
    public String getPlayerStateString() {
        RadioService svc = RadioService.getInstance();
        if (svc == null) return "no_service";
        return svc.getPlayerState();
    }

    // ====== 退出 APP ======
    @android.webkit.JavascriptInterface
    public void exitApp() {
        Log.d(TAG, "exitApp: 退出应用");
        // 停止播放
        android.content.Intent stopIntent = new android.content.Intent(context, RadioService.class);
        stopIntent.setAction(RadioService.ACTION_STOP);
        context.startService(stopIntent);
        // 关闭 Activity（退出 APP）
        if (context instanceof android.app.Activity) {
            ((android.app.Activity) context).finish();
        }
    }

    // ====== 下载文件 ======
    @android.webkit.JavascriptInterface
    public void download(String url, String filename) {
        Log.d(TAG, "download: " + (filename != null ? filename : "?") + " from " + (url != null ? url.substring(0, Math.min(50, url.length())) + "..." : "null"));
        android.content.Intent intent = new android.content.Intent(context, RadioService.class);
        intent.setAction(RadioService.ACTION_DOWNLOAD);
        intent.putExtra(RadioService.EXTRA_URL, url);
        intent.putExtra(RadioService.EXTRA_DOWNLOAD_FILENAME, filename);
        context.startForegroundService(intent);
    }


    // ====== APK 版本信息（供前端判断是否需要下载新版 APK） ======
    /**
     * 返回 APK 的原生 versionCode。
     * 热更 zip 只会提升 Web 资源（index.html meta）的版本号，APK 的 versionCode
     * 不变；前端以此区分"APK 更新（需下载安装，含原生修复）"与"仅 JS 热更"。
     */
    @android.webkit.JavascriptInterface
    public int getAppVersionCode() {
        try {
            return context.getPackageManager()
                    .getPackageInfo(context.getPackageName(), 0)
                    .versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    // ====== 热更新（Web 资源 OTA）：下载 zip → 解压 → 确认重启生效 ======
    @android.webkit.JavascriptInterface
    public void downloadUpdate(String url, int versionCode, String versionName) {
        Log.d(TAG, "downloadUpdate: v" + versionName + " (" + versionCode + ") from " + url);

        UpdateManager.ProgressListener listener = new UpdateManager.ProgressListener() {
            @Override
            public void onProgress(int pct, long loaded, long total) {
                // 主线程推送 JS：window._onHotUpdateProgress && _onHotUpdateProgress(pct, loadedKB, totalKB)
                final String js = "try{window._onHotUpdateProgress&&_onHotUpdateProgress("
                        + pct + "," + loaded / 1024 + "," + (total > 0 ? total / 1024 : 0)
                        + ");}catch(e){}";
                runJs(js);
            }

            @Override
            public void onPhase(String phase) {
                // "unzip"：进入解压阶段
                final String js = "try{window._onHotUpdateState&&_onHotUpdateState('"
                        + phase + "');}catch(e){}";
                runJs(js);
            }

            @Override
            public void onResult(boolean success, String versionName) {
                final String js = "try{window._onHotUpdateState&&_onHotUpdateState('"
                        + (success ? "done" : "error") + "');}catch(e){}";
                runJs(js);
            }
        };

        new UpdateManager(context).downloadUpdate(url, versionCode, versionName, listener);
    }

    /** 将原生回调的 JS 代码切到主线程执行（evaluateJavascript 必须运行在 UI 线程） */
    private void runJs(final String js) {
        android.app.Activity act = MainActivity.instance;
        if (act == null) return;
        act.runOnUiThread(() -> {
            try {
                android.webkit.WebView wv = MainActivity.getMainWebView();
                if (wv != null) wv.evaluateJavascript(js, null);
            } catch (Exception e) {
                Log.w(TAG, "runJs evaluateJavascript failed: " + e.getMessage());
            }
        });
    }

    /** 获取当前播放的原始 URL（未编码，供 JS 显示） */
    @android.webkit.JavascriptInterface
    public long getPlaybackPositionMs() {
        return RadioService.getPlaybackPositionMs();
    }

    @android.webkit.JavascriptInterface
    public long getPlaybackDurationMs() {
        return RadioService.getPlaybackDurationMs();
    }

    @android.webkit.JavascriptInterface
    public String getCurrentOriginalUrl() {
        return currentOriginalUrl != null ? currentOriginalUrl : "";
    }

    // ====== 收听历史防重复上报 ======
    // 当 Native 层（RadioService.stop）已上报收听历史后设置此标志，
    // JS 侧 finalizeListenSession 前会检查此标志，避免重复上报超长时长。
    private static volatile boolean nativeSessionReported = false;

    /**
     * 设置 Native 已上报标志（由 RadioService 在 reportListeningHistory 后调用）。
     */
    public static void setNativeReported(boolean reported) {
        nativeSessionReported = reported;
    }

    /**
     * 检查并消费 Native 已上报标志（由 JS 侧 finalizeListenSession 前检查）。
     * @return true 表示 Native 层已代报，JS 不应再上报
     */
    @android.webkit.JavascriptInterface
    public boolean consumeNativeReported() {
        boolean result = nativeSessionReported;
        nativeSessionReported = false; // 消费掉
        return result;
    }

    // ====== 原生换台（黑屏蓝牙 next/prev 即时生效，不依赖 WebView） ======
    // JS 在每次播放成功后将「当前视图有序列表 + 每台已解析播放 URL」推送到此处，
    // 原生据此在 skipNext/skipPrevious 时直接选台并复用 play() 全链路（含代理/容灾降级），
    // 不再经过 WebView（熄屏时 evaluateJavascript 可能被挂起 / JS 定时器被节流）。
    private static volatile java.util.List<StationDescriptor> sPlaylist;
    private static volatile int sPlaylistIndex = 0;
    private static AudioInterface sInstance;
    // 换台窗口守卫：playDescriptor 触发原生换台首播时置位，RadioService 据此开短窗口，
    // 仅在该窗口内的二次 play() 才跳过重播（避免自动播放/用户点击同 URL 被静默吞掉）。

    /** 单个电台的播放描述符（原生换台所需的最小信息） */
    static class StationDescriptor {
        String id;
        String name;
        String icon;
        String url;      // 与 playStation 传给 play() 的完全一致（已剥 exoplayer:// 前缀）
        String codec;
        int delay;
        String auth;
        int displayIndex;
    }

    private static String codecToMime(String codec) {
        if (codec == null || codec.isEmpty()) return "";
        String u = codec.toUpperCase();
        if (u.contains("HLS") || u.contains("M3U8") || u.contains("MPEGURL")) return MimeTypes.APPLICATION_M3U8;
        if (u.contains("MP3")) return "audio/mpeg";
        if (u.contains("AAC")) return "audio/mp4";
        if (u.contains("OGG") || u.contains("OPUS")) return "audio/ogg";
        return "";
    }

    /** JS 推送当前播放列表（有序）与当前索引 */
    @android.webkit.JavascriptInterface
    public void setPlaylist(String json, int currentIndex) {
        try {
            JSONArray arr = new JSONArray(json);
            java.util.List<StationDescriptor> list = new java.util.ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                StationDescriptor d = new StationDescriptor();
                d.id = o.optString("id", "");
                d.name = o.optString("name", "");
                d.icon = o.optString("icon", "");
                d.url = o.optString("url", "");
                d.delay = o.optInt("delay", -1);
                d.codec = o.optString("codec", "");
                d.auth = o.optString("auth", "");
                list.add(d);
            }
            sPlaylist = list; // volatile 发布
            if (currentIndex >= 0 && currentIndex < list.size()) sPlaylistIndex = currentIndex;
            else sPlaylistIndex = 0;
            Log.d(TAG, "setPlaylist: " + list.size() + " 台, cur=" + sPlaylistIndex);
        } catch (Exception e) {
            Log.e(TAG, "setPlaylist 解析失败: " + e.getMessage());
        }
    }

    /** 仅更新当前索引（同列表内切台时同步，避免原生索引错位） */
    @android.webkit.JavascriptInterface
    public void setPlaylistIndex(int index) {
        if (sPlaylist != null && index >= 0 && index < sPlaylist.size()) {
            sPlaylistIndex = index;
        }
    }

    /** 原生执行一次换台播放（设置元数据后复用现有 play() 路由/容灾全链路） */
    private void playDescriptor(StationDescriptor d) {
        if (d == null || d.url == null || d.url.isEmpty()) return;
        this.currentStationName = d.name != null ? d.name : "";
        this.currentStationId = d.id != null ? d.id : "";
        this.currentStationIcon = d.icon != null ? d.icon : "";
        this.currentStationDelay = d.delay;
        this.authToken = d.auth != null ? d.auth : "";
        this.currentMimeType = codecToMime(d.codec);
        this.play(d.url);
    }

    /**
     * 原生选台核心：返回 true 表示已处理（黑屏即时生效）。
     * 返回 false 表示列表未就绪，调用方应退回 WebView 桥接后备。
     */
    public static boolean attemptNativeSkip(boolean next) {
        java.util.List<StationDescriptor> list = sPlaylist;
        if (list == null || list.isEmpty()) return false;
        int n = list.size();
        // 从当前索引出发，在完整列表上环绕，跳过 url 为空（不可播）的站点
        int idx = sPlaylistIndex;
        for (int step = 0; step < n; step++) {
            idx = (idx + (next ? 1 : -1) + n) % n;
            StationDescriptor d = list.get(idx);
            if (d != null && d.url != null && !d.url.isEmpty()) break;
        }
        sPlaylistIndex = idx;
        StationDescriptor d = list.get(idx);
        // 原生先切音频（黑屏即时生效），再回调 JS 走完整 playStation 流程补齐 UI
        if (sInstance != null) {
            sInstance.playDescriptor(d);
            final int di = idx;
            sInstance.runJs("try{window.PlayerCore&&window.PlayerCore.onNativeSkip&&"
                    + "window.PlayerCore.onNativeSkip(" + di + ");}catch(e){}");
        }
        Log.d(TAG, "attemptNativeSkip(" + next + ") -> " + (d != null ? d.name : "?"));
        return true;
    }

    // ====== 后台媒体命令队列（熄屏时耳机按键的可靠后备机制） ======
    // RadioService.skipNext()/skipPrevious() 在 evaluateJavascript 之外，
    // 还会通过 setPendingMediaCommand 存储命令到静态变量。
    // JS 侧通过 setInterval 轮询 getPendingMediaCommand() 获取并执行。
    // 即使 WebView JS timers 在后台冻结，App 回到前台后也能立刻执行。
    private static volatile String pendingMediaCommand = null;

    /**
     * 设置待处理的媒体命令（RadioService 调用）。
     * 存储的命令会在 JS 下一次轮询时被读取并清除。
     */
    public static void setPendingMediaCommand(String cmd) {
        pendingMediaCommand = cmd;
    }

    /**
     * 获取并清除待处理的媒体命令（JS 轮询调用）。
     * @return 命令字符串："skip_next" / "skip_prev" / null
     */
    @android.webkit.JavascriptInterface
    public String getPendingMediaCommand() {
        String cmd = pendingMediaCommand;
        if (cmd != null) {
            pendingMediaCommand = null; // 原子消费
        }
        return cmd;
    }

    /**
     * 1684：widget 切台后尽力把「当前台」回填给 App 内 JS（迷你播放栏/极简页）。
     * widget 走原生起播、不经 JS，本方法只在 App 前台且 WebView 存活时 evaluateJavascript
     * 调 window.onWidgetStationChanged(json)；App 被杀/后台则 no-op，改由 App 启动时
     * JS 轮询 getWidgetStationChanged() 消费共享 prefs 回正（App 内自包含，不回环）。
     */
    public static void notifyWidgetStationChanged(Context context, String playingJson) {
        if (playingJson == null || playingJson.isEmpty()) return;
        final String safe = playingJson.replace("\"", "\\\"").replace("\n", "").replace("\r", "");
        String js = "try{window.onWidgetStationChanged&&window.onWidgetStationChanged(\"" + safe + "\");}catch(e){}";
        try {
            android.app.Activity act = MainActivity.instance;
            if (act == null) return; // 无前台 Activity，靠 JS 启动时轮询回正
            act.runOnUiThread(() -> {
                try {
                    android.webkit.WebView wv = MainActivity.getMainWebView();
                    if (wv != null) wv.evaluateJavascript(js, null);
                } catch (Exception e) {
                    Log.w(TAG, "notifyWidgetStationChanged evaluateJavascript 失败(靠轮询回正): " + e.getMessage());
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "notifyWidgetStationChanged 失败(不影响原生播放): " + t);
        }
    }

    /**
     * 1684：JS 轮询/启动时消费 widget 切台的「当前台」回填。
     * 读 KEY_PENDING_STATION 的 playing json（widget 切台时写入），读取即清除。
     * 返回 json 字符串或 null（无待回填）。JS 侧按 url/uuid 匹配 window.stations，
     * 匹配上则同步 currentStationIndex/UI（不触发 play）；匹配不上只更新台名/图标不动索引。
     */
    @android.webkit.JavascriptInterface
    public String getWidgetStationChanged() {
        String json = WidgetStateStore.pendingStation(context);
        if (json == null || json.isEmpty()) return null;
        WidgetStateStore.clearPendingStation(context); // 原子消费
        return json;
    }

    // ====== 桌面小部件：把播放状态持久化给 Widget 读（App 未打开时仍可用） ======
    // JS 侧在切台/设列表/设默认台时调用，写入独立 SharedPreferences；
    // RadioWidgetProvider 直接读 WidgetStateStore，无需 WebView。

    /** 保存"当前播放台"给小部件（json: {uuid,name,url,icon,id,delay,codec,auth}）。 */
    @android.webkit.JavascriptInterface
    public void saveWidgetPlaying(String json) {
        WidgetStateStore.savePlaying(context, json);
        // App 内切台后立即刷新小部件，否则声音已换、小部件台名仍是旧台
        try {
            RadioWidgetProvider.refreshAllWidgets(context);
        } catch (Throwable t) {
            android.util.Log.w("AudioInterface", "刷新小部件失败: " + t);
        }
    }

    /** 保存完整播放列表 + 当前索引给小部件（json: 台对象数组）。 */
    @android.webkit.JavascriptInterface
    public void saveWidgetPlaylist(String json, int index) {
        WidgetStateStore.savePlaylist(context, json, index);
    }

    /** 保存"默认台"（自动播放栏目自定义的台）给小部件。 */
    @android.webkit.JavascriptInterface
    public void saveWidgetDefault(String json) {
        WidgetStateStore.saveDefault(context, json);
    }

    /** 保存多源切台数据（json: [{key,label,list:[台对象...]},...], sourceIndex）。 */
    @android.webkit.JavascriptInterface
    public void saveWidgetSources(String json, int sourceIndex) {
        WidgetStateStore.saveSources(context, json, sourceIndex);
    }

    /**
     * 保存小组件配色主题（silver / orange / dark），写完后立即刷新所有桌面实例。
     * 供「我的 → 小组件主题」选择器调用。
     */
    @android.webkit.JavascriptInterface
    public void setWidgetTheme(String theme) {
        WidgetStateStore.saveTheme(context, theme);
        try {
            RadioWidgetProvider.refreshAllWidgets(context);
        } catch (Throwable t) {
            android.util.Log.w("AudioInterface", "刷新小部件失败: " + t);
        }
    }

    /** 读当前小组件主题（App 启动时同步选择器高亮态）。 */
    @android.webkit.JavascriptInterface
    public String getWidgetTheme() {
        return WidgetStateStore.getTheme(context);
    }

    // ====== 1675 单台连续收听上限（封顶）======
    // 用户决策：每个「播放事件」（起播 / 播放中切台）重置为 now + 上限；手动定时关闭仍优先。
    // 真正的计时与到点由 RadioService + RadioWidgetProvider 的闹钟负责（App 关闭也生效），
    // JS 只负责读/写这个配置值。

    /** 设置上限分钟数（0=关闭 / 60 / 120 / 240）；播放中改动立即重算剩余封顶。 */
    @android.webkit.JavascriptInterface
    public void setListenCapMinutes(int minutes) {
        WidgetStateStore.saveListenCapMinutes(context, minutes);
        try {
            RadioService svc = RadioService.getInstance();
            if (svc != null && svc.isPlaying()) {
                // 播放中改设置：重新起算，避免「改成 1 小时但本会话仍按旧 2 小时走」
                svc.armListenCap(context);
            }
        } catch (Throwable t) {
            android.util.Log.w("AudioInterface", "重算封顶失败: " + t);
        }
    }

    /** 读上限分钟数（0=关闭）。 */
    @android.webkit.JavascriptInterface
    public int getListenCapMinutes() {
        return WidgetStateStore.getListenCapMinutes(context);
    }

    /**
     * App 启动时读 widget 上最后一次切的源 key，用于反向同步极简页下拉列表。
     * 读完即清（一次性），避免下次启动重复应用旧的 widget 选择。
     * 返回空串表示 widget 未切过源 / 非原生环境。
     */
    @android.webkit.JavascriptInterface
    public String consumeWidgetSourceKey() {
        String src = WidgetStateStore.pendingSourceKey(context);
        WidgetStateStore.clearPendingSourceKey(context);
        return src == null ? "" : src;
    }

    /** 供 widget 点击切源后写入待同步 key（RadioWidgetProvider 直接调 Store，这里给 JS 兜底读）。 */
    @android.webkit.JavascriptInterface
    public String getWidgetSources() {
        String s = WidgetStateStore.getSources(context);
        return s == null ? "" : s;
    }

    /**
     * 从 App 内请求把桌面小部件固定到桌面（Android 8.0 / API 26+）。
     * 返回码：0=环境不支持（系统版本过低 / 无 AppWidgetManager）；
     *        1=已向系统提交 pin 请求（用户仍需在系统弹窗中确认放置，无法静默添加）；
     *        2=桌面上已有小组件，拒绝重复添加（产品约束：全局只允许 1 个实例）；
     *       -1=系统拒绝或启动器不支持（ColorOS 等国产 ROM 可能返回 false）。
     * JS 侧据此给引导文案；真正是否添加成功取决于启动器，无法在 App 内可靠回读。
     *
     * 数量限制说明（必须如实告知）：Android 框架没有任何 maxInstances 字段
     * （AppWidgetProviderInfo 只有 min/maxResizeWidth 这类尺寸字段），
     * 也没有删除他人实例的 API，因此：
     *   · App 内走本方法添加 → 可精确拦住，已有 1 个就返回 2；
     *   · 用户长按桌面 → 小组件 → 手动拖入 → 框架层不提供拦截点，App 无法阻止。
     *     唯一的兜底是 onUpdate 时检测到多实例，只对第一个推完整内容。
     */
    @android.webkit.JavascriptInterface
    public int requestAddRadioWidget() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return 0;
        try {
            AppWidgetManager awm = AppWidgetManager.getInstance(context);
            if (awm == null) return 0;
            ComponentName cn = new ComponentName(context, RadioWidgetProvider.class);
            // 产品约束：只允许 1 个实例。已有则直接拒绝，不再弹系统 pin 对话框。
            int[] existing = awm.getAppWidgetIds(cn);
            if (existing != null && existing.length >= 1) return 2;
            boolean accepted = false;
            if (awm.isRequestPinAppWidgetSupported()) {
                accepted = awm.requestPinAppWidget(cn, null, null);
            }
            return accepted ? 1 : -1;
        } catch (Throwable t) {
            Log.w(TAG, "requestPinAppWidget 失败: " + t.getMessage());
            return -1;
        }
    }

    private String escapeJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");
    }
}
