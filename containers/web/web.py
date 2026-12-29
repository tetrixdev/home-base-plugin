#!/usr/bin/python3
"""The small window in which the owner approves one thing. Runs without rights, behind the web server.

It has no session and no cookie: a request's number is long and random, and approving takes the passkey itself, which
the helper checks. What is shown comes from the helper.
"""
import json, os, re, socket, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn, UnixStreamServer

HERE = Path(__file__).resolve().parent
HELPER, SOCKET = "/run/hbc/helper.sock", "/run/hbc/web/web.sock"
TRIES, WINDOW = 40, 60                           # requests per address and minute
FILES = {"/": ("page.html", "text/html; charset=utf-8"), "/page.js": ("page.js", "text/javascript"),
         "/page.css": ("page.css", "text/css")}
ACTIONS = {"join-ask", "join", "ask", "approve", "decline"}


def ask(do, **more):
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(400)
        s.connect(HELPER)
        s.sendall(json.dumps({**more, "do": do}).encode() + b"\n")
        return json.loads(s.makefile().readline())


class Tries:
    def __init__(self):
        self.seen, self.lock = {}, threading.Lock()

    def again(self, who):
        now = time.monotonic()
        with self.lock:
            if len(self.seen) > 10_000:
                self.seen = {w: t for w, t in self.seen.items() if t[0] > now - WINDOW}
            since, count = self.seen.get(who, (now, 0))
            if since <= now - WINDOW:
                since, count = now, 0
            self.seen[who] = (since, count + 1)
            return count < TRIES


tries = Tries()


class Page(BaseHTTPRequestHandler):
    origin = None
    server_version, sys_version, timeout = "hbc", "", 30

    def address_string(self):
        return self.headers.get("X-Real-IP", "?")[:45] if hasattr(self, "headers") else "?"

    def log_message(self, *_):
        pass

    def answer(self, code, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        for name, value in {
            "Content-Type": kind, "Content-Length": str(len(data)), "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; "
                                       "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Resource-Policy": "same-origin", "Strict-Transport-Security": "max-age=31536000",
            "Origin-Agent-Cluster": "?1", "Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=()",
        }.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def right_host(self):
        return self.headers.get_all("Host") == [self.origin.split("//")[1]]

    def do_GET(self):
        if not self.right_host() or self.path not in FILES:
            return self.answer(404, {"refused": "There is nothing here."})
        name, kind = FILES[self.path]
        self.answer(200, (HERE / name).read_bytes(), kind)

    def do_POST(self):
        size = self.headers.get("Content-Length", "")
        # Home base's own page counts as the same site for a browser, so the exact Origin is what keeps it out.
        if (not self.right_host() or self.headers.get_all("Origin") != [self.origin] or self.headers.get("Transfer-Encoding")
                or self.headers.get("Content-Type") != "application/json" or not re.fullmatch(r"\d{1,5}", size) or int(size) > 60_000):
            return self.answer(400, {"refused": "That was not understood."})
        try:
            given = json.loads(self.rfile.read(int(size)))
            assert isinstance(given, dict) and not {"do", "address"} & set(given)
        except Exception:
            return self.answer(400, {"refused": "That was not understood."})
        do = self.path.removeprefix("/api/")
        if do not in ACTIONS:
            return self.answer(404, {"refused": "There is nothing here."})
        if not tries.again(self.address_string()):
            return self.answer(429, {"refused": "Too many tries. Please wait a minute."})
        if do == "join":
            given["address"] = self.address_string()
        try:
            said = ask(do, **given)
            if link := said.get("ok", {}).get("link"):
                picture = subprocess.run(["qrencode", "-t", "SVG", "-m", "2", "-o", "-"], input=link.encode(), capture_output=True, timeout=10)
                said["ok"]["qr"] = picture.stdout.decode()
        except Exception as error:
            print(f"error: {type(error).__name__}", file=sys.stderr, flush=True)     # its words can hold a link
            return self.answer(503, {"refused": "The helper is not running now. Please try again in a minute."})
        self.answer(200 if "ok" in said else 409, said)


class Server(ThreadingMixIn, UnixStreamServer):
    daemon_threads, request_queue_size = True, 128
    room = threading.BoundedSemaphore(64)

    def get_request(self):
        connection, _ = super().get_request()
        return connection, ("web server", 0)

    def process_request(self, *a):
        self.room.acquire()
        super().process_request(*a)

    def process_request_thread(self, *a):
        try:
            super().process_request_thread(*a)
        finally:
            self.room.release()

    def handle_error(self, *_):
        pass                                     # someone hung up


def main():
    Page.origin = f"https://approve.{Path('/etc/home-base-containers/home').read_text().strip()}"
    Path(SOCKET).unlink(missing_ok=True)
    with Server(SOCKET, Page) as server:
        os.chmod(SOCKET, 0o660)
        server.serve_forever()


if __name__ == "__main__":
    main()
