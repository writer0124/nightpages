#!/usr/bin/env python3
"""僅 loopback 的輸出預覽：不提供原碼、設定或稿件。"""
import argparse
import re
import sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent


def make_handler(output, preview, base_path="nightpages"):
    output, preview = Path(output).resolve(), Path(preview).resolve()
    base_path=base_path.strip('/')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*',base_path):raise ValueError('base-path 須為單一安全目錄名稱')
    aliases={'repo-name',base_path}
    class OutputHandler(SimpleHTTPRequestHandler):
        extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.webmanifest':'application/manifest+json', '.js':'application/javascript', '.webp':'image/webp'}
        def translate_path(self, path):
            raw = unquote(urlsplit(path).path)
            segments = raw.split('/')
            if any(s in ('.', '..') for s in segments) or '\\' in raw or '\x00' in raw:
                return str(output / '.blocked')
            relative = raw.lstrip('/')
            for alias in aliases:
                if relative==alias or relative.startswith(alias+'/'):
                    relative=relative[len(alias):].lstrip('/')
                    break
            if relative == 'preview.html' and preview.is_file():
                return str(preview)
            candidate = output / relative
            if not candidate.resolve().is_relative_to(output) or candidate.is_symlink():
                return str(output / '.blocked')
            return str(candidate)

        def list_directory(self, path):
            self.send_error(404, 'Only generated pages are served')
            return None

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            super().end_headers()
    return OutputHandler


def main():
    parser = argparse.ArgumentParser(description='私人本機輸出預覽，只綁定 127.0.0.1')
    parser.add_argument('--port', type=int, default=8766)
    parser.add_argument('--release', action='store_true')
    parser.add_argument('--base-path', default='nightpages', help='專案子路徑名稱，另保留 /repo-name/ 舊測試別名')
    args = parser.parse_args()
    output = ROOT / ('dist-release' if args.release else 'dist')
    if not (output / 'index.html').is_file():
        parser.error('請先執行 python build.py')
    preview = ROOT / ('preview-release.html' if args.release else 'preview.html')
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(output, preview, args.base_path))
    print(f'私人預覽：http://127.0.0.1:{args.port}/', flush=True)
    print(f'子路徑：http://127.0.0.1:{args.port}/{args.base_path.strip("/")}/', flush=True)
    print(f'單檔：http://127.0.0.1:{args.port}/preview.html（也可直接開啟 HTML）', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
