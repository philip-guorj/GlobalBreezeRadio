#!/usr/bin/env node
/**
 * build_apk.mjs — `npm run build:apk` 的跨平台入口。
 *
 * 原 npm script 是一串 shell：
 *     npm run prebuild:android && python build_apk.py && cp .../寰宇听风.apk releases/...
 * 它有三处不跨平台 / 失效：
 *   1) `cp` 在 Windows 的 cmd 里不存在；
 *   2) 写死 `python`（macOS / Linux 常只有 `python3`）；
 *   3) `cp` 的源文件名 `寰宇听风.apk` 与 gradle 实际产物 `寰宇听风-<版本>.apk` 不符。
 *
 * 本脚本用 Node（npm 环境必带）编排：bump 版本 -> python build_apk.py -> 复制产物到 releases/。
 * 版本号一律以 android/version.properties 为准（唯一真源），避免 npm 预展开导致的旧值。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { findPython } from './py.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VER_PROP = path.join(ROOT, 'android/version.properties');
const RELEASE_DIR = path.join(ROOT, 'android/app/build/outputs/apk/release');
const RELEASES = path.join(ROOT, 'releases');

function die(msg) {
  console.error(`\n❌ ${msg}`);
  process.exit(1);
}

function run(cmd, args) {
  console.log(`\n$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
  if (r.error) die(`启动失败: ${cmd}（${r.error.message}）`);
  if (r.status !== 0) die(`${cmd} 退出码 ${r.status}`);
}

function readVersion() {
  const txt = readFileSync(VER_PROP, 'utf8');
  const vc = /versionCode\s*=\s*(\d+)/.exec(txt)?.[1];
  const vn = /versionName\s*=\s*([^\s]+)/.exec(txt)?.[1];
  if (!vc || !vn) die('无法从 android/version.properties 读取版本号');
  return { vc, vn };
}

/** 返回目录下最新的 .apk（按 mtime），无则返回 null。 */
export function newestApk(dir = RELEASE_DIR) {
  if (!existsSync(dir)) return null;
  const apks = readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.apk'))
    .map((f) => path.join(dir, f));
  if (!apks.length) return null;
  return apks.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

function main() {
  const py = findPython();
  if (!py) die('找不到 Python，请安装 python3，或用 BR_PYTHON 指定解释器路径。');
  console.log(`使用 Python: ${py}`);

  // 1) 升版（等价原 prebuild:android）
  run(py, ['scripts/bump_version.py', '--patch']);
  // 2) 构建（同步版本 -> cap sync -> gradle assembleRelease / bundleRelease）
  run(py, ['build_apk.py']);

  // 3) 留档到 releases/（命名沿用目录约定 寰宇听风-<版本>.apk）
  const { vc, vn } = readVersion();
  const apk = newestApk();
  if (!apk) die(`未找到 APK 产物：${RELEASE_DIR}/*.apk`);
  mkdirSync(RELEASES, { recursive: true });
  const dst = path.join(RELEASES, `寰宇听风-${vn}.apk`);
  copyFileSync(apk, dst);
  console.log(`\n✅ 已留档 ${path.relative(ROOT, dst)}  (versionName=${vn}, versionCode=${vc})`);
}

// 仅在作为 CLI 直接运行时执行（被 import 时不跑）
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) main();
