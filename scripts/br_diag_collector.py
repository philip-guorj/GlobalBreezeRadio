#!/usr/bin/env python3
"""诊断上报收集器：接收 WKWebView 内 br-diag.js 的 POST 并落盘。"""
import json, sys, os
from http.server import BaseHTTPRequestHandler, HTTPServer

OUT = '/tmp/br_diag_log.jsonl'


class H(BaseHTTPRequestHandler):
    def _ok(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'ok')

    def do_OPTIONS(self):
        self._ok()

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(n).decode('utf-8', 'replace')
        try:
            rec = json.loads(body)
            with open(OUT, 'a', encoding='utf-8') as f:
                f.write(json.dumps(rec, ensure_ascii=False) + '\n')
            print('RECV', rec.get('kind'), rec.get('seq'), flush=True)
        except Exception as e:
            print('BAD', e, body[:200], flush=True)
        self._ok()

    def do_GET(self):
        # 便于浏览器直接看
        try:
            data = open(OUT, encoding='utf-8').read()
        except FileNotFoundError:
            data = ''
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.end_headers()
        self.wfile.write(data.encode())

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8098
    if os.path.exists(OUT):
        os.remove(OUT)
    print(f'collector on 127.0.0.1:{port} -> {OUT}', flush=True)
    HTTPServer(('127.0.0.1', port), H).serve_forever()
