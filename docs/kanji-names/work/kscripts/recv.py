# Принимает картинки, которые страница Gemini отправляет POST-запросом, и кладёт их в img/raw.
import http.server, os, time, sys
OUT = sys.argv[1]
class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*'); self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Headers', '*'); self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    def do_OPTIONS(self): self.send_response(204); self._cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); data = self.rfile.read(n)
        name = os.path.basename(self.path.strip('/')) or f'img-{int(time.time())}.png'
        open(os.path.join(OUT, name), 'wb').write(data); print('saved', name, len(data), flush=True)
        self.send_response(200); self._cors(); self.end_headers(); self.wfile.write(b'ok')
http.server.HTTPServer(('127.0.0.1', 5667), H).serve_forever()
