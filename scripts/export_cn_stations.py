"""export_cn_stations.py - 导出中文电台到 Excel"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from scripts.ssh_client import get_ssh_client, run
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

client = get_ssh_client()
pw = os.environ.get("BR_DB_PASSWORD", "")
out, err = run(client, f"PGPASSWORD={pw} psql -U br_admin -d radiobreeze -h localhost -t -A -F '\t' -c \"SELECT name, country, state, language FROM stations WHERE countrycode='CN' ORDER BY state NULLS LAST, name;\" 2>&1")

rows = []
for line in out.split('\n'):
    line = line.strip()
    if not line:
        continue
    parts = line.split('\t', 3)
    if len(parts) == 4:
        rows.append(parts)

wb = Workbook()
ws = wb.active
ws.title = '中文电台'

# 表头
headers = ['name', 'country', 'state', 'language']
header_font = Font(bold=True, color='FFFFFF')
header_fill = PatternFill('solid', fgColor='4B7FB3')
thin = Border(
    left=Side(style='thin', color='CCCCCC'),
    right=Side(style='thin', color='CCCCCC'),
    top=Side(style='thin', color='CCCCCC'),
    bottom=Side(style='thin', color='CCCCCC')
)

for col, h in enumerate(headers, 1):
    cell = ws.cell(row=1, column=col, value=h)
    cell.font = header_font
    cell.fill = header_fill
    cell.alignment = Alignment(horizontal='center')
    cell.border = thin

# 数据行
for r, row in enumerate(rows, 2):
    for c, val in enumerate(row, 1):
        cell = ws.cell(row=r, column=c, value=val)
        cell.border = thin
        if c == 1:  # name
            cell.alignment = Alignment(horizontal='left')
        else:
            cell.alignment = Alignment(horizontal='center')

# 冻结首行
ws.freeze_panes = 'A2'
# 列宽
ws.column_dimensions['A'].width = 60
ws.column_dimensions['B'].width = 12
ws.column_dimensions['C'].width = 22
ws.column_dimensions['D'].width = 14

# 自动筛选
ws.auto_filter.ref = f'A1:D{len(rows)+1}'

path = os.path.join(os.path.dirname(__file__), '..', 'www', 'cn_stations.xlsx')
wb.save(path)
print(f'✅ 已导出 {len(rows)} 条 → www/cn_stations.xlsx')
client.close()
