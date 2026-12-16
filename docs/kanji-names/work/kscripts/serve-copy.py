# Раздаёт копию с правками (kanji-app3) на порту 5666; POST /save/recall-* пишет в audit/recall.
import http.server, os, sys, functools
ROOT = sys.argv[1]; OUT = sys.argv[2] if len(sys.argv) > 2 else 'img-raw'
RECALL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'audit', 'recall')
class H(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); data = self.rfile.read(n)
        name = os.path.basename(self.path.split('/save/')[-1]) or 'img.bin'
        out = RECALL if name.startswith('recall-') else OUT
        os.makedirs(out, exist_ok=True)
        open(os.path.join(out, name), 'wb').write(data); print('saved', name, len(data), flush=True)
        self.send_response(200); self.end_headers(); self.wfile.write(b'ok')
http.server.ThreadingHTTPServer(('127.0.0.1', 5666), functools.partial(H, directory=ROOT)).serve_forever()
