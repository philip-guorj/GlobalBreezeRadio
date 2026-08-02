# -*- coding: utf-8 -*-
"""运行 node 验证脚本，结果写入文件（绕开终端编码问题）"""
import subprocess

r = subprocess.run(
    ["node", "tmp/verify_local.js"],
    capture_output=True, text=True, encoding="utf-8", errors="replace",
    cwd=r"d:\Working\Claw\radio-pwa", timeout=180,
)
with open(r"d:\Working\Claw\radio-pwa\tmp\verify_result.txt", "w", encoding="utf-8") as f:
    f.write(r.stdout)
    if r.stderr:
        f.write("\nSTDERR:\n" + r.stderr)
    f.write(f"\nEXIT_CODE: {r.returncode}")
print("written:", r.returncode)
