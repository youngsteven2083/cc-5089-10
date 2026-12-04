"""零依赖本地图形服务：托管 web/ 虚拟桌面并提供 Python 权威引擎 API。"""

from __future__ import annotations

import json
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from .scenarios import build_canonical_specs, summarize_result
from .engine import run_spec
from .verify import verify_result

WEB_DIR = Path(__file__).resolve().parent.parent / "web"


class TreatyHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, fmt, *args):  # 安静一点
        pass

    def _json(self, payload: dict, status: int = 200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            self._json({"ok": True, "engine": "negotreaty-python", "web_dir": str(WEB_DIR)})
            return
        if path == "/api/specs":
            specs = build_canonical_specs()
            self._json({"keys": list(specs.keys())})
            return
        if path.startswith("/api/scenario/"):
            key = path.rsplit("/", 1)[-1]
            specs = build_canonical_specs()
            if key not in specs:
                self._json({"ok": False, "error": f"未知场景 {key}"}, status=404)
                return
            spec = specs[key]
            session = run_spec(spec)
            result = session.result()
            report = verify_result(spec, result)
            self._json({
                "ok": True,
                "key": key,
                "spec": spec,
                "result": result,
                "summary": summarize_result(result),
                "verification": report,
            })
            return
        if path in ("/", "/index.html"):
            self.path = "/index.html"
        return super().do_GET()


def serve(host: str = "127.0.0.1", port: int = 8765, open_browser: bool = False) -> None:
    server = ThreadingHTTPServer((host, port), TreatyHandler)
    url = f"http://{host}:{port}/"
    print(f"协商条约虚拟桌面已启动：{url}")
    print(f"图形入口文件（也可直接双击打开）：{WEB_DIR / 'index.html'}")
    print("按 Ctrl+C 停止服务。")
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        server.server_close()
