"use strict";
// 英文截屏 = 等比 cover 到 1206x2622
// 源：docs/截图1030/ 下的英文图
// 目标：docs/appstore-assets/screenshots/1206x2622/ 下 en-*.png
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const SRC = "/Volumes/BR-DEV/radio-pwa/docs/截图1030";
const DST = "/Volumes/BR-DEV/radio-pwa/docs/appstore-assets/screenshots/1206x2622";
const W = 1206, H = 2622;

// 源名 -> 目标名
const MAP = {
  "Go VIP.png":            "en-VIP购买页.png",
  "History.png":           "en-收听历史页面.png",
  "Lock Screen Player.jpg": "en-锁屏NowPlaying.png",
  "Page Category.png":     "en-分类页面展开.png",
  "Page Favoriate.png":    "en-收藏页面展开1个.png",
  "Page Mine.png":         "en-我的页面.png",
  "Page Recommendation.png":"en-推荐页面展开.png",
  "Page Search.png":       "en-搜索页-最终.png"
};

if (!fs.existsSync(DST)) fs.mkdirSync(DST, { recursive: true });

const toResize = Object.entries(MAP).filter(([src, _]) => {
  const p = path.join(SRC, src);
  return fs.existsSync(p);
});
console.log("将调整尺寸的英文截屏:", toResize.length, "张");

let ok = 0, fail = 0;
for (const [src, target] of toResize) {
  const srcP = path.join(SRC, src);
  const dstP = path.join(DST, target);
  try {
    // png 转 png（同目录风格），jpg 源自动转 png
    const ext = path.extname(target);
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
