#!/usr/bin/python3 -I
"""shared.py on | update | off | give ID LABEL | take ID | copies | backup | restore COPY-OR-FILE : the database that people can share, as root.

It is a Postgres of its own under an account without rights, which runs home base's own program for it: `home-base shared`.
Root never runs that. Everything of it is in a disk image that cannot grow past its size, and it listens on a socket only.
In that image the account can write to its data, the socket's folder and new programs, which all stand in a folder of
root: so it cannot put a link in the place of something that root uses. Who is let in gets a folder with that socket and
a login, read-only in their container at the same path where the owner's home base finds its own. Who someone is, is the
id of their container; the name is only shown. What the program says is checked before it is passed on.
"""
import fcntl, json, os, pwd, re, shutil, signal, subprocess, sys, time
from contextlib import contextmanager
from pathlib import Path

LIB, ETC, DATA = Path("/usr/local/lib/home-base-containers"), Path("/etc/home-base-containers"), Path("/var/lib/home-base-containers")
ACCOUNT, PLACE = "hbc-shared", Path("/var/lib/hbcshared")
SIZE_GB, KEEP_FREE_GB = 10, 15                   # it takes only what is used, so also when full 5 GB of what is kept free is left
FOLDER, SOCKETS, PROGRAMS = PLACE / "data", PLACE / "s", PLACE / "programs"
SOCKET = SOCKETS / ".s.PGSQL.5432"
IMAGE, LOGINS, SEEN = DATA / "shared.img", DATA / "shared", Path("/srv/home-base-shared")
UPDATED = LOGINS / "updated"                     # when that last went well
MOVED = LOGINS / "moved"                         # what the owner's home base kept is in it: only once, as `take` refuses when someone is in
COPIES = FOLDER / "knowledge-backups"            # home base makes one every day
LOCK = Path("/run/hbc/lock/shared")
MOUNT = Path("/etc/systemd/system/var-lib-hbcshared.mount")
OWNER = "owner"                                  # no container can have this id
COPY = re.compile(r"\d{4}-\d\d-\d\dT\d{6,9}")    # when it was made
NOTHING = 3                                      # what `home-base shared dump` ends with when it never kept shared data


def sh(*command, timeout=900, check=True, **how):
    """Without the administrator's terminal: what runs as another account must not be able to type in it. That puts it out of
    reach of who ends us, so we end it ourselves, with everything it started: when it takes too long, and when we are stopped."""
    command = [str(c) for c in command]
    process = subprocess.Popen(command, stdin=how.pop("stdin", subprocess.DEVNULL), start_new_session=True, **how)
    try:
        said, _ = process.communicate(timeout=timeout)
    except BaseException:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
        raise
    if check and process.returncode:
        raise subprocess.CalledProcessError(process.returncode, command)
    return subprocess.CompletedProcess(command, process.returncode, said)


def theirs(*command, home=PROGRAMS, **how):
    """As that account, without anything of root's surroundings."""
    return sh("runuser", "-u", ACCOUNT, "--", "env", "-i", f"HOME={home}", "PATH=/usr/bin:/bin", "LANG=C.UTF-8", *command, cwd=home, **how)


def shared(*what, home=PROGRAMS, timeout=60):
    """A minute at most for a login: the helper waits 150 seconds for us, of which 20 for the lock and 60 in `shut_out`."""
    return theirs(home / "home-base/home-base", "shared", what[0], FOLDER, *what[1:], home=home, stdout=subprocess.PIPE, text=True, timeout=timeout).stdout


@contextmanager
def alone():
    """One thing at a time: every login is in one list, and an update stops the database."""
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "w") as lock:
        for _ in range(100):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                time.sleep(0.2)
        else:
            sys.exit("The shared data is busy, perhaps with an update. Try again in a few minutes.")
        yield


def write(file, text, mode, owner=0):
    """Never half, also after a power cut, and never readable by more than it is meant for."""
    fresh = file.with_name(file.name + ".new")
    fresh.unlink(missing_ok=True)
    with open(os.open(fresh, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        out.write(text)
        os.fchown(out.fileno(), owner, pwd.getpwuid(owner).pw_gid)
        os.fchmod(out.fileno(), mode)
        out.flush()
        os.fsync(out.fileno())
    fresh.replace(file)
    names = os.open(file.parent, os.O_RDONLY)
    try:
        os.fsync(names)
    finally:
        os.close(names)


def let_in(file, id, label, mode, owner=0):
    said = json.loads(shared("let-in", id, label))
    user, password = str(said["user"]), str(said["password"])
    if not re.fullmatch(r"m[0-9]{1,9}", user) or not re.fullmatch(r"[A-Za-z0-9_-]{20,100}", password):
        raise ValueError("not a login")
    write(file, json.dumps({"socket": str(SEEN / "s"), "user": user, "password": password, "database": "shared"}), mode, owner)


def move(owner):
    """What the owner's home base kept as shared data until now. Said by the owner's account, read by the one without rights.
    Cut off halfway it is done again: `take` replaces all that is there, and nobody else is in it yet."""
    dump = PLACE / "from-the-owner.dump"
    dump.unlink(missing_ok=True)
    folder = (ETC / "folder").read_text().strip()
    with open(os.open(dump, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
        # Not through a login: what the owner's own scripts say then would stand in front of it.
        code = sh("runuser", "-u", owner, "--", "env", "-i", f"HOME={pwd.getpwnam(owner).pw_dir}", f"USER={owner}", "PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8",
                  f"{folder}/home-base", "shared", "dump", check=False, stdout=out, timeout=1500).returncode
        os.fchown(out.fileno(), pwd.getpwnam(ACCOUNT).pw_uid, -1)
    if code == 0:
        shared("take", dump, timeout=3600)
        MOVED.touch()
        print("What your home base kept as shared data is in it.")
    dump.unlink()
    if code not in (0, NOTHING):
        sys.exit("Your home base could not give the shared data that it kept until now. Nobody was let in yet. It has to be running, with knowledge on (./home-base knowledge on). Then run this again.")


def on():
    if not IMAGE.exists():
        if shutil.disk_usage("/").free < KEEP_FREE_GB << 30:
            sys.exit(f"This needs {KEEP_FREE_GB} GB of free disk; it can grow to {SIZE_GB} GB. Nothing was changed.")
        fresh = IMAGE.with_suffix(".new")
        fresh.unlink(missing_ok=True)
        sh("truncate", "-s", f"{SIZE_GB}G", fresh)
        sh("mkfs.ext4", "-q", "-m", "0", fresh)
        fresh.replace(IMAGE)
    if subprocess.run(["id", "-u", ACCOUNT], capture_output=True).returncode:
        sh("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", PLACE, "--shell", "/usr/sbin/nologin", ACCOUNT)
    PLACE.mkdir(exist_ok=True)
    write(MOUNT, f"[Unit]\nDescription=Home base containers: the disk of the shared data\nBefore=incus.service\n[Mount]\nWhat={IMAGE}\nWhere={PLACE}\nType=ext4\nOptions=loop,nosuid,nodev,discard\n[Install]\nWantedBy=multi-user.target\n", 0o644)
    sh("systemctl", "daemon-reload")
    sh("systemctl", "enable", "-q", "--now", MOUNT.name)
    account = pwd.getpwnam(ACCOUNT)
    PLACE.chmod(0o755)
    for folder, mode in ((FOLDER, 0o700), (SOCKETS, 0o711)):     # others only pass through, to the socket; there a password is needed
        folder.mkdir(exist_ok=True)
        os.chown(folder, account.pw_uid, account.pw_gid)
        folder.chmod(mode)
    theirs("ln", "-sfn", SOCKETS, FOLDER / "s", home=FOLDER)
    LOGINS.mkdir(mode=0o700, exist_ok=True)
    print("Getting the programs. This takes a few minutes the first time.", flush=True)
    update()
    if not (SEEN / "login").exists():
        owner = (ETC / "owner").read_text().strip()
        # As soon as this folder is there, the owner's home base leaves its own shared data alone: so not before the rest
        # works, and just before that is moved. When moving fails it goes again, and home base goes on as it was.
        SEEN.mkdir(mode=0o755, exist_ok=True)
        if not (SEEN / "s").is_symlink():
            (SEEN / "s").symlink_to(SOCKETS)
        try:
            if not MOVED.exists():
                move(owner)
        except BaseException:
            shutil.rmtree(SEEN)
            raise
        let_in(SEEN / "login", OWNER, "", 0o400, pwd.getpwnam(owner).pw_uid)
        try:
            shared("backup", timeout=1500)       # the one of today is from before the moving
        except subprocess.SubprocessError:
            print("It works, but no copy of it could be made. See: journalctl -u hbc-shared", file=sys.stderr)
    sh("systemctl", "enable", "-q", "--now", "hbc-shared-update.timer")
    os.sync()
    print("The shared data is on, for you alone. Let someone in: ask Claude, or sudo hbc share NAME\nWhoever uses it needs knowledge on in their own home base: ./home-base knowledge on")


def starts():
    SOCKET.unlink(missing_ok=True)               # one that was left when it was ended the hard way
    subprocess.run(["systemctl", "restart", "hbc-shared"])
    for _ in range(150):
        if SOCKET.exists():
            return True
        time.sleep(0.2)
    return False


def update():
    """This server's version of home base, and the newest Postgres. Also every week by itself, for Postgres' own repairs.
    Made ready beside the ones that run, because the service has no network, and nothing stops when that goes wrong."""
    fresh, before = PLACE / "programs.new", PLACE / "programs.before"
    if before.exists() and not PROGRAMS.exists():
        before.rename(PROGRAMS)                  # cut off while they changed places
    for folder in (fresh, before):
        if folder.exists():
            shutil.rmtree(folder)
    account = pwd.getpwnam(ACCOUNT)
    fresh.mkdir(mode=0o755)
    os.chown(fresh, account.pw_uid, account.pw_gid)
    with open(LIB / "home-base.tar.gz", "rb") as files:
        theirs("tar", "-xz", home=fresh, stdin=files)
    shared("prepare", home=fresh, timeout=1500)
    os.sync()                                    # once they have their name, they count as whole
    subprocess.run(["systemctl", "stop", "hbc-shared"])
    if PROGRAMS.exists():
        PROGRAMS.rename(before)
    fresh.rename(PROGRAMS)
    if not starts():
        if before.exists():
            subprocess.run(["systemctl", "stop", "hbc-shared"])
            PROGRAMS.rename(fresh)
            before.rename(PROGRAMS)
            starts()
            sys.exit("The new version of the shared data does not start, so the one from before was put back. See: journalctl -u hbc-shared")
        sys.exit("The shared data does not start. See: journalctl -u hbc-shared")
    sh("systemctl", "enable", "-q", "hbc-shared")
    if before.exists():
        shutil.rmtree(before)
    shut_out()
    UPDATED.touch()


def off():
    """Everything in it goes. The caller has asked. Needs nothing of the database, so also a broken one can go."""
    subprocess.run(["systemctl", "disable", "-q", "--now", "hbc-shared-update.timer"])
    subprocess.run(["systemctl", "disable", "-q", "--now", "hbc-shared"])
    for file in LOGINS.glob("c??????/login"):
        file.rename(LOGINS / f"{file.parent.name}.out")
    for folder in LOGINS.glob("c??????"):
        if (ETC / f"{folder.name}.conf").exists():
            sh(LIB / "create.sh", folder.name, "shared", stdout=subprocess.DEVNULL)
    subprocess.run(["systemctl", "disable", "-q", "--now", MOUNT.name])
    if os.path.ismount(PLACE):
        sys.exit("Something still uses it. Run this again. Nothing was deleted, but nobody can reach it.")
    shutil.rmtree(SEEN, ignore_errors=True)
    for file in (IMAGE, MOUNT):
        file.unlink(missing_ok=True)
    if PLACE.exists():
        PLACE.rmdir()
    subprocess.run(["userdel", ACCOUNT])
    sh("systemctl", "daemon-reload")
    shutil.rmtree(LOGINS, ignore_errors=True)    # last: as long as it is there, "off" can be run again


def give(id, label):
    shut_out()                                   # an older login of this one first
    (LOGINS / id / "s").mkdir(parents=True, exist_ok=True)       # the socket's folder is mounted there
    (LOGINS / id).chmod(0o755)
    if not (LOGINS / id / "login").exists():
        let_in(LOGINS / id / "login", id, label, 0o444)  # only that container sees this folder: on the server it is in one of root alone


def shut_out():
    """Ends the logins that were taken away, also those from when the database did not answer. A minute for all together."""
    end = time.monotonic() + 60
    for file in LOGINS.glob("c??????.out"):
        shared("shut-out", json.loads(file.read_text())["user"], timeout=max(1, end - time.monotonic()))
        file.unlink()


def take(id):
    """The login is gone from the container's folder whatever the database says; there it can end later."""
    if (LOGINS / id / "login").exists():
        (LOGINS / id / "login").rename(LOGINS / f"{id}.out")
    with alone():
        shut_out()


def copies():
    """All as the account itself: what it calls its files is not to be followed by root."""
    said = theirs("ls", "-1", COPIES, home=FOLDER, check=False, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout
    return sorted(name for name in said.split("\n") if COPY.fullmatch(name))


def backup():
    """As it is now, not the one of today: that can be from before the owner's data was moved in."""
    name = Path(shared("backup", timeout=1500).strip()).name
    if not COPY.fullmatch(name):
        sys.exit("Home base did not say which copy it made.")
    theirs("cat", COPIES / name / "shared.dump", home=FOLDER, timeout=3600)


def restore(what):
    if what in copies():
        return shared("restore", COPIES / what, timeout=3600)
    if not Path(what).is_file():
        sys.exit("There is no such copy, and no such file. See: sudo hbc shared copies")
    if Path(what).stat().st_size > shutil.disk_usage(PLACE).free / 2:
        sys.exit("There is not enough room for that file in the disk of the shared data. Nothing was changed.")
    folder = FOLDER / "from-a-file"
    with open(what, "rb") as file:
        theirs("sh", "-c", 'rm -rf "$1" && mkdir "$1" && cat >"$1/shared.dump"', "sh", folder, home=FOLDER, stdin=file)
    try:
        shared("restore", folder, timeout=3600)
    finally:
        theirs("rm", "-rf", folder, home=FOLDER)


if __name__ == "__main__":
    os.umask(0o022)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("Stopped."))
    try:
        match sys.argv[1:]:
            case ["update"] if not LOGINS.exists():
                pass                             # it is off
            case ["on" | "update" | "off" as what]:
                with alone():
                    {"on": on, "update": update, "off": off}[what]()
            case ["give", id, label] if re.fullmatch(r"c[a-z0-9]{6}", id):
                with alone():
                    give(id, label)
            case ["copies" | "backup" | "restore", *_] if not LOGINS.exists():
                sys.exit("The shared data is not on.")
            case ["copies"]:
                print("\n".join(copies()) or "None yet. Home base makes one every day.")
            case ["backup"]:
                with alone():
                    backup()
            case ["restore", what]:
                with alone():
                    restore(what)
                print("Done.")
            case ["take", id] if re.fullmatch(r"c[a-z0-9]{6}", id):
                take(id)
            case _:
                sys.exit(__doc__)
    except subprocess.SubprocessError as error:
        sys.exit(f"That did not work: {error}")
