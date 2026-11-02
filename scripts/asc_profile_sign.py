#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
asc_profile_sign.py — build_ipa.sh 的 store 签名回退（本机 Xcode 无账号 / automatic 签名不可用）
用法：
    python3 scripts/asc_profile_sign.py <App.xcarchive> <输出 ipa 目录>
行为：
  1) 扫描本机两个 profile 仓库，挑出 BreezeRadio 的 App Store 描述文件
     （AppIDName=BreezeRadio、无设备列表、未过期），取 ExpirationDate 最新者；
  2) 该 profile pin 的证书（DeveloperCertificates 的 SHA1）必须在钥匙串里有
     "Apple Distribution" 身份，否则报错退出（提示导入证书或在 ASC 网页版建新 profile）；
  3) 移除 Entitlements 里的 com.apple.developer.media-device-discovery-extension
     （主 app 无对应扩展 target，留着会被 ASC 判 90926），重签 frameworks + App.app，
     嵌入 profile 后 zip 成 <输出目录>/BreezeRadio-<版本>-<build号>.ipa。
退出码：0 成功 / 2 无可用 profile 或证书 / 3 签名失败
"""
import datetime
import glob
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

APP_ID_NAME = "BreezeRadio"
STRIP_ENTITLEMENT = "com.apple.developer.media-device-discovery-extension"
STORES = [os.path.expanduser("~/Library/MobileDevice/Provisioning Profiles"),
          os.path.expanduser("~/Library/Developer/Xcode/UserData/Provisioning Profiles")]

def decode(f):
    out = f + ".xml"
    subprocess.run(["security", "cms", "-D", "-i", f, "-o", out], check=True)
    with open(out, "rb") as fh:
        d = plistlib.load(fh)
    os.unlink(out)
    return d

def cert_sha1s(profile):
    ids = keychain_distribution_identities()
    for der in profile.get("DeveloperCertificates") or []:
        with tempfile.NamedTemporaryFile(delete=False) as t:
            t.write(bytes(der)); tmp = t.name
        out = subprocess.run(["openssl", "x509", "-inform", "DER", "-in", tmp,
                              "-noout", "-fingerprint", "-sha1"],
                             capture_output=True, text=True).stdout
        os.unlink(tmp)
        sha1 = out.split("=")[-1].strip().replace(":", "").lower()
        if sha1 in ids:
            yield sha1

def keychain_distribution_identities():
    out = subprocess.run(["security", "find-identity", "-v", "-p", "codesigning"],
                         capture_output=True, text=True).stdout
    res = {}
    for m in re.finditer(r'^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"', out, re.M):
        if "Apple Distribution" in m.group(2):
            res[m.group(1).lower()] = m.group(2)
    return res

def pick_profile():
    cands = {}
    for store in STORES:
        for f in glob.glob(os.path.join(store, "*.mobileprovision")):
            try:
                d = decode(f)
            except Exception:
                continue
            if d.get("AppIDName") != APP_ID_NAME or d.get("ProvisionedDevices"):
                continue
            exp = d.get("ExpirationDate")
            if hasattr(exp, "isoformat") and exp <= datetime.datetime.utcnow():
                continue
            cands[os.path.basename(f)] = (exp, d.get("CreationDate"), f, d)
    if not cands:
        return None
    _, _, f, d = sorted(cands.values(), key=lambda t: (t[0], t[1]), reverse=True)[0]
    return f, d

def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    archive, outdir = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    app = os.path.join(archive, "Products", "Applications", "App.app")
    if not os.path.isdir(app):
        sys.exit(f"❌ 找不到 {app}（先跑 xcodebuild archive）")

    picked = pick_profile()
    if not picked:
        sys.exit("❌ 本机没有可用的 BreezeRadio App Store 描述文件（未过期且无设备列表）\n"
                 "   到 ASC 网页版新建/重新下载一个，跑 scripts/install_asc_profile.py 安装后重试")
    prof_file, prof = picked
    pinned = list(cert_sha1s(prof))
    if not pinned:
        sys.exit(f"❌ profile {os.path.basename(prof_file)} pin 的证书都不在钥匙串里\n"
                 "   先导入对应 Apple Distribution 证书（或等 ASC 网页版建新 profile）")
    cert = pinned[0]
    print(f"📋 profile: {prof.get('Name')} ({os.path.basename(prof_file)})  过期 {prof.get('ExpirationDate')}")
    print(f"🔏 签名身份: {cert} {keychain_distribution_identities().get(cert, '')}")

    # 版本信息（用于 ipa 文件名）
    with open(os.path.join(app, "Info.plist"), "rb") as f:
        info = plistlib.load(f)
    ver, code = info.get("CFBundleShortVersionString", "?"), info.get("CFBundleVersion", "?")

    # 在临时目录签名，保持 archive 原样
    stage = tempfile.mkdtemp(prefix="bresign_")
    payload = os.path.join(stage, "Payload")
    os.makedirs(payload)
    appc = os.path.join(payload, "App.app")
    shutil.copytree(app, appc, symlinks=False)

    shutil.copyfile(prof_file, os.path.join(appc, "embedded.mobileprovision"))
    ent = {k: v for k, v in (prof.get("Entitlements") or {}).items() if k != STRIP_ENTITLEMENT}
    ent_path = os.path.join(stage, "entitlements.plist")
    with open(ent_path, "wb") as f:
        plistlib.dump(ent, f)
    print(f"📝 已剥离 {STRIP_ENTITLEMENT}（主 app 无扩展 target）")

    fwdirs = sorted(glob.glob(os.path.join(appc, "Frameworks", "*.framework")))
    if not fwdirs:
        print("⚠️ 未找到 Frameworks（静态打包时正常）")
    for fw in fwdirs:
        r = subprocess.run(["codesign", "--force", "-s", cert, "--timestamp",
                            "--options", "runtime", fw])
        if r.returncode:
            sys.exit("❌ framework 签名失败")
    r = subprocess.run(["codesign", "--force", "-s", cert, "--timestamp",
                        "--options", "runtime", "--entitlements", ent_path, appc])
    if r.returncode:
        sys.exit("❌ App.app 签名失败")
    r = subprocess.run(["codesign", "--verify", "--deep", "--strict", appc],
                       capture_output=True)
    if r.returncode:
        sys.exit("❌ 签名自校验失败: " + r.stderr.decode()[:500])

    os.makedirs(outdir, exist_ok=True)
    ipa = os.path.join(outdir, f"BreezeRadio-{ver}-{code}.ipa")
    if os.path.exists(ipa):
        os.unlink(ipa)
    r = subprocess.run(["zip", "-q", "-r", "-X", ipa, "Payload"], cwd=stage)
    if r.returncode:
        sys.exit("❌ zip 失败")
    shutil.rmtree(stage)
    print(f"✅ {ipa} ({os.path.getsize(ipa):,} bytes)  证书 {cert[:8]}… + profile {os.path.basename(prof_file)}")

if __name__ == "__main__":
    main()
