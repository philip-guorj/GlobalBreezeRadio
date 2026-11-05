#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""minify_www.py — 部署脚本共享 minify 助手（对临时构建目录全量压缩 .js/.css）。

仓库 www/ 源文件是唯一真源，永不被修改；部署脚本把 www/ 复制进临时构建目录后
调用 minify_build_dir()，再对构建目录打包/同步。

实现细节见 minify_www.mjs（esbuild transform：单文件 minify、不 bundle、不改顶层
名字 → 全局 script 的跨文件引用安全；index.html 不压；sw.js 正常压缩）。

fail-fast：任一文件 minify 失败立即 sys.exit —— 部署脚本必须中止，不能发半
minify 的包。

用法（CLI）:
    python scripts/minify_www.py <build_dir>
"""
import os
import shutil
import subprocess
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_MJS = os.path.join(_HERE, "minify_www.mjs")


def minify_build_dir(build_dir: str) -> None:
    """对 build_dir 下全部 .js/.css 原地 minify（index.html 不动）。失败即中止进程。"""
    node = shutil.which("node")
    if not node:
        sys.exit("❌ 找不到 node，无法 minify（需要 node >= 18 与 npm i esbuild）")
    proc = subprocess.run(
        [node, _MJS, os.path.abspath(build_dir)],
        cwd=os.path.dirname(_HERE),
        capture_output=True,
        text=True,
    )
    if proc.stdout:
        print(proc.stdout, end="")
    if proc.returncode != 0:
        if proc.stderr:
            print(proc.stderr, end="", file=sys.stderr)
        sys.exit(f"❌ minify 失败（exit {proc.returncode}），中止部署，避免发布半 minify 的包")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python scripts/minify_www.py <build_dir>")
    minify_build_dir(sys.argv[1])
