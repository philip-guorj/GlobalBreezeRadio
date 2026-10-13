import sys
try:
    from docx import Document
except ImportError:
    import subprocess
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'python-docx'])
    from docx import Document

def read_docx(file_path):
    doc = Document(file_path)
    content = []
    for para in doc.paragraphs:
        if para.text.strip():
            content.append(para.text)
    for table in doc.tables:
        content.append("\n--- 表格 ---")
        for row in table.rows:
            row_text = []
            for cell in row.cells:
                if cell.text.strip():
                    row_text.append(cell.text.strip())
            if row_text:
                content.append(" | ".join(row_text))
        content.append("--- 表格结束 ---\n")
    return "\n".join(content)

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python read_docx.py <docx文件路径>")
        sys.exit(1)
    
    file_path = sys.argv[1]
    try:
        text = read_docx(file_path)
        print(text)
    except Exception as e:
        print(f"读取文件时出错: {e}")
        sys.exit(1)