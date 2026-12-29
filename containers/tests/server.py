#!/usr/bin/python3
"""Home base with containers for other people on a real, EMPTY server, from this computer over ssh. See docs/server-test.md.

    tests/server.py ADMIN@SERVER DOMAIN [FIRST-STEP]

Every name under DOMAIN has to lead to the server. ADMIN needs sudo without a password. Home base gets an account of its
own, `hometest`, which begins with sudo and loses it by the steps that the installer shows. Changes that server
thoroughly, restarts it, and takes everything away at the end. Refuses one that is not empty."""
import json, re, secrets, shlex, socket, ssl, subprocess, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "tests"))
from authenticator import Device

ADMIN = DOMAIN = BASE = HOME = SITE = APPROVE = KEEP = None      # see main
OWNER = "hometest"                              # the account of home base, and so of Claude
FOLDER, results, step_name = "hbc-test", [], ""
CHECKS = sum(map(int, re.findall(r"\]=(\d+)", re.search(r"WANT=\((.*)\)", (REPO / "host/check.sh").read_text())[1]))) + 2      # and two for the address


def ssh(command, timeout=60, check=True, input=None, who=None):
    done = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ControlMaster=auto", "-o", "ControlPersist=60",
                           "-o", "ControlPath=~/.ssh/hbc-test-%C", who or ADMIN, command], capture_output=True, text=True, timeout=timeout, input=input)
    if check and done.returncode:
        raise RuntimeError(f"{command[:200]}: exit {done.returncode}\n{done.stdout[-3000:]}{done.stderr[-1500:]}")
    return done.stdout + (done.stderr if not check else "")


def claude(command, **how):
    """As the account of home base, which is that of its Claude."""
    return ssh(command, who=f"{OWNER}@{ADMIN.split('@')[1]}", **how)


def typed(command, *answers, timeout=60):
    """As a person at a terminal. Gives the exit code and what was said."""
    said = subprocess.run(["ssh", "-tt", "-o", "BatchMode=yes", ADMIN, command], input="".join(a + "\n" for a in answers), capture_output=True, text=True, timeout=timeout)
    return said.returncode, said.stdout


def root(command, **how):
    return ssh(f"sudo bash -c {shlex.quote(command)}", **how)


def inside(id, command, user="maker", **how):
    return root(f"incus exec {id} -- runuser -l {user} -c {shlex.quote(command)}", **how)


def ok(what, good, more=""):
    results.append((step_name, what, bool(good)))
    print(f"  {'PASS' if good else 'FAIL'}  {what}{'' if good else '   ' + str(more)[-1500:]}", flush=True)
    return good


def until(what, test, seconds):
    start = time.time()
    while time.time() - start < seconds:
        try:
            if test():
                return ok(f"{what} (after {time.time() - start:.0f} s, at most {seconds})", True)
        except (RuntimeError, subprocess.TimeoutExpired, OSError):
            pass
        time.sleep(1)
    return ok(f"{what} (within {seconds} s)", False)


def web(url, given=None, cookie=None):
    headers = {"Content-Type": "application/json", "Origin": re.match("https://[^/]+", url)[0], **({"Cookie": cookie} if cookie else {})}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, None if given is None else json.dumps(given).encode(), headers), timeout=200) as r:
            return r.status, r.read().decode(), r.headers.get("Set-Cookie", "").split(";")[0]
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode(), ""
    except (OSError, ssl.SSLError) as error:
        return 0, repr(error), ""


def api(what, **given):
    """Asks the approval window, as its page does."""
    code, said, _ = web(f"{APPROVE}/api/{what}", given)
    try:
        said = json.loads(said)
    except ValueError:
        said = {"refused": said}
    return said["ok"] if "ok" in said else said


class Page:
    """Home base's own page, signed in with a new passkey."""
    cookie = key = ""

    def post(self, path, **given):
        asked = urllib.request.Request(f"{SITE}/api/{path}", json.dumps(given).encode(), {"Content-Type": "application/json", "Origin": SITE, "Cookie": self.cookie, "X-Home-Base-Key": self.key})
        with urllib.request.urlopen(asked, timeout=30) as r:
            said = json.load(r)
            self.cookie = r.headers.get("Set-Cookie", self.cookie).split(";")[0]
        self.key = said.get("key") or self.key
        return said

    def set_up(self, link, device):
        self.post("setup", link=link, name="Phone", passkey=device.make({"publicKey": self.post("setup/options", link=link)}, SITE))

    def add(self, device, new):
        yes = device.sign({"publicKey": self.post("devices/add/confirm")}, SITE)
        self.post("devices/add", name="Laptop", passkey=new.make({"publicKey": self.post("devices/add/options", confirmation=yes)}, SITE))


def approve(number, device=0, origin=None):
    return api("approve", number=number, answer=devices()[device].sign(api("ask", number=number)["options"], origin or APPROVE))


def let_in(device, yes="yes"):
    """sudo hbc link: the link from the terminal, the signature in the window, and the answer in the terminal."""
    p = subprocess.Popen(["ssh", "-tt", "-o", "BatchMode=yes", ADMIN, "sudo hbc link"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    timer = threading.Timer(60, p.kill)
    timer.start()
    said = ""
    while not (link := re.search(rf"{re.escape(APPROVE)}/#setup=([\w-]{{43}})", said)):
        if not (line := p.stdout.readline()):
            raise RuntimeError(f"no link: {said}")
        said += line
    joined = api("join", link=link[1], answer=device.sign(api("join-ask", link=link[1])["options"], APPROVE))
    p.stdin.write(yes + "\n")
    p.stdin.flush()
    said += p.stdout.read()
    timer.cancel()
    return joined, said


def kept():
    return json.loads(KEEP.read_text())


def keep(**more):
    KEEP.touch(mode=0o600)
    KEEP.write_text(json.dumps({**json.loads(KEEP.read_text() or "{}"), **more}))


def same_server():
    """Going on is only for the server that step 0 found empty and marked."""
    mark = kept().get("mark") if KEEP.exists() else None
    if not mark or ssh(f"cat {FOLDER}/mark 2>/dev/null || true").strip() != mark:
        sys.exit("This is not the server that this test began on. Begin at step 0, on an empty one. Nothing was changed.")


def devices():
    """The owner's two passkeys, kept so a later step can go on. They are only good for this test server."""
    from cryptography.hazmat.primitives import serialization as s
    if "devices" not in kept():
        keep(devices=[[d.id.hex(), d.key.private_bytes(s.Encoding.PEM, s.PrivateFormat.PKCS8, s.NoEncryption()).decode()] for d in (Device(), Device())])
    found = []
    for id, key in kept()["devices"]:
        found.append(Device())
        found[-1].id, found[-1].key = bytes.fromhex(id), s.load_pem_private_key(key.encode(), None)
    return found


def people():
    return {p["label"]: p for p in mcp("people")["people"]}


def ours():
    """Only the people that this test made, known by their id."""
    ids = kept().get("people", [])
    return {name: p for name, p in people().items() if p["id"] in ids}


def made(name):
    """Remembers someone that this test just added."""
    keep(people=[*kept().get("people", []), *(p["id"] for label, p in people().items() if label == name)])


def holds(what, name):
    """Every check gave an answer, all of them good, and check.sh itself says so too."""
    said = ssh(f"sudo hbc check {shlex.quote(name)}; echo exit=$?", timeout=120, check=False)
    lines = said.splitlines()
    good = sum(line.startswith("PASS") for line in lines)
    return ok(f"{what} ({good} of {CHECKS} checks)", good == CHECKS and "exit=0" in lines and not any(line.startswith("FAIL") for line in lines),
              "\n".join(line for line in lines if not line.startswith("PASS")))


def mcp(tool, **given):
    """As the owner's Claude: the MCP program under the owner's own account."""
    line = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": given}})
    said = json.loads(claude("/usr/local/bin/hbc-mcp", input=line + "\n", timeout=220))["result"]
    return said.get("structuredContent") or {"refused": said["content"][0]["text"]}


def alive(person):
    return web(person["address"] + "/api/state")[0] == 200


STATE = r"""ss -Hltn | awk '{print $4}' | grep -vE ':(3276[89]|327[7-9][0-9]|32[89][0-9][0-9]|3[3-9][0-9]{3}|[45][0-9]{4}|6[0-9]{4})$' | sort -u; systemctl --failed --no-legend --plain | awk '{print $1}'
nft list ruleset | grep -v counter; iptables -S; ls /etc/systemd/system /etc/udev/rules.d; getent passwd | cut -d: -f1; getent group | cut -d: -f1; ip -br link | awk '{print $1}'"""
ASK_HELPER = """import socket,sys
s=socket.socket(socket.AF_UNIX); s.settimeout(5); s.connect('/run/hbc/helper.sock')
try: s.sendall(sys.argv[1].encode()+b'\\n'); print(s.makefile().readline() or 'nothing')
except OSError: print('nothing')"""
CONNECT = "import socket,sys\ntry: socket.create_connection((sys.argv[1],int(sys.argv[2])),3); print('open')\nexcept ConnectionRefusedError: print('refused')\nexcept OSError: print('no')"


def as_account(account, line):
    return root(f"runuser -u {account} -- python3 -c {shlex.quote(ASK_HELPER)} {shlex.quote(line)}", check=False)


def step_empty():
    """The server is empty and fits; how it is now is written down"""
    found = root("ls -d /srv/home-base-shared /var/lib/hbcshared /etc/app-space /etc/home-base-containers /var/lib/incus /var/lib/docker 2>/dev/null; true").split()
    found += root(f"ls -d /srv/home-base /etc/caddy /etc/apt/sources.list.d/*caddy* 2>/dev/null; command -v caddy; getent passwd {OWNER}; ss -Hltn 'sport = :80 or sport = :443'; true").splitlines()
    if found:
        sys.exit(f"This is not an empty server: {found}. Nothing was changed.")
    ok("Ubuntu 26.04", "26.04" in ssh("cat /etc/os-release"))
    ok("60 GB of free disk and 8 GB of memory, for two people and the shared data", int(root("df --output=avail -BG / | tail -1 | tr -dc 0-9")) >= 60 and int(root("awk '/MemTotal/{print $2}' /proc/meminfo")) > 6.5 * 2**20)
    ok("the names lead here", len({socket.gethostbyname(name) for name in (ADMIN.split("@")[1], HOME, f"approve.{HOME}", f"cxxxxxx.{BASE}")}) == 1)
    KEEP.unlink(missing_ok=True)
    keep(mark=secrets.token_hex(16))
    ssh(f"mkdir -p {FOLDER}; echo {kept()['mark']} >{FOLDER}/mark")
    root(f"({STATE}) >~{ADMIN.split('@')[0]}/{FOLDER}/before 2>&1; true")
    print("  security updates still to do:", ssh("apt list --upgradable 2>/dev/null | grep -c security || true").strip())


def closed_to(account):
    """Caddy takes no orders from this account, by the port nor by the socket."""
    tries = [root(f"runuser -u {account} -- curl -s -m 3 -o /dev/null -w '%{{http_code}}' {way}; true") for way in ("http://127.0.0.1:2019/config/", "--unix-socket /run/caddy-admin/admin.sock http://x/config/")]
    return ok(f"Caddy takes no orders from {account}", tries == ["000", "000"], tries)


def step_home_base():
    """Home base itself, for an account that can use sudo, as most people begin"""
    host = ADMIN.split("@")[1]
    root(f"""useradd -m -G sudo -s /bin/bash {OWNER}; echo '{OWNER} ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/{OWNER}; loginctl enable-linger {OWNER}
        cp -r /home/{ADMIN.split('@')[0]}/.ssh /home/{OWNER}/ && chown -R {OWNER}: /home/{OWNER}/.ssh; apt-get -qq update; apt-get -qq install -y git >/dev/null""", timeout=300)
    bundle = subprocess.run(["git", "-C", str(REPO.parent), "bundle", "create", "-q", "-", "HEAD"], capture_output=True, check=True).stdout
    subprocess.run(["ssh", "-o", "BatchMode=yes", f"{OWNER}@{host}", "cat >files"], input=bundle, check=True, timeout=120)
    claude("git init -q -b main home-base && cd home-base && git fetch -q ../files HEAD && git reset -q --hard FETCH_HEAD && rm ../files")
    said = claude("home-base/home-base install; echo exit=$?", timeout=900)
    ok("installs", "exit=0" in said, said)
    ok("containers are off, and nothing of them is there", "are off" in claude("home-base/home-base containers") and not root("ls -d /etc/home-base-containers /usr/local/bin/hbc 2>/dev/null; true"))
    # The makers of Caddy out of reach, for a moment: the name of their source leads nowhere.
    root("cp /etc/hosts /etc/hosts.hbc-test; echo 127.0.0.1 dl.cloudsmith.io >>/etc/hosts")
    try:
        said = claude(f"sh home-base/setup/caddy.sh {HOME}; echo exit=$?", timeout=300, check=False)
    finally:
        root("mv /etc/hosts.hbc-test /etc/hosts")
    ok("Caddy's makers out of reach: stops and says so, without Ubuntu's old one", "could not be fetched from its makers" in said and "exit=1" in said and not root("command -v caddy; ls /etc/apt/sources.list.d/*caddy* 2>/dev/null; true"), said)
    said = claude(f"sh home-base/setup/caddy.sh {HOME}; echo exit=$?", timeout=300, check=False)
    ok("its address, with a real certificate", f"{SITE} works." in said and "exit=0" in said, said)
    ok("Caddy is a current one, from its makers, and updates itself", re.search(r"v2\.(1[1-9]|[2-9]\d)", root("caddy version")) and
       "cloudsmith" in root("apt-cache policy caddy | grep -A1 '^ \\*\\*\\*'; true") and "cloudsmith/caddy/stable" in root("apt-config dump | grep Origins-Pattern; true"))
    phone, laptop = devices()
    page = Page()
    page.set_up(re.search(r"#setup=([\w-]{43})", claude("home-base/home-base link"))[1], phone)
    page.add(phone, laptop)
    ok("two passkeys, on its own page", len(json.loads(claude("home-base/home-base passkeys"))) == 2)


def step_install():
    """Switch containers on: first refused, then the rights taken away as shown, then on"""
    line = f"sudo /home/{OWNER}/home-base/containers/install.sh"
    nothing = lambda: not root("ls -d /etc/home-base-containers /usr/local/lib/home-base-containers /usr/local/bin/hbc 2>/dev/null; true")
    said = claude(f"home-base/home-base containers {BASE}")
    ok("home base shows the command and the two names", f"{line} {BASE} {HOME}" in said and f"approve.{HOME}" in said, said)
    ok("a wrong name: says so, changes nothing", "Nothing was changed" in typed(f"{line} wrong_name {HOME}")[1] and nothing())
    said = claude(f"echo 1 | {line} {BASE} {HOME}", check=False)
    ok("a helpful Claude cannot switch it on without a terminal", "in your own terminal" in said and nothing(), said)
    code, said = typed(f"{line} {BASE} {HOME}", "2")
    ok("it says that this account can become administrator, shows the steps, and changes nothing", code and "the group sudo" in said and "without a password" in said and nothing(), said)
    ok("the steps name both ways to take away", f"gpasswd -d {OWNER} sudo" in said and f"/etc/sudoers.d/{OWNER}" in said, said)
    root(f"gpasswd -d {OWNER} sudo; rm /etc/sudoers.d/{OWNER}; systemctl reboot", check=False)
    until("the server is back, with home base", lambda: web(SITE + "/api/state")[0] == 200, 300)
    ok("home base's account cannot become administrator any more", "exit=1" in claude("sudo -n true; echo exit=$?", check=False))
    ok("Caddy as it comes takes orders from every program: this test can fail", claude("curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:2019/config/", check=False) == "200")
    code, said = typed(f"{line} {BASE} {HOME}", "yes", timeout=900)
    ok("with a yes it goes on", code == 0 and "You choose" not in said and "sudo hbc link" in said, said)
    ok("it says that Caddy was open until now", "Caddy was here before" in said, said)
    for account in (OWNER, "nobody"):
        closed_to(account)
    root("systemctl reload caddy")
    closed_to(OWNER)
    until("the window answers over https, with a real certificate", lambda: web(APPROVE + "/")[0] == 200, 90)
    ok("home base itself still answers", web(SITE + "/api/state")[0] == 200)
    ok("nothing failed", not root("systemctl --failed --no-legend"))
    ok("the helper finds no way around the approvals", json.loads(as_account(OWNER, '{"do":"list"}'))["ok"]["rights"] == [])
    before = root("sha256sum /etc/caddy/Caddyfile /etc/home-base-containers/*")
    ok("again: fine, and nothing else than before", typed(f"{line} {BASE} {HOME}", "yes", timeout=300)[0] == 0 and root("sha256sum /etc/caddy/Caddyfile /etc/home-base-containers/*") == before)
    root("systemctl reboot", check=False)
    until("after a reboot", lambda: web(APPROVE + "/")[0] == 200 and web(SITE + "/api/state")[0] == 200, 300)
    closed_to(OWNER)


def step_passkeys():
    """Home base's two passkeys may approve"""
    phone, laptop = devices()
    number = mcp("add_person", name="Too early")["number"]
    ok("nothing can be approved before", "2 passkeys" in api("ask", number=number).get("refused", ""))
    ok("no link without a terminal", "in your own terminal" in ssh("sudo hbc link", check=False))
    joined, said = let_in(phone, "no")
    ok("after a no it does not count", "refused" not in joined and "not let in" in said and not json.loads(root("cat /var/lib/home-base-containers/state.json 2>/dev/null || echo '{}'")).get("keys"), said)
    ok("after a yes it does, and one more is asked for", "One more is needed" in let_in(phone)[1])
    ok("and the other", "One more" not in let_in(laptop)[1])
    ok("a passkey that home base does not have is refused", "refused" in let_in(Device(), "no")[0])
    ok("a signature given on home base's own page is worth nothing", "refused" in approve(number, origin=SITE))
    ok("the request can be dropped", "refused" not in api("decline", number=number))


def step_accounts():
    """Who may ask the helper what, with the real accounts"""
    ok("a stranger on the server hears nothing", as_account("nobody", '{"do":"list"}').strip() == "nothing")
    ok("the window's account may only show and pass on", all("no such action" in as_account("hbc-web", f'{{"do":"{do}"}}') for do in ("list", "request", "purge", "link", "create", "accept", "forget")))
    ok("Claude's account cannot approve, nor see a first link, nor let a passkey in", all("no such action" in as_account(OWNER, f'{{"do":"{do}"}}') for do in ("approve", "invite", "ask", "create", "link", "join", "accept")))
    ok("Claude's account can list", "people" in as_account(OWNER, '{"do":"list"}'))
    ok("nobody gets to the window past Caddy", all("Permission" in root(f"runuser -u {who} -- curl -sS --unix-socket /run/hbc/web/web.sock http://x/", check=False) for who in ("nobody", OWNER)))
    print("  " + root("systemd-analyze security --no-pager hbc-web.service | tail -1", check=False).strip())


def step_add():
    """Two people: one asked for by Claude and approved with the passkey, one with sudo hbc add"""
    r = mcp("add_person", name="Test One")
    ok("Claude's request waits", r.get("status") == "waiting" and not people(), r)
    start = time.time()
    ok("approved with the passkey", approve(r["number"]).get("status") == "done")
    made("Test One")
    until("the first container is made", lambda: ours()["Test One"]["state"] not in ("making",), 1200)
    ok("and runs", ours()["Test One"]["state"] == "running", root("journalctl -u hbc-helper -n 60 --no-pager"))
    print(f"  *** making the first one took {(time.time() - start) / 60:.1f} minutes ***")
    start = time.time()
    try:
        said = ssh("sudo hbc add Test Two", timeout=1500, check=False)
    finally:
        made("Test Two")
    two = people().get("Test Two", {})
    ok("sudo hbc add ends with this person's link", re.search(rf"https://{two.get('id')}\.{re.escape(BASE)}/#setup=[\w-]{{43}}", said), said)
    ok("Claude Code was there before home base came, so it is not fetched twice", inside(ours()["Test One"]["id"],
       "[ $(stat -Lc %W ~/.local/bin/claude) -gt 0 ] && [ $(stat -Lc %W ~/.local/bin/claude) -lt $(stat -c %W ~/.local/share/home-base) ] && echo yes", check=False).strip() == "yes")
    print(f"  *** making the second one took {(time.time() - start) / 60:.1f} minutes ***")


def step_check():
    """Every protection, for real"""
    for name in ("Test One", "Test Two"):
        until(f"{name}: the address has its certificate", lambda: alive(ours()[name]), 90)
        holds(f"{name}: all protections hold, and the address", name)
    one, two = ours()["Test One"], ours()["Test Two"]
    ip = {p["id"]: root(f"sed -n s/^PREFIX=//p /etc/home-base-containers/{p['id']}.conf").strip() + ".2" for p in (one, two)}
    ok("one cannot reach the other", all(inside(one["id"], f"python3 -c {shlex.quote(CONNECT)} {ip[two['id']]} {port}").strip() == "no" for port in (22, 8080)))
    limits = f"-p IPAddressDeny=any -p IPAddressAllow={ip[one['id']]} -p User=hbc-door"
    tries = {to: root(f"systemd-run -q --pipe {limits} python3 -c {shlex.quote(CONNECT)} {ip[to]} 8080", check=False).strip() for to in ip}
    ok("a door reaches only its own container", tries == {one["id"]: "open", two["id"]: "no"}, tries)
    # Written, not only asked for; and a small one first, to see that the try itself works.
    said = inside(one["id"], "for m in 100 4096; do python3 -c \"x=b'x'*($m<<20); print('done', $m)\"; done", check=False, timeout=120)
    ok("memory: 100 MB works, 4 GB is refused", "done 100" in said and "done 4096" not in said, said)
    said = inside(one["id"], "for m in 100 11264; do head -c ${m}M /dev/zero >big && echo done $m; rm -f big; done", check=False, timeout=400)
    ok("disk: 100 MB works, 11 GB is refused", "done 100" in said and "done 11264" not in said, said)
    ok("programs: 3000 at once are refused", 100 < int(inside(one["id"], "python3 -c 'import subprocess\nn=0\ntry:\n  p=[]\n  for n in range(3000): p.append(subprocess.Popen([\"sleep\",\"20\"]))\nexcept OSError: pass\nprint(n)' 2>/dev/null; true", timeout=120).split()[-1]) < 2100)
    ports = [21, 22, 25, 53, 80, 111, 443, 2019, 3000, 5432, 6379, 8000, 8080, 8320, 8321, 8443, 9000]
    host = ADMIN.split("@")[1]
    def open_port(p):
        try:
            socket.create_connection((host, p), 3).close()
            return p
        except OSError:
            return None
    with ThreadPoolExecutor(20) as pool:
        found = {p for p in pool.map(open_port, ports) if p}
    ok("from outside only ssh and the web answer", found <= {22, 80, 443} and {80, 443} <= found, found)
    root(f"nft delete table inet hbc_{two['id']}")
    until("its firewall gone: the watch stops the container", lambda: ours()["Test Two"]["state"] == "stopped", 40)
    ok("Claude cannot start it again", "not running" in mcp("restart_person", id=two["id"]).get("refused", ""))
    ok("the administrator can", "Done" in ssh("sudo hbc start 'Test Two'", timeout=200))
    until("and it answers again", lambda: alive(two), 90)
    holds("and all protections hold again", "Test Two")


def step_link():
    """The first sign-in link, and home base behind it"""
    one = ours()["Test One"]
    until("home base answers over https, with a real certificate", lambda: alive(one), 60)
    r = mcp("first_link", id=one["id"])
    ok("Claude can only ask for the link", r.get("status") == "waiting" and "#setup=" not in json.dumps(r), r)
    said = approve(r["number"], 1)
    ok("the signature gives the link and its QR code", said.get("link", "").startswith(one["address"] + "/#setup=") and "<svg" in said.get("qr", ""), said)
    ok("and nobody hears it afterwards", "#setup=" not in json.dumps([mcp("request_status", number=r["number"]), mcp("people"), api("ask", number=r["number"])]) + root("journalctl -u hbc-helper -u hbc-web --no-pager"))


def notes(who, words, **how):
    """`home-base knowledge` as the owner (None) or in someone's container. Gives what it said, also when that is a refusal."""
    command = f"home-base/home-base knowledge {words}"
    return claude(command, check=False, **how) if who is None else inside(who, command, check=False, **how)


def saves(who, title):
    return f'"{title}"' in notes(who, "save --shared " + shlex.quote(json.dumps({"kind": "list", "title": title}))) or sees(who, title)


def sees(who, title):
    return f'"{title}"' in notes(who, "find --shared")


def query(who, login, sql, password=None, database="shared"):
    """Straight at the database, with the programs of that person's own home base: past what home base would refuse."""
    at = "~/.local/share/home-base/postgres-programs"
    command = f"PGPASSWORD={password or login['password']} LD_LIBRARY_PATH={at}/lib {at}/bin/psql -h /srv/home-base-shared/s -U {login['user']} -d {database} -Atc {shlex.quote(sql)}"
    return claude(command, check=False) if who is None else inside(who, command, check=False)


def login(id):
    return json.loads(root(f"cat /var/lib/home-base-containers/shared/{id}/login"))


def hang():
    """The shared database hangs, also for who asks it to stop: systemd lets a paused one go on for that, so it is paused again and again.
    It ends by itself too, for when a step breaks off."""
    root("systemd-run -q --collect --unit=hbc-test-hang -p RuntimeMaxSec=900 sh -c 'while :; do systemctl kill -s STOP hbc-shared; sleep 0.1; done'")


def share(what, name, device=0):
    """share or unshare, asked by Claude and approved with the passkey."""
    return approve(mcp(f"{what}_with_person", id=ours()[name]["id"])["number"], device)


def step_shared():
    """The shared data: on, in, out, and nothing more than that"""
    one, two = (ours()[name]["id"] for name in ("Test One", "Test Two"))
    ok("off: nobody can be let in", "not on" in str(share("share", "Test One")) and not root("ls -d /srv/home-base-shared /var/lib/hbcshared 2>/dev/null; true"))
    ok("home base keeps shared data itself", "address" in claude("home-base/home-base knowledge on && systemctl --user restart home-base && home-base/home-base address", check=False))
    until("its database runs", lambda: saves(None, "From before"), 180)
    for id in (one, two):
        inside(id, "home-base/home-base knowledge on && home-base/home-base install", timeout=400)
    claude("systemctl --user stop home-base")
    code, said = typed("sudo hbc shared on", timeout=1200)
    ok("home base is off, so its shared data can not move: stops, and home base keeps it", code and "Nobody was let in yet" in said and not root("ls -d /srv/home-base-shared 2>/dev/null; true"), said)
    claude("systemctl --user start home-base")
    until("home base has it still", lambda: sees(None, "From before"), 90)
    start = time.time()
    code, said = typed("sudo hbc shared on", timeout=1200)
    ok("on", code == 0 and "for you alone" in said, said)
    print(f"  *** switching on took {time.time() - start:.0f} s ***")
    ok("what was there has moved", sees(None, "From before"), notes(None, "find --shared"))
    ok("again changes nothing", typed("sudo hbc shared on", timeout=1200)[0] == 0 and sees(None, "From before"))
    ok("all of it runs under its own account", set(root("ps -o user:20= -p $(paste -sd, /sys/fs/cgroup/system.slice/hbc-shared.service/cgroup.procs)").split()) == {"hbc-shared"})
    ok("no port, and no way to its files for Claude's account", not root("ss -Hltnp | grep postgres; true") and all("denied" in claude(f"ls {path}", check=False) for path in ("/var/lib/hbcshared/data", "/var/lib/home-base-containers/shared")))
    ok("it can not write in its own programs", root("""pid=$(systemctl show -p MainPID --value hbc-shared); nsenter -t $pid -m runuser -u hbc-shared -- touch /var/lib/hbcshared/programs/x 2>&1; true""").count("Read-only") == 1)
    # A connection within the limits that the service has now, and the same one without them, to see that the try works.
    limits = " ".join(f"-p {shlex.quote(line)}" for line in root("systemctl show -p RestrictAddressFamilies -p IPAddressDeny hbc-shared").splitlines() if not line.endswith("="))
    tries = [root(f"systemd-run -q --pipe -p User=hbc-shared {each} python3 -c {shlex.quote(CONNECT)} 1.1.1.1 443", check=False).strip() for each in (limits, "")]
    ok("it can not use the network", limits and tries == ["no", "open"], (limits, tries))
    ok("nobody else is in it yet", all("From before" not in notes(id, "find --shared") for id in (one, two)) and inside(one, "ls -A /srv/home-base-shared 2>/dev/null; true").strip() == "")

    ok("let in, with the passkey", share("share", "Test One").get("status") == "done")
    until("reads and writes, without a restart", lambda: sees(one, "From before") and saves(one, "By one"), 60)
    ok("the owner sees it", sees(None, "By one"))
    ok("the other one still does not", "By one" not in notes(two, "find --shared"))
    ok("in the container only the login and the socket, read-only", inside(one, "ls /srv/home-base-shared; touch /srv/home-base-shared/x /srv/home-base-shared/s/x 2>&1; true").split()[:2] == ["login", "s"] and "x" not in inside(one, "ls /srv/home-base-shared /srv/home-base-shared/s").split())
    holds("all protections hold with it", "Test One")
    mine = login(one)
    ok("that login works past home base too, so what follows can fail", query(one, mine, "select 1").strip() == "1")
    ok("but may make nothing, nor become somebody else", all("ERROR" in query(one, mine, sql) for sql in ("create table x (a int)", "drop table item", "truncate item", "set role home_base", "set role keeper", "set role structure", "copy item to program 'id'", "select pg_read_file('/etc/passwd')")))
    ok("nor get into another database", all(query(one, mine, "select 1", database=each).strip() != "1" for each in ("postgres", "template1")))
    with ThreadPoolExecutor(2) as pool:
        update = pool.submit(typed, "sudo hbc shared update", timeout=1500)
        time.sleep(3)
        said = ssh("sudo hbc share 'Test Two'", timeout=300, check=False)
        ok("letting in during an update: waits, or says that it is busy", "Done." in said or "journalctl" in said, said)
        ok("and the update is good", update.result()[0] == 0, update.result()[1])
    if "Done." not in said:
        ok("then it works", "Done." in ssh("sudo hbc share 'Test Two'", timeout=300, check=False))
    until("both are in", lambda: sees(one, "From before") and saves(two, "By two"), 60)
    theirs = login(two)
    ok("one login is not good with the password of the other", theirs["user"] != mine["user"] and "authentication failed" in query(one, theirs, "select 1", mine["password"]))

    ssh("sudo hbc snapshot 'Test One'")
    with ThreadPoolExecutor(1) as pool:
        long = pool.submit(query, one, mine, "select pg_sleep(25)")
        until("a long question runs", lambda: "pg_sleep" in root("ps -eo args | grep -c 'postgres: .*SELECT' | sed 's/^[1-9].*/pg_sleep/'"), 10)
        start = time.time()
        ok("shut out during it", share("unshare", "Test One", 1).get("status") == "done")
        said = long.result()
        ok("that question ended at once", time.time() - start < 20 and ("terminating" in said or "closed" in said), f"{time.time() - start:.0f} s {said}")
    ok("nothing of it is left in the container", inside(one, "ls -A /srv/home-base-shared; true").strip() == "" and not sees(one, "From before"))
    ok("the login is worth nothing any more, also not from the server", "authentication failed" in query(None, mine, "select 1") or "not permitted" in query(None, mine, "select 1"))
    ok("what they wrote stays", sees(None, "By one") and sees(two, "By one"))
    name = [n for n, _ in ours()["Test One"]["snapshots"] if n.startswith("manual")][-1]
    ssh(f"sudo hbc restore 'Test One' {name}", timeout=900, check=False)
    until("a snapshot from when they were in is back", lambda: alive(ours()["Test One"]), 120)
    ok("and does not let them in", inside(one, "ls -A /srv/home-base-shared; true").strip() == "" and not sees(one, "From before"))

    ok("in again", "Done." in ssh("sudo hbc share 'Test One'", timeout=300, check=False) and login(one)["user"] != mine["user"])
    hang()
    start = time.time()
    said = str(share("unshare", "Test One"))
    ok("the database hangs: out of the container all the same, and it says so", time.time() - start < 170 and "did not answer" in said and inside(one, "ls -A /srv/home-base-shared; true").strip() == "", said)
    root("systemctl stop hbc-test-hang; systemctl kill -s CONT hbc-shared; ls /var/lib/home-base-containers/shared/*.out")
    code, said = typed("sudo hbc shared update", timeout=1500)
    ok("when it works again that login ends", code == 0 and not root("ls /var/lib/home-base-containers/shared/*.out 2>/dev/null; true"), said)

    free = int(root("df --output=avail -BM / | tail -1 | tr -dc 0-9"))
    root("runuser -u hbc-shared -- sh -c 'head -c 20G /dev/zero >/var/lib/hbcshared/data/full'", check=False, timeout=900)
    ok("its disk is full, and the server keeps 5 GB", int(root("df --output=avail -BG / | tail -1 | tr -dc 0-9")) >= 5 and free - int(root("df --output=avail -BM / | tail -1 | tr -dc 0-9")) < 10400)
    ok("the people and home base go on", all(alive(p) for p in ours().values()) and web(SITE + "/api/state")[0] == 200)
    root("rm /var/lib/hbcshared/data/full")
    until("with room again it works by itself", lambda: saves(two, "After full"), 150)

    copy = ssh("sudo hbc shared copies").split()
    ok("there is a copy", copy and copy[0][:2] == "20", copy)
    ssh(f"umask 077; sudo hbc shared backup >{FOLDER}/shared.dump")
    ok("which can be taken away", ssh(f"head -c 5 {FOLDER}/shared.dump") == "PGDMP")
    saves(None, "After backup")
    ok("not put back by a helpful Claude", "in your own terminal" in ssh(f"echo restore | sudo hbc shared restore {copy[-1]}", check=False) and sees(None, "After backup"))
    newest = ssh("sudo hbc shared copies").split()[-1]
    ok("put back, by its name", typed(f"sudo hbc shared restore {newest}", "restore", timeout=300)[0] == 0 and not sees(None, "After backup") and sees(None, "After full"))
    saves(None, "After backup")
    ok("put back, from a file", typed(f"sudo hbc shared restore {FOLDER}/shared.dump", "restore", timeout=300)[0] == 0 and not sees(None, "After backup"))
    ok("with everything that was in it", all(sees(None, title) for title in ("From before", "By one", "By two", "After full")), notes(None, "find --shared"))
    ok("and who is in is still in", saves(two, "After restore") and sees(None, "After restore"))
    ssh(f"rm {FOLDER}/shared.dump")


def shared_after_reboot():
    two = ours()["Test Two"]["id"]
    ok("the container has the real socket, not an empty folder", inside(two, "[ -S /srv/home-base-shared/s/.s.PGSQL.5432 ] && echo yes", check=False).strip() == "yes")
    until("the shared data works", lambda: sees(two, "After restore") and sees(None, "After restore"), 120)


def step_restart():
    """Restart a container, then the server"""
    one = ours()["Test One"]
    ok("restart", mcp("restart_person", id=one["id"]).get("tool") == "restart_person")
    until("it answers again", lambda: alive(one), 60)
    ok("not twice in 5 minutes", "5 minutes" in mcp("restart_person", id=one["id"]).get("refused", ""))
    boot = ssh("cat /proc/sys/kernel/random/boot_id")
    root("systemctl reboot", check=False)
    until("the server is back", lambda: ssh("cat /proc/sys/kernel/random/boot_id", timeout=10) != boot, 300)
    until("the window answers", lambda: web(APPROVE + "/")[0] == 200, 120)
    closed_to(OWNER)
    until("both people's home bases answer", lambda: all(alive(p) for p in ours().values()), 180)
    ok("nothing failed", not root("systemctl --failed --no-legend"), root("systemctl --failed --no-legend"))
    shared_after_reboot()
    step_check()


def step_snapshots():
    """Snapshot, restore and update, by hand"""
    one = ours()["Test One"]
    inside(one["id"], "echo keep >~/apps/kept")
    root(f"incus config set {one['id']} limits.processes=4000")     # as if this snapshot is from before a protection
    ssh("sudo hbc snapshot 'Test One'")
    root(f"incus config set {one['id']} limits.processes=2000")
    name = [n for n, _ in ours()["Test One"]["snapshots"] if n.startswith("manual")][-1]
    inside(one["id"], "rm ~/apps/kept")
    said = ssh(f"sudo hbc restore 'Test One' {name}", timeout=900, check=False)
    ok("an old snapshot gets today's protections", root(f"incus config get {one['id']} limits.processes").strip() == "2000" and "FAIL" not in said and "Done." in said, said)
    until("it answers after that", lambda: alive(one), 90)
    holds("and all protections hold after the restore", "Test One")
    ok("restore brings a file back", inside(one["id"], "cat ~/apps/kept").strip() == "keep")
    # A version that differs in one line, by the installer again, and then to the containers.
    claude("cd home-base && echo >>README.md && git -c user.name=test -c user.email=test@localhost commit -qam 'Another version'")
    ok("the installer again takes the new version", typed(f"sudo /home/{OWNER}/home-base/containers/install.sh {BASE} {HOME}", "yes", timeout=300)[0] == 0)
    ok("and says who has another one", ssh("sudo hbc list").count("another version") == 2 and "sudo hbc update all" in claude("home-base/home-base health", check=False))
    ok("getting a version by itself is refused", "not possible yet" in ssh("sudo hbc update", check=False))
    start = time.time()
    said = ssh("sudo hbc update all", timeout=1500, check=False)
    ok("update both", said.count("Done.") == 2 and "another version" not in ssh("sudo hbc list"), said)
    print(f"  *** updating two took {time.time() - start:.0f} s ***")
    until("they answer", lambda: all(alive(p) for p in ours().values()), 90)
    for name in ("Test One", "Test Two"):
        holds(f"{name}: all protections hold after the update", name)
    ok("the file is still there", inside(one["id"], "cat ~/apps/kept").strip() == "keep")
    backup(one)


def backup(one):
    """A backup put back, with the key that not even the person's own account may read. That key comes with the chat."""
    key = "/home/maker/.local/share/home-base/handed.key"
    look = lambda: root(f"incus exec {one['id']} -- sh -c 'stat -c \"%a %U:%G\" {key}; sha256sum <{key}'", check=False).split()
    inside(one["id"], "home-base/home-base chat on && home-base/home-base install", timeout=300)
    until("with the chat on it answers", lambda: alive(one), 60)
    before = look()
    ok("the key is there, for nobody", before[:2] == ["0", "maker:maker"], before)
    file = f"{FOLDER}/backup.tar.gz"
    start = time.time()
    said = ssh(f"umask 077; sudo hbc backup 'Test One' >{file}; echo exit=$?", timeout=900, check=False)
    ok("backup, as root in the container", "exit=0" in said and "handed.key" in ssh(f"tar -tzf {file} | grep handed.key || true", timeout=120), said)
    print(f"  *** {ssh(f'du -h {file}').split()[0]} in {time.time() - start:.0f} s ***")
    until("it answers again after that", lambda: alive(one), 90)
    ssh(f"head -c 1000000 {file} >{file}.half")
    said = ssh(f"sudo hbc restore-backup 'Test One' <{file}.half", timeout=300, check=False)
    ok("half a backup is refused, and changes nothing", "Nothing was changed" in said and look() == before, said)
    for what, how in (("backup", ">/dev/null"), ("restore-backup", f"<{file}")):
        said = ssh(f"sudo timeout 2 hbc {what} 'Test One' {how}; echo exit=$?", timeout=300, check=False)
        ok(f"{what}, cut off after 2 s", "exit=124" in said, said)
        until("everything of this person runs again", lambda: alive(one), 90)
        ok("with a whole home, and nothing left beside it", look() == before and root(f"incus exec {one['id']} -- ls -A /home").split() == ["maker"])
    root(f"incus exec {one['id']} -- rm -rf {key} /home/maker/apps/kept")
    said = ssh(f"sudo hbc restore-backup 'Test One' <{file}", timeout=1200, check=False)
    ok("put back", "Done." in said, said)
    ok("the same key, with its rights and owner", look() == before, look())
    ok("and the file", inside(one["id"], "cat ~/apps/kept").strip() == "keep")
    until("it answers", lambda: alive(one), 90)
    ssh(f"rm {file} {file}.half")


def step_remove():
    """Remove, and undo it"""
    one = ours()["Test One"]
    ok("removed", approve(mcp("remove_person", id=one["id"])["number"]).get("status") == "done")
    until("its address is closed", lambda: not alive(one), 30)
    ok("the other one still answers", alive(ours()["Test Two"]))
    ok("put back", approve(mcp("put_back_person", id=one["id"])["number"], 1).get("status") == "done")
    until("it answers", lambda: alive(one), 90)
    ok("with everything in it", inside(one["id"], "cat ~/apps/kept").strip() == "keep")


def step_gone():
    """Take everything away"""
    others = set(people()) - set(ours())
    if others:
        raise RuntimeError(f"there are people here that this test did not make, so nothing is taken away: {sorted(others)}")
    ok("not while there are people", "still people" in typed("sudo hbc uninstall", "uninstall")[1])
    ok("not by a helpful Claude", all("in your own terminal" in ssh(f"echo x | sudo hbc {what}", check=False) for what in ("uninstall", "purge 'Test Two'", "remove 'Test Two'")))
    hang()     # from here on it hangs, and nothing may wait for it
    for name, p in ours().items():
        if p["state"] != "removed":
            approve(mcp("remove_person", id=p["id"])["number"])
        typed(f"sudo hbc purge {shlex.quote(name)}", name, timeout=300)
    ok("nobody left, also not in Incus", not people() and not root("incus list -f csv; incus storage list -f csv").strip())
    ok("the shared data keeps it on", "shared data is still on" in typed("sudo hbc uninstall", "uninstall")[1])
    ok("not by a helpful Claude either", "in your own terminal" in ssh("echo delete | sudo hbc shared off", check=False))
    start = time.time()
    code, said = typed("sudo hbc shared off", "delete", timeout=300)
    took = time.time() - start
    root("systemctl stop hbc-test-hang", check=False)
    ok("and it did hang: it had to be ended", took > 45, f"{took:.0f} s")
    ok("a database that hangs can go", code == 0 and not root("ls -d /srv/home-base-shared /var/lib/hbcshared /var/lib/home-base-containers/shared* 2>/dev/null; getent passwd hbc-shared; true"), said)
    until("home base has its own shared data again, from before", lambda: sees(None, "From before") and not sees(None, "After restore"), 60)
    said = typed("sudo hbc uninstall", "uninstall", timeout=60)[1]
    ok("uninstalled", "Gone." in said, said)
    ok("home base itself stays, and says that it is off", web(SITE + "/api/state")[0] == 200 and "are on" not in claude("home-base/home-base containers"))
    root(f"({STATE}) >~{ADMIN.split('@')[0]}/{FOLDER}/after 2>&1; true")
    print("  what differs from before (expected: things of the packages that stay, such as caddy and incus, and forwarding):")
    different = ssh(f"diff {FOLDER}/before {FOLDER}/after", check=False)
    print("    " + different.replace("\n", "\n    "))
    ok("nothing of ours is left", "hbc" not in different and not root("ls -d /etc/home-base-containers /run/hbc /usr/local/bin/hbc* 2>/dev/null; true"), different)
    KEEP.unlink()


STEPS = [step_empty, step_home_base, step_install, step_passkeys, step_accounts, step_add, step_check, step_link, step_shared, step_restart, step_snapshots, step_remove, step_gone]


def main(admin, domain, first="0"):
    global ADMIN, DOMAIN, BASE, HOME, SITE, APPROVE, KEEP, step_name
    ADMIN, DOMAIN, BASE, HOME, first = admin, domain, f"people.{domain}", f"home.{domain}", int(first)
    SITE, APPROVE = f"https://{HOME}", f"https://approve.{HOME}"
    KEEP = Path.home() / f".cache/hbc-test/server-{domain}.json"
    if "@" not in ADMIN or ADMIN.startswith("root@"):
        sys.exit("Give an ordinary account with sudo, not root. docs/server-test.md tells how to make one.")
    if first:
        same_server()
    begin = time.time()
    for number, step in enumerate(STEPS):
        if number < first:
            continue
        step_name, start = step.__doc__.split("\n")[0], time.time()
        print(f"\n{number}. {step_name}", flush=True)
        try:
            step()
        except Exception as error:
            ok("this step could be finished", False, f"{type(error).__name__}: {error}")
            print(f"\nStopped. After repairing: {sys.argv[0]} {ADMIN} {DOMAIN} {number}")
            break
        print(f"  {time.time() - start:.0f} s")
    bad = [r for r in results if not r[2]]
    print(f"\n{len(results) - len(bad)} passed, {len(bad)} failed, {(time.time() - begin) / 60:.0f} minutes")
    return bool(bad)


if __name__ == "__main__":
    if not 3 <= len(sys.argv) <= 4:
        sys.exit(__doc__)
    sys.exit(main(*sys.argv[1:]))
