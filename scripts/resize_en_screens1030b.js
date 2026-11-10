"use strict";
// 新增 4 张英文截屏 => 等比 cover 到 1206x2622
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const SRC = "/Volumes/BR-DEV/radio-pwa/docs/截图1030";
const DST = "/Volumes/BR-DEV/radio-pwa/docs/appstore-assets/screenshots/1206x2622";
const W = 1206, H = 2622;

// 源名 -> 目标名 (en-中文名)
const MAP = {
  "微信图片_20261031150102_84_251.png": "en-搜索页.png",
  "微信图片_20261031150104_85_251.png": "en-搜索页-中文版.png",
  "微信图片_20261031150106_86_251.png": "en-欢迎页.png",
  "锁屏播放控制.png":                    "en-锁屏播放控制.png"
};

if (!fs.existsSync(DST)) fs.mkdirSync(DST, { recursive: true });

const toResize = Object.entries(MAP).filter(([src, _]) => fs.existsSync(path.join(SRC, src)));
console.log("待调整的英文截屏:", toResize.length, "张");

let ok = 0, fail = 0;
for (const [src, target] of toResize) {
  const srcP = path.join(SRC, src);
  const dstP = path.join(DST, target);
  try {
    const cmd = `
import sys; from PIL import Image
src, dst, W, H = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert("RGB")
tw, th = im.size
scale = max(W/tw, H/th)
im = im.resize((int(tw*scale)+1, int(th*scale)+1), Image.LANCZOS)
l = (im.size[0]-W)//2; t = (im.size[1]-H)//2
im = im.crop((l, t, l+W, t+H))
im.save(dst, quality=92)
print("ok", dst)
`;
    execFileSync("python3", ["-c", cmd, srcP, dstP, W, H], { stdio: "pipe" });
    fs.statSync(dstP); ok++;
    console.log("OK  ", src, " ->", target);
  } catch (e) {
    fail++;
    console.error("FAIL", src, "->", (e.message||e).toString().slice(0,80));
  }
}
console.log("====", ok, "ok /", fail, "fail");
