#!/usr/bin/env node
/**
 * py.mjs — 跨平台 Python 启动器。
 *
 * 背景：npm scripts 里不能写死 `python`：macOS / Linux 往往只有 `python3`（如 macOS 自带
 * /usr/bin/python3 但无 `python`），Windows 反之常见 `python` / `py`。统一改为
 *     node scripts/py.mjs <python脚本> [参数...]
 * 由本脚本探测解释器后转发，退出码原样透传。
 *
 * 可用环境变量 BR_PYTHON 指定解释器（如 BR_PYTHON=python3.11）。
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** 探测可用的 Python 解释器；找不到返回 null。 */
export function findPython() {
  const cands = process.env.BR_PYTHON ? [process.env.BR_PYTHON] : ['python3', 'python'];
  for (const c of cands) {
    const r = spawnSync(c, ['--version'], { stdio: 'ignore' });
    if (!r.error && r.status === 0) return c;
  }
  return null;
}

// 仅在作为 CLI 直接运行时转发（被 import 时不执行）
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.error('用法: node scripts/py.mjs <python脚本> [参数...]');
    process.exit(2);
  }
  const py = findPython();
  if (!py) {
    console.error('❌ 找不到 Python，请安装 python3，或用 BR_PYTHON 指定解释器路径。');
    process.exit(1);
  }
  const r = spawnSync(py, args, { stdio: 'inherit' });
  if (r.error) {
    console.error(`❌ 启动 ${py} 失败: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}
