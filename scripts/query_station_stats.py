# -*- coding: utf-8 -*-
"""
查询数据库电台统计：国家数、语言数、分类数
上传到服务器执行
"""
import sys
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

try:
    from db_config import get_conn
except ImportError:
    sys.path.insert(0, '/home/ubuntu')
    from db_config import get_conn

conn = get_conn()
cur = conn.cursor()

# 1. stations 表结构
cur.execute("""
    SELECT column_name, data_type FROM information_schema.columns
    WHERE table_name='stations' ORDER BY ordinal_position
""")
cols = cur.fetchall()
print("=== stations 表字段 ===")
print(", ".join(f"{c}({t})" for c, t in cols))

# 2. 找有效的过滤字段
valid_cols = [c for c, _ in cols if c in ('is_valid', 'valid', 'enabled', 'is_active', 'active')]

# 3. 总电台数 & 有效电台数
cur.execute("SELECT COUNT(*) FROM stations")
total = cur.fetchone()[0]
print(f"\n总电台数: {total}")

if valid_cols:
    vc = valid_cols[0]
    cur.execute(f"SELECT COUNT(*) FROM stations WHERE {vc} = true")
    valid = cur.fetchone()[0]
    print(f"有效电台数 ({vc}=true): {valid}")
    where = f" WHERE {vc} = true"
else:
    valid = total
    print("未找到有效字段，按全部电台统计")
    where = ""

# 4. 国家数
try:
    cur.execute(f"SELECT COUNT(DISTINCT country) FROM stations{where}")
    n_country = cur.fetchone()[0]
    print(f"国家数: {n_country}")
except Exception as e:
    print(f"国家统计失败: {e}")

# 5. 语言数
try:
    cur.execute(f"SELECT COUNT(DISTINCT language) FROM stations{where}")
    n_lang = cur.fetchone()[0]
    print(f"语言数: {n_lang}")
except Exception as e:
    print(f"语言统计失败: {e}")

# 6. 分类字段检测（tags / genre / category）
for f in ('tags', 'genre', 'category', 'categories', 'type'):
    if f in [c for c, _ in cols]:
        try:
            cur.execute(f"SELECT COUNT(DISTINCT {f}) FROM stations{where}")
            n = cur.fetchone()[0]
            print(f"{f} 分类数: {n}")
        except Exception as e:
            print(f"{f} 统计失败: {e}")

# 7. 各国家电台分布 Top 20
try:
    cur.execute(f"SELECT country, COUNT(*) FROM stations{where} GROUP BY country ORDER BY COUNT(*) DESC LIMIT 20")
    rows = cur.fetchall()
    print("\n=== 国家分布 Top 20 ===")
    for r in rows:
        print(f"  {r[0] or '(空)'}: {r[1]}")
except Exception as e:
    print(f"国家分布失败: {e}")

# 8. 各语言电台分布 Top 20
try:
    cur.execute(f"SELECT language, COUNT(*) FROM stations{where} GROUP BY language ORDER BY COUNT(*) DESC LIMIT 20")
    rows = cur.fetchall()
    print("\n=== 语言分布 Top 20 ===")
    for r in rows:
        print(f"  {r[0] or '(空)'}: {r[1]}")
except Exception as e:
    print(f"语言分布失败: {e}")

cur.close()
conn.close()
print("\n完成")
