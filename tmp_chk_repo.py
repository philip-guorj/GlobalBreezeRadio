import os
p = "d:/Working/Claw/radio-pwa"
gi = os.path.join(p, ".gitignore")
print("=== .gitignore ===")
if os.path.exists(gi):
    with open(gi, encoding="utf-8", errors="replace") as f:
        print(f.read()[:1500])
else:
    print("(no .gitignore)")

rj = os.path.join(p, "admin_report.json")
print("\n=== admin_report.json ===")
if os.path.exists(rj):
    print("size_MB", round(os.path.getsize(rj)/1024/1024, 3))
    with open(rj, encoding="utf-8", errors="replace") as f:
        print("head:", f.read(300))
else:
    print("(missing)")

ad = os.path.join(p, "admin_dashboard")
print("\n=== admin_dashboard/ ===")
if os.path.isdir(ad):
    n = 0; tot = 0
    for root, dirs, files in os.walk(ad):
        for fn in files:
            fp = os.path.join(root, fn); n += 1; tot += os.path.getsize(fp)
    print("files", n, "size_MB", round(tot/1024/1024, 3))
    print("top entries:", sorted(os.listdir(ad))[:10])
else:
    print("(missing)")
