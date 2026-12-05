#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""deploy_sandbox.py — 把当前前端热更到沙箱 dev.breezeradio.com.cn。

术语（2026-10-16 约定）：「部署」= 沙箱，「发放」= 生产。
本脚本只写 /var/www/breezeradio-dev，绝不触碰生产 /var/www/breezeradio。

沙箱与生产的差异（本脚本负责还原）：
  1) 域名改写：breezeradio.com.cn / www.breezeradio.com.cn -> dev.breezeradio.com.cn
     与搭建脚本 br_dev_setup.py 同规则（proxy.breezeradio.com.cn 等子域刻意不改）。
  2) 版本号与生产共用（android/version.properties），沙箱由 nginx 头/token 区分，不用版本号区分。
  3) 沙箱专属文件（不进 git、不被覆盖）：sandbox-bridge.js、breezeradio-sandbox.apk、vip-proofs/
     sandbox-bridge.js 从服务器取回后原样打进 zip 与站点根目录；它是 APK WebView
     (origin=https://localhost) 跨源访问沙箱域名时补 ?sb=<token> 的桥。

步骤：版本校验 -> 临时目录沙箱化构建 -> 打包 releases/sandbox/web-{vc}-sandbox.zip
      -> 同步沙箱 API（/home/ubuntu/dev，重启 br-api-dev，含 import/健康自检）
      -> 备份线上沙箱清单 -> 上传 zip -> 同步站点根目录 -> 写清单（失败回滚）-> 带 token 健康检查

为什么同步 API 放在前端之前：沙箱前端 dev.breezeradio.com.cn 的 /api/ 指向 :8101 的
独立实例（/home/ubuntu/dev），它不在本脚本的 www 同步范围内。2026-10-23 就因为这份后端
长期没同步、少了 embedding_service.py，语义搜索静默降级成关键词搜索（HTTP 200 但结果为空），
手机端表现为「大白话搜索失效」。现在把后端同步内置成部署的一步，并且先于前端生效。

用法:
    python scripts/deploy_sandbox.py               # 完整部署
    python scripts/deploy_sandbox.py --dry-run     # 只构建并打印计划，不连服务器
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from scripts.deploy_common import sync_root_assets  # noqa: E402
from scripts.minify_www import minify_build_dir  # noqa: E402
from scripts.ssh_client import get_ssh_client, run  # noqa: E402

LOCAL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WWW_DIR = os.path.join(LOCAL_DIR, "www")
RELEASES_DIR = os.path.join(LOCAL_DIR, "releases", "sandbox")
VER_PROP = os.path.join(LOCAL_DIR, "android", "version.properties")
INDEX_HTML = os.path.join(WWW_DIR, "index.html")

# ── 沙箱目标（只允许写这里；生产路径在 _assert_target 中显式拦截）──────────────
SANDBOX_DOMAIN = "dev.breezeradio.com.cn"
SANDBOX_TOKEN = "00d8c2426a655f39c4f00d8d0edc4615"  # 对应 nginx br-sandbox-token.map
REMOTE_DIR = "/var/www/breezeradio-dev"
REMOTE_WEB_UPDATES = f"{REMOTE_DIR}/web-updates"
BASE_URL = f"https://{SANDBOX_DOMAIN}"
BRIDGE_NAME = "sandbox-bridge.js"
APK_NAME = "breezeradio-sandbox.apk"
PROD_REMOTE_DIR = "/var/www/breezeradio"

# ── 沙箱 API（独立实例，与生产 /home/ubuntu 完全隔离）────────────────────────
# 血的教训（2026-10-23）：沙箱 API 是 /home/ubuntu/dev 下的另一份代码，
# 长期手工维护 → 漏了 embedding_service.py → import semantic_search 失败 →
# 接口静默降级成 ILIKE → 手机端「大白话搜索」搜什么都 0 结果，而且 HTTP 还是 200。
SANDBOX_API_DIR = "/home/ubuntu/dev"
PROD_API_DIR = "/home/ubuntu"
SANDBOX_API_SERVICE = "br-api-dev"
SANDBOX_API_PORT = 8101
# 运行期必需模块，漏一个就会重演上面的事故
# 沙箱 API 运行时文件 = server/ 下所有顶层 .py，整目录同步。
# 历史教训：以前是白名单（4 个文件），entitlement.py 长期没同步，
# 沙箱 IAP 验签缺 ES256(DER) 修复、_grant_or_extend 参数不匹配，
# 又因为 api_server.py 是新版，调用直接 TypeError。白名单必然漂移，
# 改成"除了 dev/.env 之外全量镜像"。
API_SYNC_SKIP = {"__init__.py"}          # 保留占位：顶层脚本即便多余也无害


def local_api_files() -> tuple:
    """server/ 下需要同步到沙箱的 .py（顶层，按名排序，便于日志比对）。"""
    d = os.path.join(LOCAL_DIR, "server")
    return tuple(sorted(
        fn for fn in os.listdir(d)
        if fn.endswith(".py") and fn not in API_SYNC_SKIP
        and os.path.isfile(os.path.join(d, fn))
    ))
# 缺了这些配置，语义搜索同样会静默降级
API_REQUIRED_ENV = ("BR_EMBED_PROVIDER", "BR_SILICONFLOW_API_KEY")
API_ENV_PREFIXES = ("BR_EMBED_", "BR_SEARCH_LLM_", "BR_SILICONFLOW_", "BR_AI_SILICONFLOW_")
API_ENV_EXACT = {"BR_AI_PROVIDER_ORDER", "BR_AI_AGNES_API_KEY"}

# ── 域名改写（与 /tmp/br_dev_setup.py 的 rewrite_domain 同规则）──────────────
PROD_HOST = "breezeradio.com.cn"
NEW_HOST = SANDBOX_DOMAIN
RE_WWW_HOST = re.compile(r"(?<!dev\.)www\.breezeradio\.com\.cn")
RE_MAIN_HOST = re.compile(r"(?<![0-9a-z.\-])breezeradio\.com\.cn")
TEXT_EXT = (".js", ".mjs", ".html", ".htm", ".json", ".css", ".txt", ".xml",
            ".webmanifest", ".webapp", ".md", ".map")

SKIP_DIRS = {".git", ".playwright-cli", "node_modules", "__pycache__",
             "vendor_v2", "learn"}
SKIP_EXTS = {".apk", ".ipa", ".zip", ".bak", ".pyc", ".py", ".log", ".xlsx"}
SKIP_NAMES = {"app-version.json", "app-icon-sandbox.png"}

ZIP_SKIP_DIRS = {"vendor_v2", "learn"}
ZIP_SKIP_EXTS = {".bak", ".py", ".xlsx", ".txt", ".md", ".log", ".apk", ".ipa", ".zip"}


def _assert_target(path: str):
    """硬保护：写操作路径必须落在沙箱目录内，且不得命中生产目录。"""
    if path.startswith(PROD_REMOTE_DIR) and not path.startswith(REMOTE_DIR):
        sys.exit(f"❌ 拒绝操作生产路径: {path}（本脚本只允许写 {REMOTE_DIR}）")


def _assert_sandbox_api_target(path: str):
    """沙箱 API 写守卫。

    生产 API 是 /home/ubuntu/*.py（br-api），沙箱是 /home/ubuntu/dev/*.py（br-api-dev），
    两者只差一层目录，所以必须显式拒绝「落单在 /home/ubuntu 下」的路径。
    """
    p = path.rstrip("/")
    if p == SANDBOX_API_DIR or p.startswith(SANDBOX_API_DIR + "/"):
        return
    if p == PROD_API_DIR or p.startswith(PROD_API_DIR + "/"):
        sys.exit(f"❌ 拒绝写入 {path}：这是生产 API 目录，沙箱同步只允许写 {SANDBOX_API_DIR}/")
    sys.exit(f"❌ 路径越界: {path}（沙箱 API 同步只允许写 {SANDBOX_API_DIR}/）")
    if not path.startswith(REMOTE_DIR):
        sys.exit(f"❌ 路径越界: {path}（本脚本只允许写 {REMOTE_DIR}）")


def _read_version():
    vc, vn = 0, ""
    with open(VER_PROP, "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("versionCode="):
                vc = int(line.split("=", 1)[1].strip())
            elif line.startswith("versionName="):
                vn = line.split("=", 1)[1].strip()
    if not vc or not vn:
        sys.exit("❌ 无法从 android/version.properties 读取版本号")
    return vc, vn


def _local_index_meta():
    html = open(INDEX_HTML, encoding="utf-8").read()
    m1 = re.search(r'<meta name="version" content="([^"]+)"', html)
    m2 = re.search(r'<meta name="app-version-code" content="(\d+)"', html)
    return (m1.group(1) if m1 else "?"), (m2.group(1) if m2 else "?")


def _swap_sandbox_icon(tmp_www):
    """1440：沙箱频道无图标电台的兜底图标用绿色版（与沙箱启动器图标同色系），
    生产 www/app-icon.png 不动，仅沙箱构建替换。"""
    src = os.path.join(WWW_DIR, "app-icon-sandbox.png")
    dst = os.path.join(tmp_www, "app-icon.png")
    if os.path.exists(src) and os.path.exists(dst):
        shutil.copy2(src, dst)
        print("  ✅ 兜底图标换沙箱绿色版: app-icon.png ← app-icon-sandbox.png")
    else:
        print("  ⚠️ app-icon-sandbox.png 缺失，沙箱沿用生产兜底图标")


def _copytree_sandbox(src, dst):
    """复制 www/ 到临时目录，跳过沙箱无关文件。"""
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS]
        rel = os.path.relpath(root, src)
        out_dir = dst if rel == "." else os.path.join(dst, rel)
        os.makedirs(out_dir, exist_ok=True)
        for f in files:
            if f.startswith(".") or f in SKIP_NAMES:
                continue
            if os.path.splitext(f)[1].lower() in SKIP_EXTS:
                continue
            shutil.copy2(os.path.join(root, f), os.path.join(out_dir, f))


def _rewrite_domain(tmp_www):
    """生产域名 -> 沙箱域名（文本文件，二进制读写以保持 LF）。"""
    files = hits = 0
    for root, dirs, fnames in os.walk(tmp_www):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in fnames:
            if not fn.lower().endswith(TEXT_EXT):
                continue
            fp = os.path.join(root, fn)
            raw = open(fp, "rb").read()
            try:
                txt = raw.decode("utf-8")
            except UnicodeDecodeError:
                continue
            if PROD_HOST not in txt:
                continue
            step1 = RE_WWW_HOST.sub(NEW_HOST, txt)
            c1 = len(RE_WWW_HOST.findall(txt))
            c2 = len(RE_MAIN_HOST.findall(step1))
            new = RE_MAIN_HOST.sub(NEW_HOST, step1) if c2 else step1
            if new != txt:
                with open(fp, "wb") as fh:
                    fh.write(new.encode("utf-8"))
                files += 1
                hits += c1 + c2
    print(f"  ✅ 域名改写: {files} 个文件 / {hits} 处 -> {NEW_HOST}")


def _rewrite_apk_name(tmp_www):
    """把站点里指向生产 APK 的下载地址改成本沙箱包名。

    背景（2026-12-05 实锤）：前端三处硬编码 ``/breezeradio.apk``
    （settings.js 的 downloadAndroidApk 回退、station-categories-3.js 的
    「版本更新」卡片与下载回退）。服务器上 ``/breezeradio.apk`` 是
    **生产包名 com.globalbreeze.radio 的 6.2.6/968 老包**；沙箱站点不改写就会让
    测试者下到生产老包 —— 手机上已装更高 versionCode 的生产 App 时属降级安装，
    Android 直接拒绝，报错文案常为「签名不一致 / 应用未安装」，极易误判成签名问题。

    与 _rewrite_domain 分开的原因：那些地址是相对路径，文件里未必出现生产域名，
    域名改写前的 ``if PROD_HOST not in txt: continue`` 会把它们整批跳过。
    """
    files = hits = 0
    for root, dirs, fnames in os.walk(tmp_www):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in fnames:
            if not fn.lower().endswith(TEXT_EXT):
                continue
            fp = os.path.join(root, fn)
            raw = open(fp, "rb").read()
            try:
                txt = raw.decode("utf-8")
            except UnicodeDecodeError:
                continue
            if "/breezeradio.apk" not in txt:
                continue
            n = txt.count("/breezeradio.apk")
            new = txt.replace("/breezeradio.apk", "/" + APK_NAME)
            with open(fp, "wb") as fh:
                fh.write(new.encode("utf-8"))
            files += 1
            hits += n
    print(f"  ✅ APK 下载地址改写: {files} 个文件 / {hits} 处 -> /{APK_NAME}")
    left = 0
    for root, dirs, fnames in os.walk(tmp_www):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in fnames:
            if not fn.lower().endswith(TEXT_EXT):
                continue
            txt = open(os.path.join(root, fn), "rb").read().decode("utf-8", "ignore")
            left += len(re.findall(r"(?<!dev\.)breezeradio\.com\.cn", txt))
    print(f"  {'✅' if left == 0 else '⚠️'} 残留未改写生产域名: {left} 处")
    return left


def _inject_bridge(tmp_www, vn):
    """确保 index.html 引用 sandbox-bridge.js（?v= 为当前版本号）。"""
    fp = os.path.join(tmp_www, "index.html")
    txt = open(fp, "rb").read().decode("utf-8")
    tag = f'<script src="{BRIDGE_NAME}?v={vn}"></script>'
    # 只认真正的 <script src="sandbox-bridge.js?v=..."> 标签：
    # 不能用文件名字符串判断，否则注释里提到文件名会被误判为“已引用”，
    # 结果是桥根本没注入（页面静默失去 ?sb= 补全能力）。
    pat = re.compile(rf'(<script\b[^>]*\bsrc="{re.escape(BRIDGE_NAME)}\?v=)[^"]*(")')
    if pat.search(txt):
        new = pat.sub(lambda m: m.group(1) + vn + m.group(2), txt)
        action = "更新 ?v="
    else:
        m = re.search(r"<head[^>]*>\s*\n", txt)
        if not m:
            sys.exit("❌ index.html 中找不到 <head>，无法注入沙箱桥")
        new = txt[:m.end()] + f"    {tag}\n" + txt[m.end():]
        action = "注入"
    if new != txt:
        with open(fp, "wb") as fh:
            fh.write(new.encode("utf-8"))
    print(f"  ✅ 沙箱桥{action} {BRIDGE_NAME}?v={vn}")
    return tag


def _inject_sb_token(tmp_www):
    """给 index.html 的 <script src> / <link href> / <img src> 追加 &sb=<token>。
    沙箱 nginx 用 token 三档放行，浏览器原生解析的 <script>/<link>/<img> 请求
    不会经过 sandbox-bridge.js 的 fetch/XHR hook，必须静态带上 sb= 才不 401。
    只改 index.html；JS 运行时动态创建的 img/元素由 sandbox-bridge.js 兜底改写。"""
    fp = os.path.join(tmp_www, "index.html")
    txt = open(fp, "rb").read().decode("utf-8")
    sb = SANDBOX_TOKEN
    changed = 0
    # <script src="..."> / <link ... href="..."> / <img src="..."> / <source src="...">
    # 只处理值里不含 sb= 的，避免重复追加
    def _patch(m):
        nonlocal changed
        prefix, attr, val = m.group(1), m.group(2), m.group(3)
        if "sb=" in val:
            return m.group(0)
        sep = "&" if "?" in val else "?"
        new_val = val + sep + "sb=" + sb
        changed += 1
        return '%s %s="%s"' % (prefix, attr, new_val)
    # 匹配 src= 与 href= 属性（带双引号），限定在 <script>/<link>/<img>/<source> 上下文
    # 注意：属性名 (src|href) 必须在捕获组内保留，不能放在组外（否则替换后属性名丢失）
    new = re.sub(r'(<(?:script|link|img|source)[^>]*?)\s(src|href)="([^"]+)"', _patch, txt)
    if new != txt:
        with open(fp, "wb") as fh:
            fh.write(new.encode("utf-8"))
    print(f"  ✅ index.html 子资源追加 sb=token: {changed} 处")


def _bump_sw_cache(tmp_www, remote_cache_version=0):
    """sw.js 缓存版本取 max(本地, 线上沙箱)+1，保证 SW 更新后清掉旧缓存。"""
    fp = os.path.join(tmp_www, "sw.js")
    if not os.path.exists(fp):
        return None
    sw = open(fp, "rb").read().decode("utf-8")
    m = re.search(r"CACHE_VERSION = (\d+)", sw)

    if not m:
        return None
    nxt = max(int(m.group(1)), int(remote_cache_version or 0)) + 1
    sw = sw.replace(m.group(0), f"CACHE_VERSION = {nxt}", 1)
    with open(fp, "wb") as fh:
        fh.write(sw.encode("utf-8"))
    print(f"  ✅ sw.js CACHE_VERSION -> {nxt}（本地 {m.group(1)}, 线上沙箱 {remote_cache_version}）")
    return nxt


def _build_zip(tmp_www, vc):
    # 守卫：沙箱桥必须进包，否则 APK 内 WebView 跨源请求将拿不到 ?sb=<token>，沙箱站点会 403
    if not os.path.exists(os.path.join(tmp_www, BRIDGE_NAME)):
        sys.exit(f"❌ 构建目录缺少 {BRIDGE_NAME}，拒绝打包")
    zip_name = f"web-{vc}-sandbox.zip"
    os.makedirs(RELEASES_DIR, exist_ok=True)
    zip_path = os.path.join(RELEASES_DIR, zip_name)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(tmp_www):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ZIP_SKIP_DIRS]
            for f in files:
                if f.startswith(".") or f in SKIP_NAMES:
                    continue
                full = os.path.join(root, f)
                rel = os.path.relpath(full, tmp_www).replace("\\", "/")
                if os.path.splitext(f)[1].lower() in ZIP_SKIP_EXTS or rel.endswith(".wasm"):
                    continue
                zf.write(full, rel)
    size = os.path.getsize(zip_path)
    md5 = hashlib.md5(open(zip_path, "rb").read()).hexdigest()
    print(f"  ✅ 已生成 {zip_name} ({size / 1024:.0f} KB, md5={md5[:8]}…)")
    return zip_path, zip_name, size, md5


def _sftp_put_verify(sftp, local, remote):
    _assert_target(remote)
    sftp.put(local, remote)
    rs, ls = sftp.stat(remote).st_size, os.path.getsize(local)
    if rs != ls:
        raise IOError(f"上传不完整: {remote} 远端 {rs} != 本地 {ls} bytes")
    print(f"  ✅ 已上传并校验一致 ({ls} bytes) -> {remote}")


def _read_remote_text(sftp, remote, default=None):
    try:
        with sftp.open(remote, "rb") as f:
            return f.read().decode("utf-8")
    except Exception:
        return default


def _http_get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    resp = urllib.request.urlopen(req, timeout=timeout)
    return resp.read(), resp


def _with_token(url):
    return url + ("&" if "?" in url else "?") + f"sb={SANDBOX_TOKEN}"



def _remote_md5(client, path: str) -> str:
    out, _ = run(client, f"md5sum {path} 2>/dev/null | cut -d' ' -f1", timeout=30)
    return (out or "").strip()


def _ensure_sandbox_api_env(client, sftp, sync_env: bool = False) -> bool:
    """检查沙箱 .env 是否具备语义搜索所需配置；sync_env=True 时从生产 .env 补齐。"""
    out, _ = run(client, f"sudo cat {SANDBOX_API_DIR}/.env 2>/dev/null || true", timeout=30)
    present = set()
    for line in out.splitlines():
        m = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=", line)
        if m:
            present.add(m.group(1))

    missing = [k for k in API_REQUIRED_ENV if k not in present]
    if not missing:
        return True

    print(f"  ⚠️ 沙箱 .env 缺少: {', '.join(missing)}")
    if not sync_env:
        print("     → 语义搜索会静默降级成关键词搜索。加 --sync-env 自动从生产 .env 补齐。")
        return False

    # 用占位符拼脚本，避免 f-string 里大量花括号转义
    script_tpl = """import re, shutil
PROD = "__PROD__"
DEV = "__DEV__"
PREFIXES = tuple(__PREFIXES__)
EXACT = set(__EXACT__)


def key_of(line):
    m = re.match(r"\\s*(?:export\\s+)?([A-Za-z_][A-Za-z0-9_]*)=", line)
    return m.group(1) if m else None


prod = open(PROD, encoding="utf-8").read().splitlines()
dev = open(DEV, encoding="utf-8").read()
have = {key_of(l) for l in dev.splitlines()} - {None}
add = [l for l in prod
       if key_of(l) and (key_of(l).startswith(PREFIXES) or key_of(l) in EXACT)
       and key_of(l) not in have]
if add:
    shutil.copy(DEV, DEV + ".bak")
    with open(DEV, "a", encoding="utf-8") as f:
        f.write("\\n# ===== 语义搜索所需（deploy_sandbox 自动补齐）=====\\n")
        f.write("\\n".join(add) + "\\n")
print(",".join(key_of(x) for x in add) if add else "NONE")
"""
    script = (script_tpl
              .replace("__PROD__", f"{PROD_API_DIR}/.env")
              .replace("__DEV__", f"{SANDBOX_API_DIR}/.env")
              .replace("__PREFIXES__", repr(API_ENV_PREFIXES))
              .replace("__EXACT__", repr(API_ENV_EXACT)))

    tmp_local = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8")
    tmp_local.write(script)
    tmp_local.close()
    remote_tmp = "/tmp/_br_sandbox_env_sync.py"
    try:
        sftp.put(tmp_local.name, remote_tmp)
        out, err = run(client, f"sudo python3 {remote_tmp}", timeout=60)
        run(client, f"rm -f {remote_tmp}", timeout=30)
    finally:
        try:
            os.unlink(tmp_local.name)
        except OSError:
            pass

    if err and "Traceback" in err:
        print(f"  ❌ 补齐 .env 失败: {err[:300]}")
        return False
    print(f"  ✅ 已从生产 .env 补齐: {out or '(无)'}")
    return True


def _rollback_sandbox_api(client):
    print("  ↩️ 回滚沙箱 API 到同步前的文件...")
    for name in local_api_files():
        remote = f"{SANDBOX_API_DIR}/{name}"
        run(client, f"if [ -f {remote}.bak.deploy ]; then cp -f {remote}.bak.deploy {remote}; fi", timeout=30)
    run(client, f"sudo systemctl restart {SANDBOX_API_SERVICE}", timeout=90)


def sync_sandbox_api(client, sftp, dry_run: bool = False, sync_env: bool = False) -> bool:
    """把 server/ 的运行期模块同步到沙箱 API（/home/ubuntu/dev）并重启 br-api-dev。

    为什么需要：沙箱前端 dev.breezeradio.com.cn 的 /api/ 指向 :8101 的独立实例，
    它的代码不在 /var/www/breezeradio-dev 里，而是 /home/ubuntu/dev。之前没人同步，
    前端一升级、后端还停在旧版本，语义搜索就静默降级（HTTP 200 但结果为空）。
    """
    print(f"\n🧩 同步沙箱 API（{SANDBOX_API_DIR} → 服务 {SANDBOX_API_SERVICE} :{SANDBOX_API_PORT}）...")

    # 目标必须是沙箱：先确认启动器存在，再走路径守卫
    out, _ = run(client, f"test -f {SANDBOX_API_DIR}/dev_serve_api.py && echo OK || echo MISSING", timeout=30)
    if "OK" not in out:
        print(f"  ❌ 找不到 {SANDBOX_API_DIR}/dev_serve_api.py，拒绝同步（防止写错目录）")
        return False
    _assert_sandbox_api_target(f"{SANDBOX_API_DIR}/api_server.py")

    env_ok = _ensure_sandbox_api_env(client, sftp, sync_env=sync_env)

    files = local_api_files()
    print(f"  待同步 {len(files)} 个 .py（server/ 顶层全量，dev/.env 不动）")

    changed, failed = [], []
    for name in files:
        local = os.path.join(LOCAL_DIR, "server", name)
        remote = f"{SANDBOX_API_DIR}/{name}"
        _assert_sandbox_api_target(remote)

        if not os.path.exists(local):
            failed.append(f"{name}(本地缺失)")
            continue

        with open(local, "rb") as f:
            local_md5 = hashlib.md5(f.read()).hexdigest()
        if local_md5 == _remote_md5(client, remote):
            print(f"  = {name} 未变化")
            continue

        if dry_run:
            print(f"  ⤴ {name} 需要更新（dry-run 不上传）")
            changed.append(name)
            continue

        run(client, f"cp -f {remote} {remote}.bak.deploy 2>/dev/null || true", timeout=30)
        sftp.put(local, remote + ".tmp")
        run(client, f"mv -f {remote}.tmp {remote}", timeout=30)
        if _remote_md5(client, remote) != local_md5:
            failed.append(f"{name}(MD5 不符)")
        else:
            print(f"  ✅ {name} 已更新")
            changed.append(name)

    if dry_run:
        print(f"  🔍 dry-run：{len(changed)} 个文件待更新，未重启服务")
        return True

    if failed:
        print(f"  ❌ 同步失败: {', '.join(failed)}")
        return False

    if not (changed or sync_env):
        print("  无需更新，跳过重启")
        return env_ok

    run(client, f"sudo systemctl restart {SANDBOX_API_SERVICE}", timeout=120)
    time.sleep(6)

    out, _ = run(client, f"systemctl is-active {SANDBOX_API_SERVICE}", timeout=30)
    if "active" not in out:
        print(f"  ❌ {SANDBOX_API_SERVICE} 未启动: {out}")
        _rollback_sandbox_api(client)
        return False
    print(f"  ✅ {SANDBOX_API_SERVICE} active")

    out, _ = run(client,
                 f"curl -s -o /dev/null -w '%{{http_code}}' -m 10 "
                 f"http://127.0.0.1:{SANDBOX_API_PORT}/api/v1/ping",
                 timeout=30)
    if "200" not in out:
        print(f"  ❌ 沙箱 API 健康检查失败（HTTP {out}）")
        _rollback_sandbox_api(client)
        return False
    print(f"  ✅ :{SANDBOX_API_PORT} /api/v1/ping 200")

    # 本次事故的直接防线：模块能 import 才有语义搜索
    out, err = run(client,
                   f"cd {SANDBOX_API_DIR} && python3 -c 'import semantic_search; print(\"IMPORT_OK\")' 2>&1",
                   timeout=120)
    if "IMPORT_OK" not in out:
        print(f"  ❌ semantic_search 导入失败（会静默降级成关键词搜索）:\n     {(out or err)[:300]}")
        _rollback_sandbox_api(client)
        return False
    print("  ✅ semantic_search 导入正常")

    return env_ok


def main(dry_run=False, skip_health=False, skip_api=False, sync_env=False, min_apk_code=0):
    print("=" * 78)
    print(f"沙箱热更（目标：{SANDBOX_DOMAIN}）—— 生产 {PROD_HOST} 不在本脚本作用域内")
    print("=" * 78)

    vc, vn = _read_version()
    mv, mc = _local_index_meta()
    print(f"📦 本地版本: {vn} (code={vc}) / index.html meta: {mv}/{mc}")
    if mc != str(vc) or mv != vn:
        sys.exit(f"❌ 本地 index.html meta 与 version.properties 不一致（{mv}/{mc} vs {vn}/{vc}）")

    # 1483 回归护栏：任何分支覆盖后，24 语种磁贴与六个必含项都必须仍在。
    lang_guard = subprocess.run(
        ["node", os.path.join(LOCAL_DIR, "scripts", "check_explore_lang_tiles.mjs")],
        cwd=LOCAL_DIR,
    )
    if lang_guard.returncode != 0:
        sys.exit("❌ 探索页 24 语种回归检查失败，中止沙箱部署")

    tmp_root = tempfile.mkdtemp(prefix="br-sandbox-")
    tmp_www = os.path.join(tmp_root, "www")
    try:
        print("\n🧱 构建沙箱前端（临时目录，不改动仓库工作区）...")
        _copytree_sandbox(WWW_DIR, tmp_www)
        _swap_sandbox_icon(tmp_www)
        _rewrite_domain(tmp_www)
        _rewrite_apk_name(tmp_www)
        _inject_bridge(tmp_www, vn)
        _inject_sb_token(tmp_www)

        # dry-run 也建立只读连接：需要线上沙箱的 sw.js 版本号与 sandbox-bridge.js
        client = get_ssh_client()
        sftp = client.open_sftp()
        sw_txt = _read_remote_text(sftp, f"{REMOTE_DIR}/sw.js", "") or ""
        # \s* 容差：线上 sw.js 自 1303 起是 minify 产物（CACHE_VERSION=123 无空格）
        m = re.search(r"CACHE_VERSION\s*=\s*(\d+)", sw_txt)
        _bump_sw_cache(tmp_www, int(m.group(1)) if m else 0)

        # 沙箱桥：从服务器取回原样使用（仓库里没有该文件，也不该有）
        bridge_local = os.path.join(tmp_www, BRIDGE_NAME)
        try:
            sftp.get(f"{REMOTE_DIR}/{BRIDGE_NAME}", bridge_local)
            print(f"  ✅ 已取回沙箱桥 {BRIDGE_NAME} ({os.path.getsize(bridge_local)} bytes)")
        except Exception as e:
            sftp.close()
            client.close()
            sys.exit(f"❌ 无法取回 {REMOTE_DIR}/{BRIDGE_NAME}: {e}")

        # minify 必须在取回沙箱桥之后：bridge 也要压缩；在 _build_zip 之前：
        # 任何 minify 失败都 fail-fast 中止（见 scripts/minify_www.py），不发半 minify 的包
        print("  🔻 minify 构建目录（JS+CSS，esbuild）...")
        minify_build_dir(tmp_www)

        zip_path, zip_name, zip_size, zip_md5 = _build_zip(tmp_www, vc)

        # 沙箱 API 必须先于前端就位：否则新前端调用语义搜索时，后端还是旧代码，
        # 会静默降级成关键词搜索（HTTP 200 但结果为空），现象就是「大白话搜索失效」。
        if skip_api:
            print("\n⏭️  已跳过沙箱 API 同步（--skip-api）")
        else:
            sync_sandbox_api(client, sftp, dry_run=dry_run, sync_env=(sync_env and not dry_run))

        if dry_run:
            print(f"\n🔍 dry-run：构建完成，远端零写入（仅只读读取 sw.js 与 bridge），包留在 {zip_path}")
            sftp.close()
            client.close()
            return

        remote_ver = f"{REMOTE_DIR}/app-version.json"
        print("\n🔎 读取线上沙箱 app-version.json（回滚备份 + 继承 APK 字段）...")
        backup_text = _read_remote_text(sftp, remote_ver)
        if not backup_text:
            sftp.close()
            client.close()
            sys.exit(f"❌ 无法读取 {remote_ver}；回滚备份必须来自线上原文，拒绝继续")
        backup = json.loads(backup_text)
        print(f"  ✅ 线上原文: v{backup.get('versionName')} code={backup.get('versionCode')} "
              f"apk={backup.get('apkUrl')}")

        if not skip_api:
            # 上面 dry_run=False 已实际同步过；这里再确认一次结果，失败就中止，不动前端
            out, _ = run(client, f"systemctl is-active {SANDBOX_API_SERVICE}", timeout=30)
            if "active" not in out:
                sys.exit(f"❌ {SANDBOX_API_SERVICE} 未运行，已中止部署（前端未改动）")

        rollback_needed = False
        try:
            run(client, f"mkdir -p {REMOTE_WEB_UPDATES}; ls -d {REMOTE_WEB_UPDATES}")

            print("\n⬆️ 上传沙箱热更包 ...")
            _sftp_put_verify(sftp, zip_path, f"{REMOTE_WEB_UPDATES}/{zip_name}")

            print("\n🗂️ 同步沙箱站点根目录资源（按 MD5 增量，不删除远端沙箱专属文件）...")
            sync_root_assets(client, sftp, tmp_www, REMOTE_DIR)

            # 2026-11-25 修复：本版是否「强制装包」只由「本次是否含原生改动」决定
            # （= 是否显式传 --min-apk-code），**不再继承上一版的 minApkCode**。
            # 旧逻辑 _prev_min=backup.minApkCode 会把上一版（如 1763）的强制态
            # 传染给纯前端版（如 1766），导致纯前端版误写 minApkCode>0 + zipUrl=null，
            # 让用户白装旧包、拿不到本版热更修复（2026-11-25 1766 实锤）。
            # 本版强制装包 = 显式传值；否则归 0（热更态）。
            _prev_min = int(backup.get("minApkCode", 0) or 0)
            _force_min = int(min_apk_code or 0)
            no_zip = _force_min > 0
            vinfo = {"versionCode": vc, "versionName": vn, "minApkCode": _force_min}
            for k in ("apkUrl", "apkSize", "apkCode", "iosStoreUrl"):
                if k in backup:
                    vinfo[k] = backup[k]
            vinfo.setdefault("apkUrl", f"/{APK_NAME}")
            vinfo.setdefault("apkSize", 0)
            vinfo.setdefault("apkCode", vc)
            if no_zip:
                vinfo["zipUrl"] = None
                print(f"  📭 强制装包版（minApkCode={_force_min}）：清单不声明热更包 zipUrl")
            else:
                vinfo["zipUrl"] = f"/web-updates/{zip_name}?h={zip_md5[:8]}"
                vinfo["zipSize"] = zip_size
                vinfo["zipMd5"] = zip_md5

            print("\n📤 写入沙箱 app-version.json ...")
            tmp_ver = os.path.join(tempfile.gettempdir(), "br-app-version-sandbox.json")
            with open(tmp_ver, "w", encoding="utf-8") as f:
                json.dump(vinfo, f, ensure_ascii=False, separators=(",", ":"))
            try:
                _sftp_put_verify(sftp, tmp_ver, remote_ver)
            except Exception:
                rollback_needed = True
                raise
        except Exception as e:
            if rollback_needed:
                print("\n❌ 部署失败，回滚沙箱 app-version.json ...")
                rb = os.path.join(tempfile.gettempdir(), "br-app-version-sandbox-rollback.json")
                with open(rb, "w", encoding="utf-8", newline="") as f:
                    f.write(backup_text)
                sftp.put(rb, remote_ver)
                print("  🔙 已用线上原文回滚")
            sys.exit(f"❌ 部署失败: {e}")
        finally:
            sftp.close()
            client.close()

        if skip_health:
            print(f"\n✅ 沙箱热更完成（已跳过健康检查）: {vn} (code={vc})")
            return

        # ── 健康检查（全部带沙箱 token）──────────────────────────────
        print("\n🩺 沙箱健康检查 ...")
        ok = True
        online = {}
        try:
            url = _with_token(f"{BASE_URL}/app-version.json?_={int(time.time() * 1000)}")
            online = json.loads(_http_get(url)[0].decode("utf-8"))
            _min_online = int(online.get("minApkCode", 0) or 0)
            if _min_online > 0:
                # 强制装包版：期望清单里没有 zip（zipUrl=null），不能拿 zipMd5 比对
                hit = online.get("versionCode") == vc and online.get("zipUrl") in (None, "")
            else:
                hit = online.get("versionCode") == vc and online.get("zipMd5") == zip_md5
            print(f"  app-version.json: v{online.get('versionName')} code={online.get('versionCode')} "
                  f"minApkCode={_min_online} zipUrl={online.get('zipUrl')} "
                  f"{'一致 ✅' if hit else '❌ 不一致'}")
            ok &= hit
        except Exception as e:
            print(f"  ❌ 清单检查失败: {e}")
            ok = False

        if int(online.get("minApkCode", 0) or 0) > 0:
            print("  📭 本版必须装 APK（minApkCode>0）：清单未声明 zip，跳过热更包下载检查")
        else:
            try:
                zu = online.get("zipUrl") or f"/web-updates/{zip_name}"
                data, resp = _http_get(_with_token(BASE_URL + zu), timeout=60)
                omd5 = hashlib.md5(data).hexdigest()
                hit = omd5 == zip_md5 and len(data) == zip_size
                print(f"  热更包可下载: HTTP {resp.status}, size={len(data)}/{zip_size}, "
                      f"md5={omd5[:8]}…/{zip_md5[:8]}…  {'一致 ✅' if hit else '❌ 不一致'}")
                ok &= hit
            except Exception as e:
                print(f"  ❌ 热更包下载检查失败: {e}")
                ok = False

        try:
            html_url = _with_token(f"{BASE_URL}/index.html?_={int(time.time() * 1000)}")
            h = _http_get(html_url)[0].decode("utf-8", "replace")
            mv2 = re.search(r'<meta name="version" content="([^"]+)"', h)
            mc2 = re.search(r'<meta name="app-version-code" content="(\d+)"', h)
            meta_ok = bool(mv2 and mv2.group(1) == vn and mc2 and int(mc2.group(1)) == vc)
            bridge_ok = bool(re.search(rf'<script\b[^>]*\bsrc="{re.escape(BRIDGE_NAME)}\?v=', h))
            print(f"  index.html: meta={mv2.group(1) if mv2 else '?'}/{mc2.group(1) if mc2 else '?'}"
                  f"  {'一致 ✅' if meta_ok else '❌ 不一致'}；沙箱桥引用 {'在 ✅' if bridge_ok else '缺失 ❌'}")
            ok &= meta_ok and bridge_ok
        except Exception as e:
            print(f"  ❌ index.html 检查失败: {e}")
            ok = False

        try:
            c2 = get_ssh_client()
            out, _ = run(c2, f"ls -l {REMOTE_DIR}/{BRIDGE_NAME} {REMOTE_DIR}/{APK_NAME} "
                             f"{REMOTE_DIR}/vip-proofs 2>&1 | head -5")
            print(f"  沙箱专属文件仍在:\n    " + "\n    ".join(out.splitlines()))
            c2.close()
        except Exception as e:
            print(f"  ⚠️ 沙箱专属文件检查失败: {e}")

        if ok:
            print(f"\n✅ 沙箱部署完成: {vn} (code={vc})")
            print(f"   访问: {BASE_URL}/?sb={SANDBOX_TOKEN}")
        else:
            print(f"\n⚠️ 沙箱包已上传，但部分健康检查未通过，请手动核实")
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="把当前前端热更到沙箱 dev.breezeradio.com.cn")
    ap.add_argument("--dry-run", action="store_true", help="只构建并打印计划，不写服务器")
    ap.add_argument("--skip-health", action="store_true", help="跳过部署后健康检查")
    ap.add_argument("--skip-api", action="store_true",
                    help="不同步沙箱 API（只在确认后端无需变更时用）")
    ap.add_argument("--sync-env", action="store_true",
                    help="沙箱 .env 缺语义搜索配置时，自动从生产 .env 补齐")
    ap.add_argument("--min-apk-code", type=int, default=0,
                    help="本版含原生改动时传本版 code：站点同步阶段就写 minApkCode 且不声明 zipUrl，"
                         "避免先发纯热更清单造成自动热更（须与 build_sandbox_apk.py --min-apk-code 同值）")
    args = ap.parse_args()
    main(dry_run=args.dry_run, skip_health=args.skip_health,
         skip_api=args.skip_api, sync_env=args.sync_env,
         min_apk_code=args.min_apk_code)
