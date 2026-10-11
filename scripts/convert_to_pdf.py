# -*- coding: utf-8 -*-
import os, sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

docx_path = os.path.join(os.path.dirname(__file__), "..", "releases", "寰宇听风用户说明书.docx")
pdf_path = docx_path.replace(".docx", ".pdf")

try:
    import win32com.client
    word = win32com.client.Dispatch("Word.Application")
    word.Visible = False
    word.DisplayAlerts = False
    doc = word.Documents.Open(os.path.abspath(docx_path))
    doc.SaveAs(os.path.abspath(pdf_path), FileFormat=17)
    doc.Close()
    word.Quit()
    print(f"OK - PDF saved: {pdf_path}")
except Exception as e:
    print(f"FAILED: {e}")
    sys.exit(1)
