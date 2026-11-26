#!/usr/bin/env node
/**
 * minify_www.mjs — 对构建目录（临时目录）内的 .js/.css 全量原地 minify，供部署脚本调用。
 *
 * 安全设计（与 docs 中的审计结论对应）：
 *  - 只用 esbuild transform（单文件 minify），不 bundle、不做跨文件改名：
 *    所有前端脚本都是全局 <script>（非 ES module），顶层名字在 transform 模式下
 *    保持原样，跨文件 window.x / 全局函数引用安全。
 *  - 仓库 www/ 源文件是唯一真源，永不被本脚本改动；只在部署脚本的临时构建目录上运行。
 *  - index.html 不在处理范围（小、QA 需读版本号）；sw.js / sandbox-bridge.js 按普通脚本压缩。
 *  - 已 grep 审计：www/ 内无 eval( / new Function / document.write（仅 station-media.js
 *    一处注释），hls.js 为已压缩 UMD 库，二次 minify 只省零星字节，无语义风险。
 *  - fail-fast：任一文件失败则收集全部错误后 exit(1)；调用方（部署脚本）必须中止部署，
 *    不能发半 minify 的包。
 *
 * 用法: node scripts/minify_www.mjs <build_dir>
 */
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

// 与部署脚本 ZIP_SKIP_DIRS 一致：on-device AI 大资源不随前端分发
// vendor：第三方 wasm glue（ort-wasm-simd-threaded.jsep.mjs）。
//   压缩只省 3 字节，但 esbuild 重写换行/空格后与沙箱站点已有的原件差 3 字节，
//   会让 build_sandbox_apk 的「内置源必须与站点逐字节一致」预检误报失败；
//   且压缩 wasm glue 本身有破坏运行时加载的风险。故整个 vendor 目录跳过。
const SKIP_DIRS = new Set(["vendor_v2", "learn", "vendor"]);

const root = process.argv[2];
if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error("usage: node scripts/minify_www.mjs <build_dir>");
  process.exit(2);
}

const files = [];
{
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(full);
      } else if (/\.(js|mjs|css)$/i.test(ent.name)) {
        files.push(full);
      }
    }
  };
  walk(root);
}

const errors = [];
const stats = [];
let before = 0;
let after = 0;
for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, "/");
  const buf = fs.readFileSync(file);
  before += buf.length;
  try {
    const isCss = /\.css$/i.test(file);
    const result = await esbuild.transform(buf, {
      loader: isCss ? "css" : "js",
      minify: true,
      // 目标锁 Chrome 79 / Safari 12：esbuild 默认按 esnext 压缩，会把
      // top/right/bottom/left 合并成 `inset:0`（Chrome 87+），老 WebView
      // （Android 9 的 Chrome 79）会整条声明失效 —— 极简页因此打不开。
      // 同时把过新的 JS 语法降级，保证老设备可解析。
      target: ["chrome79", "safari12"],
      sourcefile: rel,
    });
    if (result.errors && result.errors.length) {
      errors.push(`${rel}: ${result.errors.map((e) => e.text).join("; ")}`);
      continue;
    }
    const out = Buffer.from(result.code);
    after += out.length;
    fs.writeFileSync(file, out);
    stats.push({ rel, saved: buf.length - out.length, out: out.length });
  } catch (err) {
    errors.push(`${rel}: ${err.message || err}`);
  }
}

if (errors.length) {
  console.error(`❌ minify 失败 ${errors.length}/${files.length} 个文件（部署必须中止，不能发半 minify 的包）:`);
  for (const e of errors) console.error("   " + e);
  process.exit(1);
}

const top = [...stats].sort((a, b) => b.saved - a.saved).slice(0, 5);
for (const t of top) {
  console.log(`   ⤓ ${t.rel}: 省 ${t.saved} bytes（minify 后 ${t.out} bytes）`);
}
const pct = before > 0 ? ((1 - after / before) * 100).toFixed(1) : "0.0";
console.log(`✅ minify ${files.length} 个文件: ${(before / 1024).toFixed(0)}KB -> ${(after / 1024).toFixed(0)}KB（-${pct}%）`);
