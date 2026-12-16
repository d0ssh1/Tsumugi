# Раздаёт kanji-app2 и принимает POST /save/<имя> в img/raw (для картинок из Gemini через postMessage).
import http.server, os, sys, functools
ROOT, OUT = sys.argv[1], sys.argv[2]
class H(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); data = self.rfile.read(n)
        name = os.path.basename(self.path.split('/save/')[-1]) or 'img.bin'
        open(os.path.join(OUT, name), 'wb').write(data); print('saved', name, len(data), flush=True)
        self.send_response(200); self.end_headers(); self.wfile.write(b'ok')
http.server.ThreadingHTTPServer(('127.0.0.1', 5665), functools.partial(H, directory=ROOT)).serve_forever()
