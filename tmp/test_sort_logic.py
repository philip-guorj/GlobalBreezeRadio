# 临时脚本：用 sqlite 模拟验证 sort=quality 的 ORDER BY 逻辑（点击量第一、延迟低第二）
import sqlite3

conn = sqlite3.connect(':memory:')
c = conn.cursor()
c.execute('CREATE TABLE t (name TEXT, clickcount INT, delay_ms INT)')
rows = [
    ('A', 500, 200),      # 点击量高、延迟中
    ('B', 500, 50),       # 点击量高、延迟低 -> 与 A 同点击量时排前
    ('C', 800, 900),      # 点击量最高、延迟高 -> 应排第一
    ('D', 100, None),     # 点击量低
    ('E', 300, 0),        # 延迟 0（视为无效延迟），点击量中等
    ('F', 100, 10),       # 点击量与 D 相同，延迟低 -> 应排在 D 前
]
c.executemany('INSERT INTO t VALUES (?,?,?)', rows)

# 与 api_server.py 完全相同的 ORDER BY（PostgreSQL 语法，sqlite 需兼容处理）
try:
    cur = c.execute("""
        SELECT name FROM t
        ORDER BY clickcount DESC NULLS LAST,
                 CASE WHEN delay_ms > 0 THEN delay_ms ELSE 1e9 END ASC
    """)
except sqlite3.OperationalError:
    # 旧 sqlite 不支持 NULLS LAST（点击量 DESC 时 NULL 自然在尾部，语义一致）
    cur = c.execute("""
        SELECT name FROM t
        ORDER BY clickcount DESC,
                 CASE WHEN delay_ms > 0 THEN delay_ms ELSE 1e9 END ASC
    """)

result = [r[0] for r in cur.fetchall()]
expected = ['C', 'B', 'A', 'E', 'F', 'D']
print('result  :', result)
print('expected:', expected)
assert result == expected, 'MISMATCH'
print('SORT LOGIC OK')
