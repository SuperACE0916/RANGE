#!/usr/bin/env python3
"""Serve RANGE on this computer and open the interactive simulation."""

import argparse
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread


SITE = Path(__file__).resolve().parents[1]
STATIC = SITE / "static"
HOST = "127.0.0.1"


class PreviewHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".glb": "model/gltf-binary",
        ".onnx": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def send_head(self):
        path = Path(self.translate_path(self.path)).resolve()
        if path in (SITE, SITE / "index.html") or (STATIC in path.parents and path.is_file()):
            return super().send_head()
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            # The browser can cancel a video download when its section scrolls away.
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000, help="Listen on this port (default 8000).")
    parser.add_argument("--no-browser", action="store_true", help="Print the URL without opening a browser.")
    args = parser.parse_args()

    try:
        server = ThreadingHTTPServer((HOST, args.port), PreviewHandler)
    except (OSError, OverflowError) as error:
        parser.exit(1, f"Could not start the RANGE preview on port {args.port}: {error}\n")

    with server:
        url = f"http://{HOST}:{server.server_port}/#interactive-simulation"
        print(f"RANGE preview is running at {url}", flush=True)
        if not args.no_browser:
            Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
