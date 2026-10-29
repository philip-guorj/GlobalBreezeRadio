#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""查 BreezeRadio(com.globalbreeze.radio) 的构建列表与处理状态，确认新上传的 build 是否 VALID。
用法: python scripts/asc_check_breeze_build.py [数量]
复用 asc_build_status.py 的 ES256 JWT 实现（raw R||S）。
"""
import json
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from asc_build_status import build_jwt, _env  # noqa: E402

BUNDLE = "BreezeRadio"
LIMIT = sys.argv[1] if len(sys.argv) > 1 else "15"


def get(token, path):
    req = urllib.request.Request(
        "https://api.appstoreconnect.apple.com" + path,
        headers={"Authorization": "Bearer " + token},
    )
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.loads(r.read().decode())


def main():
    token = build_jwt()
    apps = get(token, "/v1/apps?filter[bundleId]=" + urllib.parse.quote(BUNDLE) + "&fields[apps]=name,bundleId")
    if not apps.get("data"):
        sys.exit("❌ 找不到 bundleId=" + BUNDLE + " 的 App")
    app = apps["data"][0]
    print("App:", app["attributes"]["name"], app["attributes"]["bundleId"], "id=" + app["id"])

    q = ("/v1/builds?filter[app]=" + app["id"] + "&limit=" + LIMIT +
         "&sort=-uploadedDate"
         "&fields[builds]=version,processingState,uploadedDate,expired"
         "&fields[preReleaseVersions]=version")
    d = get(token, q)
    print("%-8s %-10s %-26s %-10s %s" % ("build", "状态", "上传时间", "版本", "过期"))
    for b in d.get("data", []):
        a = b["attributes"]
        pv = b.get("relationships", {}).get("preReleaseVersion", {}).get("data")
        ver = ""
        if pv:
            try:
                ver = get(token, "/v1/preReleaseVersions/" + pv["id"]).get("data", {}).get("attributes", {}).get("version", "")
            except Exception:
                pass
        print("%-8s %-10s %-26s %-10s %s" % (
            a.get("version"), a.get("processingState"), a.get("uploadedDate"), ver, a.get("expired")))


if __name__ == "__main__":
    main()
