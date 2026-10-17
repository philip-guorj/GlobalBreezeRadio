# -*- coding: utf-8 -*-
"""电台图标抓取与转码（纯库，不涉及数据库）。

设计要点与依据：
  1. 命名由 favicon URL 决定，不用内容哈希 —— 前端 www/station-renderer.js 用
     同一算法独立算出路径，请求链路完全不查数据库。这是「不改 api_server.py
     也能让 localStorage 里的历史缓存电台同样命中本地图标」的原因。
     哈希契约已实测：Python 与 Node 在 400 条真实 URL 上 400/400 一致，
     21,147 条 URL 零碰撞。
  2. 双出口链 direct → tencent。依据：实测服务器直连成功率约 93%，
     且存在「源站直连 403、换腾讯云出口却 200」的实例（qmusic.be），
     所以 4xx 不等于源已失效，必须换出口再判。
     （原第三出口 Render 美国 已于 2026-09 被官方挂起，URL 全栈摘除）
  3. 统一转 PNG 128×128：源里 .ico(3622)/.webp(1293) 在 Android WebView 的
     <img> 兼容性不稳，转码顺带解决；128px 足够 3x 屏显示，文件更小。
  4. SVG 直接跳过：Pillow 无法栅格化，且实测仅 369 个 URL（1%，479 台），
     跳过代价极小 —— 这批电台退回原有回落逻辑，不影响其它电台。

═════════════ 2026-09-20 实测修正：必须防「非图片体无限下载」 ═════════════
  小批试跑整批停摆 150s+ 不动。逐条打点定位到罪魁：
      http://185.11.24.72:8000/neringafm
  该地址是 Icecast/Shoutcast **音频流**（端口 8000），HTTP 200、按流推送不结束。
  旧实现直接 resp.read(MAX_BYTES+1)，等于把 128kbps 音频当图片下载
  （5MB 要 5 分钟，且换出口再各来一遍）。这不是偶发卡顿，而是 2 万条无人值守
  跑必然踩到的致命缺陷 —— ThreadPoolExecutor 退出时要 join 全部线程，
  一条挂住即整批停摆，且日志无任何异常，极难察觉。

  三层修法（均已实测）：
    ① Content-Type 命中 audio/* 等直接中断；
    ② 首块只读 HEAD_BYTES，用魔数判定是否真图片 —— 音频帧 0xFF 0xFB、ICY 头、
       文本、JSON 全部在毫秒级退出；
    ③ 其余部分按硬性总时限读取：看门狗 Timer 到点 close() 响应对象，
       令阻塞中的 recv 立即抛错，彻底消灭「慢速滴水」拖挂。
  另：DNS 也要限时 —— socket.getaddrinfo 不受 socket 超时约束，
    必须放线程里 join(DNS_BUDGET)，超时按可重试错误处理而不是傻等。
"""

import hashlib  # noqa: F401  (保留给未来内容哈希清理用)
import http.client
import io
import ipaddress
import os
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

# 与 www/proxy-config.js 保持一致（CONFIG.cloudProxyUrl）
PROXY_TENCENT = "https://breezeradio.com.cn/proxy/audio?url="

# 图标库根目录 —— 全环境共用唯一一份：生产负责写入，生产与沙箱共同读取。
# 与 deploy/nginx/breezeradio-prod.conf 中站点根一致。
#
# ⚠️ 不要按环境分库。本路径是全环境「写入」端的唯一出口（批跑 icon_fetcher 与
# /proxy/icon 按需落盘都写这里）；沙箱 vhost 的 /icons/ 用 alias 指向同一目录
# 来读取（见 deploy/nginx/breezeradio-dev.conf）。
# 2026-10-17 的教训：沙箱曾各读各的 web 根（/var/www/breezeradio-dev/icons），
# 那份库长期只有 44 个图标（生产 17987 个），沙箱页面约六成图标先 404 → 全部
# 落进 /proxy/icon 现场抓取，手机上表现为「沙箱 App 图标比生产少：灰块/默认图」。
# 以后新增任何环境，一律 alias 本目录，不要再建第二份副本。
ICON_ROOT = "/var/www/breezeradio/icons"

TARGET_SIZE = 128          # 输出边长上限
MIN_SIDE = 8               # 小于此边长视为追踪像素/垃圾图
MAX_BYTES = 3 * 1024 * 1024  # 单图上限 3MB（图标实测最大约 22KB，3MB 极宽松）
HEAD_BYTES = 2048          # 首块长度：够判定魔数/SVG/HTML，否则立刻放弃
TOTAL_FACTOR = 2.0         # 读取总时限 = 单次超时 × 系数（治「慢速滴水」型拖挂）
DNS_BUDGET = 3.0           # getaddrinfo 最长等待（它不受 socket 超时约束）
IMAGE_MAX_PIXELS = 40000000  # 防超大图解码耗尽内存/时间（Pillow 默认 1.78 亿太宽）

# 明确不是图片的 Content-Type 前缀。实测依据：185.11.24.72:8000 是 Icecast
# 音频流，HTTP 200 + audio/mpeg，旧实现会一直下音频直到撞上字节上限。
# 注意：故意不含 application/octet-stream —— 不少 CDN 用它回真图片，
# 那种情况交给下面的魔数判定处理，避免误杀。
NONIMAGE_CTYPE = ("audio/", "video/", "application/json", "application/javascript")

# 这些失败原因属「内容本身不可能是图标」，判 skip（终态，不反复重试）。
# 注意：不含 html_response —— Cloudflare 挑战页/维护页是**暂时性**的，
# 判 error（可重试）才对，最终态由下方的 seen_page / seen_final_4xx 决定。
SKIP_ERRORS = ("not_image", "too_big", "too_small", "ctype:",
               "decode_fail", "svg", "empty_png", "private_host", "dns_fail",
               "bad_url_encoding")

# 「源站已明确拒绝、重试不会改变结果」的状态码，命中即判 miss（终态）。
#   404 / 410 —— 资源不存在
#   402       —— 内容源要求付费或已超配额。实测 Google Storage 对
#                firebasestorage 的 bucket 稳定返回 402，与网络无关，
#                换出口、隔天再来都一样。
#   451       —— 因法律原因不可用
# 有意排除两个码：
#   403 —— 来源太杂：可能是 Cloudflare 挑战/维护页（暂时性，注释明确要求判可重试），
#          也可能是我们这些出口 IP 被源站拉黑。当「终局证据」不够可靠，留给重试兜底。
#   429 —— 限流，本身就是「稍后再试」的语义，必须可重试。
FINAL_4XX = (402, 404, 410, 451)

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

# 出口顺序：(名称, URL 前缀)；None 表示源站直连
EXITS = (("direct", None), ("tencent", PROXY_TENCENT))

# ── 第三方兜底出口 ───────────────────────────────────────────────
# 背景：相当一部分图标源站挂在 Cloudflare「托管质询」后面，对数据中心 IP
# （腾讯云）直接回 403 + JS 挑战页，自有两个出口都拿不到图（实测
# cdn.onlineradiobox.com，加 Referer 也无效）；而真实浏览器/手机（住宅 IP）
# 能过。wsrv.nl（images.weserv.nl）是公开图片代理，由它自己的出口去抓同一个
# favicon 再回传，绕开针对我们 IP 的质询，且拿回的是**原图**（实测响应头
# x-upstream-response-length = 15025，与源图字节数一致）。
# 用法约束：只在自有出口均失败（判为 error）后追加一次，且**只贡献成功**——
# 不参与 miss/skip 的终态判定，避免第三方偶发抖动把电台永久判死。
# 关掉：BR_ICON_TP_FALLBACK=0；换服务：BR_ICON_TP_PREFIX=...
TP_PREFIX = os.getenv("BR_ICON_TP_PREFIX", "https://wsrv.nl/?url=")
TP_ENABLED = os.getenv("BR_ICON_TP_FALLBACK", "1") != "0"


# ---------------------------------------------------------------- 命名契约
def icon_hash(url: str) -> str:
    """FNV-1a 双 32 位（共 16 位十六进制）。

    必须与 www/station-renderer.js 的 _brIconHash 逐字节等价：
      - 对 URL 的 UTF-8 字节序列迭代（JS 侧用 TextEncoder，故非 UTF-16 码元）
      - JS 侧用 Math.imul 保证 32 位乘法精确（普通 * 会溢出 2^53 丢精度）
    改动此处必须同步改前端，并用 node 复核一致性。
    """
    data = url.encode("utf-8")
    h1, h2 = 0x811C9DC5, 0x01000193
    for b in data:
        h1 = ((h1 ^ b) * 0x01000193) & 0xFFFFFFFF
        h2 = ((h2 ^ b) * 0x811C9DC5) & 0xFFFFFFFF
    return "%08x%08x" % (h1, h2)


def icon_relpath(url: str) -> str:
    """URL → 站点根下的相对路径。分片（前 2 位）避免单目录堆积 2 万文件。"""
    h = icon_hash(url)
    return "icons/%s/%s.png" % (h[:2], h)


def icon_abspath(url: str) -> str:
    return os.path.join(ICON_ROOT, icon_relpath(url)[len("icons/"):])


# ---------------------------------------------------------------- 网络
_SSL_CTX = {}


def _ssl_ctx(verify: bool) -> ssl.SSLContext:
    """缓存 SSLContext：2 万次请求每次新建 context 是纯浪费。"""
    ctx = _SSL_CTX.get(verify)
    if ctx is None:
        ctx = ssl.create_default_context()
        if not verify:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        _SSL_CTX[verify] = ctx
    return ctx


def looks_like_image(head: bytes) -> bool:
    """图片魔数白名单。宁可漏判（后面还有 Pillow 兜底）也不误判，
    唯一目的是「一眼看出这不是图片」时立刻止损。"""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return True
    if head.startswith(b"\xff\xd8\xff"):                        # JPEG
        return True
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return True
    if head.startswith(b"BM") and len(head) >= 3:               # BMP
        return True
    if head[:4] in (b"II*\x00", b"MM\x00*"):                    # TIFF
        return True
    if head[:4] in (b"\x00\x00\x01\x00", b"\x00\x00\x02\x00"):  # ICO / CUR
        return True
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":           # WEBP
        return True
    if head[4:8] == b"ftyp":                                    # AVIF / HEIF
        return True
    return False


def _close_quietly(resp):
    """看门狗用：关掉响应让阻塞中的 recv 立刻抛错（异常不外泄到 Timer 线程）。"""
    try:
        resp.close()
    except Exception:  # noqa: BLE001
        pass


def _read_body(resp, limit: int, deadline: float, chunk: int = 65536) -> bytes:
    """按硬性总时限读取正文，最多 limit+1 字节。

    为什么必须这样：socket 超时只约束「单次 recv 的等待」，对「持续滴水但
    永不结束」或体积极大的响应完全无能为力（Icecast 音频流就是活例）。
    这里挂看门狗，到点 close() 响应对象，令卡在 recv 的线程立即收到异常
    返回 —— 这是唯一能保证「任何 URL 都不会拖死整批」的做法。
    """
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError("total_deadline")
    timer = threading.Timer(left, _close_quietly, args=(resp,))
    timer.daemon = True
    timer.start()
    out = bytearray()
    try:
        while len(out) <= limit:
            b = resp.read(min(chunk, limit + 1 - len(out)))
            if not b:
                break
            out += b
    except Exception as e:  # 看门狗关连接 / 各类 IO 异常统一成可重试超时
        raise TimeoutError("read_aborted:%s" % e.__class__.__name__)
    finally:
        timer.cancel()
    return bytes(out)


def _http_get(url: str, timeout: float, verify: bool = True):
    """取字节。返回 (data, status, content_type, err)。

    非图片 / 超限 / 网络失败时 data 为 None 并带 err；SVG 与 HTML 返回首块字节，
    交给上层 looks_like_svg / looks_like_html 判定（它们要看 2KB 内的文本特征）。
    """
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        # 用 favicon 自身 origin 作 Referer，最接近「从该站点页面加载图标」，
        # 比固定 Referer 更少被防盗链拦截。
        "Referer": _origin(url) or url,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    })
    deadline = time.monotonic() + max(timeout * TOTAL_FACTOR, timeout + 1.0)
    try:
        with urllib.request.urlopen(req, timeout=timeout,
                                    context=_ssl_ctx(verify)) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            for bad in NONIMAGE_CTYPE:
                if ctype.startswith(bad):
                    return None, resp.status, ctype, "ctype:%s" % ctype.split(";")[0]
            head = _read_body(resp, HEAD_BYTES, deadline, chunk=HEAD_BYTES)
            if not head:
                return None, resp.status, ctype, "empty_png"
            if looks_like_svg(head, ctype) or looks_like_html(head, ctype):
                return head, resp.status, ctype, None      # 交上层判定并 skip
            if not looks_like_image(head):
                # 音频帧 / ICY 头 / JSON / 二进制垃圾：毫秒级止损
                return None, resp.status, ctype, "not_image:%s" % head[:8].hex()
            # 传 MAX_BYTES+1-len(head) 才能读出「超限」这一事实（读到上限即截断）
            data = head + _read_body(resp, MAX_BYTES + 1 - len(head), deadline)
            if len(data) > MAX_BYTES:
                return None, resp.status, ctype, "too_big"
            return data, resp.status, ctype, None
    except urllib.error.HTTPError as e:
        return None, e.code, "", "HTTP %s" % e.code
    except ssl.SSLCertVerificationError as e:
        return None, None, "", "SSL: %s" % e
    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as e:
        return None, None, "", _short(e)
    except (UnicodeError, ValueError) as e:
        # URL 里残留的非 ASCII 字符在 http.client 里会抛 UnicodeEncodeError
        # （属 ValueError 分支，不被上面的 OSError 兜住）。归成可重试错误并返回，
        # 避免整条任务崩掉、且该 URL 连台账都不写。
        return None, None, "", "bad_url:%s" % _short(e)
    except http.client.HTTPException as e:
        # 兜住 http.client.InvalidURL（路径含空格等非法字符时抛）等 HTTPException。
        # 为什么必须单独列：其 MRO 是 InvalidURL < HTTPException < Exception，
        # **既不是 OSError 也不是 ValueError**，上面两行都兜不住。2026-09-20 实测有
        # 10 条 favicon（含空格/引号的抓取残留）就是这样逃到 main() 的兜底 except，
        # 被 continue 掉：既没抓，也没写台账。注意本分支须排在 HTTPError 之后
        # （HTTPError 是它的子类，已在上面被更早捕获）。
        return None, None, "", "bad_url:%s" % _short(e)


def _origin(url: str):
    m = urllib.parse.urlsplit(url)
    return "%s://%s/" % (m.scheme, m.netloc) if m.scheme and m.netloc else ""


def _short(e) -> str:
    s = str(e)
    return s[:160] if s else e.__class__.__name__


def _proxy(prefix: str, url: str) -> str:
    return prefix + urllib.parse.quote(url, safe="")


def _ascii_url(url: str):
    """把 URL 规范成「一定能塞进 HTTP 请求行」的 ASCII 形式；无法规范则返回 None。

    为什么必须有：少量数据源里的 favicon URL 带 Unicode（实测某条路径含组合
    重音符 "\\u0301"）。urllib 在 http.client.putrequest 拼请求行时按 ASCII 编码，
    会抛 UnicodeEncodeError —— 它属 ValueError 分支，不在 _http_get 的
    except (URLError/OSError/...) 捕获范围内，会一路上抛到
    fetch_station_icons.main() 的 fut.result()，表现为整条任务「异常」且该 URL
    永不写台账（实测日志：'ascii' codec can't encode character '\\u0301'
    in position 53: ordinal not in range(128)）。

    处理方式按 RFC 3986：域名走 IDNA(punycode)，路径与查询一律 percent-encode，
    并让 safe 保留 '%'，避免把 URL 里已有的 %XX 二次编码；quote() 对已规范的 URL
    是幂等的，故正常 URL 原样通过、不会被改写。

    ②（本次实测补充）：URL 里的空格 / 引号 / '>' 等非法字符（多来自抓取残留，
    如 '/logos/logo DP_500jpg'、'/TSSS_CIRCLE copy.jpg'）同属这一类，必须一并
    percent-encode —— 它们全是 ASCII，正是被旧「ascii 快路径」放过、最终漏记账的
    那 10 条（详见 _http_get 里 HTTPException 分支的注释）。
    """
    parts = urllib.parse.urlsplit(url)
    netloc = parts.netloc
    host = parts.hostname or ""
    if any(ord(ch) > 127 for ch in host):
        try:
            puny = host.encode("idna").decode("ascii")
        except Exception:  # noqa: BLE001
            return None
        netloc = puny + (":%d" % parts.port if parts.port else "")
    path = urllib.parse.quote(parts.path, safe="/%:@!$&'()*+,;=~-._")
    query = urllib.parse.quote(parts.query, safe="=&%:/?@!$'()*+,;~-._")
    return urllib.parse.urlunsplit((parts.scheme, netloc, path, query, parts.fragment))


# ---------------------------------------------------------------- 内容判定
def looks_like_svg(data: bytes, ctype: str) -> bool:
    if "svg" in (ctype or ""):
        return True
    head = data[:512].lstrip().lower()
    return head.startswith(b"<?xml") and b"<svg" in data[:2048].lower() \
        or head.startswith(b"<svg")


def looks_like_html(data: bytes, ctype: str) -> bool:
    if "html" in (ctype or ""):
        return True
    head = data[:512].lstrip().lower()
    return head.startswith(b"<!doctype html") or head.startswith(b"<html")


def transcode_png(data: bytes):
    """任意常见图片 → 128×128 以内 PNG。失败返回 (None, 原因)。"""
    try:
        from PIL import Image
    except ImportError as e:  # noqa: BLE001
        return None, "Pillow 缺失: %s" % e

    resample = getattr(Image, "Resampling", Image).LANCZOS
    # 收敛炸弹阈值：默认 1.78 亿像素，一张高度压缩的 5MB PNG 解开可能几百 MB、
    # 耗时数十秒。图标场景 4000 万像素已经极宽松，超了直接判内容异常。
    try:
        Image.MAX_IMAGE_PIXELS = IMAGE_MAX_PIXELS
    except Exception:  # noqa: BLE001
        pass
    try:
        im = Image.open(io.BytesIO(data))
        fmt = (im.format or "").upper()
        if fmt == "ICO":
            # ICO 内含多尺寸，Pillow 默认可能是小图，显式挑最大帧
            sizes = im.info.get("sizes") or []
            if sizes:
                try:
                    im.size = max(sizes, key=lambda s: s[0] * s[1])
                except Exception:  # noqa: BLE001
                    pass
        elif fmt in ("GIF", "WEBP"):
            try:
                im.seek(0)
            except Exception:  # noqa: BLE001
                pass

        w, h = im.size
        if w < MIN_SIDE or h < MIN_SIDE:
            return None, "too_small %dx%d" % (w, h)

        has_alpha = im.mode in ("RGBA", "LA") or (
            im.mode == "P" and "transparency" in im.info)
        im = im.convert("RGBA" if has_alpha else "RGB")
        im.thumbnail((TARGET_SIZE, TARGET_SIZE), resample)

        out = io.BytesIO()
        im.save(out, format="PNG", optimize=True)
        png = out.getvalue()
        if len(png) < 40:
            return None, "empty_png"
        return png, None
    except Exception as e:  # noqa: BLE001
        return None, "decode_fail: %s" % _short(e)


# ---------------------------------------------------------------- 单条抓取
def _tp_fetch(url: str, timeout: float, attempts: int = 2):
    """第三方兜底：把原始 favicon URL 交给公开图片代理去抓，返回 PNG 字节或 None。

    为什么能绕开：源站的 Cloudflare 质询针对的是**我们自己的出口 IP**，代理服务
    从它自己的出口取图不会触发质询（实测拿回的是原图，非缩略图）。只返回可用
    PNG —— 任何异常 / 非图片内容一律返回 None，让调用方维持原有判定，
    绝不因为第三方的抖动而改变终态语义。

    重试一次的理由：第三方链路偶发 connection reset（实测本地两台机器都出现过
    一次失败一次成功），单次尝试会在台账上留下假阴性；多试一次成本极低。
    """
    if not TP_PREFIX:
        return None
    target = _proxy(TP_PREFIX, url)
    for _ in range(max(1, attempts)):
        data, _status, ctype, _err = _http_get(target, timeout)
        if data is None:
            continue
        if looks_like_svg(data, ctype) or looks_like_html(data, ctype):
            return None
        png, _why = transcode_png(data)
        return png
    return None


def fetch_icon(url: str, timeout: float = 8.0, proxy_timeout: float = 10.0):
    """依次尝试自有出口（失败再追加一次第三方兜底），返回结果字典。

    state: ok / miss / skip / error
      ok   —— 已得到可用 PNG 字节
      skip —— 内容本身不可能是图标（SVG / 音频流 / 视频 / JSON / 图太小 /
              URL 本身就是个网页），或主机不可解析、指向内网。终态，不再重试
      miss —— 源站已明确拒绝（命中 FINAL_4XX），重试也不会变。终态
      error—— 网络异常/超时/5xx/403/429，属可重试
    返回 dict(data, state, via, http_status, error)
    """
    safe_url = _ascii_url(url)
    if safe_url is None:
        # 域名连 IDNA 都编不出来（非法 host），属终态
        return {"data": None, "state": "skip", "via": None,
                "http_status": None, "error": "bad_url_encoding"}

    last_status, last_err, notimg = None, None, False
    notimg_err = None
    first_status, first_err = None, None        # direct 出口的结果：源站真实行为
    seen_final_4xx, final_4xx_code, seen_page = False, None, False
    for via, prefix in EXITS:
        # 代理出口传原始 url：_proxy() 会对整个 URL 做 quote，本身已保证 ASCII；
        # 直连出口用规范化后的 safe_url，否则 http.client 会在拼请求行时抛编码错。
        target = safe_url if prefix is None else _proxy(prefix, url)
        tmo = timeout if prefix is None else proxy_timeout
        data, status, ctype, err = _http_get(target, tmo)
        if err and "SSL" in err:
            # 自签/过期证书的小电台不少，降级不校验证书再试一次
            data, status, ctype, err = _http_get(target, tmo, verify=False)
        last_status, last_err = status, err
        if via == "direct":
            # 直连结果最能代表源站真实行为，专门留一份用于 error 类的台账归因
            first_status, first_err = status, err
        if err and err.startswith(SKIP_ERRORS):
            notimg = True
            notimg_err = err
        # 终态证据必须【跨全部出口累积】，不能用最后一个出口的状态覆盖。
        # 教训来源：原 Render 出口把上游任何非 2xx 一律转成 502（实测上游
        # 404→502、403→502），只看末次 status 会让 direct/tencent 拿到的 404
        # 被这个 502 顶掉，本该判 miss(终态) 的记录就退化成 error(可重试)
        # ——上一轮 2633 条「HTTP 502」白跑重试正是这么来的。该出口 2026-09
        # 已摘除，但累积逻辑保留，避免今后新增出口重蹈覆辙。
        if status in FINAL_4XX:
            seen_final_4xx, final_4xx_code = True, status

        if data is None:
            if err and err.startswith(("not_image", "ctype:")):
                # 内容明确不是图片，换出口只会重复下载同一段流/文件，直接止损
                break
            continue

        if looks_like_svg(data, ctype):
            return {"data": None, "state": "skip", "via": via,
                    "http_status": status, "error": "svg"}
        if looks_like_html(data, ctype):
            # 能读到 body 的 HTML 只会出现在 2xx（4xx/5xx 时 urllib 抛 HTTPError，
            # 上层拿到的是 None），所以这基本等价于「这个 URL 就是个网页」。
            # 仍把三出口试完（实测存在「直连防盗链页、换出口拿到真图」的站点），
            # 全失败则按终态处理，不再反复重试。
            last_err, seen_page = "html_response", True
            continue

        png, why = transcode_png(data)
        if png is None:
            last_err = why
            if why.startswith(SKIP_ERRORS):
                notimg = True
            continue
        return {"data": png, "state": "ok", "via": via,
                "http_status": status, "error": None}

    if notimg:
        state, decisive = "skip", (notimg_err or last_err)
    elif seen_page:
        # 内容本身不是图标，或这个 URL 就是个网页 —— 换出口也变不出图片
        state, decisive = "skip", "html_response"
    elif seen_final_4xx:
        state, decisive = "miss", "HTTP %d" % final_4xx_code
    else:
        state, decisive = "error", (first_err or last_err)

    # ── 第三方兜底出口 ──
    # 仅当自有出口都没拿到（state=error，即网络异常/超时/403/429/5xx）时追加一次。
    # 只贡献成功：失败一律不改动上面的 state，避免第三方的一次抖动把电台
    # 从 error(可重试) 误降成 miss/skip(终态，永不重试)。
    if state == "error" and TP_ENABLED:
        tp = _tp_fetch(url, proxy_timeout)
        if tp:
            return {"data": tp, "state": "ok", "via": "wsrv",
                    "http_status": 200, "error": None}

    # http_status / error 要记「有诊断价值」的那一个，而不是无条件用末次结果：
    # 代理出口的 502 是噪声（原 Render 出口把上游非 2xx 一律转 502），用它会把
    # 源站真实的 404/403 盖掉，台账上看着像源站挂了，实际是源站明确拒绝。
    if state == "miss":
        http_status = final_4xx_code
    elif state == "error" and first_status:
        http_status = first_status
    else:
        http_status = last_status
    return {"data": None, "state": state, "via": None,
            "http_status": http_status, "error": decisive}


def write_png(url: str, data: bytes) -> str:
    """原子落盘（先写临时文件再 rename，避免 nginx 读到半个文件）。"""
    path = icon_abspath(url)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = "%s.tmp%d" % (path, os.getpid())
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    return path


def resolve_verdict(url: str):
    """解析主机并判定是否允许抓取。返回 (verdict, detail)。

    verdict: ok / private / dns_fail / dns_timeout
    为什么单独做：socket.getaddrinfo 不受 socket 超时约束，个别域名会让它
    卡很久。这里放进子线程 join(DNS_BUDGET)：超时按「可重试错误」上报，
    主机不存在按「终态跳过」上报，都不再傻等。
    """
    host = urllib.parse.urlsplit(url).hostname or ""
    if not host:
        return "dns_fail", "no_host"

    box = {}

    def _do():
        try:
            box["infos"] = socket.getaddrinfo(host, None)
        except Exception as e:  # noqa: BLE001
            box["err"] = _short(e)

    th = threading.Thread(target=_do, daemon=True)
    th.start()
    th.join(DNS_BUDGET)
    if th.is_alive():
        return "dns_timeout", host
    if "err" in box:
        return "dns_fail", box["err"]

    for info in box.get("infos") or ():
        try:
            a = ipaddress.ip_address(info[4][0])
        except ValueError:
            continue
        if a.is_private or a.is_loopback or a.is_link_local or a.is_reserved:
            return "private", str(a)
    return "ok", host


def is_private_host(url: str) -> bool:
    """过滤内网/回环地址与不可解析主机（也是防御 SSRF）。"""
    return resolve_verdict(url)[0] in ("private", "dns_fail")
