#!/usr/bin/python3
"""Containers for other people on your own computer, as an ordinary user, with pretended containers. Started by show.ts and
the test of the card. The window, the panel, the requests and the check of the signature are the real ones. Making a
container takes MAKING seconds. The passkeys are those of the home base with the data folder HOME_BASE_DATA, and count at
once: the link in the terminal, and the rule that there are two, are for a real server.

    demo.py          the window at http://localhost:PORT, and the helper
    demo.py mcp      the tools for Claude
"""
import importlib.machinery, importlib.util, json, os, re, socketserver, subprocess, sys, threading, time, types
from pathlib import Path

HERE, HOME = Path(__file__).resolve().parent.parent, Path.home() / ".cache/hbc-demo"
SOCKET = HOME / "helper.sock"


def load(name, path):
    spec = importlib.util.spec_from_loader(name, importlib.machinery.SourceFileLoader(name, str(path)))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


if sys.argv[1:] == ["mcp"]:
    mcp = load("mcp", HERE / "mcp/hbc-mcp")
    mcp.HELPER = str(SOCKET)
    mcp.main()
    sys.exit()

USR = Path(os.environ.get("CACHE", Path.home() / ".cache/hbc-test")) / "root/usr"      # what tests/setup.sh got
sys.path[:0] = [str(HERE / "helper")]
sys.path.append(str(USR / "lib/python3/dist-packages"))
os.environ["PATH"] += f":{USR}/bin"                                                     # for qrencode
os.environ["LD_LIBRARY_PATH"] = str(USR / "lib/x86_64-linux-gnu")
HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
h, web = load("helper", HERE / "helper/helper.py"), load("web", HERE / "web/web.py")
h.ETC = h.DATA = HOME
h.LOCKS = str(HOME / "lock")
PORT, MAKING = int(os.environ.get("PORT", 8330)), float(os.environ.get("MAKING", 20))
for name, what in {"base": "people.example.org", "home": "localhost", "owner": "you"}.items():
    (HOME / name).write_text(what + "\n")
h.shutil = types.SimpleNamespace(disk_usage=lambda _: types.SimpleNamespace(free=100 << 30))
stopped = set()


def run(*command, **_):
    """Instead of every program that the helper would start."""
    said = " ".join(command)
    id = next((w for w in command if re.fullmatch(h.ID, w)), "")
    if said.endswith(" make"):
        time.sleep(MAKING)
    if said.endswith(" stop"):
        stopped.add(id)
    if said.endswith(" start"):
        stopped.discard(id)
    if "rights_of" in said:
        return 0, ""
    if "route show" in said:
        return 0, "[]"
    if "home-base link" in said:
        return 0, f"  https://{command[2]}.people.example.org/#setup={'x' * 43}\n"
    if "/1.0/instances?" in said:
        return 0, json.dumps([{"name": i, "status": "Stopped" if i in stopped else "Running", "snapshots": [],
                               "state": {"memory": {"usage": 300 << 20}, "disk": {"root": {"usage": 2 << 30}}}} for i in H.people])
    return 0, "[]"


h.run = run
H = h.Helper()
H.passkeys.origin = f"http://localhost:{PORT}"
sys.modules["passkeys"].AT_LEAST = 1
counters = {}


def keys():
    said = subprocess.run(["node", str(HERE.parent / "src/cli.ts"), "passkeys"], capture_output=True, text=True, timeout=20)
    return [counters.setdefault(k["id"], {**k, "counter": 0, "home": "localhost"}) for k in json.loads(said.stdout or "[]")]


H.passkeys.keys = keys
H.start()


def ask(do, **more):
    return json.loads(json.dumps(h.handle(H, json.dumps({**more, "do": do}).encode(), h.WEB, "window"), default=h.plain))


class Claude(socketserver.StreamRequestHandler):
    def handle(self):
        self.wfile.write(json.dumps(h.handle(H, self.rfile.readline(65_537), h.OWNER, "Claude"), default=h.plain).encode() + b"\n")


web.ask = ask
web.Page.origin = H.origin
SOCKET.unlink(missing_ok=True)
threading.Thread(target=socketserver.ThreadingUnixStreamServer(str(SOCKET), Claude).serve_forever, daemon=True).start()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = daemon_threads = True


for name in filter(None, os.environ.get("PEOPLE", "").split(",")):
    if all(p["label"] != name for p in H.people.values()):
        id, prefix = f"cdemo{len(H.people) + 10}", H.free_prefix()
        H.settings(id).write_text(f"PREFIX={prefix}\nADDRESS={H.address(id)}\n")
        H.people[id] = {"label": name, "state": "running", "created": int(time.time()), "prefix": prefix}
print("The window:", H.origin, flush=True)
try:
    Server(("127.0.0.1", PORT), web.Page).serve_forever()
except KeyboardInterrupt:
    pass
