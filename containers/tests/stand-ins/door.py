#!/usr/bin/python3
"""Stands in for one person's door and the interface behind it: says which headers it got."""
import json, os, socketserver, sys
from http.server import BaseHTTPRequestHandler
path = f"/run/hbc/door/{sys.argv[1]}.sock"


class Visit(BaseHTTPRequestHandler):
    def do_GET(self):
        said = json.dumps({k.lower(): v for k, v in self.headers.items()}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(said)))
        self.end_headers()
        self.wfile.write(said)

    def address_string(self):
        return "door"


if os.path.exists(path):
    os.unlink(path)
socketserver.ThreadingUnixStreamServer(path, Visit).serve_forever()
