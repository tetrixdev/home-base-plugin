#!/usr/bin/python3
"""The helper with its real scripts and firewall, a stand-in for Incus and systemd, and a passkey in software. Run through sandbox.sh."""
import fcntl, json, os, socket, subprocess, sys, threading, time
from pathlib import Path

LIB, REPO = Path("/usr/local/lib/home-base-containers"), Path(os.environ["REPO"])
sys.path[:0] = [str(LIB), str(REPO / "tests")]
import helper as h
from authenticator import Device

ORIGIN, HOME = "https://approve.home.example.org", "home.example.org"
for name in ("systemctl", "systemd-run", "apt-get", "dpkg", "udevadm", "losetup", "fallocate", "id", "stat", "df"):
    Path(f"/usr/local/bin/{name}").symlink_to(REPO / "tests/stand-ins/any")
Path("/usr/local/bin/incus").symlink_to(REPO / "tests/stand-ins/incus")
h.ENV["PATH"] = "/usr/local/bin:" + h.ENV["PATH"]
free = 100
h.shutil = type("Shutil", (), {"disk_usage": staticmethod(lambda _: type("Usage", (), {"free": free << 30}))})
for stand_in in ("check.sh", "answers.py"):
    (LIB / stand_in).write_text("#!/bin/sh\necho not run here\n")
(LIB / "home-base.tar.gz").write_bytes(b"x")
(h.ETC / "base").write_text("people.example.org\n")
(h.ETC / "home").write_text(HOME + "\n")
(h.ETC / "owner").write_text("someone\n")
(LIB / "version").write_text("two\n")
(LIB / "rights.sh").write_text("rights_of() { cat /run/rights 2>/dev/null || true; }\nweb_open() { :; }\n")
(h.ETC / "caddy").touch()
Path("/etc/caddy/conf.d").mkdir(parents=True)
for folder in ("/etc/systemd/system", "/etc/udev/rules.d"):
    Path(folder).mkdir(parents=True, exist_ok=True)
# 200 to 207 are taken by a network that does not show it in its name.
subprocess.run("""set -e; ip link add wan0 type dummy; ip addr add 203.0.114.1/24 dev wan0; ip link set wan0 up; ip route add default via 203.0.114.2
    ip link add other type dummy; ip addr add 192.168.201.9/21 dev other; ip link set other up""", shell=True, check=True)

passed = failed = 0
begin = time.time()


def ok(what, good):
    global passed, failed
    passed, failed = passed + bool(good), failed + (not good)
    print("PASS " if good else "FAIL ", what, f"  {time.time() - begin:.0f}s", flush=True)


lists = {"root": h.ROOT, "window": h.WEB, "Claude": h.OWNER}
H = h.Helper()
H.start()


def ask(by, do, /, **more):
    line = json.dumps({"do": do, **more}).encode()
    return json.loads(json.dumps(h.handle(H, line, lists[by], by), default=h.plain))


def no(answer, words=""):
    return "refused" in answer and words in answer["refused"]


def question(number):
    return ask("window", "ask", number=number)["ok"]["options"]


def approve(number, device=None, origin=ORIGIN, **how):
    return ask("window", "approve", number=number, answer=(device or phone).sign(question(number), origin, **how))


def request(**what):
    said = ask("Claude", "request", **what)
    return said.get("ok") or print("     refused:", said)


def wait(id):
    for _ in range(300):
        if H.people[id]["state"] != "making":
            break
        time.sleep(0.1)
    time.sleep(0.1)
    return H.people[id]["state"]


def sh(command):
    return subprocess.run(command, shell=True, capture_output=True, text=True, env={"PATH": h.ENV["PATH"]}).stdout


def incus():
    return json.loads(Path("/run/incus.json").read_text())


# --- which passkeys may approve ---
phone, pc, stranger = Device(), Device(counting=True), Device()
home_base = [phone.public(), pc.public()]        # what home base says it has. Claude can change that.


def new_link(keys=None, replace="no"):
    return ask("root", "link", replace=replace, keys=home_base if keys is None else keys)["ok"]["link"].split("#setup=")[1]


def join(device, secret, origin=ORIGIN, **how):
    asked = ask("window", "join-ask", link=secret)
    return asked if "refused" in asked else ask("window", "join", link=secret, address="198.51.100.7", answer=device.sign(asked["ok"]["options"], origin, **how))


first = request(action="create", label="Too early")["number"]
ok("nothing can be approved before two passkeys may", no(ask("window", "ask", number=first), "2 passkeys"))
ok("no link while home base has no passkey, or gives nonsense", all(no(ask("root", "link", replace="no", keys=k)) for k in ([], [3], [{"id": "x", "key": "y"}], [{}])))
link = ask("root", "link", replace="no", keys=home_base)["ok"]["link"]
secret = link.split("#setup=")[1]
ok("the link is for the window", link.startswith(ORIGIN + "/#setup="))
ok("a wrong link is refused", no(ask("window", "join-ask", link="A" * 43), "expired"))
ok("it asks for home base's own passkeys", ask("window", "join-ask", link=secret)["ok"]["options"]["publicKey"]["rpId"] == HOME)
for what, how in {
    "a signature given on home base's own page": {"origin": "https://" + HOME}, "another port": {"origin": ORIGIN + ":8443"}, "a name under it": {"origin": "https://x.approve." + HOME},
    "http": {"origin": "http://approve." + HOME}, "a person's address": {"origin": "https://cabcdef.people.example.org"}, "another passkey name": {"rp": "example.org"},
    "no fingerprint or PIN": {"flags": 1}, "a frame": {"crossOrigin": True}, "a frame, said otherwise": {"topOrigin": "https://" + HOME},
    "another kind of answer": {"type": "webauthn.create"}, "a made-up question": {"challenge": "A" * 75},
}.items():
    ok(f"not let in: {what}", no(join(phone, secret, **how)))
ok("not let in: a passkey home base does not have", no(join(stranger, secret)))
home_base.append(stranger.public())
ok("nor one that came to home base after the link was made", no(join(stranger, secret)))
home_base.pop()
ok("nothing has happened yet", ask("root", "link-used", link=secret)["ok"]["used"] is None)
ok("the right one signs", "ok" in join(phone, secret))
used = ask("root", "link-used", link=secret)["ok"]["used"]
ok("the terminal hears from where, and it does not count yet", used["address"] == "198.51.100.7" and ask("Claude", "list")["ok"]["passkeys"] == 0)
ok("the link works once", no(ask("window", "join-ask", link=secret), "used already"))
ok("after a no it is not let in", ask("root", "accept", link=secret, yes="no")["ok"]["passkeys"] == 0 and no(ask("window", "join-ask", link=secret), "expired"))
swapped = [{**phone.public(), "key": stranger.public()["key"]}, pc.public()]
ok("a public key that Claude swapped only makes it fail", no(join(phone, new_link(swapped))) and no(join(stranger, new_link(swapped))))
secret = new_link()
join(phone, secret)
ok("after a yes it counts, and says that one is not enough", ask("root", "accept", link=secret, yes="yes")["ok"]["passkeys"] == 1 and no(ask("window", "ask", number=first), "now 1 can"))
secret = new_link()
join(phone, secret)
ok("the same one again is still one", ask("root", "accept", link=secret, yes="yes")["ok"]["passkeys"] == 1)
secret = new_link()
join(pc, secret)
ok("two: now it can begin", ask("root", "accept", link=secret, yes="yes")["ok"]["passkeys"] == 2 and "ok" in ask("window", "ask", number=first))
secret = new_link()
join(pc, secret)
ask("Claude", "forget", id=pc.public()["id"])
ok("one that home base forgets between the signature and the yes is not let in", no(ask("root", "accept", link=secret, yes="yes"), "removed"))
ok("and one can be too few again", no(ask("window", "ask", number=first), "now 1 can"))
secret = new_link()
join(pc, secret)
ask("root", "accept", link=secret, yes="yes")
ask("window", "decline", number=first)

# --- who may ask what ---
for by, dos in {"Claude": "share unshare invite ask approve decline create remove put-back link link-used accept max purge restore start update snapshot backup restore-backup join join-ask",
                "window": "share unshare list request request-status restart forget invite create remove put-back link link-used accept max purge restore start update snapshot backup restore-backup",
                "root": "approve ask join join-ask start update snapshot restore"}.items():
    ok(f"not for {by}: {dos}", all(no(ask(by, do), "no such action") for do in dos.split()))
for bad in ("", " x", "-x", "a;b", "a\nb", "a\n", "a" * 31, "$(id)", "../x", "<b>", "a_b", 5, None, ["a"], {"a": 1}):
    ok(f"not a name: {bad!r}", no(ask("Claude", "request", action="create", label=bad)))
for bad in ("someoneelse", "", "c", "cabcdef/..", "cabcdef\n", "Cabcdef", "cabcdef0", "cabcdef", None):
    ok(f"not an id: {bad!r}", no(ask("Claude", "restart", id=bad)))
for bad in ({"action": "create"}, {"action": "create", "label": "x", "id": "cabcdef"}, {"action": "create", "label": "x", "by": "root"},
            {"action": "create", "label": "x", "self": 1}, {"action": "purge", "id": "cabcdef"}, {"action": ["create"]}, {}):
    ok(f"not a request: {bad}", no(ask("Claude", "request", **bad)))
ok("not JSON", all("refused" in h.handle(H, x, h.ROOT, "root") for x in (b"\xff{", b"[1]", b"1", b'{"do":["list"]}')))
Path("/run/incus.json").write_text(json.dumps({"c": {"cforeign": {"status": "Running", "snaps": {}}}, "pool": []}))
ok("containers of someone else stay out of the list and out of reach", ask("Claude", "list")["ok"]["people"] == [] and no(ask("root", "remove", id="cforeig")))

# --- a request and its approval ---
r = request(action="create", label="Zoë  2")
ok("Claude's request waits, and nothing is made", r["status"] == "waiting" and r["by"] == "Claude" and not H.people)
ok("the same again is the same request", request(action="create", label="Zoë 2")["number"] == r["number"])
for name in ("B", "C"):
    request(action="create", label=name)
ok("a fourth is refused", no(ask("Claude", "request", action="create", label="D"), "waiting already"))
shown = ask("window", "ask", number=r["number"])["ok"]
ok("the window gets what the helper knows", (shown["label"], shown["action"], shown["by"], shown["rights"]) == ("Zoë 2", "create", "Claude", False))
Path("/run/rights").write_text("sudo, without a password\n")
ok("and says it when Claude could become administrator here", ask("window", "ask", number=r["number"])["ok"]["rights"] is True and ask("Claude", "list")["ok"]["rights"] == ["sudo, without a password"])
Path("/run/rights").unlink()
ok("a stranger's passkey does not approve", no(approve(r["number"], stranger)))
ok("nor a signature given on home base's own page", no(approve(r["number"], origin="https://" + HOME)))
ok("nor one from a frame", no(approve(r["number"], crossOrigin=True)))
b = [x for x in ask("Claude", "list")["ok"]["requests"] if x["label"] == "B"][0]
other = phone.sign(question(b["number"]), ORIGIN)
ok("nor a signature for another request", no(ask("window", "approve", number=r["number"], answer=other)))
secret = new_link()
ok("nor one for letting a passkey in", no(ask("window", "approve", number=r["number"], answer=phone.sign(ask("window", "join-ask", link=secret)["ok"]["options"], ORIGIN))))
ok("and the other way round", no(ask("window", "join", link=secret, address="::1", answer=phone.sign(question(r["number"]), ORIGIN))))
for junk in ({}, {"response": 3}, {"response": {"clientDataJSON": "e30"}}, {"response": {"clientDataJSON": "bnVsbA"}}):
    ok(f"nonsense is refused: {junk}", no(ask("window", "approve", number=r["number"], answer=junk)))
late = phone.sign(question(r["number"]), ORIGIN)
now = time.time
h.sys.modules["passkeys"].time = type("Time", (), {"time": staticmethod(lambda: now() + 301)})
ok("an answer that took more than 5 minutes is refused", no(ask("window", "approve", number=r["number"], answer=late)))
h.sys.modules["passkeys"].time = time
first = question(r["number"])
for _ in range(100):
    question(r["number"])
second = question(r["number"])
results = []
answers = [phone.sign(first, ORIGIN), phone.sign(second, ORIGIN)]
threads = [threading.Thread(target=lambda a=a: results.append(ask("window", "approve", number=r["number"], answer=a))) for a in (*answers, answers[0], answers[0])]
[t.start() for t in threads]
[t.join() for t in threads]
ok("a hundred other questions do not push out the owner's; and four good answers at once do it once", sum("ok" in x for x in results) == 1 and len(H.people) == 1)
ok("the same good answer later does nothing", no(ask("window", "approve", number=r["number"], answer=answers[0]), "answered") and len(H.people) == 1)
id = next(iter(H.people))
ok("the card can follow it", ask("Claude", "request-status", number=r["number"])["ok"].get("id") == id)
if H.people[id]["state"] == "making":
    ok("one at a time", no(approve(b["number"]), "right now"))
ok("it is made", wait(id) == "ready")
conf = h.ETC / f"{id}.conf"
ok("on a network that nothing uses", conf.read_text() == f"PREFIX=192.168.208\nADDRESS=https://{id}.people.example.org\n")
ok("with settings that only root can read", conf.stat().st_mode & 0o77 == 0)
ok("its firewall is there", id in sh("nft list tables"))
own = Path(f"/etc/systemd/system/hbc-door@{id}.service.d/address.conf")
ok("its door is open, for its own address only", f"enable -q --now hbc-door@{id}.socket" in Path("/run/called").read_text() and "IPAddressDeny=any\nIPAddressAllow=192.168.208.2\n" in own.read_text())
caddy = Path(f"/etc/caddy/conf.d/hbc-{id}.caddy")
script = lambda *what: subprocess.run([f"{LIB}/create.sh", id, *what], env=h.ENV, capture_output=True, text=True)
ok("its address is in the web server", f"{id}.people.example.org {{" in caddy.read_text() and caddy.stat().st_mode & 0o777 == 0o644)
item = ask("Claude", "list")["ok"]["people"][0]
ok("the list tells how it is", (item["label"], item["state"], item["memory_mb"], item["disk_mb"]) == ("Zoë 2", "running", 200, 3072))
ok("a name is taken, whatever its case and spaces", no(ask("Claude", "request", action="create", label="zoË2"), "that name"))

# --- the first link: whatever a container says ---
good = f"https://{id}.people.example.org/#setup=" + "a" * 43


def says(text):
    Path("/run/says").write_text(text)
    return ask("root", "invite", id=id)


ok("the first link", says(f"Open this\n\n  {good}\n\nqr\n").get("ok", {}).get("link") == good)
for bad in (good + "\n" + good[:-1] + "b", good.replace(id, "cevilxx"), good + "?x", "x" + good, good.replace("https", "http"), "", "\x1b[31m" + good, "x" * 500_000 + "\n" + good):
    ok(f"refused: {bad[:70]!r}", no(says(bad)))
ok("it is of the version of this server", ask("Claude", "list")["ok"]["people"][0]["old"] is False)
(LIB / "version").write_text("three\n")
ok("and shows as an older one when the server has another", ask("Claude", "list")["ok"]["people"][0]["old"] is True)
says(good)
for x in ask("Claude", "list")["ok"]["requests"]:
    ask("window", "decline", number=x["number"])
r = request(action="invite", id=id)
seen = lambda: json.dumps([ask("Claude", "request-status", number=r["number"]), ask("Claude", "list")])
ok("Claude may ask to show it, and hears no link", r["status"] == "waiting" and "#setup=" not in seen())
shown = approve(r["number"])["ok"]
ok("after the signature it is in that one answer", shown["link"] == good and shown["label"] == "Zoë 2" and shown["minutes"] == 30)
ok("and nowhere else: not by its number, not in the list, not in what the helper keeps", "#setup=" not in seen() + str(H.answered) + (h.DATA / "state.json").read_text() and '"done"' in seen())
ok("a second time takes a new request", no(ask("window", "ask", number=r["number"])))

# --- restart ---
ok("restart", "ok" in ask("Claude", "restart", id=id))
ok("not twice in 5 minutes", no(ask("Claude", "restart", id=id), "5 minutes"))
H.restarted.clear()
sh(f"nft add rule inet hbc_{id} input accept")
ok("not when its firewall was changed", no(ask("Claude", "restart", id=id), "firewall"))
ok("root can start it, which puts the firewall back", script("start").returncode == 0)
H.restarted.clear()
ok("then it restarts again", "ok" in ask("Claude", "restart", id=id))
sh(f"incus stop {id}")
H.restarted.clear()
ok("a stopped one is not started by Claude", no(ask("Claude", "restart", id=id), "not running"))
script("start")

# --- the shared data; the database itself is a stand-in here ---
ok("not on: nobody can be let in", no(approve(request(action="share", id=id)["number"]), "not on"))
logins = h.DATA / "shared"
logins.mkdir(mode=0o700)
real_shared = (LIB / "shared.py").read_text()
(LIB / "shared.py").write_text("""#!/usr/bin/python3 -I
import sys
from pathlib import Path
login = Path("/var/lib/home-base-containers/shared", sys.argv[2], "login")
Path("/run/called").open("a").write("shared " + " ".join(sys.argv[1:]) + "\\n")
if sys.argv[1] == "give":
    login.parent.mkdir(exist_ok=True)
    login.write_text("{}")
else:
    login.unlink(missing_ok=True)
""")
theirs = lambda: sorted(d for d in incus()["c"][id]["devices"] if d.startswith("shared"))
listed = lambda: ask("Claude", "list")["ok"]["people"][0].get("shared", False)
ok("Claude can not let anyone in", all(no(ask(by, do, id=id), "no such action") for by in ("Claude", "window") for do in ("share", "unshare")))
r = request(action="share", id=id)
ok("asking changes nothing", theirs() == [] and not listed())
ok("approved: the login and the socket are in the container", approve(r["number"]).get("ok", {}).get("status") == "done" and theirs() == ["shared", "shared-socket"] and listed())
ok("both read-only", all(incus()["c"][id]["devices"][d]["readonly"] == "true" for d in theirs()))
sh(f"incus snapshot create {id} daily-6")
ok("shut out: shut out of the database first, then out of the container", "ok" in ask("root", "unshare", id=id) and theirs() == [] and not listed() and f"shared take {id}" in Path("/run/called").read_text())
script("restore", "daily-6")
ok("an old snapshot does not bring it back", theirs() == [])
approve(request(action="share", id=id)["number"])
(LIB / "shared.py").write_text("#!/bin/sh\nrm /var/lib/home-base-containers/shared/$2/login; exit 1\n")
ok("a database that does not answer: out of the container all the same, and it says so", no(ask("root", "unshare", id=id), "did not answer") and theirs() == [])
(logins / "updated").touch()
ok("the database had its update", ask("Claude", "list")["ok"]["shared_old"] is False)
os.utime(logins / "updated", (0, 0))
ok("none for a month is said", ask("Claude", "list")["ok"]["shared_old"] is True)
(logins / "updated").unlink()
logins.joinpath(id).rmdir()
logins.rmdir()
(LIB / "shared.py").write_text(real_shared)

# --- snapshots, by hand on the server ---
for _ in range(5):
    script("snapshot")
    time.sleep(1.01)
snaps = lambda kind: sum(s.startswith(kind) for s in incus()["c"][id]["snaps"])
ok("five by hand, and never pushing out an old one", "already" in script("snapshot").stderr and snaps("manual") == 5)
before = snaps("before")
ok("restore keeps the state before it", script("restore", "fresh").returncode == 0 and snaps("before") == before + 1)
time.sleep(1.01)
box = lambda: incus()["c"][id]
today = box()["config"], box()["devices"]
ok("the settings that keep it in are set", today[0]["security.idmap.isolated"] == "true" and today[0]["limits.memory"] == "3GiB" and today[1]["eth0"]["security.ipv4_filtering"] == "true")
sh(f"incus config set {id} security.nesting=true limits.memory=99GiB security.syscalls.deny=; incus config device set {id} eth0 security.ipv4_filtering=false; incus snapshot create {id} daily-7")
Path("/run/called").write_text("")
restored = script("restore", "daily-7")
ok("an old snapshot gets today's protections back before it starts", restored.returncode == 0 and (box()["config"], box()["devices"]) == today and box()["status"] == "Running")
Path("/run/incus-breaks-at").write_text("^config set .*security.nesting")
ok("and stays stopped when that fails, also after a reboot", script("restore", "daily-7").returncode and box()["status"] == "Stopped" and box()["config"]["boot.autostart"] == "false")
ok("no way of starting it goes around that", script("start").returncode and box()["status"] == "Stopped")
Path("/run/incus-breaks-at").write_text("^config device add")
ok("nor halfway through the settings", script("restore", "daily-7").returncode and script("start").returncode and (box()["status"], box()["config"]["boot.autostart"]) == ("Stopped", "false"))
Path("/run/incus-breaks-at").write_text("^config set .*security.nesting")
script("restore", "daily-7")
Path("/run/incus-breaks-at").unlink()
ok("started by hand after that: today's protections", box()["config"]["limits.memory"] == "99GiB" and script("start").returncode == 0 and (box()["config"], box()["devices"], box()["status"]) == (*today, "Running"))
ok("a second try repairs it", script("restore", "daily-7").returncode == 0 and (box()["config"], box()["status"]) == (today[0], "Running"))
ok("not one that is not there", all("not there" in script("restore", s).stderr for s in ("daily-99", "fres", "manual-", "", "-x")))
for _ in range(3):
    time.sleep(1.01)
    updated = script("update").returncode
ok("update, of which the last three states before it are kept", updated == 0 and snaps("before") == 3)
busy = open(f"/run/hbc/lock/{id}")
fcntl.flock(busy, fcntl.LOCK_EX)
H.restarted.clear()
ok("one thing at a time for each container", no(ask("Claude", "restart", id=id), "busy") and script("snapshot").returncode == 4)
ok("also when a script has it", no(ask("root", "invite", id=id), "busy"))
busy.close()
H.restarted.clear()

# --- remove and put back ---
r = request(action="remove", id=id)
ok("a removal names whom the helper knows", (r["label"], r["id"]) == ("Zoë 2", id))
ok("declined is declined", "ok" in ask("window", "decline", number=r["number"]) and no(ask("window", "ask", number=r["number"]))
   and ask("Claude", "request-status", number=r["number"])["ok"]["status"] == "declined")
r = request(action="remove", id=id)
late = question(r["number"])
H.requests[r["number"]]["until"] = 0
ok("expired is expired", no(ask("window", "approve", number=r["number"], answer=phone.sign(late, ORIGIN)), "expired"))
r = request(action="remove", id=id)
ok("removed, with the other passkey", approve(r["number"], pc).get("ok", {}).get("status") == "done")
gone = incus()["c"][id]
ok("stopped, closed, and everything still there", gone["status"] == "Stopped" and gone["config"]["boot.autostart"] == "false" and gone["snaps"] and not caddy.exists()
   and f"disable -q --now hbc-door@{id}.socket" in Path("/run/called").read_text())
ok("no restart, no link, no second removal", all(no(x) for x in (ask("Claude", "restart", id=id), ask("root", "invite", id=id), *(ask("Claude", "request", action=a, id=id) for a in ("remove", "invite")))))
ok("its name stays taken", no(ask("Claude", "request", action="create", label="Zoë 2"), "removed ones"))
ok("put back", approve(request(action="put-back", id=id)["number"]).get("ok", {}).get("status") == "done" and ask("Claude", "list")["ok"]["people"][0]["state"] == "running")
approve(request(action="remove", id=id)["number"])
again = h.Helper()
ok("after a restart of the helper all is as it was, without the open requests", again.people[id]["state"] == "removed" and len(again.passkeys.keys()) == 2 and not again.requests)
real = h.fcntl.flock


def meanwhile(change):
    """Something else finishes with this container just before we get its lock."""
    def flock(*a):
        change()
        real(*a)
    h.fcntl.flock = flock


meanwhile(lambda: H.people[id].update(state="ready"))
ok("what was put back a moment ago is not deleted", no(ask("root", "purge", id=id), "not ready") and id in incus()["c"])
meanwhile(lambda: H.people[id].update(state="removed"))
H.people[id]["state"] = "ready"
ok("what was removed a moment ago is not started, nor asked for a link", no(ask("Claude", "restart", id=id), "not ready") and no(ask("root", "invite", id=id), "not ready"))
h.fcntl.flock = real
H.people[id]["until"] = 0
threading.Thread(target=H.tidy, daemon=True).start()
for _ in range(100):
    if id not in H.people:
        break
    time.sleep(0.1)
left = sh("nft list tables; ip link; iptables-save; ls -R /etc/home-base-containers /var/lib/home-base-containers /etc/systemd/system")
ok("after a week it is gone, with everything of it", id not in H.people and id not in left and id not in incus()["c"] and id not in incus()["pool"])

H.people[id] = {"label": "Zoë 2", "state": "removed", "created": 1, "until": 0, "prefix": "192.168.208"}
ok("stopped between deleting it and writing that down: the next try finishes it", "ok" in ask("root", "purge", id=id) and id not in H.people)

# --- making one fails halfway, or is interrupted ---
for where in ("^init", "^exec .*home-base install", "^snapshot create .* fresh"):
    Path("/run/incus-breaks-at").write_text(where)
    id = approve(request(action="create", label="Half")["number"])["ok"]["id"]
    how = wait(id)
    Path("/run/incus-breaks-at").unlink()
    left = sh("nft list tables; ip link; ls /etc/home-base-containers") + json.dumps(incus())
    ok(f"fails at {where}: said so, and nothing is left", how == "failed" and id not in left)
Path("/run/incus-breaks-at").write_text("^(init|storage delete)")
id = approve(request(action="create", label="Stuck")["number"])["ok"]["id"]
wait(id)
stuck = id
Path("/run/incus-breaks-at").unlink()
id = approve(request(action="create", label="Half")["number"])["ok"]["id"]
ok("and the name can be used again", wait(id) == "ready")
ok("one that could not be cleaned up stays on the list, and removing it does that", stuck in H.people and approve(request(action="remove", id=stuck)["number"]).get("ok")
   and stuck not in H.people and stuck not in sh("nft list tables; ls /etc/home-base-containers") + json.dumps(incus()))
H.people[id]["state"] = "making"
H.state.save()
H = h.Helper()
H.start()
ok("interrupted while making: cleaned up at the next start", H.people[id]["state"] == "failed" and id not in incus()["c"])

# --- the maximum ---
for name in ("One", "Two", "Three"):
    wait(approve(request(action="create", label=name)["number"])["ok"]["id"])
ok("three people is the maximum", no(ask("Claude", "request", action="create", label="Four"), "maximum is 3"))
ask("root", "max", number="4")
ok("until root raises it", "ok" in ask("Claude", "request", action="create", label="Four"))
free = 29
ok("not without enough disk", no(ask("Claude", "request", action="create", label="Five"), "disk"))
free = 100
ok("each has a network of its own", len({p["prefix"] for p in H.people.values() if p["state"] == "ready"}) == 3)

# --- a lost passkey ---
for x in ask("Claude", "list")["ok"]["requests"]:
    ask("window", "decline", number=x["number"])
r = request(action="create", label="Six")
pc.count -= 1
ok("a copied passkey (its counter goes back) is refused", no(approve(r["number"], pc)))
pc.count += 5
theirs = pc.sign(question(r["number"]), ORIGIN)
ok("home base may say that one is gone, and nothing more: it adds none", "ok" in ask("Claude", "forget", id=pc.public()["id"]) and no(ask("Claude", "forget", id=stranger.public()["id"], key="x")))
ok("then that one approves nothing any more, also with a question from before", no(ask("window", "approve", number=r["number"], answer=theirs)))
new, newer = Device(), Device()
home_base = [new.public(), newer.public()]
for device, replace, count in ((new, "yes", 1), (newer, "no", 2)):
    secret = new_link(replace=replace)
    join(device, secret)
    ok(f"{'instead of all others' if replace == 'yes' else 'and a second one'}: {count}", ask("root", "accept", link=secret, yes="yes")["ok"]["passkeys"] == count)
ok("the old one is out, the new one in", no(approve(r["number"], phone)) and "ok" in approve(r["number"], new))
(h.ETC / "home").write_text("new.example.org\n")
ok("home base at another address: passkeys of the old one count no more", ask("Claude", "list")["ok"]["passkeys"] == 2 and not h.Helper().passkeys.keys())
(h.ETC / "home").write_text(HOME + "\n")

# --- the real socket. This account is number 0 here, so the other numbers are pretended. ---
h.pwd.getpwnam = lambda name: type("P", (), {"pw_uid": 4242 if name == "hbc-web" else 4243, "pw_gid": 0})()
threading.Thread(target=h.main, daemon=True).start()
unpack, caller = h.struct.unpack, None
h.struct = type("S", (), {"unpack": staticmethod(lambda f, d: (1, caller, 1) if f == "3i" and caller is not None else unpack(f, d))})


def knock(text):
    for _ in range(50):
        try:
            c = socket.socket(socket.AF_UNIX)
            c.settimeout(5)
            c.connect(h.SOCKET)
            break
        except OSError:
            time.sleep(0.1)
    try:
        c.sendall(text)
        return c.makefile().readline()
    except OSError:
        return ""


ok("over the socket, as the real caller", "people" in knock(b'{"do":"list"}\n'))
ok("too long is not read", knock(b"x" * 70_000 + b"\n") == "")
caller = 4244
ok("an account that is not on the list hears nothing", knock(b'{"do":"list"}\n') == "")
caller = 4242
ok("the window gets its own list", "no such action" in knock(b'{"do":"list"}\n') and "expired" in knock(b'{"do":"ask","number":"AAAAAAAAAAAA"}\n'))
caller = 4243
ok("and so does the owner's account", "people" in knock(b'{"do":"list"}\n') and "no such action" in knock(b'{"do":"ask","number":"AAAAAAAAAAAA"}\n'))
print(f"{passed} passed, {failed} failed")
sys.stdout.flush()
os._exit(bool(failed))
