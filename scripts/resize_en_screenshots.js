"use strict";
// 英文截屏 = 等比 cover 到 1206x2622，放入 1206x2622/。
// 源：scripts 捕获的 en-capture2/*.png（1125x2436，设备视口）。
// 映射：文件名 -> 1206x2622 下的 en-XX-中文名
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const SRC = "/Users/apple/.hermes/cache/scratch/en-capture2";
const DST = "/Volumes/BR-DEV/radio-pwa/docs/appstore-assets/screenshots/1206x2622";
const W = 1206, H = 2622;

// 源名 -> 目标名 (en-XX-中文名)
const MAP = {
  "01-主页推荐_en.png": "en-01-主页推荐.png",
  "02-推荐热播_en.png": "en-02-推荐热播.png",
  "03-分类入口_en.png": "en-03-分类入口.png",
  "04-收听历史_en.png": "en-04-收听历史.png",
  "05-个人中心_en.png": "en-05-个人中心.png",
  "07-VIP购买页_en.png": "en-07-VIP购买页.png",
  "08-搜索页_en.png": "en-08-搜索页.png",
  "VIP购买推荐_en.png": "en-VIP购买推荐.png",
  "VIP购买页_en.png": "en-VIP购买页.png",
  "分类页面展开_en.png": "en-分类页面展开.png",
  "分类页面折叠_en.png": "en-分类页面折叠.png",
  "我的页面_en.png": "en-我的页面.png",
  "推荐页面展开_en.png": "en-推荐页面展开.png",
  "推荐页面折叠_en.png": "en-推荐页面折叠.png",
  "搜索页-最终_en.png": "en-搜索页-最终.png",
  "收听历史页面_en.png": "en-收听历史页面.png",
  "收藏页面展开1个_en.png": "en-收藏页面展开1个.png",
  "登录页面_en.png": "en-登录页面.png"
};

// 删除旧的重复占位文件
["en-10-Login_1206x2622.png","zh-10-Login_1206x2622.png"].forEach(f => {
  const p = path.join(DST, f);
  if (fs.existsSync(p)) { fs.unlinkSync(p); console.log("delete old dup:", f); }
});

if (!fs.existsSync(SRC)) { console.error("SRC不存在"); process.exit(1); }
if (!fs.existsSync(DST)) { fs.mkdirSync(DST, { recursive: true }); }

const { execFileSync } = require("child_process");

const toResize = Object.entries(MAP).filter(([src,_]) => fs.existsSync(path.join(SRC, src)));
console.log("将调整尺寸的英文截屏:", toResize.length, "张");

let ok = 0, fail = 0;
for (const [src, target] of toResize) {
  const srcP = path.join(SRC, src);
  const dstP = path.join(DST, target);
  try {
    execFileSync("python3", [ "-c", `
import sys; from PIL import Image
src, dst, W, H = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert("RGB")
tw, th = im.size
sx = W / tw; sy = H / th
scale = max(sx, sy)
nw, nh = int(tw*scale)+1, int(th*scale)+1
im = im.resize((nw, nh), Image.LANCZOS)
l = (nw-W)//2; t = (nh-H)//2
im = im.crop((l, t, l+W, t+H))
im.save(dst, quality=92)
print("ok", dst)
`, srcP, dstP, W, H], { stdio: "pipe" });
    fs.statSync(dstP); ok++;
    console.log("OK  ", src, "->", target);
  } catch (e) {
    fail++;
    console.error("FAIL", src, "->", (e.message||e).toString().slice(0,80));
  }
}
console.log("====", ok, "ok /", fail, "fail");
