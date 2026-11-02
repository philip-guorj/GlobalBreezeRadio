#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
install_asc_profile.py — 安装 ASC 网页版下载的 App Store 分发描述文件到本机
背景：本机 Xcode 无 Apple 账号，build_ipa.sh 的 automatic 签名不可用；
证书轮转后需在 ASC 网页版（Certificates, Identifiers & Profiles → Profiles）
新建绑定新证书的 App Store 描述文件并下载 .mobileprovision，然后跑本脚本一次：
    python3 scripts/install_asc_profile.py <下载的.mobileprovision> [AppIDName 默认 BreezeRadio]
步骤：
  1) 校验：AppIDName 匹配、无设备列表（非 AdHoc/开发）、未过期
  2) 打印描述文件 pin 的证书 SHA1，以及钥匙串里是否有对应 "Apple Distribution" 身份
  3) 安装到两个 profile 仓库（文件名 = <UUID>.mobileprovision）
"""
import datetime
import glob
import os
import plistlib
import re
import shutil
import subprocess
import sys

def decode_profile(path):
    out = path + ".xml"
    subprocess.run(["security", "cms", "-D", "-i", path, "-o", out], check=True)
    with open(out, "rb") as f:
        return plistlib.load(f), out

def keychain_distribution_identities():
    """返回 {sha1小写: 显示名}"""
    out = subprocess.run(["security", "find-identity", "-v", "-p", "codesigning"],
                         capture_output=True, text=True).stdout
    res = {}
    for m in re.finditer(r'^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"', out, re.M):
        sha1, name = m.group(1).lower(), m.group(2)
        if "Apple Distribution" in name:
            res[sha1] = name
    return res

def cert_sha1s(profile):
    import hashlib, tempfile
    ids = keychain_distribution_identities()
    for der in profile.get("DeveloperCertificates") or []:
        b = bytes(der)
        with tempfile.NamedTemporaryFile(delete=False) as t:
            t.write(b); tmp = t.name
        out = subprocess.run(["openssl", "x509", "-inform", "DER", "-in", tmp,
                              "-noout", "-fingerprint", "-sha1"],
                             capture_output=True, text=True).stdout
        os.unlink(tmp)
        sha1 = out.split("=")[-1].strip().replace(":", "").lower()
        yield sha1, ids.get(sha1)

def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    expect = sys.argv[2] if len(sys.argv) > 2 else "BreezeRadio"
    d, xml = decode_profile(src)
    os.unlink(xml)

    print(f"名称: {d.get('Name')}\nAppIDName: {d.get('AppIDName')}\n过期: {d.get('ExpirationDate')}")
    if d.get("AppIDName") != expect:
        sys.exit(f"❌ AppIDName={d.get('AppIDName')} 与期望 {expect} 不符，停止安装")
    if "ProvisionedDevices" in d or d.get("ProvisionedDevices"):
        sys.exit("❌ 这是 AdHoc/开发描述文件（含设备列表），不是 App Store 分发描述文件")
    exp = d.get("ExpirationDate")
    if hasattr(exp, "isoformat") and exp <= datetime.datetime.utcnow():
        sys.exit("❌ 描述文件已过期")

    pins = list(cert_sha1s(d))
    print(f"pin 的证书: {[(s, n) for s, n in pins]}")
    missing = [s for s, n in pins if not n]
    if missing:
        print("⚠️ 钥匙串缺对应 Apple Distribution 身份（先导入证书，或用 build_ipa.sh 时其它已 pin 的 profile 仍可用）")

    stores = [os.path.expanduser("~/Library/MobileDevice/Provisioning Profiles"),
              os.path.expanduser("~/Library/Developer/Xcode/UserData/Provisioning Profiles")]
    uuid = d.get("UUID") or "unknown"
    for store in stores:
        os.makedirs(store, exist_ok=True)
        dst = os.path.join(store, f"{uuid}.mobileprovision")
        if os.path.normpath(src) == os.path.normpath(dst):
            print(f"⏭️  已在该仓库: {dst}")
            continue
        shutil.copyfile(src, dst)
        print(f"✅ 已安装 → {dst}")
    print("完成。build_ipa.sh 的签名回退（scripts/asc_profile_sign.py）会自动选用它。")

if __name__ == "__main__":
    main()
