#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""检查 / 修复指定文件的行尾，避免 Windows 编辑工具把 LF 写成 CRLF。

用法：
  python scripts/tmp_eol_check.py check <file...>
  python scripts/tmp_eol_check.py fix   <file...>
"""
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def main():
    mode, files = sys.argv[1], sys.argv[2:]
    for p in files:
        with open(p, "rb") as f:
            data = f.read()
        crlf = data.count(b"\r\n")
        lf = data.count(b"\n")
        pure_lf = crlf == 0
        print(f"  {p}: {len(data)}B LF={lf} CRLF={crlf} -> "
              f"{'纯 LF' if pure_lf else ('纯 CRLF' if lf == crlf else '混合')}")
        if mode == "fix" and not pure_lf:
            fixed = data.replace(b"\r\n", b"\n")
            with open(p, "wb") as f:
                f.write(fixed)
            print(f"    ✅ 已归一化为 LF（{len(data)}B -> {len(fixed)}B）")


if __name__ == "__main__":
    main()
