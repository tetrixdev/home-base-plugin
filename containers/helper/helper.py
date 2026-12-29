#!/usr/bin/python3
"""The only part with administrator rights: a fixed list of actions, asked for over a local socket.

One JSON line in, one out. Who asks is known from the kernel, for every connection: root, the account of the
web part, or the owner's own account (where home base and Claude run). Each has its own list, at the end of this file.
Nothing here takes a command, a path or a setting, and every argument has a strict pattern.
"""
import fcntl, ipaddress, json, os, pwd, re, secrets, shutil, signal, socket, struct, subprocess, sys, threading, time
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))     # python -I leaves this folder out
from passkeys import CREDENTIAL, Passkeys, Refused, plain

LIB = "/usr/local/lib/home-base-containers"
ETC = Path("/etc/home-base-containers")
DATA = Path("/var/lib/home-base-containers")
SOCKET, LOCKS = "/run/hbc/helper.sock", "/run/hbc/lock"     # the locks as in host/common.sh
WEB_USER = "hbc-web"
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C.UTF-8", "HOME": "/root"}
POOL_GB, KEEP_FREE_GB, MEMORY_GB = 15, 15, 3     # as in host/common.sh
REQUEST_SECONDS = 10 * 60
OPEN_REQUESTS = 3
RESTART_SECONDS = 5 * 60
KEEP_REMOVED = 7 * 24 * 3600

ID = r"c[a-z0-9]{6}"
LABEL = r"[^\W_](?:[^\W_]|[ -]){0,29}"           # letters and digits of any language, spaces, -


def run(*command, timeout=60, limit=200_000, env=ENV):
    """A fixed command, never through a shell. Reads at most `limit` bytes of what it says."""
    process = subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, start_new_session=True)

    def stop():                                  # with everything it started, or reading would go on
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    timer = threading.Timer(timeout, stop)
    timer.start()
    try:
        said = process.stdout.read(limit + 1)
        if len(said) > limit:
            stop()
        return process.wait(), said[:limit].decode("utf-8", "replace")
    finally:
        timer.cancel()
        process.stdout.close()


def script(name, *arguments, lock=None, timeout=150):
    """One of our own scripts, inside `hold`, which has the lock that the script would take itself."""
    code, said = run(f"{LIB}/{name}", *arguments, timeout=timeout, env={**ENV, "ALONE": lock or arguments[0]})
    if code == 3:
        raise Refused("This container is not running, or its firewall was changed. On the server: sudo hbc check")
    if code:
        print(f"{name} {' '.join(arguments)}: exit {code}\n{said[-3000:]}", file=sys.stderr, flush=True)
        raise Refused("That did not work. On the server: journalctl -u hbc-helper")


def write_whole(file, text):
    """On the disk before this returns, and never half: a power cut leaves the one from before or this one."""
    fresh = file.with_name(file.name + ".new")
    with open(os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as out:
        out.write(text)
        out.flush()
        os.fsync(out.fileno())
    fresh.replace(file)
    names = os.open(file.parent, os.O_RDONLY)
    try:
        os.fsync(names)
    finally:
        os.close(names)


class State:
    """Everything the helper remembers: one file, always replaced as a whole."""

    def __init__(self):
        self.file, self.lock = DATA / "state.json", threading.RLock()
        self.data = json.loads(self.file.read_text()) if self.file.exists() else {}
        for key, empty in {"people": {}, "keys": [], "max": 3}.items():
            self.data.setdefault(key, empty)

    def save(self):
        write_whole(self.file, json.dumps(self.data, indent=1))


class Helper:
    def __init__(self):
        os.umask(0o077)
        self.base = (ETC / "base").read_text().strip()
        self.state = State()
        self.people = self.state.data["people"]
        self.requests = {}                       # number -> what is asked for; never changed, only answered
        self.answered = {}                       # number -> how that ended
        self.restarted = {}                      # id -> when
        self.creating = threading.Lock()
        home = (ETC / "home").read_text().strip()
        self.passkeys = Passkeys(self.state, home, f"https://approve.{home}")

    @property
    def origin(self):
        return self.passkeys.origin

    def start(self):
        """A stop in the middle of making one leaves half a container: clean up."""
        for id, person in list(self.people.items()):
            if person["state"] == "making":
                self.clean(id, "It was interrupted. Please add this person again.")
        threading.Thread(target=self.tidy, daemon=True).start()

    def tidy(self):
        """Removed ones go for good after a week."""
        while True:
            for id in [i for i, p in self.people.items() if p["state"] == "removed" and p["until"] <= time.time()]:
                try:
                    self.purge(id)
                except Exception as error:
                    print(f"purge {id}: {error}", file=sys.stderr, flush=True)
            time.sleep(3600)

    def rights(self):
        """How Claude can go around an approval here: as administrator, or through the web server. Then approving only guards against mistakes."""
        code, said = run("bash", "-c", '. "$0"; rights_of "$1"; web_open', f"{LIB}/rights.sh", (ETC / "owner").read_text().strip(), timeout=10)
        return said.split("\n")[:-1] if code == 0 else ["unknown"]

    # --- people and containers ---

    @staticmethod
    def version(file):
        return file.read_text().strip() if file.exists() else None

    def list(self):
        code, said = run("incus", "query", "/1.0/instances?recursion=2", timeout=20, limit=20_000_000)
        found = {i["name"]: i for i in json.loads(said)} if code == 0 else {}
        people, rights = [], self.rights()
        with self.state.lock:
            for id, person in self.people.items():
                item = {"id": id, "label": person["label"], "state": person["state"], "created": person["created"],
                        "address": self.address(id)}
                if self.login(id).exists():
                    item["shared"] = True
                if person["state"] == "failed":
                    item["why"] = person["why"]
                if person["state"] == "removed":
                    item["until"] = person["until"]
                if person["state"] == "ready":
                    item["old"] = self.version(ETC / f"{id}.version") != self.version(Path(LIB, "version"))
                    box = found.get(id, {})
                    now = box.get("state") or {}
                    item["state"] = {"Running": "running", "Stopped": "stopped"}.get(box.get("status"), "unknown")
                    item["memory_mb"] = (now.get("memory") or {}).get("usage", 0) >> 20
                    item["disk_mb"] = (((now.get("disk") or {}).get("root")) or {}).get("usage", 0) >> 20
                    item["snapshots"] = sorted((s["name"].split("/")[-1], s["created_at"][:19] + "Z")
                                               for s in box.get("snapshots") or [])
                people.append(item)
            return {"people": people, "max": self.state.data["max"], "room": self.room() is None,
                    "requests": [self.shown(n) for n in self.open_requests()],
                    "passkeys": len(self.passkeys.keys()), "rights": rights, "shared": (DATA / "shared").exists(), "shared_old": self.shared_old()}

    def settings(self, id):
        """Taken away last by remove.sh, so as long as it is there, something of the container may be."""
        return ETC / f"{id}.conf"

    def address(self, id):
        return f"https://{id}.{self.base}"

    def room(self, back=False):
        """Why nobody can be added now (or put back, which takes no new disk), or None."""
        living = sum(p["state"] in ("making", "ready") for p in self.people.values())
        if living >= self.state.data["max"]:
            return f"The maximum is {self.state.data['max']} people. To change it, on the server: sudo hbc max NUMBER"
        if not back and shutil.disk_usage("/").free >> 30 < POOL_GB + KEEP_FREE_GB:
            return f"The server needs {POOL_GB + KEEP_FREE_GB} GB of free disk to add someone."
        if (living + 1) * MEMORY_GB > os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30:
            return "The server does not have enough memory for one more person."
        return None

    def create(self, label):
        if not self.creating.acquire(blocking=False):
            raise Refused("Someone is being added right now. Please wait until that is done.")
        try:
            with self.state.lock:
                if why := self.room():
                    raise Refused(why)
                self.free_label(label)
                for id in [i for i, p in self.people.items() if p["state"] == "failed" and not self.settings(i).exists()]:
                    del self.people[id]
                id = "c" + "".join(secrets.choice("abcdefghijkmnpqrstuvwxyz23456789") for _ in range(6))
                prefix = self.free_prefix()
                write_whole(self.settings(id), f"PREFIX={prefix}\nADDRESS={self.address(id)}\n")
                self.people[id] = {"label": label, "state": "making", "created": int(time.time()), "prefix": prefix}
                self.state.save()
            threading.Thread(target=self.make, args=(id,), daemon=True).start()
        except BaseException:
            self.creating.release()
            raise
        return {"id": id, "address": self.address(id)}

    def make(self, id):
        try:
            code, said = run(f"{LIB}/create.sh", id, "make", timeout=2700, limit=5_000_000)
            print(f"make {id}: exit {code}\n{said[-6000:]}", file=sys.stderr, flush=True)
            if code:
                self.clean(id, "Making the container failed. On the server: journalctl -u hbc-helper")
                return
            with self.state.lock:
                self.people[id]["state"] = "ready"
                self.state.save()
        finally:
            self.creating.release()

    def clean(self, id, why):
        """Only for one that nobody ever used."""
        code, said = run(f"{LIB}/remove.sh", id, "yes", timeout=300)
        if code:
            print(f"cleaning {id}: exit {code}\n{said[-3000:]}", file=sys.stderr, flush=True)
            why += " Something of it was left behind: remove it once more."
        with self.state.lock:
            self.people[id].update(state="failed", why=why)
            self.state.save()

    def free_label(self, label):
        same = "".join(label.split()).casefold()
        if any("".join(p["label"].split()).casefold() == same and p["state"] != "failed" for p in self.people.values()):
            raise Refused("There is someone with that name already, perhaps among the removed ones.")

    def free_prefix(self):
        """A /24 that no route, address or other container uses."""
        taken = [ipaddress.ip_network(p["prefix"] + ".0/24") for p in self.people.values() if "prefix" in p]
        code, said = run("ip", "-j", "-4", "route", "show", "table", "all")
        if code:
            raise Refused("The networks of this server could not be read.")
        for route in json.loads(said):
            if route.get("dst", "default") != "default":
                taken.append(ipaddress.ip_network(route["dst"], strict=False))
        for n in range(200, 240):
            if not any(ipaddress.ip_network(f"192.168.{n}.0/24").overlaps(t) for t in taken):
                return f"192.168.{n}"
        raise Refused("There is no free network left on this server.")

    @contextmanager
    def hold(self, id, *states):
        """Only containers from our own list, and one thing at a time for each: the same lock as the scripts take.
        The state is looked at with the lock, so nobody deletes what was put back a moment ago."""
        if id not in self.people:
            raise Refused("There is no such container, or it is not ready.")
        os.makedirs(LOCKS, exist_ok=True)
        with open(f"{LOCKS}/{id}", "w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refused("This container is busy. Please try again in a moment.")
            if self.people.get(id, {}).get("state") not in states:
                raise Refused("There is no such container, or it is not ready.")
            yield self.people[id]

    def save(self, id, person):
        with self.state.lock:
            if person:
                self.people[id] = person
            else:
                del self.people[id]
            self.state.save()

    def restart(self, id):
        """A running one only. One that the firewall watch stopped stays stopped: that needs `sudo hbc start`."""
        with self.hold(id, "ready"):
            if time.monotonic() - self.restarted.get(id, -RESTART_SECONDS) < RESTART_SECONDS:
                raise Refused("This container was restarted less than 5 minutes ago.")
            self.restarted[id] = time.monotonic()
            script("create.sh", id, "restart")

    def remove(self, id):
        """Stopped and its address closed; gone for good only after a week. One that was never finished goes at once."""
        with self.hold(id, "ready", "failed") as p:
            if p["state"] == "ready":
                script("create.sh", id, "stop")
                self.save(id, {**p, "state": "removed", "until": int(time.time()) + KEEP_REMOVED})
            else:
                self.delete(id)

    def put_back(self, id):
        with self.hold(id, "removed") as p:
            if why := self.room(back=True):
                raise Refused(why)
            script("create.sh", id, "start")
            self.save(id, {k: v for k, v in p.items() if k != "until"} | {"state": "ready"})

    def purge(self, id):
        with self.hold(id, "removed"):
            self.delete(id)

    def shared_old(self):
        """No newer Postgres for a month, though it is looked for every week."""
        try:
            return time.time() - (DATA / "shared/updated").stat().st_mtime > 30 * 24 * 3600
        except FileNotFoundError:
            return False

    def login(self, id):
        return DATA / "shared" / id / "login"

    def share(self, id):
        """Lets someone into the shared data. See host/shared.py."""
        with self.hold(id, "ready") as p:
            if not (DATA / "shared").exists():
                raise Refused("The shared data is not on. On the server: sudo hbc shared on")
            script("shared.py", "give", id, p["label"], lock=id)
            script("create.sh", id, "shared")

    def unshare(self, id):
        """Shut out first: that also ends what is open. The folder in the container goes in any case."""
        with self.hold(id, "ready", "removed"):
            try:
                script("shared.py", "take", id, lock=id)
            except Refused:
                script("create.sh", id, "shared")
                raise Refused("The way in is gone from the container, but the database did not answer, so what is open there can go on. Restart the container. The login itself ends with the next Sunday night's update, or now with: sudo hbc shared update")
            script("create.sh", id, "shared")

    def delete(self, id):
        """Inside `hold`. Without its settings all of it is gone already, and only this list was not written yet."""
        if self.settings(id).exists():
            script("remove.sh", id, "yes", timeout=300)
        self.save(id, None)

    def invite(self, id):
        """The first sign-in link: only in the answer to this very call. What comes from inside a container is not trusted: only exactly this passes."""
        with self.hold(id, "ready"):
            code, said = run("incus", "exec", id, "--", "runuser", "-l", "maker", "-c", "home-base/home-base link", timeout=30)
        links = set(re.findall(rf"(?m)^\s*({re.escape(self.address(id))}/#setup=[A-Za-z0-9_-]{{43}})\s*$", said))
        if code or len(links) != 1:
            raise Refused("No link: this person has set up a passkey already, or the interface is not running.")
        return {"link": links.pop(), "minutes": 30}

    # --- requests, and the owner's approval of one ---

    def open_requests(self):
        now = time.monotonic()
        for number in [n for n, r in self.requests.items() if r["until"] <= now]:
            del self.requests[number]
            self.ended(number, "expired")
        return list(self.requests)

    def ended(self, number, how, **more):
        self.answered[number] = {"number": number, "status": how, **more}
        for old in list(self.answered)[:-100]:
            del self.answered[old]

    def shown(self, number):
        """What a request is, from what the helper itself knows."""
        r = self.requests[number]
        person = self.people.get(r["given"].get("id"), {})
        return {"number": number, "status": "waiting", "action": r["action"], "by": r["by"], "label": r["label"],
                "id": r["given"].get("id"), "created": person.get("created"), "seconds": int(r["until"] - time.monotonic()),
                "url": f"{self.origin}/#request={number}"}

    def request(self, by, action, **given):
        if action not in REQUESTS:
            raise Refused("There is no such action.")
        given = checked(REQUESTS[action], given)
        with self.state.lock:
            if "id" in given:
                person = self.people.get(given["id"])
                if not person or person["state"] not in REQUESTABLE[action]:
                    raise Refused("There is no such container, or this can not be done with it now.")
                label = person["label"]
            else:
                given["label"] = label = " ".join(given["label"].split())
                self.free_label(label)
                if why := self.room():
                    raise Refused(why)
            for number in self.open_requests():
                r = self.requests[number]
                if (r["action"], r["given"], r["by"]) == (action, given, by):
                    return self.shown(number)
            if sum(r["by"] == by for r in self.requests.values()) >= OPEN_REQUESTS:
                raise Refused(f"{OPEN_REQUESTS} requests are waiting already. Answer those first, or wait 10 minutes.")
            number = secrets.token_urlsafe(9)
            self.requests[number] = {"action": action, "given": given, "label": label, "by": by,
                                     "until": time.monotonic() + REQUEST_SECONDS}
            return self.shown(number)

    def request_status(self, number):
        with self.state.lock:
            if number in self.open_requests():
                return self.shown(number)
            how = self.answered.get(number, {"number": number, "status": "expired"})
            # After adding someone the card goes on to show how far that is.
            return {**how, "person": self.people.get(how.get("id"), {}).get("state")}

    def decline(self, number):
        with self.state.lock:
            if number in self.open_requests():
                del self.requests[number]
                self.ended(number, "declined")

    def ask(self, number):
        """A question for the owner's passkey, about exactly this request."""
        with self.state.lock:
            if number not in self.open_requests():
                raise Refused("This request has expired or was answered.")
            return {"options": self.passkeys.ask_owner(number), "rights": bool(self.rights()), **self.shown(number)}

    def approve(self, number, answer):
        """The owner's signature under one request: does that, once, from what was kept here."""
        with self.state.lock:
            if number not in self.open_requests():
                raise Refused("This request has expired or was answered.")
            self.passkeys.approved(number, answer)
            request = self.requests.pop(number)
            about = {"action": request["action"], "label": request["label"], **request["given"]}
            self.ended(number, "started", **about)
        try:
            result = REQUESTS[request["action"]][0](self, **request["given"]) or {}
        except Exception as error:
            self.ended(number, "failed", **about, why=str(error) if isinstance(error, Refused) else "Something went wrong.")
            raise
        # Claude can ask by number how it went, so a first link is not kept: it goes to the window alone, and once.
        self.ended(number, "done", **{**about, **{k: v for k, v in result.items() if k in ("id", "address")}})
        return {**self.answered[number], **result}

    def set_max(self, number):
        with self.state.lock:
            self.state.data["max"] = int(number)
            self.state.save()


def passkeys(name):
    return lambda helper, **given: getattr(helper.passkeys, name)(**given)


# What exists.
SECRET, NUMBER = r"[A-Za-z0-9_-]{43}", r"[A-Za-z0-9_-]{12}"
REQUESTS = {                                     # only with the owner's passkey
    "create": (Helper.create, {"label": LABEL}),
    "remove": (Helper.remove, {"id": ID}),
    "put-back": (Helper.put_back, {"id": ID}),
    "invite": (Helper.invite, {"id": ID}),
    "share": (Helper.share, {"id": ID}),
    "unshare": (Helper.unshare, {"id": ID}),
}
REQUESTABLE = {"remove": ("ready", "failed"), "put-back": ("removed",), "invite": ("ready",), "share": ("ready",), "unshare": ("ready", "removed")}
OWNER = {                                        # the owner's account: home base, and also Claude there
    "list": (Helper.list, {}),
    "request": (Helper.request, None),           # checked there, against REQUESTS
    "request-status": (Helper.request_status, {"number": NUMBER}),
    "restart": (Helper.restart, {"id": ID}),
    "forget": (passkeys("forget"), {"id": CREDENTIAL}),
}
WEB = {                                          # the small window
    "ask": (Helper.ask, {"number": NUMBER}),
    "approve": (Helper.approve, {"number": NUMBER, "answer": dict}),
    "decline": (Helper.decline, {"number": NUMBER}),
    "join-ask": (passkeys("ask_join"), {"link": SECRET}),
    "join": (passkeys("join"), {"link": SECRET, "answer": dict, "address": r"[0-9A-Fa-f.:]{2,45}"}),
}
ROOT = {
    "list": OWNER["list"], "restart": OWNER["restart"], **REQUESTS,
    "purge": (Helper.purge, {"id": ID}),
    "link": (passkeys("make_link"), {"replace": r"yes|no", "keys": list}),
    "link-used": (passkeys("link_used"), {"link": SECRET}),
    "accept": (passkeys("accept"), {"link": SECRET, "yes": r"yes|no"}),
    "max": (Helper.set_max, {"number": r"[1-9]\d?"}),
}


def checked(row, given):
    """The arguments, when they are exactly those of the list."""
    if set(given) != set(row[1]):
        raise Refused("That is not how this action works.")
    for name, wanted in row[1].items():
        value = given[name]
        if not (isinstance(value, wanted) if isinstance(wanted, type) else isinstance(value, str) and re.fullmatch(wanted, value)):
            raise Refused(f"That is not a usable {name}.")
    return given


def handle(helper, line, actions, by):
    try:
        asked = json.loads(line)
        if not isinstance(asked, dict) or not isinstance(asked.get("do"), str) or asked["do"] not in actions:
            raise Refused("There is no such action.")
        name = asked.pop("do")
        row = actions[name]
        if row[1] is None:
            if not isinstance(asked.get("action"), str) or {"self", "by"} & set(asked):
                raise Refused("There is no such action.")
            asked["by"] = by
        else:
            checked(row, asked)
        if name not in ("list", "request-status", "link-used"):
            print(f"{by}: {name} {asked.get('action', '')} {asked.get('id', '')}", file=sys.stderr, flush=True)
        return {"ok": row[0](helper, **asked) or {}}
    except Refused as refused:
        return {"refused": str(refused)}
    except ValueError:
        return {"refused": "That was not understood."}
    except Exception as error:
        print(f"error: {error!r}", file=sys.stderr, flush=True)
        return {"refused": "Something went wrong. On the server: journalctl -u hbc-helper"}


def serve(helper, connection, actions, by):
    with connection:
        connection.settimeout(10)
        with connection.makefile("rwb") as wire:
            line = wire.readline(65_537)
            if line and len(line) <= 65_536:
                wire.write(json.dumps(handle(helper, line, actions, by), default=plain).encode() + b"\n")


def main():
    web = pwd.getpwnam(WEB_USER)
    helper = Helper()
    helper.start()
    who = {pwd.getpwnam((ETC / "owner").read_text().strip()).pw_uid: (OWNER, "Claude"), web.pw_uid: (WEB, "window")}
    who[0] = (ROOT, "root")
    Path(SOCKET).unlink(missing_ok=True)
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(SOCKET)
        os.chmod(SOCKET, 0o666)                  # any account may knock; who it is decides, just below
        listener.listen(64)
        room = {uid: threading.BoundedSemaphore(16) for uid in who}
        while True:
            connection, _ = listener.accept()
            _, uid, _ = struct.unpack("3i", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid not in who or not room[uid].acquire(blocking=False):
                connection.close()
                continue

            def work(connection=connection, uid=uid):
                try:
                    serve(helper, connection, *who[uid])
                except OSError:
                    pass
                finally:
                    room[uid].release()
            threading.Thread(target=work, daemon=True).start()


if __name__ == "__main__":
    main()
