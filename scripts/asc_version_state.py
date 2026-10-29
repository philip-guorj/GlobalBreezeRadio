#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""查看 BreezeRadio 的 App Store 版本状态（含是否已挂 build / 可否提交）。
用法: python scripts/asc_version_state.py
"""
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from asc_build_status import build_jwt  # noqa: E402

APP_ID = "6823221437"


def get(token, path):
    req = urllib.request.Request(
        "https://api.appstoreconnect.apple.com" + path,
        headers={"Authorization": "Bearer " + token},
    )
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.loads(r.read().decode())


def main():
    token = build_jwt()
    d = get(token, "/v1/apps/%s/appStoreVersions?limit=6&fields[appStoreVersions]="
                  "versionString,appStoreState,platform,createdDate,build" % APP_ID)
    for v in d.get("data", []):
        a = v["attributes"]
        b = v.get("relationships", {}).get("build", {}).get("data")
        print("版本 %-10s 状态 %-28s build=%s  creaated=%s" % (
            a.get("versionString"), a.get("appStoreState"),
            b["id"] if b else "-", a.get("createdDate")))
        if b:
            ba = get(token, "/v1/builds/" + b["id"]).get("data", {})["attributes"]
            print("   └ build %s state=%s" % (ba.get("version"), ba.get("processingState")))


if __name__ == "__main__":
    main()
